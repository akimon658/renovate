import { isObject, isString } from '@sindresorhus/is';
import type {
  AnyTangled,
  PipelineHandle,
  RepoHandle,
  Tangled,
  UserAuth,
} from '@tangled-org/sdk';
import {
  AtUri,
  GitOid,
  RefName,
  RepoId,
  Revision,
  Rkey,
  createTangled,
  didWebFor,
} from '@tangled-org/sdk';
import { DateTime } from 'luxon';
import { logger } from '../../../logger/index.ts';
import { coerceArray } from '../../../util/array.ts';
import { TangledHttp } from '../../../util/http/tangled.ts';
import { regEx } from '../../../util/regex.ts';
import type {
  ResubmitPullResult,
  TangledIssue,
  TangledIssueStatus,
  TangledLabel,
  TangledLabelToken,
  TangledPatch,
  TangledPull,
  TangledPullStatus,
} from './types.ts';
import { rkeyFromUri, ticketNumberToPrNumber } from './utils.ts';

const DEFAULT_APPVIEW = 'https://api.tangled.org/';

let tangledHttp = new TangledHttp();
let publicClient: Tangled | null = null;
let authedClient: Tangled<UserAuth> | null = null;
let botDid = '';
let botHandle = '';

/**
 * Initialize the SDK client for an appview origin.
 * Safe to call when unauthenticated; reads use the public client until
 * `createSession` upgrades to an authenticated client.
 */
