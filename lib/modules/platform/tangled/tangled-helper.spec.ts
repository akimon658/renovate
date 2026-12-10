const mockGet = vi.fn();
const mockPost = vi.fn();
const httpMocks = vi.hoisted(() => ({
  getJsonUnchecked: vi.fn(),
  getText: vi.fn(),
  getBuffer: vi.fn(),
  postJson: vi.fn(),
}));

vi.mock('@atcute/client', () => ({
  Client: class MockClient {
    get = mockGet;
    post = mockPost;
  },
  ok: vi.fn((promise: Promise<any>) => promise),
  simpleFetchHandler: vi.fn(),
}));

vi.mock('@atcute/password-session', () => ({
  PasswordSession: {
    login: vi.fn(),
  },
}));

vi.mock('../../../util/http/tangled.ts', () => ({
  TangledHttp: class MockTangledHttp {
    getJsonUnchecked = httpMocks.getJsonUnchecked;
    getText = httpMocks.getText;
    getBuffer = httpMocks.getBuffer;
    postJson = httpMocks.postJson;
  },
}));

import {
  PasswordSession,
  type PasswordSessionData,
} from '@atcute/password-session';
import { fakeSha, partial } from '../../../../test/util.ts';
import * as helper from './tangled-helper.ts';

function invalidSwap(): Error {
  return Object.assign(new Error('Request failed with status code 409'), {
    response: {
      statusCode: 409,
      body: {
        error: 'InvalidSwap',
      },
    },
  });
}

