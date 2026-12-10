import { isPlainObject, isString } from '@sindresorhus/is';
import { DateTime } from 'luxon';
import { logger } from '../../../logger/index.ts';
import type { BranchStatus } from '../../../types/index.ts';
import { coerceArray } from '../../../util/array.ts';
import { regEx } from '../../../util/regex.ts';
import type { LongCommitSha } from '../../../util/schema-utils/git.ts';
import { getPrBodyStruct } from '../pr-body.ts';
import type { Issue, Pr } from '../types.ts';
import type {
  TangledIssue,
  TangledPipeline,
  TangledPull,
  TangledWorkflowRun,
} from './types.ts';

/**
 * Base-32 sortable charset used by AT Protocol TIDs.
 */
const TID_CHARSET = '234567abcdefghijklmnopqrstuvwxyz';

/**
 * Convert a TID string to a numeric identifier.
 *
 * TIDs are base-32 sortable encoded 64-bit values where the upper 53 bits
 * are a microsecond timestamp and the lower 10 bits are a clock ID.
 * We right-shift by 10 to extract the timestamp, which fits safely
 * within JavaScript's Number.MAX_SAFE_INTEGER.
 *
 * Kept as a fallback for pre-2026-10-28 pull records whose rkey is a TID.
 */
export function tidToNumber(tid: string): number {
  let n = 0n;
  for (const c of tid) {
    const digit = TID_CHARSET.indexOf(c);
    if (digit < 0) {
      throw new Error(`Invalid TID character: ${c}`);
    }
    n = n * 32n + BigInt(digit);
  }
  return parseInt((n >> 10n).toString(), 10);
}

/**
 * Convert a ticket rkey to a Renovate PR number.
 *
 * Since the 2026-10-28 record format, ticket rkeys are sequential numbers
 * ("1", "2", ...) per repository. Older `sh.tangled.repo.pull` rkeys are
 * TIDs, handled via `tidToNumber` for best-effort compatibility.
 */
export function ticketNumberToPrNumber(rkey: string): number {
  const parsed = parseInt(rkey, 10);
  if (Number.isSafeInteger(parsed) && String(parsed) === rkey) {
    return parsed;
  }
  // Fallback for legacy TID rkeys
  if (regEx(/^[234567abcdefghijklmnopqrstuvwxyz]{13}$/).test(rkey)) {
    return tidToNumber(rkey);
  }
  // Unparseable rkeys must not collide with real ticket numbers
  return 0;
}

/**
 * Extract the rkey from an AT-URI.
 * AT-URI format: at://did:plc:xxx/collection/rkey
 */
export function rkeyFromUri(uri: string): string {
  return uri.split('/').pop()!;
}

/**
 * Extract plain text from a new-format markdown field.
 *
 * `org.tangled.track.ticket` stores `title` as
 * `org.tangled.markup.markdown#inline` and `body` as
 * `org.tangled.markup.markdown`, while the legacy format used plain
 * strings. Accept both.
 */
export function ticketText(
  field: string | { text?: string } | null | undefined,
): string {
  if (!field) {
    return '';
  }
  if (isString(field)) {
    return field;
  }
  return field.text ?? '';
}

/**
 * Convert a TangledPull to Renovate's Pr type.
 */
export function toRenovatePr(pull: TangledPull): Pr | null {
  const record = pull.record as unknown as {
    source?: { branch?: string; repo?: string };
    target?: { branch?: string; repo?: string };
    targetBranch?: string;
    title?: string | { text?: string };
    body?: string | { text?: string };
    createdAt?: string;
  };

  // New format: target branch lives on the ticket itself, source branch on
  // the latest patch round. Legacy format embedded both in the record.
  const targetBranch = record.target?.branch ?? record.targetBranch;
  let sourceBranch = record.source?.branch;
  let sourceRepo = record.source?.repo;

  const latestRound = pull.rounds?.at(-1) as
    | {
        source?: { branch?: string; repo?: string };
        head?: { oid?: string };
      }
    | undefined;
  sourceBranch ??= latestRound?.source?.branch;
  sourceRepo ??= latestRound?.source?.repo;

  if (!sourceBranch || !targetBranch) {
    return null;
  }

  let state: string;
  if (pull.status === 'open') {
    state = 'open';
  } else if (pull.status === 'merged') {
    state = 'merged';
  } else {
    state = 'closed';
  }

  const title = ticketText(record.title);
  const body = ticketText(record.body);

  const number = ticketNumberToPrNumber(pull.rkey);
  if (!Number.isSafeInteger(number) || number <= 0) {
    return null;
  }

  return {
    number,
    title,
    state,
    sourceBranch,
    targetBranch,
    bodyStruct: getPrBodyStruct(body),
    createdAt: record.createdAt,
    sourceRepo,
    sha: latestRound?.head?.oid as LongCommitSha | undefined,
  };
}