export function initClient(appview: string): void {
  const normalized = appview.replace(regEx(/\/+$/), '') || DEFAULT_APPVIEW;
  tangledHttp = new TangledHttp();
  authedClient = null;
  botDid = '';
  botHandle = '';
  function fetchFn(
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> {
    return tangledHttp.fetch(input, init);
  }
  // TangledHttp/HttpBase already handles retries and Retry-After, so the
  // SDK must not retry on top of it.
  publicClient = createTangled({
    appview: normalized,
    fetch: fetchFn,
    retry: false,
  });
}

function activeClient(): AnyTangled {
  if (authedClient) {
    return authedClient;
  }
  if (!publicClient) {
    initClient(DEFAULT_APPVIEW);
  }
  return publicClient!;
}

function requireAuthed(): Tangled<UserAuth> {
  if (!authedClient) {
    throw new Error('Not authenticated - call createSession first');
  }
  return authedClient;
}

/**
 * Authenticate with the PDS using an app password.
 * Returns the bot's DID and handle.
 */
export async function createSession(
  identifier: string,
  password: string,
): Promise<{ did: string; handle: string }> {
  if (!publicClient) {
    initClient(DEFAULT_APPVIEW);
  }
  const res = await publicClient!.signIn({
    identifier: identifier as never,
    password,
  });
  if (!res.ok) {
    throw new Error(
      `Authentication failed: ${res.error.message ?? res.error.kind}`,
    );
  }
  authedClient = res.data.client;
  botDid = authedClient.auth.did;
  const sessionData = res.data.session.session as unknown as {
    handle?: string;
  };
  botHandle = sessionData.handle ?? identifier;
  return { did: botDid, handle: botHandle };
}

/**
 * Get a service auth JWT for authenticated calls to a knot or other service.
 */
export async function getServiceAuth(
  aud: string,
  lxm?: string,
): Promise<string> {
  const authed = requireAuthed();
  const params: Record<string, string> = { aud };
  if (lxm) {
    params.lxm = lxm;
  }
  const res = await (authed.raw.pds as any).get(
    'com.atproto.server.getServiceAuth',
    { params },
  );
  if (!res.ok) {
    throw new Error(
      `Failed to mint service auth for ${aud}: ${(res.data as { error?: string })?.error ?? res.status}`,
    );
  }
  return (res.data as { token: string }).token;
}

/**
 * Best-effort attestation of a knot-written record on the bot's PDS.
 * Failures are non-fatal.
 */
async function attestBestEffort(written: {
  uri: string;
  cid: string | null | undefined;
}): Promise<void> {
  if (!written?.uri || !written?.cid) {
    return;
  }
  /* v8 ignore next -- all attest callers require auth, defensive */
  if (!authedClient) {
    return;
  }
  try {
    const res = await authedClient.attest({
      uri: written.uri as never,
      cid: written.cid as never,
    });
    if (!res.ok) {
      logger.debug(
        { err: res.error, uri: written.uri },
        'Failed to attest knot-written record',
      );
    }
  } catch (err) {
    logger.debug({ err, uri: written.uri }, 'Failed to attest record');
  }
}

/**
 * Authenticated write to a knot hosting a repo DID's records.
 * The audience is the repo DID itself, bound to the XRPC method.
 */
async function knotPost<T>(
  repo: RepoHandle<any>,
  nsid: string,
  input: unknown,
): Promise<T> {
  const authed = requireAuthed();
  const token = await getServiceAuth(repo.did, nsid);
  const res = await (authed.raw.knot(repo.knot.origin) as any).post(nsid, {
    input,
    headers: { authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    const err = new Error(`Knot request failed: ${nsid}`);
    (err as unknown as Record<string, unknown>).data = res.data;
    (err as unknown as Record<string, unknown>).status = res.status;
    throw err;
  }
  return res.data as T;
}

async function knotGetRecord(
  repo: RepoHandle<any>,
  collection: string,
  rkey: string,
): Promise<{ uri: string; cid?: string; value: any }> {
  const authed = requireAuthed();
  const token = await getServiceAuth(repo.did, 'com.atproto.repo.getRecord');
  const res = await (authed.raw.knot(repo.knot.origin) as any).get(
    'com.atproto.repo.getRecord',
    {
      params: { repo: repo.did, collection, rkey },
      headers: { authorization: `Bearer ${token}` },
    },
  );
  if (!res.ok) {
    const err = new Error(`Failed to read record ${collection}/${rkey}`);
    (err as unknown as Record<string, unknown>).data = res.data;
    (err as unknown as Record<string, unknown>).status = res.status;
    throw err;
  }
  return res.data;
}

/**
 * Returns whether an error is an AT Protocol `InvalidSwap` response, meaning
 * the record was modified since it was read.
 */
function isInvalidSwap(err: unknown): boolean {
  if (!isObject(err)) {
    return false;
  }
  const data = (err as { data?: unknown }).data;
  return (
    isObject(data) && (data as { error?: unknown }).error === 'InvalidSwap'
  );
}

/**
 * Resolve a repository via the SDK index.
 */
export async function getRepo(
  ownerHandle: string,
  repoName: string,
): Promise<RepoHandle<any>> {
  const client = activeClient();
  const res = await client.repo(RepoId.assert(`${ownerHandle}/${repoName}`));
  if (!res.ok) {
    const detail =
      (res.error as { message?: string }).message ?? res.error.kind;
    throw new Error(
      `Tangled repository "${repoName}" was not found for ${ownerHandle}: ${detail}`,
    );
  }
  return res.data as RepoHandle<any>;
}

/**
 * Get the branch head commit for a repository.
 */
export async function getBranchHead(
  repo: RepoHandle<any>,
  branch: string,
): Promise<string> {
  const res = await repo.git.commits({
    at: Revision.branch(RefName.assert(branch)),
    limit: 1,
  });
  if (!res.ok) {
    throw new Error(
      `Could not determine head for branch "${branch}": ${res.error.message ?? res.error.kind}`,
    );
  }
  const commit = res.data[0];
  if (!commit?.oid) {
    throw new Error(`Could not determine head for branch "${branch}"`);
  }
  return commit.oid;
}

/**
 * Get the merge base of two commits from the index.
 */
export async function getMergeBase(
  repo: RepoHandle<any>,
  base: string,
  head: string,
): Promise<string> {
  const client = activeClient();
  const res = await (client.raw.bobbin as any).get(
    'org.tangled.temp.git.getMergeBase',
    { params: { repos: [repo.did], base, head } },
  );
  if (!res.ok) {
    throw new Error('Could not determine merge base');
  }
  const commit = (res.data as { commit?: string })?.commit;
  if (!commit) {
    throw new Error('Could not determine merge base');
  }
  return commit;
}

/**
 * Get the default branch and its head.
 */
export async function getDefaultBranch(
  repo: RepoHandle<any>,
): Promise<{ name: string; hash: string }> {
  const res = await repo.git.branches({ limit: 100 });
  if (!res.ok) {
    throw new Error(
      `Could not determine default branch: ${res.error.message ?? res.error.kind}`,
    );
  }
  const name = res.data.default;
  if (!name) {
    throw new Error(`Could not determine default branch`);
  }
  const branch = res.data.branches?.find((b) => b.name === name);
  if (branch?.head) {
    return { name, hash: branch.head };
  }
  // Fall back to a direct ref lookup when the list omits the OID.
  const hash = await getBranchHead(repo, name);
  return { name, hash };
}

/**
 * Read a file from a repository. Returns null on failure.
 */
export async function getRawFile(
  repo: RepoHandle<any>,
  path: string,
  ref: string,
): Promise<string | null> {
  try {
    const file = repo.git.file(path, {
      at: GitOid.is(ref)
        ? Revision.commit(ref)
        : Revision.branch(RefName.assert(ref)),
    });
    const res = await file.text();
    if (!res.ok) {
      return null;
    }
    return res.data;
  } catch {
    return null;
  }
}

function toLabelTokens(keys: string[]): TangledLabelToken[] {
  return keys.map((key) => ({
    $type: 'org.tangled.label.defs#labelToken',
    key,
  }));
}

function toTicketRecord(input: {
  title: string;
  body?: string;
  tangledLabels: TangledLabelToken[];
}): Record<string, unknown> {
  const now = DateTime.utc().toISO();
  const record: Record<string, unknown> = {
    $type: 'org.tangled.track.ticket',
    title: {
      $type: 'org.tangled.markup.markdown#inline',
      text: input.title,
    },
    state: 'open',
    createdAt: now,
    tangledLabels: input.tangledLabels,
  };
  if (input.body?.trim()) {
    record.body = {
      $type: 'org.tangled.markup.markdown',
      text: input.body,
    };
  }
  return record;
}

/**
 * Create an issue ticket.
 * Without labels, uses the high-level SDK; with labels, writes directly to
 * the knot so `tangledLabels` are stored, then best-effort attests.
 */
export async function createIssueRecord(
  repo: RepoHandle<any>,
  title: string,
  body: string,
  labelKeys?: string[],
): Promise<{ uri: string; cid: string; rkey: string }> {
  requireAuthed();
  if (!labelKeys || labelKeys.length === 0) {
    const authedRepo = repo as RepoHandle<UserAuth>;
    const draft: { title: string; body?: string } = { title };
    if (body?.trim()) {
      draft.body = body;
    }
    const res = await authedRepo.issues.create(draft);
    if (res.ok) {
      const handle = res.data;
      return {
        uri: handle.ref.uri,
        cid: handle.ref.cid ?? '',
        rkey: handle.rkey,
      };
    }
    if (res.error.kind === 'unattested') {
      await attestBestEffort(res.error.written);
      return {
        uri: res.error.written.uri,
        cid: res.error.written.cid,
        rkey: rkeyFromUri(res.error.written.uri),
      };
    }
    throw new Error(
      `Failed to create issue: ${res.error.message ?? res.error.kind}`,
    );
  }

  const tangledLabels = toLabelTokens(labelKeys);
  const ticket = toTicketRecord({ title, body, tangledLabels });
  const created = await knotPost<{ uri: string; cid: string }>(
    repo,
    'com.atproto.repo.createRecord',
    {
      repo: repo.did,
      collection: 'org.tangled.track.ticket',
      record: ticket,
    },
  );
  const rkey = rkeyFromUri(created.uri);
  await attestBestEffort(created);

  return { uri: created.uri, cid: created.cid, rkey };
}

/**
 * Create a pull request via the high-level SDK.
 */
export async function createPullRecord(
  repo: RepoHandle<any>,
  targetBranch: string,
  sourceBranch: string,
  sourceHead: string,
  base: string,
  title: string,
  body: string,
): Promise<{ uri: string; cid: string; rkey: string }> {
  requireAuthed();
  const authedRepo = repo as RepoHandle<UserAuth>;
  const draft = {
    title,
    ...(body?.trim() ? { body } : {}),
    target: RefName.assert(targetBranch),
    base: GitOid.assert(base),
    head: GitOid.assert(sourceHead),
    source: { kind: 'branch', branch: RefName.assert(sourceBranch) } as const,
  };
  const res = await authedRepo.pulls.create(draft);
  if (res.ok) {
    const handle = res.data;
    return {
      uri: handle.ref.uri,
      cid: handle.ref.cid ?? '',
      rkey: handle.rkey,
    };
  }
  // If the ticket write landed but its attestation failed, the SDK returns
  // `unattested` before submitting the patch. Best-effort attest the ticket,
  // then submit the first patch round manually.
  if (res.error.kind === 'unattested') {
    await attestBestEffort(res.error.written);
    const rkey = rkeyFromUri(res.error.written.uri);
    let patch: { uri: string; cid: string };
    try {
      patch = await knotPost<{ uri: string; cid: string }>(
        repo,
        'org.tangled.review.submitPatch',
        {
          repo: repo.did,
          patch: {
            ticket: rkey,
            base: { oid: base },
            head: { oid: sourceHead },
            sourceRepo: repo.did,
            sourceBranch,
          },
        },
      );
    } catch (patchErr) {
      try {
        await knotPost(repo, 'com.atproto.repo.deleteRecord', {
          repo: repo.did,
          collection: 'org.tangled.track.ticket',
          rkey,
        });
      } catch (deleteErr) {
        logger.debug(
          { err: deleteErr, rkey },
          'Failed to delete orphaned ticket after patch failure',
        );
      }
      throw patchErr;
    }
    await attestBestEffort(patch);
    return {
      uri: res.error.written.uri,
      cid: res.error.written.cid,
      rkey,
    };
  }
  throw new Error(
    `Failed to create pull request: ${res.error.message ?? res.error.kind}`,
  );
}

async function getPullHandle(
  repo: RepoHandle<any>,
  prNumber: number,
): Promise<any> {
  const authedRepo = repo as RepoHandle<UserAuth>;
  const res = await authedRepo.pulls.get(prNumber);
  if (!res.ok) {
    throw new Error(
      `Could not find pull request #${prNumber}: ${(res.error as { message?: string }).message ?? res.error.kind}`,
    );
  }
  return res.data;
}

async function getIssueHandle(
  repo: RepoHandle<any>,
  issueNumber: number,
): Promise<any> {
  const authedRepo = repo as RepoHandle<UserAuth>;
  const res = await authedRepo.issues.get(issueNumber);
  if (!res.ok) {
    throw new Error(
      `Could not find issue #${issueNumber}: ${(res.error as { message?: string }).message ?? res.error.kind}`,
    );
  }
  return res.data;
}

/**
 * Update a pull request ticket (title/body/state).
 */
export async function updatePullRecord(
  repo: RepoHandle<any>,
  prNumber: number,
  updates: {
    title?: string;
    body?: string;
    state?: 'open' | 'closed';
  },
): Promise<void> {
  requireAuthed();
  let handle = await getPullHandle(repo, prNumber);

  const needsEdit = updates.title !== undefined || updates.body !== undefined;
  if (needsEdit) {
    for (let attempt = 0; ; attempt++) {
      const input: { title?: string; body?: string } = {};
      if (updates.title !== undefined) {
        input.title = updates.title;
      }
      if (updates.body !== undefined) {
        input.body = updates.body;
      }
      const res = await handle.edit(input);
      if (res.ok) {
        handle = res.data;
        break;
      }
      if (res.error.kind === 'stale' && attempt === 0) {
        logger.debug(
          { prNumber },
          'Pull request changed concurrently, retrying update',
        );
        handle = await getPullHandle(repo, prNumber);
        continue;
      }
      if (res.error.kind === 'unattested') {
        logger.debug(
          { prNumber },
          'Pull request update unattested, continuing best-effort',
        );
        await attestBestEffort(res.error.written as never);
        handle = await getPullHandle(repo, prNumber);
        break;
      }
      throw new Error(
        `Failed to update pull request #${prNumber}: ${res.error.message ?? res.error.kind}`,
      );
    }
  }

  if (updates.state !== undefined) {
    for (let attempt = 0; ; attempt++) {
      const res = await handle.setState(updates.state);
      if (res.ok) {
        return;
      }
      if (res.error.kind === 'stale' && attempt === 0) {
        logger.debug(
          { prNumber },
          'Pull request changed concurrently, retrying state update',
        );
        handle = await getPullHandle(repo, prNumber);
        continue;
      }
      if (res.error.kind === 'unattested') {
        logger.debug(
          { prNumber },
          'Pull request state update unattested, continuing best-effort',
        );
        await attestBestEffort(res.error.written as never);
        return;
      }
      throw new Error(
        `Failed to update pull request #${prNumber} state: ${res.error.message ?? res.error.kind}`,
      );
    }
  }
}

/**
 * Whether an rkey is a decimal integer ticket number usable with
 * `@tangled-org/sdk`'s `issues.get(number)` (`String(number) === rkey`).
 */
function isNumericRkey(rkey: string): boolean {
  const n = parseInt(rkey, 10);
  return Number.isSafeInteger(n) && n > 0 && String(n) === rkey;
}

/**
 * Update an issue ticket. When `labelKeys` is undefined and the rkey is a
 * decimal integer, uses the high-level SDK; otherwise does a raw
 * read-modify-write so legacy TID rkeys work and labels are preserved.
 */
export async function updateIssueRecord(
  repo: RepoHandle<any>,
  rkey: string,
  updates: {
    title?: string;
    body?: string;
    state?: 'open' | 'closed';
    labelKeys?: string[];
  },
): Promise<void> {
  requireAuthed();
  if (updates.labelKeys === undefined && isNumericRkey(rkey)) {
    const prNumber = parseInt(rkey, 10);
    let handle = await getIssueHandle(repo, prNumber);
    const needsEdit = updates.title !== undefined || updates.body !== undefined;
    if (needsEdit) {
      for (let attempt = 0; ; attempt++) {
        const input: { title?: string; body?: string } = {};
        if (updates.title !== undefined) {
          input.title = updates.title;
        }
        if (updates.body !== undefined) {
          input.body = updates.body;
        }
        const res = await handle.edit(input);
        if (res.ok) {
          handle = res.data;
          break;
        }
        if (res.error.kind === 'stale' && attempt === 0) {
          logger.debug({ rkey }, 'Issue changed concurrently, retrying update');
          handle = await getIssueHandle(repo, prNumber);
          continue;
        }
        if (res.error.kind === 'unattested') {
          logger.debug(
            { rkey },
            'Issue update unattested, continuing best-effort',
          );
          await attestBestEffort(res.error.written as never);
          handle = await getIssueHandle(repo, prNumber);
          break;
        }
        throw new Error(
          `Failed to update issue #${rkey}: ${res.error.message ?? res.error.kind}`,
        );
      }
    }
    if (updates.state !== undefined) {
      for (let attempt = 0; ; attempt++) {
        const res = await handle.setState(updates.state);
        if (res.ok) {
          return;
        }
        if (res.error.kind === 'stale' && attempt === 0) {
          logger.debug(
            { rkey },
            'Issue changed concurrently, retrying state update',
          );
          handle = await getIssueHandle(repo, prNumber);
          continue;
        }
        if (res.error.kind === 'unattested') {
          logger.debug(
            { rkey },
            'Issue state update unattested, continuing best-effort',
          );
          await attestBestEffort(res.error.written as never);
          return;
        }
        throw new Error(
          `Failed to update issue #${rkey} state: ${res.error.message ?? res.error.kind}`,
        );
      }
    }
    return;
  }

  for (let attempt = 0; ; attempt++) {
    const current = await knotGetRecord(repo, 'org.tangled.track.ticket', rkey);
    const record = { ...(current.value as Record<string, unknown>) };

    if (updates.title !== undefined) {
      record.title = {
        $type: 'org.tangled.markup.markdown#inline',
        text: updates.title,
      };
    }
    if (updates.body !== undefined) {
      if (updates.body.trim()) {
        record.body = {
          $type: 'org.tangled.markup.markdown',
          text: updates.body,
        };
      } else {
        delete record.body;
      }
    }
    if (updates.state !== undefined) {
      record.state = updates.state;
    }
    if (updates.labelKeys !== undefined) {
      record.tangledLabels = toLabelTokens(updates.labelKeys);
    }
    for (const key of Object.keys(record)) {
      if (key.startsWith('x-tngl-')) {
        delete record[key];
      }
    }

    try {
      const ref = await knotPost<{ uri: string; cid: string }>(
        repo,
        'com.atproto.repo.putRecord',
        {
          repo: repo.did,
          collection: 'org.tangled.track.ticket',
          rkey,
          record,
          ...(current.cid ? { swapRecord: current.cid } : {}),
        },
      );
      await attestBestEffort(ref);
      return;
    } catch (err) {
      if (attempt === 0 && isInvalidSwap(err)) {
        logger.debug(
          { err, rkey },
          'Ticket record changed concurrently, retrying update',
        );
        continue;
      }
      throw err;
    }
  }
}

/**
 * Sync a pull request's latest round with the current source branch.
 */
export async function resubmitPull(
  repo: RepoHandle<any>,
  targetBranch: string,
  sourceBranch: string,
  rkey: string,
  dryRun = false,
): Promise<ResubmitPullResult> {
  const prNumber = ticketNumberToPrNumber(rkey);
  if (!Number.isSafeInteger(prNumber) || prNumber <= 0) {
    throw new Error(`Could not resolve pull request number for "${rkey}"`);
  }
  const pullRes = await repo.pulls.get(prNumber);
  if (!pullRes.ok) {
    throw new Error(
      `Could not find pull request #${rkey}: ${(pullRes.error as { message?: string }).message ?? pullRes.error.kind}`,
    );
  }
  const patchesRes = await pullRes.data.patches();
  if (!patchesRes.ok) {
    throw new Error(
      `Could not list patches for pull request #${rkey}: ${patchesRes.error.message ?? patchesRes.error.kind}`,
    );
  }
  const rounds = patchesRes.data;
  const latest = rounds.at(-1);
  const sourceHead = await getBranchHead(repo, sourceBranch);

  if (latest?.head === (sourceHead as never)) {
    // Latest match implies at least one round exists.
    return {
      changed: false,
      resubmitted: false,
      round: rounds.length - 1,
    };
  }

  if (dryRun) {
    return {
      changed: true,
      resubmitted: false,
      round: rounds.length ? rounds.length - 1 : null,
    };
  }

  requireAuthed();
  const targetHead = await getBranchHead(repo, targetBranch);
  const base = await getMergeBase(repo, targetHead, sourceHead);

  const patch = await knotPost<{ uri: string; cid: string }>(
    repo,
    'org.tangled.review.submitPatch',
    {
      repo: repo.did,
      patch: {
        ticket: rkey,
        base: { oid: base },
        head: { oid: sourceHead },
        sourceRepo: repo.did,
        sourceBranch,
      },
    },
  );
  await attestBestEffort(patch);
  return { changed: true, resubmitted: true, round: rounds.length };
}

function mapTicketState(state: unknown): TangledPullStatus {
  if (state === 'completed' || state === 'merged') {
    return 'merged';
  }
  if (state === 'closed') {
    return 'closed';
  }
  return 'open';
}

function mapIssueState(state: unknown): TangledIssueStatus {
  if (state === 'closed' || state === 'completed') {
    return 'closed';
  }
  return 'open';
}

/**
 * List all pull requests for a repository.
 * Reads pulls via the high-level SDK and bulk-fetches all patch records once.
 */
export async function listPullRecords(
  repo: RepoHandle<any>,
): Promise<TangledPull[]> {
  const client = activeClient();
  const byTicket = new Map<string, TangledPatch[]>();
  for await (const rec of client.records(
    repo.did,
    'org.tangled.review.patch',
  )) {
    const value = rec.value as unknown as TangledPatch & { ticket?: string };
    const ticket = value?.ticket;
    if (!isString(ticket) || ticket.length === 0) {
      continue;
    }
    const list = coerceArray(byTicket.get(ticket));
    list.push(value);
    byTicket.set(ticket, list);
  }
  for (const rounds of byTicket.values()) {
    rounds.sort((a, b) =>
      String((a as { createdAt?: string }).createdAt ?? '').localeCompare(
        String((b as { createdAt?: string }).createdAt ?? ''),
      ),
    );
  }

  const pulls: TangledPull[] = [];
  for await (const handle of repo.pulls.list()) {
    const rkey = handle.rkey;
    const rounds = coerceArray(byTicket.get(rkey));
    let state: string;
    if (handle.state === 'merged') {
      state = 'completed';
    } else if (handle.state === 'closed') {
      state = 'closed';
    } else {
      state = 'open';
    }
    const record = {
      $type: 'org.tangled.track.ticket',
      title: {
        $type: 'org.tangled.markup.markdown#inline',
        text: handle.title,
      },
      ...(handle.body?.trim()
        ? {
            body: {
              $type: 'org.tangled.markup.markdown',
              text: handle.body,
            },
          }
        : {}),
      state,
      targetBranch: handle.targetBranch,
      createdAt: handle.createdAt,
    } as unknown as import('./types.ts').TangledTicket;
    pulls.push({
      uri: handle.ref.uri,
      cid: handle.ref.cid ?? '',
      rkey,
      record,
      rounds,
      status: mapTicketState(handle.state),
    });
  }

  return pulls;
}

/**
 * List all issues for a repository.
 */
export async function listIssueRecords(
  repo: RepoHandle<any>,
): Promise<TangledIssue[]> {
  const issues: TangledIssue[] = [];
  for await (const handle of repo.issues.list()) {
    const record = {
      $type: 'org.tangled.track.ticket',
      title: {
        $type: 'org.tangled.markup.markdown#inline',
        text: handle.title,
      },
      ...(handle.body?.trim()
        ? {
            body: {
              $type: 'org.tangled.markup.markdown',
              text: handle.body,
            },
          }
        : {}),
      state: handle.state,
      createdAt: handle.createdAt,
    } as unknown as import('./types.ts').TangledTicket;
    issues.push({
      uri: handle.ref.uri,
      cid: handle.ref.cid ?? '',
      rkey: handle.rkey,
      record,
      status: mapIssueState(handle.state),
    });
  }

  return issues;
}

/**
 * Read a single issue ticket directly, preserving `tangledLabels`.
 */
export async function getIssueRecord(
  repo: RepoHandle<any>,
  rkey: string,
): Promise<TangledIssue | null> {
  try {
    const client = activeClient();
    const uri = AtUri.of(
      repo.did,
      'org.tangled.track.ticket',
      Rkey.assert(rkey),
    );
    const res = await client.record(uri);
    if (!res.ok) {
      return null;
    }
    const value = res.data.value as Record<string, unknown> & {
      targetBranch?: string;
      state?: string;
    };
    if (!value || value.targetBranch) {
      return null;
    }
    return {
      uri: res.data.uri,
      cid: res.data.cid ?? '',
      rkey,
      record: value as import('./types.ts').TangledTicket,
      status: mapIssueState(value.state),
    };
  } catch (err) {
    logger.debug({ err, rkey }, 'Failed to read issue record');
    return null;
  }
}

/**
 * List label definitions in a repository, returning a map of definition
 * AT-URI to display name.
 */
export async function listLabelDefinitions(
  repo: RepoHandle<any>,
): Promise<Map<string, string>> {
  const definitions = new Map<string, string>();
  let cursor: string | undefined;
  const client = activeClient();

  do {
    const res = await (client.raw.bobbin as any).get(
      'org.tangled.label.listDefinitions',
      {
        params: {
          subject: repo.did,
          limit: 100,
          ...(cursor ? { cursor } : {}),
        },
      },
    );
    if (!res.ok) {
      throw new Error(
        `Failed to list label definitions: ${(res.data as { message?: string })?.message ?? res.status}`,
      );
    }
    for (const item of coerceArray(
      (res.data as { items?: { uri: string; value?: { name?: string } }[] })
        ?.items,
    )) {
      if (item.value?.name) {
        definitions.set(item.uri, item.value.name);
      }
    }
    cursor = (res.data as { cursor?: string })?.cursor;
  } while (cursor);

  return definitions;
}

/**
 * Resolve label display names to existing repository label definition rkeys.
 */
export async function resolveLabelKeys(
  repo: RepoHandle<any>,
  labelNames: string[],
): Promise<string[]> {
  if (labelNames.length === 0) {
    return [];
  }

  const definitions = await listLabelDefinitions(repo);
  const byName = new Map<string, string>();
  for (const [uri, name] of definitions) {
    if (!byName.has(name)) {
      byName.set(name, rkeyFromUri(uri));
    }
  }

  const resolved = new Set<string>();
  for (const label of labelNames) {
    const key = byName.get(label);
    if (key) {
      resolved.add(key);
    } else {
      logger.warn(
        { label },
        'Label definition not found in Tangled repository',
      );
    }
  }

  return [...resolved];
}

/**
 * Compute the labels currently applied to a pull request.
 */
export async function getLabels(
  repo: RepoHandle<any>,
  ticketUri: string,
): Promise<TangledLabel[]> {
  const client = activeClient();
  const res = await (client.raw.bobbin as any).get(
    'org.tangled.track.getTicketView',
    { params: { uri: ticketUri } as never },
  );
  if (!res.ok) {
    logger.debug({ ticketUri }, 'Failed to read ticket view for labels');
    return [];
  }

  const tokens = coerceArray(
    (res.data as { tangledLabels?: { key: string }[] }).tangledLabels,
  );
  if (tokens.length === 0) {
    return [];
  }

  const definitions = await listLabelDefinitions(repo);
  const byRkey = new Map<string, { uri: string; name: string }>();
  for (const [uri, name] of definitions) {
    byRkey.set(rkeyFromUri(uri), { uri, name });
  }

  return tokens
    .map((token) => {
      const def = byRkey.get(token.key);
      if (!def) {
        return null;
      }
      return { key: def.uri, value: '', name: def.name };
    })
    .filter((label): label is TangledLabel => label !== null);
}

/**
 * Remove a label from a ticket by display name.
 */
export async function removeLabel(
  repo: RepoHandle<any>,
  rkey: string,
  labelName: string,
): Promise<boolean> {
  requireAuthed();
  const definitions = await listLabelDefinitions(repo);
  const matchingRkeys = new Set<string>();
  for (const [uri, name] of definitions) {
    if (name === labelName) {
      matchingRkeys.add(rkeyFromUri(uri));
    }
  }
  if (matchingRkeys.size === 0) {
    return false;
  }

  for (let attempt = 0; ; attempt++) {
    const current = await knotGetRecord(repo, 'org.tangled.track.ticket', rkey);
    const record = current.value as Record<string, unknown> & {
      tangledLabels?: { key: string }[];
    };
    const existing = Array.isArray(record.tangledLabels)
      ? record.tangledLabels
      : [];
    const filtered = existing.filter((token) => !matchingRkeys.has(token.key));
    if (filtered.length === existing.length) {
      return false;
    }
    record.tangledLabels = filtered;
    try {
      const ref = await knotPost<{ uri: string; cid: string }>(
        repo,
        'com.atproto.repo.putRecord',
        {
          repo: repo.did,
          collection: 'org.tangled.track.ticket',
          rkey,
          record: Object.fromEntries(
            Object.entries(record).filter(
              ([key]) => !key.startsWith('x-tngl-'),
            ),
          ),
          ...(current.cid ? { swapRecord: current.cid } : {}),
        },
      );
      await attestBestEffort(ref);
      return true;
    } catch (err) {
      if (attempt === 0 && isInvalidSwap(err)) {
        logger.debug({ err, rkey }, 'Ticket changed concurrently, retrying');
        continue;
      }
      throw err;
    }
  }
}

/**
 * Merge a pull request via the index, then mark the ticket completed.
 */
export async function mergePull(
  repo: RepoHandle<any>,
  targetBranch: string,
  rkey: string,
): Promise<void> {
  requireAuthed();
  const prNumber = ticketNumberToPrNumber(rkey);
  if (!Number.isSafeInteger(prNumber) || prNumber <= 0) {
    throw new Error(`Could not resolve pull request number for "${rkey}"`);
  }
  const pullRes = await (repo as RepoHandle<UserAuth>).pulls.get(prNumber);
  if (!pullRes.ok) {
    throw new Error(
      `Could not find pull request #${rkey}: ${(pullRes.error as { message?: string }).message ?? pullRes.error.kind}`,
    );
  }
  const patchesRes = await pullRes.data.patches();
  if (!patchesRes.ok) {
    throw new Error(
      `Could not list patches for pull request #${rkey}: ${patchesRes.error.message ?? patchesRes.error.kind}`,
    );
  }
  const latest = patchesRes.data.at(-1);
  const head = latest?.head;
  if (!head) {
    throw new Error(`Pull request #${rkey} has no patch to merge`);
  }
  if (latest?.source && latest.source.repo !== repo.did) {
    throw new Error(
      `Pull request #${rkey} comes from another repo; merges are same-repo only`,
    );
  }

  const targetHead = await getBranchHead(repo, targetBranch);

  const serviceAuthToken = await getServiceAuth(
    didWebFor(repo.knot.origin),
    'org.tangled.git.receivePack',
  );

  const client = activeClient();
  const mergeRes = await (client.raw.bobbin as any).post(
    'sh.tangled.git.mergeCommit',
    {
      input: {
        target: {
          $type: 'sh.tangled.git.mergeCommit#target',
          repo: repo.did,
          branch: targetBranch,
          commit: targetHead,
        },
        source: {
          $type: 'sh.tangled.git.mergeCommit#source',
          repo: repo.did,
          commit: head,
        },
        style: 'rebase',
      },
      headers: {
        authorization: `Bearer ${serviceAuthToken}`,
      },
    },
  );
  if (!mergeRes.ok) {
    throw new Error(
      `Failed to merge pull request #${rkey}: ${(mergeRes.data as { message?: string })?.message ?? mergeRes.status}`,
    );
  }

  for (let attempt = 0; ; attempt++) {
    const current = await knotGetRecord(repo, 'org.tangled.track.ticket', rkey);
    const record = { ...(current.value as Record<string, unknown>) };
    record.state = 'completed';
    const clean = Object.fromEntries(
      Object.entries(record).filter(([key]) => !key.startsWith('x-tngl-')),
    );
    try {
      const ref = await knotPost<{ uri: string; cid: string }>(
        repo,
        'com.atproto.repo.putRecord',
        {
          repo: repo.did,
          collection: 'org.tangled.track.ticket',
          rkey,
          record: clean,
          ...(current.cid ? { swapRecord: current.cid } : {}),
        },
      );
      await attestBestEffort(ref);
      return;
    } catch (err) {
      if (attempt === 0 && isInvalidSwap(err)) {
        logger.debug({ err, rkey }, 'Ticket changed concurrently, retrying');
        continue;
      }
      throw err;
    }
  }
}

/**
 * Query CI pipelines for a commit from its Spindle via the SDK.
 */
export async function queryPipelines(
  repo: RepoHandle<any>,
  commit: string,
): Promise<PipelineHandle[]> {
  const pipelines: PipelineHandle[] = [];
  try {
    for await (const pipeline of repo.ci.pipelines({
      commits: [GitOid.assert(commit)],
    })) {
      pipelines.push(pipeline as PipelineHandle);
    }
  } catch (err) {
    const kind = (err as { error?: { kind?: string } }).error?.kind;
    if (kind === 'not-found') {
      logger.debug(
        { err, commit },
        'Spindle reported repository not found when querying pipelines',
      );
      return [];
    }
    throw err;
  }
  return pipelines;
}

export function getBotDid(): string {
  return botDid;
}

export function getBotHandle(): string {
  return botHandle;
}

export function resetHelper(): void {
  publicClient = null;
  authedClient = null;
  botDid = '';
  botHandle = '';
  tangledHttp = new TangledHttp();
}