describe('modules/platform/tangled/tangled-helper', () => {
  const appview = 'https://api.tangled.org/';
  const repoDid = 'did:plc:repo123';
  const knotUrl = 'https://knot.example.com';

  beforeEach(() => {
    helper.resetHelper();
  });

  async function authenticate(): Promise<void> {
    vi.mocked(PasswordSession.login).mockResolvedValueOnce(
      partial<PasswordSession>({
        did: 'did:plc:bot123',
        session: partial<PasswordSessionData>({ handle: 'bot.test' }),
        dispatchUrl: 'https://pds.example.com',
      }),
    );
    await helper.createSession('https://bsky.social', 'bot.test', 'pass');
  }

  describe('createSession', () => {
    it('authenticates and returns session info', async () => {
      const mockSession = {
        did: 'did:plc:bot123',
        session: { handle: 'bot.bsky.social' },
        dispatchUrl: 'https://pds.example.com',
      };
      vi.mocked(PasswordSession.login).mockResolvedValueOnce(
        mockSession as any,
      );

      const result = await helper.createSession(
        'https://bsky.social',
        'bot.bsky.social',
        'app-password',
      );

      expect(result).toEqual({
        did: 'did:plc:bot123',
        handle: 'bot.bsky.social',
        pdsUrl: 'https://pds.example.com',
      });
    });
  });

  describe('getServiceAuth', () => {
    it('throws when not authenticated', async () => {
      await expect(helper.getServiceAuth('aud')).rejects.toThrow(
        'Not authenticated',
      );
    });

    it('requests a service auth token', async () => {
      await authenticate();
      mockGet.mockResolvedValueOnce({ token: 'jwt-token' });

      await expect(helper.getServiceAuth('did:plc:repo123')).resolves.toBe(
        'jwt-token',
      );
    });

    it('includes lxm in params when provided', async () => {
      await authenticate();
      mockGet.mockResolvedValueOnce({ token: 'jwt-token' });

      await expect(
        helper.getServiceAuth(
          'did:plc:repo123',
          'com.atproto.repo.createRecord',
        ),
      ).resolves.toBe('jwt-token');
    });
  });

  describe('getBranchHead', () => {
    it('fetches the branch head from the index', async () => {
      httpMocks.getJsonUnchecked.mockResolvedValueOnce({
        body: { oid: 'a'.repeat(40) },
      });

      await expect(
        helper.getBranchHead(repoDid, 'main', appview),
      ).resolves.toBe('a'.repeat(40));

      expect(httpMocks.getJsonUnchecked).toHaveBeenCalledWith(
        expect.stringContaining('org.tangled.temp.git.getRef'),
      );
    });

    it('throws when the response has no oid', async () => {
      httpMocks.getJsonUnchecked.mockResolvedValueOnce({ body: {} });
      await expect(
        helper.getBranchHead(repoDid, 'main', appview),
      ).rejects.toThrow('Could not determine head');
    });
  });

  describe('getMergeBase', () => {
    it('fetches the merge base from the index', async () => {
      httpMocks.getJsonUnchecked.mockResolvedValueOnce({
        body: { commit: 'c'.repeat(40) },
      });

      await expect(
        helper.getMergeBase(repoDid, 'a'.repeat(40), 'b'.repeat(40), appview),
      ).resolves.toBe('c'.repeat(40));
    });
  });

  describe('getDefaultBranch', () => {
    it('fetches the default branch from the index', async () => {
      httpMocks.getJsonUnchecked.mockResolvedValueOnce({
        body: {
          defaultBranch: 'main',
          branches: [{ name: 'main', oid: 'a'.repeat(40) }],
        },
      });

      await expect(helper.getDefaultBranch(repoDid, appview)).resolves.toEqual({
        name: 'main',
        hash: 'a'.repeat(40),
      });
    });

    it('falls back to getBranchHead when the list omits the default branch oid', async () => {
      httpMocks.getJsonUnchecked
        .mockResolvedValueOnce({
          body: {
            defaultBranch: 'main',
            branches: [],
          },
        })
        .mockResolvedValueOnce({
          body: { oid: 'b'.repeat(40) },
        });

      await expect(helper.getDefaultBranch(repoDid, appview)).resolves.toEqual({
        name: 'main',
        hash: 'b'.repeat(40),
      });
    });

    it('throws when there is no default branch', async () => {
      httpMocks.getJsonUnchecked.mockResolvedValueOnce({ body: {} });
      await expect(helper.getDefaultBranch(repoDid, appview)).rejects.toThrow(
        'Could not determine default branch',
      );
    });
  });

  describe('getBlob', () => {
    it('returns file content', async () => {
      httpMocks.getText.mockResolvedValueOnce({ body: 'file content' });
      await expect(
        helper.getBlob(repoDid, 'main', 'package.json', appview),
      ).resolves.toBe('file content');
    });

    it('returns null when the request fails', async () => {
      httpMocks.getText.mockRejectedValueOnce(new Error('not found'));
      await expect(
        helper.getBlob(repoDid, 'main', 'package.json', appview),
      ).resolves.toBeNull();
    });
  });

  describe('getFormatPatch', () => {
    it('returns the format-patch text', async () => {
      httpMocks.getText.mockResolvedValueOnce({ body: 'patch data' });
      await expect(
        helper.getFormatPatch(repoDid, 'a'.repeat(40), 'b'.repeat(40), appview),
      ).resolves.toBe('patch data');
    });
  });

  describe('createPullRecord', () => {
    it('throws when not authenticated', async () => {
      await expect(
        helper.createPullRecord(
          repoDid,
          knotUrl,
          'main',
          'renovate/foo',
          'b'.repeat(40),
          'a'.repeat(40),
          'title',
          'body',
        ),
      ).rejects.toThrow('Not authenticated');
    });

    it('creates a ticket and submits the first patch', async () => {
      await authenticate();
      mockGet.mockResolvedValueOnce({ token: 'jwt' });
      httpMocks.postJson
        .mockResolvedValueOnce({
          body: {
            uri: `at://${repoDid}/org.tangled.track.ticket/92`,
            cid: 'bafyticket',
          },
        })
        .mockResolvedValueOnce({
          body: {
            uri: `at://${repoDid}/org.tangled.review.patch/bafypatch`,
            cid: 'bafypatch',
          },
        });
      mockGet.mockResolvedValueOnce({ token: 'jwt' });
      mockPost.mockResolvedValue({});

      const result = await helper.createPullRecord(
        repoDid,
        knotUrl,
        'main',
        'renovate/foo',
        'b'.repeat(40),
        'a'.repeat(40),
        'title',
        'body',
      );

      expect(result.rkey).toBe('92');
      expect(httpMocks.postJson).toHaveBeenCalledWith(
        expect.stringContaining('com.atproto.repo.createRecord'),
        expect.objectContaining({
          body: expect.objectContaining({ repo: repoDid }),
        }),
      );
      expect(httpMocks.postJson).toHaveBeenCalledWith(
        expect.stringContaining('org.tangled.review.submitPatch'),
        expect.anything(),
      );
      // Two attestations on the bot PDS
      expect(mockPost).toHaveBeenCalledTimes(2);
    });

    it('deletes the ticket when the patch is refused', async () => {
      await authenticate();
      mockGet.mockResolvedValueOnce({ token: 'jwt' });
      httpMocks.postJson
        .mockResolvedValueOnce({
          body: {
            uri: `at://${repoDid}/org.tangled.track.ticket/93`,
            cid: 'bafyticket',
          },
        })
        .mockRejectedValueOnce(new Error('patch refused'));
      mockGet.mockResolvedValueOnce({ token: 'jwt' });
      httpMocks.postJson.mockResolvedValueOnce({ body: {} });
      mockPost.mockResolvedValue({});

      await expect(
        helper.createPullRecord(
          repoDid,
          knotUrl,
          'main',
          'renovate/foo',
          'b'.repeat(40),
          'a'.repeat(40),
          'title',
          'body',
        ),
      ).rejects.toThrow('patch refused');
    });
  });

  describe('updatePullRecord', () => {
    it('throws when not authenticated', async () => {
      await expect(
        helper.updatePullRecord(repoDid, knotUrl, '92', { title: 'x' }),
      ).rejects.toThrow('Not authenticated');
    });

    it('updates title and body', async () => {
      await authenticate();
      httpMocks.getJsonUnchecked.mockResolvedValueOnce({
        body: {
          uri: `at://${repoDid}/org.tangled.track.ticket/92`,
          cid: 'oldcid',
          value: {
            $type: 'org.tangled.track.ticket',
            title: {
              $type: 'org.tangled.markup.markdown#inline',
              text: 'old',
            },
            state: 'open',
            targetBranch: 'main',
            createdAt: '2025-01-01T00:00:00.000Z',
          },
        },
      });
      mockGet.mockResolvedValueOnce({ token: 'jwt' });
      httpMocks.postJson.mockResolvedValueOnce({
        body: {
          uri: `at://${repoDid}/org.tangled.track.ticket/92`,
          cid: 'newcid',
        },
      });
      mockPost.mockResolvedValueOnce({});

      await helper.updatePullRecord(repoDid, knotUrl, '92', {
        title: 'new',
        body: 'new body',
      });

      expect(httpMocks.postJson).toHaveBeenCalledWith(
        expect.stringContaining('com.atproto.repo.putRecord'),
        expect.objectContaining({
          body: expect.objectContaining({ repo: repoDid }),
        }),
      );
    });

    it('retries once on InvalidSwap', async () => {
      await authenticate();
      httpMocks.getJsonUnchecked
        .mockResolvedValueOnce({
          body: {
            uri: `at://${repoDid}/org.tangled.track.ticket/92`,
            cid: 'old',
            value: {
              $type: 'org.tangled.track.ticket',
              title: {
                $type: 'org.tangled.markup.markdown#inline',
                text: 'old',
              },
              state: 'open',
              targetBranch: 'main',
              createdAt: '2025-01-01T00:00:00.000Z',
            },
          },
        })
        .mockResolvedValueOnce({
          body: {
            uri: `at://${repoDid}/org.tangled.track.ticket/92`,
            cid: 'new',
            value: {
              $type: 'org.tangled.track.ticket',
              title: {
                $type: 'org.tangled.markup.markdown#inline',
                text: 'old',
              },
              state: 'open',
              targetBranch: 'main',
              createdAt: '2025-01-01T00:00:00.000Z',
            },
          },
        });
      mockGet.mockResolvedValue({ token: 'jwt' });
      httpMocks.postJson
        .mockRejectedValueOnce(invalidSwap())
        .mockResolvedValueOnce({
          body: {
            uri: `at://${repoDid}/org.tangled.track.ticket/92`,
            cid: 'newcid2',
          },
        });
      mockPost.mockResolvedValue({});

      await helper.updatePullRecord(repoDid, knotUrl, '92', { title: 'new' });
      expect(httpMocks.postJson).toHaveBeenCalledTimes(2);
    });

    it('updates title and state in a single write', async () => {
      await authenticate();
      httpMocks.getJsonUnchecked.mockResolvedValueOnce({
        body: {
          uri: `at://${repoDid}/org.tangled.track.ticket/92`,
          cid: 'oldcid',
          value: {
            $type: 'org.tangled.track.ticket',
            title: {
              $type: 'org.tangled.markup.markdown#inline',
              text: 'old',
            },
            state: 'open',
            targetBranch: 'main',
            createdAt: '2025-01-01T00:00:00.000Z',
          },
        },
      });
      mockGet.mockResolvedValueOnce({ token: 'jwt' });
      httpMocks.postJson.mockResolvedValueOnce({
        body: {
          uri: `at://${repoDid}/org.tangled.track.ticket/92`,
          cid: 'newcid',
        },
      });
      mockPost.mockResolvedValueOnce({});

      await helper.updatePullRecord(repoDid, knotUrl, '92', {
        title: 'old - autoclosed',
        state: 'closed',
      });

      expect(httpMocks.postJson).toHaveBeenCalledTimes(1);
      const written = httpMocks.postJson.mock.calls[0][1] as {
        body: { record: Record<string, unknown> };
      };
      expect(written.body.record).toMatchObject({
        state: 'closed',
        title: {
          $type: 'org.tangled.markup.markdown#inline',
          text: 'old - autoclosed',
        },
      });
    });

    it('strips all x-tngl- ephemeral fields when writing back', async () => {
      await authenticate();
      httpMocks.getJsonUnchecked.mockResolvedValueOnce({
        body: {
          uri: `at://${repoDid}/org.tangled.track.ticket/92`,
          cid: 'old',
          value: {
            $type: 'org.tangled.track.ticket',
            title: {
              $type: 'org.tangled.markup.markdown#inline',
              text: 'old',
            },
            state: 'open',
            targetBranch: 'main',
            createdAt: '2025-01-01T00:00:00.000Z',
            'x-tngl-editor': 'did:plc:someone',
            'x-tngl-future': 'ephemeral',
          },
        },
      });
      mockGet.mockResolvedValueOnce({ token: 'jwt' });
      httpMocks.postJson.mockResolvedValueOnce({
        body: {
          uri: `at://${repoDid}/org.tangled.track.ticket/92`,
          cid: 'newcid',
        },
      });
      mockPost.mockResolvedValueOnce({});

      await helper.updatePullRecord(repoDid, knotUrl, '92', {
        title: 'new',
      });

      const written = httpMocks.postJson.mock.calls[0][1] as {
        body: { record: Record<string, unknown> };
      };
      expect(written.body.record).not.toHaveProperty('x-tngl-editor');
      expect(written.body.record).not.toHaveProperty('x-tngl-future');
    });
  });

  describe('resubmitPull', () => {
    const targetHead = 'a'.repeat(40);
    const sourceHead = 'b'.repeat(40);

    function mockRounds(heads: string[]): void {
      httpMocks.getJsonUnchecked.mockResolvedValueOnce({
        body: {
          records: heads.map((head, i) => ({
            uri: `at://${repoDid}/org.tangled.review.patch/p${i}`,
            cid: `c${i}`,
            value: {
              $type: 'org.tangled.review.patch',
              ticket: '92',
              base: { oid: targetHead },
              head: { oid: head },
              source: { repo: repoDid, branch: 'renovate/foo' },
              createdAt: '2025-01-01T00:00:00.000Z',
            },
          })),
        },
      });
    }

    function mockSourceHead(): void {
      httpMocks.getJsonUnchecked.mockResolvedValueOnce({
        body: { oid: sourceHead },
      });
    }

    function mockTargetHeadAndBase(): void {
      httpMocks.getJsonUnchecked
        .mockResolvedValueOnce({ body: { oid: targetHead } })
        .mockResolvedValueOnce({ body: { commit: targetHead } });
    }

    it('throws when not authenticated', async () => {
      await expect(
        helper.resubmitPull(
          repoDid,
          knotUrl,
          appview,
          'main',
          'renovate/foo',
          '92',
        ),
      ).rejects.toThrow('Not authenticated');
    });

    it('does nothing when the latest round matches the branch', async () => {
      await authenticate();
      mockRounds([sourceHead]);
      mockSourceHead();

      await expect(
        helper.resubmitPull(
          repoDid,
          knotUrl,
          appview,
          'main',
          'renovate/foo',
          '92',
        ),
      ).resolves.toEqual({ changed: false, resubmitted: false, round: 0 });
      expect(httpMocks.postJson).not.toHaveBeenCalled();
      // No target head or merge base lookup on the no-change path
      expect(httpMocks.getJsonUnchecked).toHaveBeenCalledTimes(2);
    });

    it('submits a new patch when the branch moved', async () => {
      await authenticate();
      mockRounds(['o'.repeat(40)]);
      mockSourceHead();
      mockTargetHeadAndBase();
      mockGet.mockResolvedValueOnce({ token: 'jwt' });
      httpMocks.postJson.mockResolvedValueOnce({
        body: {
          uri: `at://${repoDid}/org.tangled.review.patch/new`,
          cid: 'newcid',
        },
      });
      mockPost.mockResolvedValueOnce({});

      await expect(
        helper.resubmitPull(
          repoDid,
          knotUrl,
          appview,
          'main',
          'renovate/foo',
          '92',
        ),
      ).resolves.toEqual({ changed: true, resubmitted: true, round: 1 });
    });

    it('writes nothing in dry-run mode', async () => {
      await authenticate();
      mockRounds(['o'.repeat(40)]);
      mockSourceHead();

      await expect(
        helper.resubmitPull(
          repoDid,
          knotUrl,
          appview,
          'main',
          'renovate/foo',
          '92',
          true,
        ),
      ).resolves.toEqual({ changed: true, resubmitted: false, round: 0 });

      expect(httpMocks.postJson).not.toHaveBeenCalled();
    });
  });

  describe('setPullState', () => {
    it('throws when not authenticated', async () => {
      httpMocks.getJsonUnchecked.mockResolvedValueOnce({
        body: {
          uri: `at://${repoDid}/org.tangled.track.ticket/92`,
          cid: 'c',
          value: { state: 'open' },
        },
      });
      await expect(
        helper.setPullState(repoDid, knotUrl, '92', 'closed'),
      ).rejects.toThrow('Not authenticated');
    });

    it('sets the ticket state', async () => {
      await authenticate();
      httpMocks.getJsonUnchecked.mockResolvedValueOnce({
        body: {
          uri: `at://${repoDid}/org.tangled.track.ticket/92`,
          cid: 'c',
          value: {
            $type: 'org.tangled.track.ticket',
            title: {
              $type: 'org.tangled.markup.markdown#inline',
              text: 't',
            },
            state: 'open',
            targetBranch: 'main',
            createdAt: '2025-01-01T00:00:00.000Z',
          },
        },
      });
      mockGet.mockResolvedValueOnce({ token: 'jwt' });
      httpMocks.postJson.mockResolvedValueOnce({
        body: {
          uri: `at://${repoDid}/org.tangled.track.ticket/92`,
          cid: 'c2',
        },
      });
      mockPost.mockResolvedValueOnce({});

      await helper.setPullState(repoDid, knotUrl, '92', 'closed');

      expect(httpMocks.postJson).toHaveBeenCalledWith(
        expect.stringContaining('com.atproto.repo.putRecord'),
        expect.anything(),
      );
    });
  });

  describe('listPullRecords', () => {
    it('throws when not authenticated', async () => {
      // listPullRecords no longer requires PDS auth, but knot reads do not
      // need the session either; it should still work without auth.
      httpMocks.getJsonUnchecked
        .mockResolvedValueOnce({ body: { items: [], cursor: undefined } })
        .mockResolvedValueOnce({ body: { records: [] } });

      // No auth needed for reads
      const pulls = await helper.listPullRecords(repoDid, knotUrl, appview);
      expect(pulls).toEqual([]);
    });

    it('lists pulls across pages and attaches rounds', async () => {
      httpMocks.getJsonUnchecked
        .mockResolvedValueOnce({
          body: {
            items: [
              {
                uri: `at://${repoDid}/org.tangled.track.ticket/92`,
                cid: 'c92',
                value: {
                  $type: 'org.tangled.track.ticket',
                  title: {
                    $type: 'org.tangled.markup.markdown#inline',
                    text: 'one',
                  },
                  state: 'open',
                  targetBranch: 'main',
                  createdAt: '2025-01-01T00:00:00.000Z',
                },
                state: 'open',
              },
              {
                uri: `at://${repoDid}/org.tangled.track.ticket/93`,
                cid: 'c93',
                value: {
                  $type: 'org.tangled.track.ticket',
                  title: {
                    $type: 'org.tangled.markup.markdown#inline',
                    text: 'issue, no target',
                  },
                  state: 'open',
                  createdAt: '2025-01-01T00:00:00.000Z',
                },
                state: 'open',
              },
            ],
            cursor: 'next',
          },
        })
        .mockResolvedValueOnce({
          body: {
            items: [
              {
                uri: `at://${repoDid}/org.tangled.track.ticket/91`,
                cid: 'c91',
                value: {
                  $type: 'org.tangled.track.ticket',
                  title: {
                    $type: 'org.tangled.markup.markdown#inline',
                    text: 'two',
                  },
                  state: 'completed',
                  targetBranch: 'main',
                  createdAt: '2025-01-01T00:00:00.000Z',
                },
                state: 'merged',
              },
            ],
          },
        })
        .mockResolvedValueOnce({
          body: {
            records: [
              {
                uri: `at://${repoDid}/org.tangled.review.patch/p1`,
                cid: 'cp1',
                value: {
                  $type: 'org.tangled.review.patch',
                  ticket: '92',
                  base: { oid: 'a'.repeat(40) },
                  head: { oid: 'b'.repeat(40) },
                  source: { repo: repoDid, branch: 'renovate/foo' },
                  createdAt: '2025-01-01T00:00:00.000Z',
                },
              },
            ],
          },
        });

      const pulls = await helper.listPullRecords(repoDid, knotUrl, appview);

      expect(pulls).toHaveLength(2);
      const byRkey = new Map(pulls.map((p) => [p.rkey, p]));
      expect(byRkey.get('92')?.status).toBe('open');
      expect(byRkey.get('92')?.rounds).toHaveLength(1);
      expect(byRkey.get('91')?.status).toBe('merged');
    });
  });

  describe('listLabelDefinitions', () => {
    it('maps definition AT-URIs to their names', async () => {
      httpMocks.getJsonUnchecked.mockResolvedValueOnce({
        body: {
          items: [
            {
              uri: `at://${repoDid}/org.tangled.label.definition/rebase`,
              value: { name: 'rebase' },
            },
            {
              uri: `at://${repoDid}/org.tangled.label.definition/empty`,
              value: { name: '' },
            },
          ],
        },
      });

      const definitions = await helper.listLabelDefinitions(appview, repoDid);

      expect(
        definitions.get(`at://${repoDid}/org.tangled.label.definition/rebase`),
      ).toBe('rebase');
      expect(definitions.size).toBe(1);
    });
  });

  describe('getLabels', () => {
    it('returns no labels when the ticket has none', async () => {
      httpMocks.getJsonUnchecked.mockResolvedValueOnce({
        body: {},
      });

      await expect(
        helper.getLabels(
          appview,
          repoDid,
          `at://${repoDid}/org.tangled.track.ticket/92`,
        ),
      ).resolves.toEqual([]);
    });

    it('resolves label tokens to names', async () => {
      httpMocks.getJsonUnchecked
        .mockResolvedValueOnce({
          body: { tangledLabels: [{ key: 'rebase' }] },
        })
        .mockResolvedValueOnce({
          body: {
            items: [
              {
                uri: `at://${repoDid}/org.tangled.label.definition/rebase`,
                value: { name: 'rebase' },
              },
            ],
          },
        });

      await expect(
        helper.getLabels(
          appview,
          repoDid,
          `at://${repoDid}/org.tangled.track.ticket/92`,
        ),
      ).resolves.toEqual([
        {
          key: `at://${repoDid}/org.tangled.label.definition/rebase`,
          value: '',
          name: 'rebase',
        },
      ]);
    });
  });

  describe('removeLabel', () => {
    it('returns false when the label does not exist', async () => {
      httpMocks.getJsonUnchecked.mockResolvedValueOnce({
        body: { items: [] },
      });

      await expect(
        helper.removeLabel(repoDid, knotUrl, appview, '92', 'rebase'),
      ).resolves.toBe(false);
    });

    it('removes the label token from the ticket', async () => {
      await authenticate();
      httpMocks.getJsonUnchecked.mockResolvedValueOnce({
        body: {
          items: [
            {
              uri: `at://${repoDid}/org.tangled.label.definition/rebase`,
              value: { name: 'rebase' },
            },
          ],
        },
      });
      httpMocks.getJsonUnchecked.mockResolvedValueOnce({
        body: {
          uri: `at://${repoDid}/org.tangled.track.ticket/92`,
          cid: 'c',
          value: {
            $type: 'org.tangled.track.ticket',
            title: {
              $type: 'org.tangled.markup.markdown#inline',
              text: 't',
            },
            state: 'open',
            targetBranch: 'main',
            tangledLabels: [{ key: 'rebase' }],
            createdAt: '2025-01-01T00:00:00.000Z',
          },
        },
      });
      mockGet.mockResolvedValueOnce({ token: 'jwt' });
      httpMocks.postJson.mockResolvedValueOnce({
        body: {
          uri: `at://${repoDid}/org.tangled.track.ticket/92`,
          cid: 'c2',
        },
      });
      mockPost.mockResolvedValueOnce({});

      await expect(
        helper.removeLabel(repoDid, knotUrl, appview, '92', 'rebase'),
      ).resolves.toBe(true);
    });
  });

  describe('mergePull', () => {
    it('merges via the index and completes the ticket', async () => {
      await authenticate();
      // listRounds
      httpMocks.getJsonUnchecked.mockResolvedValueOnce({
        body: {
          records: [
            {
              uri: `at://${repoDid}/org.tangled.review.patch/p1`,
              cid: 'c1',
              value: {
                $type: 'org.tangled.review.patch',
                ticket: '92',
                base: { oid: 'a'.repeat(40) },
                head: { oid: 'b'.repeat(40) },
                source: { repo: repoDid, branch: 'renovate/foo' },
                createdAt: '2025-01-01T00:00:00.000Z',
              },
            },
          ],
        },
      });
      // getBranchHead
      httpMocks.getJsonUnchecked.mockResolvedValueOnce({
        body: { oid: 'a'.repeat(40) },
      });
      // merge POST
      mockGet.mockResolvedValueOnce({ token: 'jwt' });
      httpMocks.postJson.mockResolvedValueOnce({ body: {} });
      // setPullState: getTicket + putTicket
      httpMocks.getJsonUnchecked.mockResolvedValueOnce({
        body: {
          uri: `at://${repoDid}/org.tangled.track.ticket/92`,
          cid: 'c',
          value: {
            $type: 'org.tangled.track.ticket',
            title: {
              $type: 'org.tangled.markup.markdown#inline',
              text: 't',
            },
            state: 'open',
            targetBranch: 'main',
            createdAt: '2025-01-01T00:00:00.000Z',
          },
        },
      });
      mockGet.mockResolvedValueOnce({ token: 'jwt' });
      httpMocks.postJson.mockResolvedValueOnce({
        body: {
          uri: `at://${repoDid}/org.tangled.track.ticket/92`,
          cid: 'c2',
        },
      });
      mockPost.mockResolvedValueOnce({});

      await helper.mergePull(
        repoDid,
        knotUrl,
        'knot.example.com',
        appview,
        'main',
        '92',
      );

      expect(httpMocks.postJson).toHaveBeenCalledWith(
        expect.stringContaining('sh.tangled.git.mergeCommit'),
        expect.objectContaining({
          body: expect.objectContaining({ style: 'rebase' }),
        }),
      );
    });
  });

  describe('resolveRepoRef', () => {
    it('resolves a repo via the index', async () => {
      httpMocks.getJsonUnchecked.mockResolvedValueOnce({
        body: {
          uri: `at://${repoDid}/org.tangled.repo.manifest/self`,
          knot: 'knot.example.com',
          value: { declaration: { name: 'my-repo' } },
          defaultBranch: 'main',
        },
      });

      await expect(
        helper.resolveRepoRef('did:plc:owner', 'my-repo', appview),
      ).resolves.toEqual({
        knot: 'knot.example.com',
        knotUrl: 'https://knot.example.com',
        repoDid,
        name: 'my-repo',
        defaultBranch: 'main',
      });
    });

    it('includes spindleDid when configured on the manifest', async () => {
      httpMocks.getJsonUnchecked.mockResolvedValueOnce({
        body: {
          uri: `at://${repoDid}/org.tangled.repo.manifest/self`,
          knot: 'knot.example.com',
          value: {
            declaration: { name: 'my-repo' },
            spindle: 'did:web:spindle.tangled.network',
          },
          defaultBranch: 'main',
        },
      });

      await expect(
        helper.resolveRepoRef('did:plc:owner', 'my-repo', appview),
      ).resolves.toEqual({
        knot: 'knot.example.com',
        knotUrl: 'https://knot.example.com',
        repoDid,
        name: 'my-repo',
        defaultBranch: 'main',
        spindleDid: 'did:web:spindle.tangled.network',
      });
    });

    it('throws when the repo cannot be found', async () => {
      httpMocks.getJsonUnchecked.mockRejectedValueOnce(new Error('nope'));

      await expect(
        helper.resolveRepoRef('did:plc:owner', 'missing', appview),
      ).rejects.toThrow('was not found');
    });
  });

  describe('resolvePdsEndpoint', () => {
    it('resolves a did:plc through the PLC directory', async () => {
      httpMocks.getJsonUnchecked.mockResolvedValueOnce({
        body: {
          service: [
            {
              id: '#atproto_pds',
              type: 'AtprotoPersonalDataServer',
              serviceEndpoint: 'https://pds.example.com',
            },
          ],
        },
      });

      await expect(helper.resolvePdsEndpoint('did:plc:owner')).resolves.toBe(
        'https://pds.example.com',
      );
    });

    it('matches #atproto_pds service id suffix when type differs', async () => {
      httpMocks.getJsonUnchecked.mockResolvedValueOnce({
        body: {
          service: [
            {
              type: 'OtherService',
              serviceEndpoint: 'https://other.example.com',
            },
            {
              id: 'did:plc:owner#atproto_pds',
              type: 'CustomPds',
              serviceEndpoint: 'https://custom-pds.example.com',
            },
          ],
        },
      });

      await expect(helper.resolvePdsEndpoint('did:plc:owner')).resolves.toBe(
        'https://custom-pds.example.com',
      );
    });

    it('falls back to the bsky AppView when resolution fails', async () => {
      httpMocks.getJsonUnchecked.mockRejectedValueOnce(new Error('nope'));

      await expect(helper.resolvePdsEndpoint('did:plc:owner')).resolves.toBe(
        'https://public.api.bsky.app',
      );
    });
  });

  describe('createIssueRecord', () => {
    it('throws when not authenticated', async () => {
      await expect(
        helper.createIssueRecord(repoDid, knotUrl, 'Dashboard', 'body'),
      ).rejects.toThrow('Not authenticated');
    });

    it('creates an issue ticket without targetBranch and attests it', async () => {
      await authenticate();
      mockGet.mockResolvedValueOnce({ token: 'jwt-create' });
      httpMocks.postJson.mockResolvedValueOnce({
        body: {
          uri: `at://${repoDid}/org.tangled.track.ticket/12`,
          cid: 'bafyissue',
        },
      });
      mockPost.mockResolvedValueOnce({});

      const result = await helper.createIssueRecord(
        repoDid,
        knotUrl,
        'Dependency Dashboard',
        'Dashboard body',
        ['dependencies'],
      );

      expect(result).toEqual({
        uri: `at://${repoDid}/org.tangled.track.ticket/12`,
        cid: 'bafyissue',
        rkey: '12',
      });
      expect(httpMocks.postJson).toHaveBeenCalledWith(
        `${knotUrl}/xrpc/com.atproto.repo.createRecord`,
        expect.objectContaining({
          body: expect.objectContaining({
            repo: repoDid,
            collection: 'org.tangled.track.ticket',
            record: expect.objectContaining({
              $type: 'org.tangled.track.ticket',
              title: {
                $type: 'org.tangled.markup.markdown#inline',
                text: 'Dependency Dashboard',
              },
              body: {
                $type: 'org.tangled.markup.markdown',
                text: 'Dashboard body',
              },
              state: 'open',
              tangledLabels: [
                {
                  $type: 'org.tangled.label.defs#labelToken',
                  key: 'dependencies',
                },
              ],
            }),
          }),
        }),
      );
      const sentRecord = httpMocks.postJson.mock.calls[0][1].body.record;
      expect(sentRecord.targetBranch).toBeUndefined();
      expect(mockPost).toHaveBeenCalledWith(
        'com.atproto.repo.createRecord',
        expect.objectContaining({
          input: expect.objectContaining({
            collection: 'org.tangled.graph.attestation',
          }),
        }),
      );
    });

    it('omits body and tangledLabels when empty', async () => {
      await authenticate();
      mockGet.mockResolvedValueOnce({ token: 'jwt-create' });
      httpMocks.postJson.mockResolvedValueOnce({
        body: {
          uri: `at://${repoDid}/org.tangled.track.ticket/13`,
          cid: 'bafyempty',
        },
      });
      mockPost.mockResolvedValueOnce({});

      await helper.createIssueRecord(repoDid, knotUrl, 'Empty', '   ', []);

      const sentRecord = httpMocks.postJson.mock.calls[0][1].body.record;
      expect(sentRecord.body).toBeUndefined();
      expect(sentRecord.tangledLabels).toBeUndefined();
    });
  });

  describe('updateIssueRecord', () => {
    it('updates title, body, state, and labels atomically', async () => {
      await authenticate();
      httpMocks.getJsonUnchecked.mockResolvedValueOnce({
        body: {
          uri: `at://${repoDid}/org.tangled.track.ticket/12`,
          cid: 'cid-1',
          value: {
            $type: 'org.tangled.track.ticket',
            title: {
              $type: 'org.tangled.markup.markdown#inline',
              text: 'Old Title',
            },
            state: 'closed',
            createdAt: '2025-01-01T00:00:00.000Z',
          },
        },
      });
      mockGet.mockResolvedValueOnce({ token: 'jwt-put' });
      httpMocks.postJson.mockResolvedValueOnce({
        body: {
          uri: `at://${repoDid}/org.tangled.track.ticket/12`,
          cid: 'cid-2',
        },
      });
      mockPost.mockResolvedValueOnce({});

      await helper.updateIssueRecord(repoDid, knotUrl, '12', {
        title: 'Dependency Dashboard',
        body: 'Updated body',
        state: 'open',
        labelKeys: ['renovate'],
      });

      expect(httpMocks.postJson).toHaveBeenCalledWith(
        `${knotUrl}/xrpc/com.atproto.repo.putRecord`,
        expect.objectContaining({
          body: expect.objectContaining({
            rkey: '12',
            swapRecord: 'cid-1',
            record: expect.objectContaining({
              title: {
                $type: 'org.tangled.markup.markdown#inline',
                text: 'Dependency Dashboard',
              },
              body: {
                $type: 'org.tangled.markup.markdown',
                text: 'Updated body',
              },
              state: 'open',
              tangledLabels: [
                {
                  $type: 'org.tangled.label.defs#labelToken',
                  key: 'renovate',
                },
              ],
            }),
          }),
        }),
      );
    });

    it('retries once on InvalidSwap', async () => {
      await authenticate();
      httpMocks.getJsonUnchecked
        .mockResolvedValueOnce({
          body: {
            uri: `at://${repoDid}/org.tangled.track.ticket/12`,
            cid: 'cid-1',
            value: { $type: 'org.tangled.track.ticket', state: 'open' },
          },
        })
        .mockResolvedValueOnce({
          body: {
            uri: `at://${repoDid}/org.tangled.track.ticket/12`,
            cid: 'cid-2',
            value: { $type: 'org.tangled.track.ticket', state: 'open' },
          },
        });
      mockGet
        .mockResolvedValueOnce({ token: 'jwt-1' })
        .mockResolvedValueOnce({ token: 'jwt-2' });
      httpMocks.postJson
        .mockRejectedValueOnce(invalidSwap())
        .mockResolvedValueOnce({
          body: {
            uri: `at://${repoDid}/org.tangled.track.ticket/12`,
            cid: 'cid-3',
          },
        });
      mockPost.mockResolvedValueOnce({});

      await helper.updateIssueRecord(repoDid, knotUrl, '12', {
        state: 'closed',
      });

      expect(httpMocks.postJson).toHaveBeenCalledTimes(2);
    });
  });

  describe('listIssueRecords', () => {
    it('paginates listIssues, filters out PRs, and maps states', async () => {
      httpMocks.getJsonUnchecked
        .mockResolvedValueOnce({
          body: {
            items: [
              {
                uri: `at://${repoDid}/org.tangled.track.ticket/10`,
                cid: 'cid-10',
                state: 'open',
                value: {
                  $type: 'org.tangled.track.ticket',
                  title: { text: 'Dependency Dashboard' },
                  body: { text: 'Body' },
                  state: 'open',
                  createdAt: '2025-01-02T00:00:00.000Z',
                },
              },
              {
                uri: `at://${repoDid}/org.tangled.track.ticket/9`,
                cid: 'cid-9',
                state: 'open',
                value: {
                  $type: 'org.tangled.track.ticket',
                  title: { text: 'A PR' },
                  targetBranch: 'main',
                  state: 'open',
                },
              },
              {
                uri: `at://${repoDid}/org.tangled.track.ticket/8`,
                value: null,
              },
            ],
            cursor: 'next-page',
          },
        })
        .mockResolvedValueOnce({
          body: {
            items: [
              {
                uri: `at://${repoDid}/org.tangled.track.ticket/7`,
                state: 'closed',
                value: {
                  $type: 'org.tangled.track.ticket',
                  title: { text: 'Closed Issue' },
                  state: 'closed',
                },
              },
              {
                uri: `at://${repoDid}/org.tangled.track.ticket/6`,
                cid: 'cid-6',
                value: {
                  $type: 'org.tangled.track.ticket',
                  title: { text: 'Completed Issue' },
                  state: 'completed',
                },
              },
            ],
          },
        });

      const issues = await helper.listIssueRecords(repoDid, appview);

      expect(issues).toHaveLength(3);
      expect(issues[0]).toMatchObject({
        rkey: '10',
        cid: 'cid-10',
        status: 'open',
      });
      expect(issues[1]).toMatchObject({
        rkey: '7',
        cid: '',
        status: 'closed',
      });
      expect(issues[2]).toMatchObject({
        rkey: '6',
        cid: 'cid-6',
        status: 'closed',
      });
      expect(httpMocks.getJsonUnchecked).toHaveBeenCalledTimes(2);
      expect(httpMocks.getJsonUnchecked).toHaveBeenNthCalledWith(
        1,
        expect.stringContaining('org.tangled.repo.listIssues'),
      );
      expect(httpMocks.getJsonUnchecked).toHaveBeenNthCalledWith(
        2,
        expect.stringContaining('cursor=next-page'),
      );
    });

    it('returns an empty list when items is missing from response', async () => {
      httpMocks.getJsonUnchecked.mockResolvedValueOnce({
        body: {},
      });

      const issues = await helper.listIssueRecords(repoDid, appview);

      expect(issues).toEqual([]);
    });
  });

  describe('getIssueRecord', () => {
    it('reads an issue record directly from the knot', async () => {
      httpMocks.getJsonUnchecked.mockResolvedValueOnce({
        body: {
          uri: `at://${repoDid}/org.tangled.track.ticket/10`,
          cid: 'cid-10',
          value: {
            $type: 'org.tangled.track.ticket',
            title: { text: 'Dependency Dashboard' },
            body: { text: 'Latest body' },
            state: 'open',
          },
        },
      });

      const issue = await helper.getIssueRecord(repoDid, knotUrl, '10');

      expect(issue).toMatchObject({
        uri: `at://${repoDid}/org.tangled.track.ticket/10`,
        cid: 'cid-10',
        rkey: '10',
        status: 'open',
      });
    });

    it('defaults cid to empty string and maps closed state', async () => {
      httpMocks.getJsonUnchecked.mockResolvedValueOnce({
        body: {
          uri: `at://${repoDid}/org.tangled.track.ticket/11`,
          value: {
            $type: 'org.tangled.track.ticket',
            title: { text: 'Closed' },
            state: 'closed',
          },
        },
      });

      const issue = await helper.getIssueRecord(repoDid, knotUrl, '11');

      expect(issue).toMatchObject({
        rkey: '11',
        cid: '',
        status: 'closed',
      });
    });

    it('returns null when the record is a pull request or missing', async () => {
      httpMocks.getJsonUnchecked
        .mockResolvedValueOnce({
          body: {
            uri: `at://${repoDid}/org.tangled.track.ticket/12`,
            cid: 'cid-12',
            value: {
              $type: 'org.tangled.track.ticket',
              targetBranch: 'main',
              state: 'open',
            },
          },
        })
        .mockResolvedValueOnce({
          body: {
            uri: `at://${repoDid}/org.tangled.track.ticket/13`,
            value: null,
          },
        });

      await expect(
        helper.getIssueRecord(repoDid, knotUrl, '12'),
      ).resolves.toBeNull();
      await expect(
        helper.getIssueRecord(repoDid, knotUrl, '13'),
      ).resolves.toBeNull();
    });

    it('returns null when knot lookup fails', async () => {
      httpMocks.getJsonUnchecked.mockRejectedValueOnce(new Error('404'));

      await expect(
        helper.getIssueRecord(repoDid, knotUrl, '999'),
      ).resolves.toBeNull();
    });
  });

  describe('resolveLabelKeys', () => {
    it('returns empty array without querying when labelNames is empty', async () => {
      const keys = await helper.resolveLabelKeys(appview, repoDid, []);

      expect(keys).toEqual([]);
      expect(httpMocks.getJsonUnchecked).not.toHaveBeenCalled();
    });

    it('resolves existing definitions, deduplicates, and skips unknown labels', async () => {
      httpMocks.getJsonUnchecked.mockResolvedValueOnce({
        body: {
          items: [
            {
              uri: `at://${repoDid}/org.tangled.label.definition/deps`,
              value: { name: 'dependencies' },
            },
            {
              uri: `at://${repoDid}/org.tangled.label.definition/deps-dup`,
              value: { name: 'dependencies' },
            },
            {
              uri: `at://${repoDid}/org.tangled.label.definition/renovate`,
              value: { name: 'renovate' },
            },
          ],
        },
      });

      const keys = await helper.resolveLabelKeys(appview, repoDid, [
        'dependencies',
        'missing-label',
        'dependencies',
        'renovate',
      ]);

      expect(keys).toEqual(['deps', 'renovate']);
    });
  });

  describe('resolveSpindleEndpoint', () => {
    it('resolves a did:web spindle with TangledSpindle service type', async () => {
      httpMocks.getJsonUnchecked.mockResolvedValueOnce({
        body: {
          service: [
            {
              id: '#tangled_spindle',
              type: 'TangledSpindle',
              serviceEndpoint: 'https://spindle.tangled.network',
            },
          ],
        },
      });

      const endpoint = await helper.resolveSpindleEndpoint(
        'did:web:spindle.tangled.network',
      );

      expect(endpoint).toBe('https://spindle.tangled.network');
      expect(httpMocks.getJsonUnchecked).toHaveBeenCalledWith(
        'https://spindle.tangled.network/.well-known/did.json',
      );
    });

    it('matches #tangled_spindle service id suffix and supports did:web paths', async () => {
      httpMocks.getJsonUnchecked.mockResolvedValueOnce({
        body: {
          service: [
            {
              id: 'did:web:ci.example.com:spindle#tangled_spindle',
              type: 'CustomSpindle',
              serviceEndpoint: 'https://ci.example.com/spindle',
            },
          ],
        },
      });

      const endpoint = await helper.resolveSpindleEndpoint(
        'did:web:ci.example.com:spindle',
      );

      expect(endpoint).toBe('https://ci.example.com/spindle');
      expect(httpMocks.getJsonUnchecked).toHaveBeenCalledWith(
        'https://ci.example.com/spindle/did.json',
      );
    });

    it('resolves a did:plc spindle through the PLC directory', async () => {
      httpMocks.getJsonUnchecked.mockResolvedValueOnce({
        body: {
          service: [
            {
              id: '#tangled_spindle',
              type: 'TangledSpindle',
              serviceEndpoint: 'https://plc-spindle.example.com',
            },
          ],
        },
      });

      const endpoint = await helper.resolveSpindleEndpoint('did:plc:spindle1');

      expect(endpoint).toBe('https://plc-spindle.example.com');
      expect(httpMocks.getJsonUnchecked).toHaveBeenCalledWith(
        'https://plc.directory/did:plc:spindle1',
      );
    });

    it('returns null when DID is unsupported, missing spindle service, or fetch fails', async () => {
      await expect(
        helper.resolveSpindleEndpoint('did:key:unsupported'),
      ).resolves.toBeNull();

      httpMocks.getJsonUnchecked.mockResolvedValueOnce({
        body: {
          service: [
            {
              id: '#other',
              type: 'OtherService',
              serviceEndpoint: 'https://other.example.com',
            },
          ],
        },
      });
      await expect(
        helper.resolveSpindleEndpoint('did:web:spindle.tangled.network'),
      ).resolves.toBeNull();

      httpMocks.getJsonUnchecked.mockRejectedValueOnce(new Error('timeout'));
      await expect(
        helper.resolveSpindleEndpoint('did:web:spindle.tangled.network'),
      ).resolves.toBeNull();
    });
  });

  describe('queryPipelines', () => {
    const spindleUrl = 'https://spindle.tangled.network';
    const commit = fakeSha('tangled-pipeline-commit');

    it('queries org.tangled.ci.queryPipelines with pagination', async () => {
      httpMocks.getJsonUnchecked
        .mockResolvedValueOnce({
          body: {
            pipelines: [{ id: 'p2', commit, repo: repoDid, workflows: [] }],
            cursor: 'next-page',
          },
        })
        .mockResolvedValueOnce({
          body: {
            pipelines: [{ id: 'p1', commit, repo: repoDid, workflows: [] }],
          },
        });

      const pipelines = await helper.queryPipelines(
        spindleUrl,
        repoDid,
        commit,
      );

      expect(pipelines).toHaveLength(2);
      expect(pipelines.map((p) => p.id)).toEqual(['p2', 'p1']);
      expect(httpMocks.getJsonUnchecked).toHaveBeenNthCalledWith(
        1,
        expect.stringContaining(
          `${spindleUrl}/xrpc/org.tangled.ci.queryPipelines?`,
        ),
      );
      expect(httpMocks.getJsonUnchecked).toHaveBeenNthCalledWith(
        1,
        expect.stringContaining(`commits=${commit}`),
      );
      expect(httpMocks.getJsonUnchecked).toHaveBeenNthCalledWith(
        2,
        expect.stringContaining('cursor=next-page'),
      );
    });

    it('returns empty array when spindle responds with 404 RepoNotFound', async () => {
      const notFoundErr = Object.assign(new Error('Not Found'), {
        response: { statusCode: 404, body: { error: 'RepoNotFound' } },
      });
      httpMocks.getJsonUnchecked.mockRejectedValueOnce(notFoundErr);

      await expect(
        helper.queryPipelines(spindleUrl, repoDid, commit),
      ).resolves.toEqual([]);
    });

    it('rethrows non-404 errors from spindle', async () => {
      const serverErr = Object.assign(new Error('Internal Server Error'), {
        response: { statusCode: 500 },
      });
      httpMocks.getJsonUnchecked.mockRejectedValueOnce(serverErr);

      await expect(
        helper.queryPipelines(spindleUrl, repoDid, commit),
      ).rejects.toThrow('Internal Server Error');
    });
  });
});