/**
 * Extract label definition rkeys from a ticket record's `tangledLabels`.
 */
export function extractLabelKeys(record: unknown): string[] {
  if (!isPlainObject(record) || !Array.isArray(record.tangledLabels)) {
    return [];
  }
  const keys: string[] = [];
  for (const token of record.tangledLabels) {
    if (isPlainObject(token) && isString(token.key) && token.key.length > 0) {
      keys.push(token.key);
    }
  }
  return keys;
}

/**
 * Convert a TangledIssue to Renovate's Issue type.
 */
export function toRenovateIssue(issue: TangledIssue): Issue | null {
  const record = issue.record as unknown as {
    targetBranch?: string;
    title?: string | { text?: string };
    body?: string | { text?: string };
    createdAt?: string;
  };

  if (record.targetBranch) {
    return null;
  }

  const number = ticketNumberToPrNumber(issue.rkey);
  if (!Number.isSafeInteger(number) || number <= 0) {
    return null;
  }

  return {
    number,
    title: ticketText(record.title),
    body: ticketText(record.body),
    state: issue.status === 'open' ? 'open' : 'closed',
    createdAt: record.createdAt,
  };
}

const workflowStatusMapping: Record<string, BranchStatus> = {
  success: 'green',
  pending: 'yellow',
  running: 'yellow',
  blocked: 'yellow',
  failed: 'red',
  timeout: 'red',
  cancelled: 'red',
};

/**
 * Map a Tangled Spindle workflow status to a Renovate BranchStatus.
 */
export function mapWorkflowStatus(status: string): BranchStatus {
  const mapped = workflowStatusMapping[status];
  if (!mapped) {
    logger.warn(
      { status },
      'Could not map Tangled workflow status to Renovate status',
    );
    return 'yellow';
  }
  return mapped;
}

function parseCreatedAtMillis(createdAt: string | undefined): number | null {
  if (!createdAt) {
    return null;
  }
  const dt = DateTime.fromISO(createdAt, { zone: 'utc' });
  return dt.isValid ? dt.toMillis() : null;
}

function comparePipelines(a: TangledPipeline, b: TangledPipeline): number {
  const millisA = parseCreatedAtMillis(a.createdAt);
  const millisB = parseCreatedAtMillis(b.createdAt);
  if (millisA !== null && millisB !== null && millisA !== millisB) {
    return millisA - millisB;
  }
  return a.id.localeCompare(b.id);
}

/**
 * Collect the latest run for each workflow ID across all pipelines for a commit.
 */
export function getLatestWorkflowRuns(
  pipelines: TangledPipeline[],
): TangledWorkflowRun[] {
  const sorted = [...pipelines].sort(comparePipelines);
  const latestById = new Map<string, TangledWorkflowRun>();
  for (const pipeline of sorted) {
    for (const workflow of coerceArray(pipeline.workflows)) {
      latestById.set(workflow.id, workflow);
    }
  }
  return [...latestById.values()];
}

/**
 * Compute the combined Renovate BranchStatus from a commit's CI pipelines.
 */
export function computeBranchStatus(
  pipelines: TangledPipeline[],
): BranchStatus {
  const workflows = getLatestWorkflowRuns(pipelines);
  if (workflows.length === 0) {
    return 'yellow';
  }

  let hasPending = false;
  for (const workflow of workflows) {
    const status = mapWorkflowStatus(workflow.status);
    if (status === 'red') {
      return 'red';
    }
    if (status === 'yellow') {
      hasPending = true;
    }
  }

  return hasPending ? 'yellow' : 'green';
}

/**
 * Find the latest Renovate BranchStatus for a specific workflow name or ID.
 */
export function findWorkflowStatus(
  pipelines: TangledPipeline[],
  context: string,
): BranchStatus | null {
  const workflows = getLatestWorkflowRuns(pipelines);
  const match = workflows.find(
    (workflow) => workflow.name === context || workflow.id === context,
  );
  if (!match) {
    return null;
  }
  return mapWorkflowStatus(match.status);
}
