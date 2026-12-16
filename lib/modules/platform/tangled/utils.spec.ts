import { partial } from '../../../../test/util.ts';
import { getPrBodyStruct } from '../pr-body.ts';
import type {
  TangledIssue,
  TangledPipeline,
  TangledPull,
  TangledWorkflowRun,
} from './types.ts';
import {
  computeBranchStatus,
  extractLabelKeys,
  findWorkflowStatus,
  getLatestWorkflowRuns,
  mapWorkflowStatus,
  rkeyFromUri,
  ticketNumberToPrNumber,
  ticketText,
  tidToNumber,
  toRenovateIssue,
  toRenovatePr,
} from './utils.ts';

function ticketRecord(overrides: Record<string, unknown> = {}): any {
  return {
    $type: 'org.tangled.track.ticket',
    title: {
      $type: 'org.tangled.markup.markdown#inline',
      text: 'Update dependency foo to v2',
    },
    body: {
      $type: 'org.tangled.markup.markdown',
      text: 'This PR updates foo.',
    },
    state: 'open',
    targetBranch: 'main',
    createdAt: '2025-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function patchRound(overrides: Record<string, unknown> = {}): any {
  return {
    $type: 'org.tangled.review.patch',
    ticket: '92',
    base: { oid: 'a'.repeat(40) },
    head: { oid: 'b'.repeat(40) },
    source: {
      repo: 'did:plc:repo',
      branch: 'renovate/foo-2.x',
    },
    createdAt: '2025-01-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('modules/platform/tangled/utils', () => {
  describe('tidToNumber', () => {
    it('converts a TID to a stable number', () => {
      const tid = '3lbvg3wn2cs2i';
      const result = tidToNumber(tid);
      expect(typeof result).toBe('number');
      expect(result).toBeGreaterThan(0);
      expect(Number.isSafeInteger(result)).toBe(true);
    });

    it('returns different numbers for different TIDs', () => {
      // These TIDs differ in higher-order bits (beyond the 10-bit clock ID)
      const a = tidToNumber('3lbvg3wn2cs2i');
      const b = tidToNumber('3lbvg3wn2ct2i');
      expect(a).not.toBe(b);
    });

    it('returns the same number for the same TID regardless of clock ID', () => {
      // TIDs that differ only in the lower 10 bits (clock ID)
      // should map to the same number after right-shifting by 10
      // Construct two TIDs that differ only in the last 2 base-32 chars
      // (10 bits = 2 base-32 digits)
      const base = '3lbvg3wn2cs';
      const a = tidToNumber(`${base}22`);
      const b = tidToNumber(`${base}23`);
      // They share the upper bits so after >> 10 they should be equal
      expect(a).toBe(b);
    });

    it('handles minimum TID', () => {
      const result = tidToNumber('2222222222222');
      expect(result).toBe(0);
    });
  });

  describe('ticketNumberToPrNumber', () => {
    it('parses numeric ticket rkeys', () => {
      expect(ticketNumberToPrNumber('1')).toBe(1);
      expect(ticketNumberToPrNumber('92')).toBe(92);
    });

    it('falls back to TID decoding for legacy rkeys', () => {
      expect(ticketNumberToPrNumber('3lbvg3wn2cs2i')).toBe(
        tidToNumber('3lbvg3wn2cs2i'),
      );
    });

    it('returns 0 for numeric-prefixed garbage instead of colliding', () => {
      expect(ticketNumberToPrNumber('123abc')).toBe(0);
    });

    it('returns 0 for unparseable rkeys', () => {
      expect(ticketNumberToPrNumber('not-a-ticket!')).toBe(0);
      expect(ticketNumberToPrNumber('')).toBe(0);
    });

    it('tidToNumber throws on invalid characters', () => {
      expect(() => tidToNumber('!!!invalid!!!')).toThrow(
        'Invalid TID character',
      );
    });
  });

  describe('rkeyFromUri', () => {
    it('extracts rkey from AT-URI', () => {
      expect(
        rkeyFromUri('at://did:plc:abc123/org.tangled.track.ticket/92'),
      ).toBe('92');
    });

    it('handles URI with trailing slash', () => {
      expect(rkeyFromUri('at://did:plc:abc123/collection/')).toBe('');
    });
  });

  describe('ticketText', () => {
    it('handles markdown objects with and without text', () => {
      expect(ticketText('hello')).toBe('hello');
      expect(ticketText({ text: 'hi' })).toBe('hi');
      expect(ticketText({})).toBe('');
      expect(ticketText(null)).toBe('');
    });
  });

  describe('toRenovatePr', () => {
    const basePull: TangledPull = partial<TangledPull>({
      uri: 'at://did:plc:repo/org.tangled.track.ticket/92',
      cid: 'bafyreicid',
      rkey: '92',
      record: ticketRecord(),
      rounds: [patchRound()],
      status: 'open',
    });

    it('converts an open pull to a Renovate Pr', () => {
      const pr = toRenovatePr(basePull);
      expect(pr).not.toBeNull();
      expect(pr!.state).toBe('open');
      expect(pr!.title).toBe('Update dependency foo to v2');
      expect(pr!.sourceBranch).toBe('renovate/foo-2.x');
      expect(pr!.targetBranch).toBe('main');
      expect(pr!.createdAt).toBe('2025-01-01T00:00:00.000Z');
      expect(pr!.number).toBe(92);
    });

    it('converts a closed pull', () => {
      const pr = toRenovatePr(
        partial<TangledPull>({ ...basePull, status: 'closed' }),
      );
      expect(pr).not.toBeNull();
      expect(pr!.state).toBe('closed');
    });

    it('converts a merged pull', () => {
      const pr = toRenovatePr(
        partial<TangledPull>({ ...basePull, status: 'merged' }),
      );
      expect(pr).not.toBeNull();
      expect(pr!.state).toBe('merged');
    });

    it('returns null when source branch is missing', () => {
      const pr = toRenovatePr(
        partial<TangledPull>({
          ...basePull,
          record: ticketRecord({ targetBranch: 'main' }),
          rounds: [],
        }),
      );
      expect(pr).toBeNull();
    });

    it('returns null for an unparseable rkey', () => {
      const pr = toRenovatePr(
        partial<TangledPull>({ ...basePull, rkey: '123abc' }),
      );
      expect(pr).toBeNull();
    });

    it('returns null when target branch is missing', () => {
      const pull = partial<TangledPull>({
        ...basePull,
        record: ticketRecord({ targetBranch: undefined }),
      });
      const pr = toRenovatePr(pull);
      expect(pr).toBeNull();
    });

    it('extracts sha from the last round head', () => {
      const pr = toRenovatePr(basePull);
      expect(pr!.sha).toBe('b'.repeat(40));
    });

    it('falls back to an empty body when the record body is missing', () => {
      const pull = partial<TangledPull>({
        ...basePull,
        record: ticketRecord({ body: undefined }),
      });
      const pr = toRenovatePr(pull);
      expect(pr).not.toBeNull();
      expect(pr!.bodyStruct).toEqual(getPrBodyStruct(''));
    });

    it('includes sourceRepo from the latest round', () => {
      const pr = toRenovatePr(basePull);
      expect(pr!.sourceRepo).toBe('did:plc:repo');
    });
  });

  describe('extractLabelKeys', () => {
    it('returns label keys from tangledLabels', () => {
      const keys = extractLabelKeys({
        tangledLabels: [
          { $type: 'org.tangled.label.defs#labelToken', key: 'deps' },
          null,
          { $type: 'org.tangled.label.defs#labelToken', key: '' },
          { $type: 'org.tangled.label.defs#labelToken' },
          { $type: 'org.tangled.label.defs#labelToken', key: 'renovate' },
        ],
      });

      expect(keys).toEqual(['deps', 'renovate']);
    });

    it('returns empty array when tangledLabels is absent or not an array', () => {
      expect(extractLabelKeys(undefined)).toEqual([]);
      expect(extractLabelKeys({})).toEqual([]);
      expect(extractLabelKeys({ tangledLabels: 'invalid' })).toEqual([]);
    });
  });

  describe('toRenovateIssue', () => {
    const baseIssue: TangledIssue = partial<TangledIssue>({
      uri: 'at://did:plc:repo/org.tangled.track.ticket/42',
      cid: 'bafyissue',
      rkey: '42',
      record: ticketRecord({
        targetBranch: undefined,
        title: {
          $type: 'org.tangled.markup.markdown#inline',
          text: 'Dependency Dashboard',
        },
        body: {
          $type: 'org.tangled.markup.markdown',
          text: 'Dashboard body',
        },
      }),
      status: 'open',
    });

    it('converts an open issue to a Renovate Issue', () => {
      const issue = toRenovateIssue(baseIssue);

      expect(issue).toEqual({
        number: 42,
        title: 'Dependency Dashboard',
        body: 'Dashboard body',
        state: 'open',
        createdAt: '2025-01-01T00:00:00.000Z',
      });
    });

    it('converts a closed issue', () => {
      const issue = toRenovateIssue(
        partial<TangledIssue>({ ...baseIssue, status: 'closed' }),
      );

      expect(issue).not.toBeNull();
      expect(issue!.state).toBe('closed');
    });

    it('returns null when targetBranch is set', () => {
      const issue = toRenovateIssue(
        partial<TangledIssue>({
          ...baseIssue,
          record: ticketRecord({ targetBranch: 'main' }),
        }),
      );

      expect(issue).toBeNull();
    });

    it('returns null for an unparseable rkey', () => {
      const issue = toRenovateIssue(
        partial<TangledIssue>({ ...baseIssue, rkey: 'not-valid' }),
      );

      expect(issue).toBeNull();
    });

    it('falls back to empty body when body is missing', () => {
      const issue = toRenovateIssue(
        partial<TangledIssue>({
          ...baseIssue,
          record: ticketRecord({
            targetBranch: undefined,
            body: undefined,
          }),
        }),
      );

      expect(issue).not.toBeNull();
      expect(issue!.body).toBe('');
    });
  });

  describe('mapWorkflowStatus', () => {
    it.each`
      status         | expected
      ${'success'}   | ${'green'}
      ${'pending'}   | ${'yellow'}
      ${'running'}   | ${'yellow'}
      ${'blocked'}   | ${'yellow'}
      ${'failed'}    | ${'red'}
      ${'timeout'}   | ${'red'}
      ${'cancelled'} | ${'red'}
      ${'unknown'}   | ${'yellow'}
    `('maps $status to $expected', ({ status, expected }) => {
      expect(mapWorkflowStatus(status)).toBe(expected);
    });
  });

  describe('pipeline status helpers', () => {
    function mockWorkflow(
      id: string,
      status: TangledWorkflowRun['status'],
      name?: string,
    ): TangledWorkflowRun {
      return partial<TangledWorkflowRun>({
        id,
        status,
        ...(name === undefined ? {} : { name }),
      });
    }

    function mockPipeline(
      id: string,
      workflows: TangledWorkflowRun[],
      createdAt?: string,
    ): TangledPipeline {
      return partial<TangledPipeline>({
        id: id as never,
        workflows: workflows,
        ...(createdAt === undefined ? {} : { createdAt }),
      });
    }

    describe('getLatestWorkflowRuns', () => {
      it('selects the latest run per workflow across timezones and merges distinct workflows', () => {
        const pipelines = [
          // 10:05 UTC (expressed as 12:05+02:00) — newer than 10:00Z
          mockPipeline(
            '3n4c000000002',
            [
              mockWorkflow('test.yml', 'success', 'Tests'),
              mockWorkflow('pr.yml', 'running', 'PR Check'),
            ],
            '2026-12-10T12:05:00+02:00',
          ),
          // 10:00 UTC — older
          mockPipeline(
            '3n4c000000001',
            [
              mockWorkflow('test.yml', 'failed', 'Tests'),
              mockWorkflow('lint.yml', 'success', 'Lint'),
            ],
            '2026-12-10T10:00:00Z',
          ),
        ];

        const latest = getLatestWorkflowRuns(pipelines);

        expect(latest).toEqual([
          mockWorkflow('test.yml', 'success', 'Tests'),
          mockWorkflow('lint.yml', 'success', 'Lint'),
          mockWorkflow('pr.yml', 'running', 'PR Check'),
        ]);
      });

      it('falls back to pipeline id ordering when createdAt is equal, missing, or invalid', () => {
        const pipelines = [
          mockPipeline(
            '3n4c000000003',
            [mockWorkflow('a.yml', 'success')],
            'not-a-date',
          ),
          mockPipeline(
            '3n4c000000001',
            [mockWorkflow('a.yml', 'failed')],
            '2026-12-10T10:00:00Z',
          ),
          mockPipeline('3n4c000000002', [mockWorkflow('a.yml', 'running')]),
        ];

        const latest = getLatestWorkflowRuns(pipelines);

        expect(latest).toEqual([mockWorkflow('a.yml', 'success')]);
      });

      it('uses pipeline id as tie-breaker when createdAt timestamps are equal', () => {
        const pipelines = [
          mockPipeline(
            '3n4c000000002',
            [mockWorkflow('a.yml', 'success')],
            '2026-12-10T10:00:00Z',
          ),
          mockPipeline(
            '3n4c000000001',
            [mockWorkflow('a.yml', 'failed')],
            '2026-12-10T10:00:00Z',
          ),
        ];

        const latest = getLatestWorkflowRuns(pipelines);

        expect(latest).toEqual([mockWorkflow('a.yml', 'success')]);
      });
    });

    describe('computeBranchStatus', () => {
      it('returns yellow when there are no pipelines or workflows', () => {
        expect(computeBranchStatus([])).toBe('yellow');
        expect(computeBranchStatus([mockPipeline('p1', [])])).toBe('yellow');
      });

      it('returns green when all latest workflows succeeded', () => {
        const pipelines = [
          mockPipeline(
            'p1',
            [
              mockWorkflow('lint.yml', 'success'),
              mockWorkflow('test.yml', 'failed'),
            ],
            '2026-12-10T10:00:00Z',
          ),
          mockPipeline(
            'p2',
            [mockWorkflow('test.yml', 'success')],
            '2026-12-10T10:05:00Z',
          ),
        ];

        expect(computeBranchStatus(pipelines)).toBe('green');
      });

      it('returns yellow when some workflows are pending/running/blocked and none failed', () => {
        const pipelines = [
          mockPipeline('p1', [
            mockWorkflow('lint.yml', 'success'),
            mockWorkflow('test.yml', 'running'),
          ]),
        ];

        expect(computeBranchStatus(pipelines)).toBe('yellow');
      });

      it.each`
        status
        ${'failed'}
        ${'timeout'}
        ${'cancelled'}
      `(
        'returns red when any latest workflow is $status',
        ({ status }: { status: TangledWorkflowRun['status'] }) => {
          const pipelines = [
            mockPipeline('p1', [
              mockWorkflow('lint.yml', 'running'),
              mockWorkflow('test.yml', status),
              mockWorkflow('fmt.yml', 'success'),
            ]),
          ];

          expect(computeBranchStatus(pipelines)).toBe('red');
        },
      );
    });

    describe('findWorkflowStatus', () => {
      it('matches by workflow name or id and returns the latest status', () => {
        const pipelines = [
          mockPipeline(
            'p1',
            [mockWorkflow('test.yml', 'failed', 'Run Tests')],
            '2026-12-10T10:00:00Z',
          ),
          mockPipeline(
            'p2',
            [
              mockWorkflow('test.yml', 'success', 'Run Tests'),
              mockWorkflow('lint.yml', 'cancelled'),
            ],
            '2026-12-10T10:05:00Z',
          ),
        ];

        expect(findWorkflowStatus(pipelines, 'Run Tests')).toBe('green');
        expect(findWorkflowStatus(pipelines, 'test.yml')).toBe('green');
        expect(findWorkflowStatus(pipelines, 'lint.yml')).toBe('red');
        expect(findWorkflowStatus(pipelines, 'missing')).toBeNull();
      });
    });
  });
});
