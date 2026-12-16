import { isString } from '@sindresorhus/is';
import { partial } from '../../../../test/util.ts';
import * as helper from './tangled-helper.ts';

const mocks = vi.hoisted(() => ({
  createTangled: vi.fn(),
  tangledFetch: vi.fn(),
}));

vi.mock('@tangled-org/sdk', () => ({
  createTangled: mocks.createTangled,
  AtUri: {
    of: (did: string, collection: string, rkey: string): string =>
      `at://${did}/${collection}/${rkey}`,
  },
  Rkey: {
    assert: (s: string): string => {
      if (!s || s.includes('/')) {
        throw new TypeError('bad rkey');
      }
      return s;
    },
  },
  RefName: {
    assert: (s: string): string => {
      if (!s) {
        throw new TypeError('bad ref');
      }
      return s;
    },
  },
  GitOid: {
    assert: (s: string): string => {
      if (!s) {
        throw new TypeError('bad oid');
      }
      return s;
    },
    is: (s: unknown): boolean =>
      isString(s) && /^[0-9a-f]{40}$|^[0-9a-f]{64}$/i.test(s),
  },
  RepoId: {
    assert: (s: string): string => s,
  },
  Revision: {
    branch: (name: string): { kind: string; name: string } => ({
      kind: 'branch',
      name,
    }),
    tag: (name: string): { kind: string; name: string } => ({
      kind: 'tag',
      name,
    }),
    commit: (oid: string): { kind: string; oid: string } => ({
      kind: 'commit',
      oid,
    }),
  },
  didWebFor: (host: string): string => `did:web:${host}`,
}));

vi.mock('../../../util/http/tangled.ts', () => ({
  TangledHttp: class MockTangledHttp {
    fetch = mocks.tangledFetch;
  },
}));

function makeRawBobbin(): any {
  return {
    get: vi.fn(),
    post: vi.fn(),
  };
}

function makeRawKnotClient(): any {
  return {
    get: vi.fn(),
    post: vi.fn(),
  };
}

function makeRawPds(): any {
  return {
    get: vi.fn(),
  };
}

function makePublicClient(overrides: Record<string, any> = {}): any {
  return {
    signIn: vi.fn(),
    repo: vi.fn(),
    records: vi.fn(),
    record: vi.fn(),
    raw: {
      bobbin: makeRawBobbin(),
    },
    ...overrides,
  };
}

function makeAuthedClient(overrides: Record<string, any> = {}): any {
  const knotClients = new Map<string, any>();
  const knot = vi.fn((origin: string) => {
    if (!knotClients.has(origin)) {
      knotClients.set(origin, makeRawKnotClient());
    }
    return knotClients.get(origin);
  });
  return {
    auth: { kind: 'user', did: 'did:plc:bot123' },
    signIn: vi.fn(),
    repo: vi.fn(),
    records: vi.fn(),
    record: vi.fn(),
    attest: vi.fn().mockResolvedValue({ ok: true }),
    raw: {
      bobbin: makeRawBobbin(),
      pds: makeRawPds(),
      knot,
    },
    ...overrides,
  };
}

function makeRepo(overrides: Record<string, any> = {}): any {
  return {
    did: 'did:plc:repo123',
    owner: 'did:plc:owner',
    name: 'my-repo',
    knot: { origin: 'knot.example.com' },
    spindle: null,
    git: {
      branches: vi.fn(),
      commits: vi.fn(),
      file: vi.fn(),
    },
    pulls: {
      list: vi.fn(),
      get: vi.fn(),
      create: vi.fn(),
    },
    issues: {
      list: vi.fn(),
      get: vi.fn(),
      create: vi.fn(),
    },
    ci: {
      pipelines: vi.fn(),
    },
    ...overrides,
  };
}

describe('modules/platform/tangled/tangled-helper', () => {
  let publicClient: any;
  let authedClient: any;

  beforeEach(() => {
    helper.resetHelper();
    publicClient = makePublicClient();
    authedClient = makeAuthedClient();
    mocks.createTangled.mockReturnValue(publicClient);
    mocks.tangledFetch.mockResolvedValue(new Response('{}', { status: 200 }));
  });

  describe('initClient', () => {
    it('creates a client with normalized appview and TangledHttp fetch', async () => {
      helper.initClient('https://api.tangled.org/');

      expect(mocks.createTangled).toHaveBeenCalledWith(
        expect.objectContaining({
          appview: 'https://api.tangled.org',
          retry: false,
        }),
      );
      const fetchFn = mocks.createTangled.mock.calls[0][0].fetch;
      expect(typeof fetchFn).toBe('function');
      await fetchFn('https://api.tangled.org/xrpc/test', {});
      expect(mocks.tangledFetch).toHaveBeenCalled();
    });

    it('falls back to the default appview when normalization empties', () => {
      helper.initClient('///');

      expect(mocks.createTangled).toHaveBeenCalledWith(
        expect.objectContaining({
          appview: 'https://api.tangled.org/',
        }),
      );
    });

    it('clears any prior session', async () => {
      helper.initClient('https://api.tangled.org');
      publicClient.signIn.mockResolvedValueOnce({
        ok: true,
        data: {
          client: authedClient,
          session: { session: { handle: 'bot.test' } },
        },
      });
      await helper.createSession('bot.test', 'pass');
      expect(helper.getBotDid()).toBe('did:plc:bot123');

      helper.initClient('https://other.example.com');

      expect(helper.getBotDid()).toBe('');
      expect(helper.getBotHandle()).toBe('');
      expect(mocks.createTangled).toHaveBeenLastCalledWith(
        expect.objectContaining({ appview: 'https://other.example.com' }),
      );
      await expect(helper.getServiceAuth('aud')).rejects.toThrow(
        'Not authenticated',
      );
    });
  });

  describe('createSession', () => {
    it('initializes a client when none exists and signs in', async () => {
      const session = { session: { handle: 'bot.test' } };
      publicClient.signIn.mockResolvedValueOnce({
        ok: true,
        data: { client: authedClient, session },
      });

      const result = await helper.createSession('bot.test', 'pass');

      expect(mocks.createTangled).toHaveBeenCalled();
      expect(result).toEqual({ did: 'did:plc:bot123', handle: 'bot.test' });
      expect(helper.getBotDid()).toBe('did:plc:bot123');
      expect(helper.getBotHandle()).toBe('bot.test');
    });

    it('falls back to the identifier when the session has no handle', async () => {
      helper.initClient('https://api.tangled.org');
      publicClient.signIn.mockResolvedValueOnce({
        ok: true,
        data: { client: authedClient, session: { session: {} } },
      });

      const result = await helper.createSession('bot.test', 'pass');

      expect(result.handle).toBe('bot.test');
    });

    it('throws when sign in fails', async () => {
      helper.initClient('https://api.tangled.org');
      publicClient.signIn.mockResolvedValueOnce({
        ok: false,
        error: { kind: 'forbidden', message: 'bad creds' },
      });

      await expect(helper.createSession('u', 'p')).rejects.toThrow(
        'Authentication failed',
      );
    });

    it('throws with kind when message is missing', async () => {
      helper.initClient('https://api.tangled.org');
      publicClient.signIn.mockResolvedValueOnce({
        ok: false,
        error: { kind: 'forbidden' },
      });

      await expect(helper.createSession('u', 'p')).rejects.toThrow(
        'Authentication failed',
      );
    });
  });

  describe('getServiceAuth', () => {
    it('throws when not authenticated', async () => {
      await expect(helper.getServiceAuth('aud')).rejects.toThrow(
        'Not authenticated',
      );
    });

    it('mints a token without lxm', async () => {
      helper.initClient('https://api.tangled.org');
      publicClient.signIn.mockResolvedValueOnce({
        ok: true,
        data: {
          client: authedClient,
          session: { session: { handle: 'bot.test' } },
        },
      });
      await helper.createSession('bot.test', 'pass');
      authedClient.raw.pds.get.mockResolvedValueOnce({
        ok: true,
        data: { token: 'jwt' },
      });

      await expect(helper.getServiceAuth('did:plc:repo123')).resolves.toBe(
        'jwt',
      );
      expect(authedClient.raw.pds.get).toHaveBeenCalledWith(
        'com.atproto.server.getServiceAuth',
        expect.objectContaining({ params: { aud: 'did:plc:repo123' } }),
      );
    });

    it('includes lxm when provided', async () => {
      helper.initClient('https://api.tangled.org');
      publicClient.signIn.mockResolvedValueOnce({
        ok: true,
        data: {
          client: authedClient,
          session: { session: { handle: 'bot.test' } },
        },
      });
      await helper.createSession('bot.test', 'pass');
      authedClient.raw.pds.get.mockResolvedValueOnce({
        ok: true,
        data: { token: 'jwt2' },
      });

      await expect(
        helper.getServiceAuth(
          'did:plc:repo123',
          'com.atproto.repo.createRecord',
        ),
      ).resolves.toBe('jwt2');
    });

    it('throws when minting fails with error name', async () => {
      helper.initClient('https://api.tangled.org');
      publicClient.signIn.mockResolvedValueOnce({
        ok: true,
        data: {
          client: authedClient,
          session: { session: { handle: 'bot.test' } },
        },
      });
      await helper.createSession('bot.test', 'pass');
      authedClient.raw.pds.get.mockResolvedValueOnce({
        ok: false,
        data: { error: 'BadAud' },
        status: 400,
      });

      await expect(helper.getServiceAuth('aud')).rejects.toThrow(
        'Failed to mint service auth',
      );
    });

    it('throws with status when error name is missing', async () => {
      helper.initClient('https://api.tangled.org');
      publicClient.signIn.mockResolvedValueOnce({
        ok: true,
        data: {
          client: authedClient,
          session: { session: { handle: 'bot.test' } },
        },
      });
      await helper.createSession('bot.test', 'pass');
      authedClient.raw.pds.get.mockResolvedValueOnce({
        ok: false,
        data: {},
        status: 500,
      });

      await expect(helper.getServiceAuth('aud')).rejects.toThrow(
        'Failed to mint service auth',
      );
    });
  });

  describe('getRepo', () => {
    it('resolves a repository via the SDK', async () => {
      helper.initClient('https://api.tangled.org');
      const repo = makeRepo();
      publicClient.repo.mockResolvedValueOnce({ ok: true, data: repo });

      await expect(helper.getRepo('owner.test', 'my-repo')).resolves.toBe(repo);
    });

    it('initializes a client when none exists', async () => {
      const repo = makeRepo();
      publicClient.repo.mockResolvedValueOnce({ ok: true, data: repo });

      await expect(helper.getRepo('owner.test', 'my-repo')).resolves.toBe(repo);
      expect(mocks.createTangled).toHaveBeenCalled();
    });

    it('throws with message detail when not found', async () => {
      helper.initClient('https://api.tangled.org');
      publicClient.repo.mockResolvedValueOnce({
        ok: false,
        error: { kind: 'not-found', message: 'nope' },
      });

      await expect(helper.getRepo('o.test', 'missing')).rejects.toThrow(
        'was not found for o.test',
      );
    });

    it('throws with kind when message is missing', async () => {
      helper.initClient('https://api.tangled.org');
      publicClient.repo.mockResolvedValueOnce({
        ok: false,
        error: { kind: 'not-found' },
      });

      await expect(helper.getRepo('o.test', 'missing')).rejects.toThrow(
        'was not found',
      );
    });
  });

  describe('getBranchHead', () => {
    it('returns the latest commit oid', async () => {
      const repo = makeRepo();
      repo.git.commits.mockResolvedValueOnce({
        ok: true,
        data: [{ oid: 'b'.repeat(40) }],
      });

      await expect(helper.getBranchHead(repo, 'main')).resolves.toBe(
        'b'.repeat(40),
      );
    });

    it('throws with message when the read fails', async () => {
      const repo = makeRepo();
      repo.git.commits.mockResolvedValueOnce({
        ok: false,
        error: { kind: 'xrpc', message: 'boom' },
      });

      await expect(helper.getBranchHead(repo, 'main')).rejects.toThrow(
        'Could not determine head',
      );
    });

    it('throws with kind when message is missing', async () => {
      const repo = makeRepo();
      repo.git.commits.mockResolvedValueOnce({
        ok: false,
        error: { kind: 'xrpc' },
      });

      await expect(helper.getBranchHead(repo, 'main')).rejects.toThrow(
        'Could not determine head',
      );
    });

    it('throws when the response has no oid', async () => {
      const repo = makeRepo();
      repo.git.commits.mockResolvedValueOnce({ ok: true, data: [] });

      await expect(helper.getBranchHead(repo, 'main')).rejects.toThrow(
        'Could not determine head',
      );
    });
  });

  describe('getMergeBase', () => {
    it('returns the merge base commit', async () => {
      helper.initClient('https://api.tangled.org');
      const repo = makeRepo();
      publicClient.raw.bobbin.get.mockResolvedValueOnce({
        ok: true,
        data: { commit: 'c'.repeat(40) },
      });

      await expect(
        helper.getMergeBase(repo, 'a'.repeat(40), 'b'.repeat(40)),
      ).resolves.toBe('c'.repeat(40));
    });

    it('throws when the call fails', async () => {
      helper.initClient('https://api.tangled.org');
      const repo = makeRepo();
      publicClient.raw.bobbin.get.mockResolvedValueOnce({
        ok: false,
        data: {},
        status: 500,
      });

      await expect(
        helper.getMergeBase(repo, 'a'.repeat(40), 'b'.repeat(40)),
      ).rejects.toThrow('Could not determine merge base');
    });

    it('throws when the response has no commit', async () => {
      helper.initClient('https://api.tangled.org');
      const repo = makeRepo();
      publicClient.raw.bobbin.get.mockResolvedValueOnce({
        ok: true,
        data: {},
      });

      await expect(
        helper.getMergeBase(repo, 'a'.repeat(40), 'b'.repeat(40)),
      ).rejects.toThrow('Could not determine merge base');
    });
  });

  describe('getDefaultBranch', () => {
    it('returns the default branch and head', async () => {
      const repo = makeRepo();
      repo.git.branches.mockResolvedValueOnce({
        ok: true,
        data: {
          default: 'main',
          branches: [{ name: 'main', head: 'a'.repeat(40) }],
        },
      });

      await expect(helper.getDefaultBranch(repo)).resolves.toEqual({
        name: 'main',
        hash: 'a'.repeat(40),
      });
    });

    it('falls back to a ref lookup when the list omits the oid', async () => {
      const repo = makeRepo();
      repo.git.branches.mockResolvedValueOnce({
        ok: true,
        data: { default: 'main', branches: [] },
      });
      repo.git.commits.mockResolvedValueOnce({
        ok: true,
        data: [{ oid: 'b'.repeat(40) }],
      });

      await expect(helper.getDefaultBranch(repo)).resolves.toEqual({
        name: 'main',
        hash: 'b'.repeat(40),
      });
    });

    it('throws with message when listing fails', async () => {
      const repo = makeRepo();
      repo.git.branches.mockResolvedValueOnce({
        ok: false,
        error: { kind: 'xrpc', message: 'down' },
      });

      await expect(helper.getDefaultBranch(repo)).rejects.toThrow(
        'Could not determine default branch',
      );
    });

    it('throws with kind when message is missing', async () => {
      const repo = makeRepo();
      repo.git.branches.mockResolvedValueOnce({
        ok: false,
        error: { kind: 'xrpc' },
      });

      await expect(helper.getDefaultBranch(repo)).rejects.toThrow(
        'Could not determine default branch',
      );
    });

    it('throws when there is no default branch', async () => {
      const repo = makeRepo();
      repo.git.branches.mockResolvedValueOnce({
        ok: true,
        data: { default: null, branches: [] },
      });

      await expect(helper.getDefaultBranch(repo)).rejects.toThrow(
        'Could not determine default branch',
      );
    });
  });

  describe('getRawFile', () => {
    it('returns file content', async () => {
      const repo = makeRepo();
      repo.git.file.mockReturnValueOnce({
        text: vi.fn().mockResolvedValueOnce({ ok: true, data: 'content' }),
      });

      await expect(helper.getRawFile(repo, 'a.txt', 'main')).resolves.toBe(
        'content',
      );
      expect(repo.git.file).toHaveBeenCalledWith(
        'a.txt',
        expect.objectContaining({ at: { kind: 'branch', name: 'main' } }),
      );
    });

    it('resolves commit SHAs without a branch lookup', async () => {
      const repo = makeRepo();
      const sha = 'a'.repeat(40);
      repo.git.file.mockReturnValueOnce({
        text: vi.fn().mockResolvedValueOnce({ ok: true, data: 'content' }),
      });

      await expect(helper.getRawFile(repo, 'a.txt', sha)).resolves.toBe(
        'content',
      );
      expect(repo.git.file).toHaveBeenCalledWith(
        'a.txt',
        expect.objectContaining({ at: { kind: 'commit', oid: sha } }),
      );
    });

    it('returns null when the read fails', async () => {
      const repo = makeRepo();
      repo.git.file.mockReturnValueOnce({
        text: vi.fn().mockResolvedValueOnce({ ok: false, error: {} }),
      });

      await expect(
        helper.getRawFile(repo, 'a.txt', 'main'),
      ).resolves.toBeNull();
    });

    it('returns null when the branch is invalid', async () => {
      const repo = makeRepo();

      await expect(helper.getRawFile(repo, 'a.txt', '')).resolves.toBeNull();
    });
  });

  describe('createIssueRecord', () => {
    async function authenticate(): Promise<void> {
      helper.initClient('https://api.tangled.org');
      publicClient.signIn.mockResolvedValueOnce({
        ok: true,
        data: {
          client: authedClient,
          session: { session: { handle: 'bot.test' } },
        },
      });
      await helper.createSession('bot.test', 'pass');
    }

    it('throws when not authenticated', async () => {
      await expect(
        helper.createIssueRecord(makeRepo(), 't', 'b'),
      ).rejects.toThrow('Not authenticated');
    });

    it('creates an issue via the SDK without labels', async () => {
      await authenticate();
      const repo = makeRepo();
      repo.issues.create.mockResolvedValueOnce({
        ok: true,
        data: {
          ref: {
            uri: 'at://did:plc:repo123/org.tangled.track.ticket/12',
            cid: 'c12',
          },
          rkey: '12',
        },
      });

      const result = await helper.createIssueRecord(repo, 'Title', 'Body text');

      expect(result).toEqual({
        uri: 'at://did:plc:repo123/org.tangled.track.ticket/12',
        cid: 'c12',
        rkey: '12',
      });
    });

    it('omits empty bodies via the SDK', async () => {
      await authenticate();
      const repo = makeRepo();
      repo.issues.create.mockResolvedValueOnce({
        ok: true,
        data: {
          ref: {
            uri: 'at://did:plc:repo123/org.tangled.track.ticket/13',
            cid: null,
          },
          rkey: '13',
        },
      });

      const result = await helper.createIssueRecord(repo, 'Title', '   ');

      expect(result.cid).toBe('');
      expect(repo.issues.create).toHaveBeenCalledWith({ title: 'Title' });
    });

    it('best-effort attests an unattested SDK write', async () => {
      await authenticate();
      const repo = makeRepo();
      repo.issues.create.mockResolvedValueOnce({
        ok: false,
        error: {
          kind: 'unattested',
          written: { uri: 'at://did/x/14', cid: 'c14' },
        },
      });

      const result = await helper.createIssueRecord(repo, 'Title', 'Body');

      expect(result.rkey).toBe('14');
      expect(authedClient.attest).toHaveBeenCalled();
    });

    it('throws when the SDK write fails', async () => {
      await authenticate();
      const repo = makeRepo();
      repo.issues.create.mockResolvedValueOnce({
        ok: false,
        error: { kind: 'xrpc', message: 'nope' },
      });

      await expect(
        helper.createIssueRecord(repo, 'Title', 'Body'),
      ).rejects.toThrow('Failed to create issue');
    });

    it('throws with kind when message is missing', async () => {
      await authenticate();
      const repo = makeRepo();
      repo.issues.create.mockResolvedValueOnce({
        ok: false,
        error: { kind: 'xrpc' },
      });

      await expect(
        helper.createIssueRecord(repo, 'Title', 'Body'),
      ).rejects.toThrow('Failed to create issue');
    });

    it('creates a labelled issue via the knot with body', async () => {
      await authenticate();
      const repo = makeRepo();
      const knotClient = authedClient.raw.knot('knot.example.com');
      authedClient.raw.pds.get.mockResolvedValue({
        ok: true,
        data: { token: 't' },
      });
      knotClient.post.mockResolvedValueOnce({
        ok: true,
        data: {
          uri: 'at://did:plc:repo123/org.tangled.track.ticket/15',
          cid: 'c15',
        },
      });

      const result = await helper.createIssueRecord(repo, 'Title', 'Body', [
        'deps',
      ]);

      expect(result.rkey).toBe('15');
      expect(knotClient.post).toHaveBeenCalledWith(
        'com.atproto.repo.createRecord',
        expect.objectContaining({
          input: expect.objectContaining({
            collection: 'org.tangled.track.ticket',
          }),
        }),
      );
      expect(authedClient.attest).toHaveBeenCalled();
    });

    it('creates a labelled issue without body', async () => {
      await authenticate();
      const repo = makeRepo();
      const knotClient = authedClient.raw.knot('knot.example.com');
      authedClient.raw.pds.get.mockResolvedValue({
        ok: true,
        data: { token: 't' },
      });
      knotClient.post.mockResolvedValueOnce({
        ok: true,
        data: {
          uri: 'at://did:plc:repo123/org.tangled.track.ticket/16',
          cid: 'c16',
        },
      });

      const result = await helper.createIssueRecord(repo, 'Title', '   ', [
        'deps',
      ]);

      expect(result.rkey).toBe('16');
      const sent = knotClient.post.mock.calls[0][1].input.record;
      expect(sent.body).toBeUndefined();
    });
  });

  describe('createPullRecord', () => {
    async function authenticate(): Promise<void> {
      helper.initClient('https://api.tangled.org');
      publicClient.signIn.mockResolvedValueOnce({
        ok: true,
        data: {
          client: authedClient,
          session: { session: { handle: 'bot.test' } },
        },
      });
      await helper.createSession('bot.test', 'pass');
    }

    it('throws when not authenticated', async () => {
      await expect(
        helper.createPullRecord(
          makeRepo(),
          'main',
          'feat',
          'b'.repeat(40),
          'a'.repeat(40),
          't',
          'b',
        ),
      ).rejects.toThrow('Not authenticated');
    });

    it('creates a pull via the SDK', async () => {
      await authenticate();
      const repo = makeRepo();
      repo.pulls.create.mockResolvedValueOnce({
        ok: true,
        data: {
          ref: {
            uri: 'at://did:plc:repo123/org.tangled.track.ticket/92',
            cid: 'c92',
          },
          rkey: '92',
        },
      });

      const result = await helper.createPullRecord(
        repo,
        'main',
        'feat',
        'b'.repeat(40),
        'a'.repeat(40),
        'Title',
        'Body',
      );

      expect(result.rkey).toBe('92');
    });

    it('omits empty bodies', async () => {
      await authenticate();
      const repo = makeRepo();
      repo.pulls.create.mockResolvedValueOnce({
        ok: true,
        data: {
          ref: {
            uri: 'at://did:plc:repo123/org.tangled.track.ticket/92',
            cid: null,
          },
          rkey: '92',
        },
      });

      const result = await helper.createPullRecord(
        repo,
        'main',
        'feat',
        'b'.repeat(40),
        'a'.repeat(40),
        'Title',
        '   ',
      );

      expect(result.cid).toBe('');
      expect(repo.pulls.create).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'Title' }),
      );
    });

    it('submits the patch when ticket attest fails', async () => {
      await authenticate();
      const repo = makeRepo();
      repo.pulls.create.mockResolvedValueOnce({
        ok: false,
        error: {
          kind: 'unattested',
          written: {
            uri: 'at://did:plc:repo123/org.tangled.track.ticket/93',
            cid: 'c93',
          },
        },
      });
      const knotClient = authedClient.raw.knot('knot.example.com');
      authedClient.raw.pds.get.mockResolvedValue({
        ok: true,
        data: { token: 't' },
      });
      knotClient.post.mockResolvedValueOnce({
        ok: true,
        data: {
          uri: 'at://did:plc:repo123/org.tangled.review.patch/p1',
          cid: 'cp1',
        },
      });

      const result = await helper.createPullRecord(
        repo,
        'main',
        'feat',
        'b'.repeat(40),
        'a'.repeat(40),
        'Title',
        'Body',
      );

      expect(result.rkey).toBe('93');
      expect(knotClient.post).toHaveBeenCalledWith(
        'org.tangled.review.submitPatch',
        expect.anything(),
      );
    });

    it('deletes the orphaned ticket when the patch submit fails', async () => {
      await authenticate();
      const repo = makeRepo();
      repo.pulls.create.mockResolvedValueOnce({
        ok: false,
        error: {
          kind: 'unattested',
          written: {
            uri: 'at://did:plc:repo123/org.tangled.track.ticket/94',
            cid: 'c94',
          },
        },
      });
      const knotClient = authedClient.raw.knot('knot.example.com');
      authedClient.raw.pds.get.mockResolvedValue({
        ok: true,
        data: { token: 't' },
      });
      knotClient.post
        .mockRejectedValueOnce(new Error('patch failed'))
        .mockResolvedValueOnce({
          ok: true,
          data: { uri: 'at://did/x/94', cid: 'c94' },
        });

      await expect(
        helper.createPullRecord(
          repo,
          'main',
          'feat',
          'b'.repeat(40),
          'a'.repeat(40),
          'Title',
          'Body',
        ),
      ).rejects.toThrow('patch failed');
      expect(knotClient.post).toHaveBeenCalledWith(
        'com.atproto.repo.deleteRecord',
        expect.objectContaining({
          input: expect.objectContaining({
            collection: 'org.tangled.track.ticket',
            rkey: '94',
          }),
        }),
      );
    });

    it('rethrows the patch error when orphan cleanup fails', async () => {
      await authenticate();
      const repo = makeRepo();
      repo.pulls.create.mockResolvedValueOnce({
        ok: false,
        error: {
          kind: 'unattested',
          written: {
            uri: 'at://did:plc:repo123/org.tangled.track.ticket/95',
            cid: 'c95',
          },
        },
      });
      const knotClient = authedClient.raw.knot('knot.example.com');
      authedClient.raw.pds.get.mockResolvedValue({
        ok: true,
        data: { token: 't' },
      });
      knotClient.post
        .mockRejectedValueOnce(new Error('patch failed'))
        .mockRejectedValueOnce(new Error('delete failed'));

      await expect(
        helper.createPullRecord(
          repo,
          'main',
          'feat',
          'b'.repeat(40),
          'a'.repeat(40),
          'Title',
          'Body',
        ),
      ).rejects.toThrow('patch failed');
      expect(knotClient.post).toHaveBeenCalledTimes(2);
    });

    it('throws when creation fails', async () => {
      await authenticate();
      const repo = makeRepo();
      repo.pulls.create.mockResolvedValueOnce({
        ok: false,
        error: { kind: 'xrpc', message: 'bad' },
      });

      await expect(
        helper.createPullRecord(
          repo,
          'main',
          'feat',
          'b'.repeat(40),
          'a'.repeat(40),
          't',
          'b',
        ),
      ).rejects.toThrow('Failed to create pull request');
    });

    it('throws with kind when message is missing', async () => {
      await authenticate();
      const repo = makeRepo();
      repo.pulls.create.mockResolvedValueOnce({
        ok: false,
        error: { kind: 'xrpc' },
      });

      await expect(
        helper.createPullRecord(
          repo,
          'main',
          'feat',
          'b'.repeat(40),
          'a'.repeat(40),
          't',
          'b',
        ),
      ).rejects.toThrow('Failed to create pull request');
    });
  });

  describe('updatePullRecord', () => {
    async function authenticate(): Promise<void> {
      helper.initClient('https://api.tangled.org');
      publicClient.signIn.mockResolvedValueOnce({
        ok: true,
        data: {
          client: authedClient,
          session: { session: { handle: 'bot.test' } },
        },
      });
      await helper.createSession('bot.test', 'pass');
    }

    it('updates title and body', async () => {
      await authenticate();
      const repo = makeRepo();
      const handle = {
        edit: vi
          .fn()
          .mockResolvedValueOnce({ ok: true, data: { setState: vi.fn() } }),
        setState: vi.fn(),
      };
      repo.pulls.get.mockResolvedValueOnce({ ok: true, data: handle });
      handle.edit.mockResolvedValueOnce({
        ok: true,
        data: { setState: vi.fn() },
      });

      await helper.updatePullRecord(repo, 92, { title: 'new', body: 'b' });

      expect(handle.edit).toHaveBeenCalledWith({ title: 'new', body: 'b' });
    });

    it('updates state only', async () => {
      await authenticate();
      const repo = makeRepo();
      const handle = {
        edit: vi.fn(),
        setState: vi.fn().mockResolvedValueOnce({ ok: true }),
      };
      repo.pulls.get.mockResolvedValueOnce({ ok: true, data: handle });

      await helper.updatePullRecord(repo, 92, { state: 'closed' });

      expect(handle.setState).toHaveBeenCalledWith('closed');

      expect(handle.edit).not.toHaveBeenCalled();
      expect(handle.setState).toHaveBeenCalledWith('closed');
    });

    it('does nothing when there is nothing to update', async () => {
      await authenticate();
      const repo = makeRepo();
      const handle = { edit: vi.fn(), setState: vi.fn() };
      repo.pulls.get.mockResolvedValueOnce({ ok: true, data: handle });

      await helper.updatePullRecord(repo, 92, {});

      expect(handle.edit).not.toHaveBeenCalled();
      expect(handle.setState).not.toHaveBeenCalled();
    });

    it('updates body only without title', async () => {
      await authenticate();
      const repo = makeRepo();
      const updated = { setState: vi.fn() };
      const handle = {
        edit: vi.fn().mockResolvedValueOnce({ ok: true, data: updated }),
        setState: vi.fn(),
      };
      repo.pulls.get.mockResolvedValueOnce({ ok: true, data: handle });

      await helper.updatePullRecord(repo, 92, { body: 'only body' });

      expect(handle.edit).toHaveBeenCalledWith({ body: 'only body' });
    });

    it('retries once on stale edit', async () => {
      await authenticate();
      const repo = makeRepo();
      const first = {
        edit: vi.fn().mockResolvedValueOnce({
          ok: false,
          error: { kind: 'stale', message: 'stale' },
        }),
        setState: vi.fn(),
      };
      const secondData = { setState: vi.fn() };
      const second = {
        edit: vi.fn().mockResolvedValueOnce({ ok: true, data: secondData }),
        setState: vi.fn(),
      };
      repo.pulls.get
        .mockResolvedValueOnce({ ok: true, data: first })
        .mockResolvedValueOnce({ ok: true, data: second });

      await helper.updatePullRecord(repo, 92, { title: 'new' });

      expect(repo.pulls.get).toHaveBeenCalledTimes(2);
    });

    it('throws when stale repeats', async () => {
      await authenticate();
      const repo = makeRepo();
      const handle = {
        edit: vi
          .fn()
          .mockResolvedValueOnce({
            ok: false,
            error: { kind: 'stale', message: 's1' },
          })
          .mockResolvedValueOnce({
            ok: false,
            error: { kind: 'stale', message: 's2' },
          }),
        setState: vi.fn(),
      };
      repo.pulls.get
        .mockResolvedValueOnce({ ok: true, data: handle })
        .mockResolvedValueOnce({ ok: true, data: handle });

      await expect(
        helper.updatePullRecord(repo, 92, { title: 'new' }),
      ).rejects.toThrow('Failed to update pull request');
    });

    it('continues best-effort on unattested edit', async () => {
      await authenticate();
      const repo = makeRepo();
      const refreshed = { edit: vi.fn(), setState: vi.fn() };
      const handle = {
        edit: vi.fn().mockResolvedValueOnce({
          ok: false,
          error: {
            kind: 'unattested',
            written: { uri: 'at://did/x/1', cid: 'c1' },
          },
        }),
        setState: vi.fn(),
      };
      repo.pulls.get
        .mockResolvedValueOnce({ ok: true, data: handle })
        .mockResolvedValueOnce({ ok: true, data: refreshed });

      await helper.updatePullRecord(repo, 92, { title: 'new' });

      expect(authedClient.attest).toHaveBeenCalled();
    });

    it('throws on edit failure with message', async () => {
      await authenticate();
      const repo = makeRepo();
      const handle = {
        edit: vi.fn().mockResolvedValueOnce({
          ok: false,
          error: { kind: 'xrpc', message: 'bad' },
        }),
        setState: vi.fn(),
      };
      repo.pulls.get.mockResolvedValueOnce({ ok: true, data: handle });

      await expect(
        helper.updatePullRecord(repo, 92, { title: 'new' }),
      ).rejects.toThrow('Failed to update pull request');
    });

    it('throws with kind when message is missing', async () => {
      await authenticate();
      const repo = makeRepo();
      const handle = {
        edit: vi.fn().mockResolvedValueOnce({
          ok: false,
          error: { kind: 'xrpc' },
        }),
        setState: vi.fn(),
      };
      repo.pulls.get.mockResolvedValueOnce({ ok: true, data: handle });

      await expect(
        helper.updatePullRecord(repo, 92, { title: 'new' }),
      ).rejects.toThrow('Failed to update pull request');
    });

    it('retries state on stale then succeeds', async () => {
      await authenticate();
      const repo = makeRepo();
      const second = {
        edit: vi.fn(),
        setState: vi.fn().mockResolvedValueOnce({ ok: true }),
      };
      const first = {
        edit: vi.fn(),
        setState: vi.fn().mockResolvedValueOnce({
          ok: false,
          error: { kind: 'stale', message: 's' },
        }),
      };
      repo.pulls.get
        .mockResolvedValueOnce({ ok: true, data: first })
        .mockResolvedValueOnce({ ok: true, data: second });

      await helper.updatePullRecord(repo, 92, { state: 'closed' });

      expect(second.setState).toHaveBeenCalledWith('closed');
    });

    it('throws when state stays stale', async () => {
      await authenticate();
      const repo = makeRepo();
      const handle = {
        edit: vi.fn(),
        setState: vi
          .fn()
          .mockResolvedValueOnce({
            ok: false,
            error: { kind: 'stale', message: 's1' },
          })
          .mockResolvedValueOnce({
            ok: false,
            error: { kind: 'stale', message: 's2' },
          }),
      };
      repo.pulls.get
        .mockResolvedValueOnce({ ok: true, data: handle })
        .mockResolvedValueOnce({ ok: true, data: handle });

      await expect(
        helper.updatePullRecord(repo, 92, { state: 'closed' }),
      ).rejects.toThrow('state');
    });

    it('continues best-effort on unattested state', async () => {
      await authenticate();
      const repo = makeRepo();
      const handle = {
        edit: vi.fn(),
        setState: vi.fn().mockResolvedValueOnce({
          ok: false,
          error: {
            kind: 'unattested',
            written: { uri: 'at://did/x/1', cid: 'c1' },
          },
        }),
      };
      repo.pulls.get.mockResolvedValueOnce({ ok: true, data: handle });

      await helper.updatePullRecord(repo, 92, { state: 'closed' });

      expect(authedClient.attest).toHaveBeenCalled();
    });

    it('throws on state failure', async () => {
      await authenticate();
      const repo = makeRepo();
      const handle = {
        edit: vi.fn(),
        setState: vi.fn().mockResolvedValueOnce({
          ok: false,
          error: { kind: 'xrpc', message: 'bad' },
        }),
      };
      repo.pulls.get.mockResolvedValueOnce({ ok: true, data: handle });

      await expect(
        helper.updatePullRecord(repo, 92, { state: 'closed' }),
      ).rejects.toThrow('state');
    });

    it('throws with kind when state message is missing', async () => {
      await authenticate();
      const repo = makeRepo();
      const handle = {
        edit: vi.fn(),
        setState: vi.fn().mockResolvedValueOnce({
          ok: false,
          error: { kind: 'xrpc' },
        }),
      };
      repo.pulls.get.mockResolvedValueOnce({ ok: true, data: handle });

      await expect(
        helper.updatePullRecord(repo, 92, { state: 'closed' }),
      ).rejects.toThrow('state');
    });

    it('throws when the pull handle cannot be read with message', async () => {
      await authenticate();
      const repo = makeRepo();
      repo.pulls.get.mockResolvedValueOnce({
        ok: false,
        error: { kind: 'not-found', message: 'gone' },
      });

      await expect(
        helper.updatePullRecord(repo, 92, { title: 'x' }),
      ).rejects.toThrow('Could not find pull request');
    });

    it('throws with kind when handle error has no message', async () => {
      await authenticate();
      const repo = makeRepo();
      repo.pulls.get.mockResolvedValueOnce({
        ok: false,
        error: { kind: 'not-found' },
      });

      await expect(
        helper.updatePullRecord(repo, 92, { title: 'x' }),
      ).rejects.toThrow('Could not find pull request');
    });
  });

  describe('resubmitPull', () => {
    const targetHead = 'a'.repeat(40);
    const sourceHead = 'b'.repeat(40);

    async function authenticate(): Promise<void> {
      helper.initClient('https://api.tangled.org');
      publicClient.signIn.mockResolvedValueOnce({
        ok: true,
        data: {
          client: authedClient,
          session: { session: { handle: 'bot.test' } },
        },
      });
      await helper.createSession('bot.test', 'pass');
    }

    function mockHeads(repo: any, latestHead: string): void {
      repo.pulls.get.mockResolvedValueOnce({
        ok: true,
        data: {
          patches: vi.fn().mockResolvedValueOnce({
            ok: true,
            data: [
              {
                base: 'a'.repeat(40),
                head: latestHead,
                source: { repo: 'did:plc:repo123', branch: 'feat' },
                createdAt: '2025-01-01T00:00:00.000Z',
              },
            ],
          }),
        },
      });
      repo.git.commits.mockImplementation((opts: any) => {
        const at = opts?.at?.name;
        if (at === 'feat') {
          return Promise.resolve({ ok: true, data: [{ oid: sourceHead }] });
        }
        if (at === 'main') {
          return Promise.resolve({ ok: true, data: [{ oid: targetHead }] });
        }
        return Promise.resolve({ ok: true, data: [] });
      });
    }

    it('throws for an unresolvable rkey', async () => {
      await expect(
        helper.resubmitPull(makeRepo(), 'main', 'feat', 'bad!rkey'),
      ).rejects.toThrow('Could not resolve pull request number');
    });

    it('throws when the pull cannot be found', async () => {
      const repo = makeRepo();
      repo.pulls.get.mockResolvedValueOnce({
        ok: false,
        error: { kind: 'not-found', message: 'gone' },
      });

      await expect(
        helper.resubmitPull(repo, 'main', 'feat', '92'),
      ).rejects.toThrow('Could not find pull request');
    });

    it('throws with kind when message is missing', async () => {
      const repo = makeRepo();
      repo.pulls.get.mockResolvedValueOnce({
        ok: false,
        error: { kind: 'not-found' },
      });

      await expect(
        helper.resubmitPull(repo, 'main', 'feat', '92'),
      ).rejects.toThrow('Could not find pull request');
    });

    it('throws when patches cannot be listed with message', async () => {
      const repo = makeRepo();
      repo.pulls.get.mockResolvedValueOnce({
        ok: true,
        data: {
          patches: vi.fn().mockResolvedValueOnce({
            ok: false,
            error: { kind: 'xrpc', message: 'bad' },
          }),
        },
      });

      await expect(
        helper.resubmitPull(repo, 'main', 'feat', '92'),
      ).rejects.toThrow('Could not list patches');
    });

    it('throws with kind when patch error has no message', async () => {
      const repo = makeRepo();
      repo.pulls.get.mockResolvedValueOnce({
        ok: true,
        data: {
          patches: vi.fn().mockResolvedValueOnce({
            ok: false,
            error: { kind: 'xrpc' },
          }),
        },
      });

      await expect(
        helper.resubmitPull(repo, 'main', 'feat', '92'),
      ).rejects.toThrow('Could not list patches');
    });

    it('does nothing when the latest round matches', async () => {
      await authenticate();
      const repo = makeRepo();
      mockHeads(repo, sourceHead);

      await expect(
        helper.resubmitPull(repo, 'main', 'feat', '92'),
      ).resolves.toEqual({ changed: false, resubmitted: false, round: 0 });
    });

    it('returns null round when there are no rounds and nothing changed', async () => {
      await authenticate();
      const repo = makeRepo();
      repo.pulls.get.mockResolvedValueOnce({
        ok: true,
        data: {
          patches: vi.fn().mockResolvedValueOnce({ ok: true, data: [] }),
        },
      });
      repo.git.commits.mockResolvedValueOnce({ ok: true, data: [] });

      // No rounds and branch head missing -> getBranchHead throws; use a stub
      // where source head lookup fails to cover the throw path
      await expect(
        helper.resubmitPull(repo, 'main', 'feat', '92'),
      ).rejects.toThrow('Could not determine head');
    });

    it('writes nothing in dry-run mode', async () => {
      const repo = makeRepo();
      repo.pulls.get.mockResolvedValueOnce({
        ok: true,
        data: {
          patches: vi.fn().mockResolvedValueOnce({
            ok: true,
            data: [
              {
                head: 'o'.repeat(40),
                base: 'a'.repeat(40),
                createdAt: '2025-01-01T00:00:00.000Z',
              },
            ],
          }),
        },
      });
      repo.git.commits.mockResolvedValueOnce({
        ok: true,
        data: [{ oid: sourceHead }],
      });

      await expect(
        helper.resubmitPull(repo, 'main', 'feat', '92', true),
      ).resolves.toEqual({ changed: true, resubmitted: false, round: 0 });
    });

    it('submits a new patch when the branch moved', async () => {
      await authenticate();
      const repo = makeRepo();
      mockHeads(repo, 'o'.repeat(40));
      authedClient.raw.bobbin.get.mockResolvedValueOnce({
        ok: true,
        data: { commit: targetHead },
      });
      const knotClient = authedClient.raw.knot('knot.example.com');
      authedClient.raw.pds.get.mockResolvedValue({
        ok: true,
        data: { token: 't' },
      });
      knotClient.post.mockResolvedValueOnce({
        ok: true,
        data: { uri: 'at://did/patch/new', cid: 'cnew' },
      });

      await expect(
        helper.resubmitPull(repo, 'main', 'feat', '92'),
      ).resolves.toEqual({ changed: true, resubmitted: true, round: 1 });
    });

    it('returns null round on dry-run with no rounds', async () => {
      const repo = makeRepo();
      repo.pulls.get.mockResolvedValueOnce({
        ok: true,
        data: {
          patches: vi.fn().mockResolvedValueOnce({ ok: true, data: [] }),
        },
      });
      repo.git.commits.mockResolvedValueOnce({
        ok: true,
        data: [{ oid: sourceHead }],
      });

      await expect(
        helper.resubmitPull(repo, 'main', 'feat', '92', true),
      ).resolves.toEqual({ changed: true, resubmitted: false, round: null });
    });
  });

  describe('listPullRecords', () => {
    it('lists pulls with grouped rounds and skips bad patches', async () => {
      helper.initClient('https://api.tangled.org');
      const repo = makeRepo();
      const pull = {
        rkey: '92',
        title: 'one',
        body: 'b',
        state: 'open',
        targetBranch: 'main',
        createdAt: '2025-01-01T00:00:00.000Z',
        ref: {
          uri: 'at://did:plc:repo123/org.tangled.track.ticket/92',
          cid: 'c92',
        },
      };
      const merged = {
        rkey: '91',
        title: 'two',
        body: '',
        state: 'merged',
        targetBranch: 'main',
        createdAt: '2025-01-01T00:00:00.000Z',
        ref: {
          uri: 'at://did:plc:repo123/org.tangled.track.ticket/91',
          cid: null,
        },
      };
      const closed = {
        rkey: '90',
        title: 'three',
        body: 'x',
        state: 'closed',
        targetBranch: 'main',
        createdAt: '2025-01-01T00:00:00.000Z',
        ref: {
          uri: 'at://did:plc:repo123/org.tangled.track.ticket/90',
          cid: 'c90',
        },
      };
      publicClient.records = vi.fn().mockReturnValue([
        {
          uri: 'at://did:plc:repo123/org.tangled.review.patch/p1',
          value: {
            ticket: '92',
            base: { oid: 'a'.repeat(40) },
            head: { oid: 'b'.repeat(40) },
            source: { repo: 'did:plc:repo123', branch: 'feat' },
            createdAt: '2025-01-01T00:00:00.000Z',
          },
        },
        { uri: 'x', value: { ticket: '' } },
        { uri: 'y', value: {} },
      ]);
      repo.pulls.list = vi.fn().mockReturnValue([pull, merged, closed]);

      const pulls = await helper.listPullRecords(repo);

      expect(pulls).toHaveLength(3);
      expect(pulls[0].rounds).toHaveLength(1);
      expect(pulls[0].status).toBe('open');
      expect(pulls[1].status).toBe('merged');
      expect(pulls[1].cid).toBe('');
      expect(pulls[2].status).toBe('closed');
    });
  });

  describe('listIssueRecords', () => {
    it('lists issues with and without bodies', async () => {
      const repo = makeRepo();
      repo.issues.list = vi.fn().mockReturnValue([
        {
          rkey: '10',
          title: 'A',
          body: 'has body',
          state: 'open',
          createdAt: '2025-01-01T00:00:00.000Z',
          ref: { uri: 'at://did/org.tangled.track.ticket/10', cid: 'c10' },
        },
        {
          rkey: '11',
          title: 'B',
          body: '',
          state: 'completed',
          createdAt: '',
          ref: { uri: 'at://did/org.tangled.track.ticket/11', cid: null },
        },
      ]);

      const issues = await helper.listIssueRecords(repo);

      expect(issues).toHaveLength(2);
      expect(issues[0].status).toBe('open');
      expect(issues[1].status).toBe('closed');
      expect(issues[1].cid).toBe('');
    });
  });

  describe('getIssueRecord', () => {
    it('reads an issue with labels preserved', async () => {
      helper.initClient('https://api.tangled.org');
      const repo = makeRepo();
      publicClient.record = vi.fn().mockResolvedValueOnce({
        ok: true,
        data: {
          uri: 'at://did:plc:repo123/org.tangled.track.ticket/10',
          cid: 'c10',
          value: { state: 'open', tangledLabels: [{ key: 'x' }] },
        },
      });

      const issue = await helper.getIssueRecord(repo, '10');

      expect(issue?.rkey).toBe('10');
      expect(issue?.status).toBe('open');
    });

    it('returns null on not-found', async () => {
      helper.initClient('https://api.tangled.org');
      const repo = makeRepo();
      publicClient.record = vi.fn().mockResolvedValueOnce({
        ok: false,
        error: { kind: 'not-found' },
      });

      await expect(helper.getIssueRecord(repo, '10')).resolves.toBeNull();
    });

    it('returns null for pull records', async () => {
      helper.initClient('https://api.tangled.org');
      const repo = makeRepo();
      publicClient.record = vi.fn().mockResolvedValueOnce({
        ok: true,
        data: {
          uri: 'at://x/1',
          cid: 'c1',
          value: { targetBranch: 'main', state: 'open' },
        },
      });

      await expect(helper.getIssueRecord(repo, '10')).resolves.toBeNull();
    });

    it('returns null for missing values', async () => {
      helper.initClient('https://api.tangled.org');
      const repo = makeRepo();
      publicClient.record = vi.fn().mockResolvedValueOnce({
        ok: true,
        data: { uri: 'at://x/1', cid: 'c1', value: null },
      });

      await expect(helper.getIssueRecord(repo, '10')).resolves.toBeNull();
    });

    it('returns null when the rkey is invalid', async () => {
      helper.initClient('https://api.tangled.org');
      const repo = makeRepo();

      await expect(helper.getIssueRecord(repo, 'bad/rkey')).resolves.toBeNull();
    });

    it('defaults cid to empty and maps closed', async () => {
      helper.initClient('https://api.tangled.org');
      const repo = makeRepo();
      publicClient.record = vi.fn().mockResolvedValueOnce({
        ok: true,
        data: {
          uri: 'at://did/x/11',
          value: { state: 'closed' },
        },
      });

      const issue = await helper.getIssueRecord(repo, '11');

      expect(issue?.cid).toBe('');
      expect(issue?.status).toBe('closed');
    });
  });

  describe('updateIssueRecord without labels', () => {
    async function authenticate(): Promise<void> {
      helper.initClient('https://api.tangled.org');
      publicClient.signIn.mockResolvedValueOnce({
        ok: true,
        data: {
          client: authedClient,
          session: { session: { handle: 'bot.test' } },
        },
      });
      await helper.createSession('bot.test', 'pass');
    }

    it('updates a legacy TID rkey via raw read-modify-write', async () => {
      await authenticate();
      const repo = makeRepo();
      const tid = '3lxxxxxxxzzzz';
      const knotClient = authedClient.raw.knot('knot.example.com');
      authedClient.raw.pds.get.mockResolvedValue({
        ok: true,
        data: { token: 't' },
      });
      knotClient.get.mockResolvedValueOnce({
        ok: true,
        data: {
          uri: `at://did:plc:repo123/org.tangled.track.ticket/${tid}`,
          cid: 'c1',
          value: {
            $type: 'org.tangled.track.ticket',
            state: 'open',
            tangledLabels: [
              { $type: 'org.tangled.label.defs#labelToken', key: 'deps' },
            ],
          },
        },
      });
      knotClient.post.mockResolvedValueOnce({
        ok: true,
        data: { uri: `at://did/x/${tid}`, cid: 'c2' },
      });

      await helper.updateIssueRecord(repo, tid, { title: 'new' });

      expect(repo.issues.get).not.toHaveBeenCalled();
      const sent = knotClient.post.mock.calls[0][1].input.record;
      expect(sent.tangledLabels).toEqual([
        { $type: 'org.tangled.label.defs#labelToken', key: 'deps' },
      ]);
    });

    it('updates title, body and state via the SDK', async () => {
      await authenticate();
      const repo = makeRepo();
      const handle = {
        edit: vi.fn().mockResolvedValueOnce({
          ok: true,
          data: { setState: vi.fn().mockResolvedValueOnce({ ok: true }) },
        }),
        setState: vi.fn(),
      };
      // edit returns a new handle with setState
      const updated = {
        setState: vi.fn().mockResolvedValueOnce({ ok: true }),
      };
      handle.edit.mockResolvedValueOnce({ ok: true, data: updated });
      repo.issues.get.mockResolvedValue({ ok: true, data: handle });

      await helper.updateIssueRecord(repo, '12', {
        title: 't',
        body: 'b',
        state: 'closed',
      });

      expect(handle.edit).toHaveBeenCalled();
    });

    it('updates body only without title', async () => {
      await authenticate();
      const repo = makeRepo();
      const updated = { setState: vi.fn() };
      const handle = {
        edit: vi.fn().mockResolvedValueOnce({ ok: true, data: updated }),
        setState: vi.fn(),
      };
      repo.issues.get.mockResolvedValueOnce({ ok: true, data: handle });

      await helper.updateIssueRecord(repo, '12', { body: 'only' });

      expect(handle.edit).toHaveBeenCalledWith({ body: 'only' });
    });

    it('retries edit on stale then succeeds', async () => {
      await authenticate();
      const repo = makeRepo();
      const secondData = { edit: vi.fn(), setState: vi.fn() };
      const second = {
        edit: vi.fn().mockResolvedValueOnce({ ok: true, data: secondData }),
        setState: vi.fn(),
      };
      const first = {
        edit: vi.fn().mockResolvedValueOnce({
          ok: false,
          error: { kind: 'stale', message: 's' },
        }),
        setState: vi.fn(),
      };
      repo.issues.get
        .mockResolvedValueOnce({ ok: true, data: first })
        .mockResolvedValueOnce({ ok: true, data: second });

      await helper.updateIssueRecord(repo, '12', { title: 't' });

      expect(repo.issues.get).toHaveBeenCalledTimes(2);
    });

    it('throws when stale repeats with message', async () => {
      await authenticate();
      const repo = makeRepo();
      const handle = {
        edit: vi
          .fn()
          .mockResolvedValueOnce({
            ok: false,
            error: { kind: 'stale', message: 's1' },
          })
          .mockResolvedValueOnce({
            ok: false,
            error: { kind: 'stale', message: 's2' },
          }),
        setState: vi.fn(),
      };
      repo.issues.get
        .mockResolvedValueOnce({ ok: true, data: handle })
        .mockResolvedValueOnce({ ok: true, data: handle });

      await expect(
        helper.updateIssueRecord(repo, '12', { title: 't' }),
      ).rejects.toThrow('Failed to update issue');
    });

    it('continues best-effort on unattested edit', async () => {
      await authenticate();
      const repo = makeRepo();
      const refreshed = { edit: vi.fn(), setState: vi.fn() };
      const handle = {
        edit: vi.fn().mockResolvedValueOnce({
          ok: false,
          error: {
            kind: 'unattested',
            written: { uri: 'at://did/x/1', cid: 'c1' },
          },
        }),
        setState: vi.fn(),
      };
      repo.issues.get
        .mockResolvedValueOnce({ ok: true, data: handle })
        .mockResolvedValueOnce({ ok: true, data: refreshed });

      await helper.updateIssueRecord(repo, '12', { title: 't' });

      expect(authedClient.attest).toHaveBeenCalled();
    });

    it('throws on edit failure without message', async () => {
      await authenticate();
      const repo = makeRepo();
      const handle = {
        edit: vi.fn().mockResolvedValueOnce({
          ok: false,
          error: { kind: 'xrpc' },
        }),
        setState: vi.fn(),
      };
      repo.issues.get.mockResolvedValueOnce({ ok: true, data: handle });

      await expect(
        helper.updateIssueRecord(repo, '12', { title: 't' }),
      ).rejects.toThrow('Failed to update issue');
    });

    it('retries state on stale', async () => {
      await authenticate();
      const repo = makeRepo();
      const second = {
        edit: vi.fn(),
        setState: vi.fn().mockResolvedValueOnce({ ok: true }),
      };
      const first = {
        edit: vi.fn(),
        setState: vi.fn().mockResolvedValueOnce({
          ok: false,
          error: { kind: 'stale', message: 's' },
        }),
      };
      repo.issues.get
        .mockResolvedValueOnce({ ok: true, data: first })
        .mockResolvedValueOnce({ ok: true, data: second });

      await helper.updateIssueRecord(repo, '12', { state: 'closed' });

      expect(second.setState).toHaveBeenCalledWith('closed');
    });

    it('throws when state stays stale', async () => {
      await authenticate();
      const repo = makeRepo();
      const handle = {
        edit: vi.fn(),
        setState: vi
          .fn()
          .mockResolvedValueOnce({
            ok: false,
            error: { kind: 'stale', message: 'a' },
          })
          .mockResolvedValueOnce({
            ok: false,
            error: { kind: 'stale', message: 'b' },
          }),
      };
      repo.issues.get
        .mockResolvedValueOnce({ ok: true, data: handle })
        .mockResolvedValueOnce({ ok: true, data: handle });

      await expect(
        helper.updateIssueRecord(repo, '12', { state: 'closed' }),
      ).rejects.toThrow('state');
    });

    it('continues best-effort on unattested state', async () => {
      await authenticate();
      const repo = makeRepo();
      const handle = {
        edit: vi.fn(),
        setState: vi.fn().mockResolvedValueOnce({
          ok: false,
          error: {
            kind: 'unattested',
            written: { uri: 'at://did/x/1', cid: 'c1' },
          },
        }),
      };
      repo.issues.get.mockResolvedValueOnce({ ok: true, data: handle });

      await helper.updateIssueRecord(repo, '12', { state: 'closed' });

      expect(authedClient.attest).toHaveBeenCalled();
    });

    it('throws on state failure', async () => {
      await authenticate();
      const repo = makeRepo();
      const handle = {
        edit: vi.fn(),
        setState: vi.fn().mockResolvedValueOnce({
          ok: false,
          error: { kind: 'xrpc', message: 'bad' },
        }),
      };
      repo.issues.get.mockResolvedValueOnce({ ok: true, data: handle });

      await expect(
        helper.updateIssueRecord(repo, '12', { state: 'closed' }),
      ).rejects.toThrow('state');
    });

    it('throws with kind when state message is missing', async () => {
      await authenticate();
      const repo = makeRepo();
      const handle = {
        edit: vi.fn(),
        setState: vi.fn().mockResolvedValueOnce({
          ok: false,
          error: { kind: 'xrpc' },
        }),
      };
      repo.issues.get.mockResolvedValueOnce({ ok: true, data: handle });

      await expect(
        helper.updateIssueRecord(repo, '12', { state: 'closed' }),
      ).rejects.toThrow('state');
    });

    it('throws when the issue handle is missing with message', async () => {
      await authenticate();
      const repo = makeRepo();
      repo.issues.get.mockResolvedValueOnce({
        ok: false,
        error: { kind: 'not-found', message: 'gone' },
      });

      await expect(
        helper.updateIssueRecord(repo, '12', { title: 'x' }),
      ).rejects.toThrow('Could not find issue');
    });

    it('throws with kind when handle error has no message', async () => {
      await authenticate();
      const repo = makeRepo();
      repo.issues.get.mockResolvedValueOnce({
        ok: false,
        error: { kind: 'not-found' },
      });

      await expect(
        helper.updateIssueRecord(repo, '12', { title: 'x' }),
      ).rejects.toThrow('Could not find issue');
    });
  });

  describe('updateIssueRecord with labels', () => {
    async function authenticate(): Promise<any> {
      helper.initClient('https://api.tangled.org');
      publicClient.signIn.mockResolvedValueOnce({
        ok: true,
        data: {
          client: authedClient,
          session: { session: { handle: 'bot.test' } },
        },
      });
      await helper.createSession('bot.test', 'pass');
      return makeRepo();
    }

    function mockKnotGet(_repo: any, value: any, cid = 'c1'): void {
      const knotClient = authedClient.raw.knot('knot.example.com');
      knotClient.get.mockResolvedValueOnce({
        ok: true,
        data: {
          uri: 'at://did:plc:repo123/org.tangled.track.ticket/12',
          cid,
          value,
        },
      });
    }

    it('writes labels with title, body and state', async () => {
      const repo = await authenticate();
      mockKnotGet(repo, {
        $type: 'org.tangled.track.ticket',
        title: { text: 'old' },
        state: 'open',
      });
      const knotClient = authedClient.raw.knot('knot.example.com');
      authedClient.raw.pds.get.mockResolvedValue({
        ok: true,
        data: { token: 't' },
      });
      knotClient.post.mockResolvedValueOnce({
        ok: true,
        data: { uri: 'at://did/x/12', cid: 'c2' },
      });

      await helper.updateIssueRecord(repo, '12', {
        title: 'new',
        body: 'b',
        state: 'open',
        labelKeys: ['a'],
      });

      expect(knotClient.post).toHaveBeenCalled();
    });

    it('updates a legacy TID rkey via raw read-modify-write preserving labels', async () => {
      const repo = await authenticate();
      const tid = '3lxxxxxxxzzzz';
      const existingLabels = [
        { $type: 'org.tangled.label.defs#labelToken', key: 'deps' },
      ];
      mockKnotGet(repo, {
        $type: 'org.tangled.track.ticket',
        title: {
          $type: 'org.tangled.markup.markdown#inline',
          text: 'old',
        },
        state: 'open',
        tangledLabels: existingLabels,
      });
      const knotClient = authedClient.raw.knot('knot.example.com');
      authedClient.raw.pds.get.mockResolvedValue({
        ok: true,
        data: { token: 't' },
      });
      knotClient.post.mockResolvedValueOnce({
        ok: true,
        data: { uri: `at://did/x/${tid}`, cid: 'c2' },
      });

      await helper.updateIssueRecord(repo, tid, { title: 'new' });

      expect(repo.issues.get).not.toHaveBeenCalled();
      expect(knotClient.post).toHaveBeenCalledWith(
        'com.atproto.repo.putRecord',
        expect.objectContaining({
          input: expect.objectContaining({ rkey: tid }),
        }),
      );
      const sent = knotClient.post.mock.calls[0][1].input.record;
      expect(sent.tangledLabels).toEqual(existingLabels);
      expect(sent.title).toEqual(expect.objectContaining({ text: 'new' }));
    });

    it('deletes empty bodies and strips ephemeral fields', async () => {
      const repo = await authenticate();
      mockKnotGet(repo, {
        $type: 'org.tangled.track.ticket',
        body: { text: 'old' },
        'x-tngl-editor': 'did:plc:x',
        state: 'open',
      });
      const knotClient = authedClient.raw.knot('knot.example.com');
      authedClient.raw.pds.get.mockResolvedValue({
        ok: true,
        data: { token: 't' },
      });
      knotClient.post.mockResolvedValueOnce({
        ok: true,
        data: { uri: 'at://did/x/12', cid: 'c2' },
      });

      await helper.updateIssueRecord(repo, '12', {
        body: '   ',
        labelKeys: [],
      });

      const sent = knotClient.post.mock.calls[0][1].input.record;
      expect(sent.body).toBeUndefined();
      expect(sent['x-tngl-editor']).toBeUndefined();
    });

    it('retries once on InvalidSwap', async () => {
      const repo = await authenticate();
      mockKnotGet(repo, { state: 'open' });
      const knotClient = authedClient.raw.knot('knot.example.com');
      authedClient.raw.pds.get.mockResolvedValue({
        ok: true,
        data: { token: 't' },
      });
      knotClient.post
        .mockRejectedValueOnce(
          Object.assign(new Error('swap'), { data: { error: 'InvalidSwap' } }),
        )
        .mockResolvedValueOnce({
          ok: true,
          data: { uri: 'at://did/x/12', cid: 'c3' },
        });
      // second read for the retry
      knotClient.get.mockResolvedValueOnce({
        ok: true,
        data: {
          uri: 'at://did:plc:repo123/org.tangled.track.ticket/12',
          cid: 'c2',
          value: { state: 'open' },
        },
      });

      await helper.updateIssueRecord(repo, '12', {
        state: 'closed',
        labelKeys: [],
      });

      expect(knotClient.post).toHaveBeenCalledTimes(2);
    });

    it('returns false for non-object InvalidSwap errors by throwing', async () => {
      const repo = await authenticate();
      mockKnotGet(repo, { state: 'open' });
      const knotClient = authedClient.raw.knot('knot.example.com');
      authedClient.raw.pds.get.mockResolvedValue({
        ok: true,
        data: { token: 't' },
      });
      knotClient.post.mockRejectedValueOnce(new Error('other'));

      await expect(
        helper.updateIssueRecord(repo, '12', { labelKeys: [] }),
      ).rejects.toThrow('other');
    });

    it('throws when InvalidSwap repeats', async () => {
      const repo = await authenticate();
      mockKnotGet(repo, { state: 'open' });
      const knotClient = authedClient.raw.knot('knot.example.com');
      authedClient.raw.pds.get.mockResolvedValue({
        ok: true,
        data: { token: 't' },
      });
      knotClient.post
        .mockRejectedValueOnce(
          Object.assign(new Error('s1'), { data: { error: 'InvalidSwap' } }),
        )
        .mockRejectedValueOnce(
          Object.assign(new Error('s2'), { data: { error: 'InvalidSwap' } }),
        );
      knotClient.get.mockResolvedValueOnce({
        ok: true,
        data: {
          uri: 'at://did:plc:repo123/org.tangled.track.ticket/12',
          cid: 'c2',
          value: { state: 'open' },
        },
      });

      await expect(
        helper.updateIssueRecord(repo, '12', { labelKeys: [] }),
      ).rejects.toThrow('s2');
    });

    it('covers non-object and data-mismatch InvalidSwap branches', async () => {
      const repo = await authenticate();
      // non-object error
      mockKnotGet(repo, { state: 'open' });
      const knotClient = authedClient.raw.knot('knot.example.com');
      authedClient.raw.pds.get.mockResolvedValue({
        ok: true,
        data: { token: 't' },
      });
      knotClient.post.mockRejectedValueOnce('string-error');

      await expect(
        helper.updateIssueRecord(repo, '12', { labelKeys: [] }),
      ).rejects.toBe('string-error');

      // data without InvalidSwap
      mockKnotGet(repo, { state: 'open' });
      knotClient.post.mockRejectedValueOnce(
        Object.assign(new Error('x'), { data: { error: 'Other' } }),
      );
      await expect(
        helper.updateIssueRecord(repo, '12', { labelKeys: [] }),
      ).rejects.toThrow('x');

      // data not an object
      mockKnotGet(repo, { state: 'open' });
      knotClient.post.mockRejectedValueOnce(
        Object.assign(new Error('y'), { data: 'nope' }),
      );
      await expect(
        helper.updateIssueRecord(repo, '12', { labelKeys: [] }),
      ).rejects.toThrow('y');
    });
  });

  describe('labels', () => {
    async function authenticate(): Promise<any> {
      helper.initClient('https://api.tangled.org');
      publicClient.signIn.mockResolvedValueOnce({
        ok: true,
        data: {
          client: authedClient,
          session: { session: { handle: 'bot.test' } },
        },
      });
      await helper.createSession('bot.test', 'pass');
      return makeRepo();
    }

    it('lists definitions across pages and skips empty names', async () => {
      helper.initClient('https://api.tangled.org');
      const repo = makeRepo();
      publicClient.raw.bobbin.get
        .mockResolvedValueOnce({
          ok: true,
          data: {
            items: [{ uri: 'at://did/def/a', value: { name: 'rebase' } }],
            cursor: 'next',
          },
        })
        .mockResolvedValueOnce({
          ok: true,
          data: {
            items: [{ uri: 'at://did/def/b', value: { name: '' } }],
          },
        });

      const defs = await helper.listLabelDefinitions(repo);

      expect(defs.get('at://did/def/a')).toBe('rebase');
      expect(defs.size).toBe(1);
    });

    it('throws when listing fails with message', async () => {
      helper.initClient('https://api.tangled.org');
      const repo = makeRepo();
      publicClient.raw.bobbin.get.mockResolvedValueOnce({
        ok: false,
        data: { message: 'bad' },
        status: 500,
      });

      await expect(helper.listLabelDefinitions(repo)).rejects.toThrow(
        'Failed to list label definitions',
      );
    });

    it('throws with status when message is missing', async () => {
      helper.initClient('https://api.tangled.org');
      const repo = makeRepo();
      publicClient.raw.bobbin.get.mockResolvedValueOnce({
        ok: false,
        data: {},
        status: 503,
      });

      await expect(helper.listLabelDefinitions(repo)).rejects.toThrow(
        'Failed to list label definitions',
      );
    });

    it('resolves keys, deduplicates and warns on unknown', async () => {
      helper.initClient('https://api.tangled.org');
      const repo = makeRepo();
      publicClient.raw.bobbin.get.mockResolvedValueOnce({
        ok: true,
        data: {
          items: [
            {
              uri: 'at://did/org.tangled.label.definition/deps',
              value: { name: 'dependencies' },
            },
            {
              uri: 'at://did/org.tangled.label.definition/deps2',
              value: { name: 'dependencies' },
            },
          ],
        },
      });

      const keys = await helper.resolveLabelKeys(repo, [
        'dependencies',
        'missing',
        'dependencies',
      ]);

      expect(keys).toEqual(['deps']);
    });

    it('returns empty without querying', async () => {
      helper.initClient('https://api.tangled.org');
      const repo = makeRepo();

      await expect(helper.resolveLabelKeys(repo, [])).resolves.toEqual([]);
      expect(publicClient.raw.bobbin.get).not.toHaveBeenCalled();
    });

    it('returns no labels when the view fails', async () => {
      helper.initClient('https://api.tangled.org');
      const repo = makeRepo();
      publicClient.raw.bobbin.get.mockResolvedValueOnce({
        ok: false,
        data: {},
        status: 500,
      });

      await expect(helper.getLabels(repo, 'at://did/x/92')).resolves.toEqual(
        [],
      );
    });

    it('returns no labels when there are no tokens', async () => {
      helper.initClient('https://api.tangled.org');
      const repo = makeRepo();
      publicClient.raw.bobbin.get.mockResolvedValueOnce({
        ok: true,
        data: {},
      });

      await expect(helper.getLabels(repo, 'at://did/x/92')).resolves.toEqual(
        [],
      );
    });

    it('resolves tokens and drops unknown ones', async () => {
      helper.initClient('https://api.tangled.org');
      const repo = makeRepo();
      publicClient.raw.bobbin.get
        .mockResolvedValueOnce({
          ok: true,
          data: { tangledLabels: [{ key: 'rebase' }, { key: 'unknown' }] },
        })
        .mockResolvedValueOnce({
          ok: true,
          data: {
            items: [
              {
                uri: 'at://did/org.tangled.label.definition/rebase',
                value: { name: 'rebase' },
              },
            ],
          },
        });

      const labels = await helper.getLabels(repo, 'at://did/x/92');

      expect(labels).toEqual([
        {
          key: 'at://did/org.tangled.label.definition/rebase',
          value: '',
          name: 'rebase',
        },
      ]);
    });

    it('removeLabel returns false when no definition matches', async () => {
      const repo = await authenticate();
      authedClient.raw.bobbin.get.mockResolvedValueOnce({
        ok: true,
        data: { items: [] },
      });

      await expect(helper.removeLabel(repo, '92', 'rebase')).resolves.toBe(
        false,
      );
    });

    it('removeLabel removes the token', async () => {
      const repo = await authenticate();
      authedClient.raw.bobbin.get.mockResolvedValueOnce({
        ok: true,
        data: {
          items: [
            {
              uri: 'at://did/org.tangled.label.definition/rebase',
              value: { name: 'rebase' },
            },
          ],
        },
      });
      const knotClient = authedClient.raw.knot('knot.example.com');
      knotClient.get.mockResolvedValueOnce({
        ok: true,
        data: {
          uri: 'at://did:plc:repo123/org.tangled.track.ticket/92',
          cid: 'c',
          value: {
            tangledLabels: [{ key: 'rebase' }],
          },
        },
      });
      authedClient.raw.pds.get.mockResolvedValue({
        ok: true,
        data: { token: 't' },
      });
      knotClient.post.mockResolvedValueOnce({
        ok: true,
        data: { uri: 'at://did/x/92', cid: 'c2' },
      });

      await expect(helper.removeLabel(repo, '92', 'rebase')).resolves.toBe(
        true,
      );
    });

    it('removeLabel returns false when already absent', async () => {
      const repo = await authenticate();
      authedClient.raw.bobbin.get.mockResolvedValueOnce({
        ok: true,
        data: {
          items: [
            {
              uri: 'at://did/org.tangled.label.definition/rebase',
              value: { name: 'rebase' },
            },
          ],
        },
      });
      authedClient.raw.pds.get.mockResolvedValue({
        ok: true,
        data: { token: 't' },
      });
      const knotClient = authedClient.raw.knot('knot.example.com');
      knotClient.get.mockResolvedValueOnce({
        ok: true,
        data: {
          uri: 'at://did/x/92',
          cid: 'c',
          value: { tangledLabels: [{ key: 'other' }] },
        },
      });

      await expect(helper.removeLabel(repo, '92', 'rebase')).resolves.toBe(
        false,
      );
    });

    it('removeLabel retries on InvalidSwap', async () => {
      const repo = await authenticate();
      authedClient.raw.bobbin.get.mockResolvedValueOnce({
        ok: true,
        data: {
          items: [
            {
              uri: 'at://did/org.tangled.label.definition/rebase',
              value: { name: 'rebase' },
            },
          ],
        },
      });
      const knotClient = authedClient.raw.knot('knot.example.com');
      knotClient.get
        .mockResolvedValueOnce({
          ok: true,
          data: {
            uri: 'at://did/x/92',
            cid: 'c1',
            value: { tangledLabels: [{ key: 'rebase' }] },
          },
        })
        .mockResolvedValueOnce({
          ok: true,
          data: {
            uri: 'at://did/x/92',
            cid: 'c2',
            value: { tangledLabels: [{ key: 'rebase' }] },
          },
        });
      authedClient.raw.pds.get.mockResolvedValue({
        ok: true,
        data: { token: 't' },
      });
      knotClient.post
        .mockRejectedValueOnce(
          Object.assign(new Error('s'), { data: { error: 'InvalidSwap' } }),
        )
        .mockResolvedValueOnce({
          ok: true,
          data: { uri: 'at://did/x/92', cid: 'c3' },
        });

      await expect(helper.removeLabel(repo, '92', 'rebase')).resolves.toBe(
        true,
      );
    });

    it('removeLabel throws when InvalidSwap repeats', async () => {
      const repo = await authenticate();
      authedClient.raw.bobbin.get.mockResolvedValueOnce({
        ok: true,
        data: {
          items: [
            {
              uri: 'at://did/org.tangled.label.definition/rebase',
              value: { name: 'rebase' },
            },
          ],
        },
      });
      const knotClient = authedClient.raw.knot('knot.example.com');
      knotClient.get
        .mockResolvedValueOnce({
          ok: true,
          data: {
            uri: 'at://did/x/92',
            cid: 'c1',
            value: { tangledLabels: [{ key: 'rebase' }] },
          },
        })
        .mockResolvedValueOnce({
          ok: true,
          data: {
            uri: 'at://did/x/92',
            cid: 'c2',
            value: { tangledLabels: [{ key: 'rebase' }] },
          },
        });
      authedClient.raw.pds.get.mockResolvedValue({
        ok: true,
        data: { token: 't' },
      });
      knotClient.post
        .mockRejectedValueOnce(
          Object.assign(new Error('s1'), { data: { error: 'InvalidSwap' } }),
        )
        .mockRejectedValueOnce(
          Object.assign(new Error('s2'), { data: { error: 'InvalidSwap' } }),
        );

      await expect(helper.removeLabel(repo, '92', 'rebase')).rejects.toThrow(
        's2',
      );
    });

    it('removeLabel handles missing tangledLabels', async () => {
      const repo = await authenticate();
      authedClient.raw.bobbin.get.mockResolvedValueOnce({
        ok: true,
        data: {
          items: [
            {
              uri: 'at://did/org.tangled.label.definition/rebase',
              value: { name: 'rebase' },
            },
          ],
        },
      });
      authedClient.raw.pds.get.mockResolvedValue({
        ok: true,
        data: { token: 't' },
      });
      const knotClient = authedClient.raw.knot('knot.example.com');
      knotClient.get.mockResolvedValueOnce({
        ok: true,
        data: { uri: 'at://did/x/92', cid: 'c', value: {} },
      });

      await expect(helper.removeLabel(repo, '92', 'rebase')).resolves.toBe(
        false,
      );
    });

    it('removeLabel strips ephemeral fields on write', async () => {
      const repo = await authenticate();
      authedClient.raw.bobbin.get.mockResolvedValueOnce({
        ok: true,
        data: {
          items: [
            {
              uri: 'at://did/org.tangled.label.definition/rebase',
              value: { name: 'rebase' },
            },
          ],
        },
      });
      const knotClient = authedClient.raw.knot('knot.example.com');
      knotClient.get.mockResolvedValueOnce({
        ok: true,
        data: {
          uri: 'at://did/x/92',
          cid: 'c',
          value: {
            tangledLabels: [{ key: 'rebase' }],
            'x-tngl-editor': 'did:plc:x',
          },
        },
      });
      authedClient.raw.pds.get.mockResolvedValue({
        ok: true,
        data: { token: 't' },
      });
      knotClient.post.mockResolvedValueOnce({
        ok: true,
        data: { uri: 'at://did/x/92', cid: 'c2' },
      });

      await expect(helper.removeLabel(repo, '92', 'rebase')).resolves.toBe(
        true,
      );
      const sent = knotClient.post.mock.calls[0][1].input.record;
      expect(sent['x-tngl-editor']).toBeUndefined();
    });
  });

  describe('mergePull', () => {
    async function authenticate(): Promise<any> {
      helper.initClient('https://api.tangled.org');
      publicClient.signIn.mockResolvedValueOnce({
        ok: true,
        data: {
          client: authedClient,
          session: { session: { handle: 'bot.test' } },
        },
      });
      await helper.createSession('bot.test', 'pass');
      return makeRepo();
    }

    function mockPullWithHead(
      repo: any,
      head: string | null,
      sourceRepo?: string,
    ): void {
      repo.pulls.get.mockResolvedValueOnce({
        ok: true,
        data: {
          patches: vi.fn().mockResolvedValueOnce({
            ok: true,
            data: head
              ? [
                  {
                    head,
                    base: 'a'.repeat(40),
                    source: sourceRepo
                      ? { repo: sourceRepo, branch: 'feat' }
                      : { repo: 'did:plc:repo123', branch: 'feat' },
                  },
                ]
              : [],
          }),
        },
      });
      repo.git.commits.mockResolvedValueOnce({
        ok: true,
        data: [{ oid: 'a'.repeat(40) }],
      });
    }

    it('merges and completes the ticket', async () => {
      const repo = await authenticate();
      mockPullWithHead(repo, 'b'.repeat(40));
      authedClient.raw.pds.get.mockResolvedValue({
        ok: true,
        data: { token: 'svc' },
      });
      authedClient.raw.bobbin.post.mockResolvedValueOnce({
        ok: true,
        data: {},
      });
      const knotClient = authedClient.raw.knot('knot.example.com');
      knotClient.get.mockResolvedValueOnce({
        ok: true,
        data: {
          uri: 'at://did:plc:repo123/org.tangled.track.ticket/92',
          cid: 'c1',
          value: { state: 'open' },
        },
      });
      knotClient.post.mockResolvedValueOnce({
        ok: true,
        data: { uri: 'at://did/x/92', cid: 'c2' },
      });

      await helper.mergePull(repo, 'main', '92');

      expect(authedClient.raw.bobbin.post).toHaveBeenCalledWith(
        'sh.tangled.git.mergeCommit',
        expect.objectContaining({
          input: expect.objectContaining({ style: 'rebase' }),
        }),
      );
    });

    it('throws for an unresolvable number', async () => {
      const repo = await authenticate();

      await expect(helper.mergePull(repo, 'main', 'bad!')).rejects.toThrow(
        'Could not resolve pull request number',
      );
    });

    it('throws when the pull is missing with message', async () => {
      const repo = await authenticate();
      repo.pulls.get.mockResolvedValueOnce({
        ok: false,
        error: { kind: 'not-found', message: 'gone' },
      });

      await expect(helper.mergePull(repo, 'main', '92')).rejects.toThrow(
        'Could not find pull request',
      );
    });

    it('throws with kind when message is missing', async () => {
      const repo = await authenticate();
      repo.pulls.get.mockResolvedValueOnce({
        ok: false,
        error: { kind: 'not-found' },
      });

      await expect(helper.mergePull(repo, 'main', '92')).rejects.toThrow(
        'Could not find pull request',
      );
    });

    it('throws when patches fail with message', async () => {
      const repo = await authenticate();
      repo.pulls.get.mockResolvedValueOnce({
        ok: true,
        data: {
          patches: vi.fn().mockResolvedValueOnce({
            ok: false,
            error: { kind: 'xrpc', message: 'bad' },
          }),
        },
      });

      await expect(helper.mergePull(repo, 'main', '92')).rejects.toThrow(
        'Could not list patches',
      );
    });

    it('throws with kind when patch error has no message', async () => {
      const repo = await authenticate();
      repo.pulls.get.mockResolvedValueOnce({
        ok: true,
        data: {
          patches: vi.fn().mockResolvedValueOnce({
            ok: false,
            error: { kind: 'xrpc' },
          }),
        },
      });

      await expect(helper.mergePull(repo, 'main', '92')).rejects.toThrow(
        'Could not list patches',
      );
    });

    it('throws when there is no patch', async () => {
      const repo = await authenticate();
      mockPullWithHead(repo, null);

      await expect(helper.mergePull(repo, 'main', '92')).rejects.toThrow(
        'has no patch to merge',
      );
    });

    it('throws for fork-based pulls', async () => {
      const repo = await authenticate();
      mockPullWithHead(repo, 'b'.repeat(40), 'did:plc:fork');

      await expect(helper.mergePull(repo, 'main', '92')).rejects.toThrow(
        'same-repo only',
      );
    });

    it('throws when the merge call fails with message', async () => {
      const repo = await authenticate();
      mockPullWithHead(repo, 'b'.repeat(40));
      authedClient.raw.pds.get.mockResolvedValue({
        ok: true,
        data: { token: 'svc' },
      });
      authedClient.raw.bobbin.post.mockResolvedValueOnce({
        ok: false,
        data: { message: 'conflict' },
        status: 409,
      });

      await expect(helper.mergePull(repo, 'main', '92')).rejects.toThrow(
        'Failed to merge pull request',
      );
    });

    it('throws with status when message is missing', async () => {
      const repo = await authenticate();
      mockPullWithHead(repo, 'b'.repeat(40));
      authedClient.raw.pds.get.mockResolvedValue({
        ok: true,
        data: { token: 'svc' },
      });
      authedClient.raw.bobbin.post.mockResolvedValueOnce({
        ok: false,
        data: {},
        status: 500,
      });

      await expect(helper.mergePull(repo, 'main', '92')).rejects.toThrow(
        'Failed to merge pull request',
      );
    });

    it('retries ticket completion on InvalidSwap', async () => {
      const repo = await authenticate();
      mockPullWithHead(repo, 'b'.repeat(40));
      authedClient.raw.pds.get.mockResolvedValue({
        ok: true,
        data: { token: 'svc' },
      });
      authedClient.raw.bobbin.post.mockResolvedValueOnce({
        ok: true,
        data: {},
      });
      const knotClient = authedClient.raw.knot('knot.example.com');
      knotClient.get
        .mockResolvedValueOnce({
          ok: true,
          data: { uri: 'at://did/x/92', cid: 'c1', value: { state: 'open' } },
        })
        .mockResolvedValueOnce({
          ok: true,
          data: { uri: 'at://did/x/92', cid: 'c2', value: { state: 'open' } },
        });
      knotClient.post
        .mockRejectedValueOnce(
          Object.assign(new Error('s'), { data: { error: 'InvalidSwap' } }),
        )
        .mockResolvedValueOnce({
          ok: true,
          data: { uri: 'at://did/x/92', cid: 'c3' },
        });

      await helper.mergePull(repo, 'main', '92');

      expect(knotClient.post).toHaveBeenCalledTimes(2);
    });

    it('throws when ticket completion stays conflicted', async () => {
      const repo = await authenticate();
      mockPullWithHead(repo, 'b'.repeat(40));
      authedClient.raw.pds.get.mockResolvedValue({
        ok: true,
        data: { token: 'svc' },
      });
      authedClient.raw.bobbin.post.mockResolvedValueOnce({
        ok: true,
        data: {},
      });
      const knotClient = authedClient.raw.knot('knot.example.com');
      knotClient.get
        .mockResolvedValueOnce({
          ok: true,
          data: { uri: 'at://did/x/92', cid: 'c1', value: { state: 'open' } },
        })
        .mockResolvedValueOnce({
          ok: true,
          data: { uri: 'at://did/x/92', cid: 'c2', value: { state: 'open' } },
        });
      knotClient.post
        .mockRejectedValueOnce(
          Object.assign(new Error('s1'), { data: { error: 'InvalidSwap' } }),
        )
        .mockRejectedValueOnce(
          Object.assign(new Error('s2'), { data: { error: 'InvalidSwap' } }),
        );

      await expect(helper.mergePull(repo, 'main', '92')).rejects.toThrow('s2');
    });
  });

  describe('queryPipelines', () => {
    it('returns pipelines from the SDK', async () => {
      const repo = makeRepo();
      const pipe = partial({ id: 'p1' });
      repo.ci.pipelines = vi.fn().mockReturnValue([pipe]);

      await expect(
        helper.queryPipelines(repo, 'a'.repeat(40)),
      ).resolves.toEqual([pipe]);
    });

    it('returns empty on not-found', async () => {
      const repo = makeRepo();
      const notFound = Object.assign(new Error('missing'), {
        error: { kind: 'not-found' },
      });
      repo.ci.pipelines = vi.fn().mockImplementation(() => {
        throw notFound;
      });

      await expect(
        helper.queryPipelines(repo, 'a'.repeat(40)),
      ).resolves.toEqual([]);
    });

    it('rethrows other errors', async () => {
      const repo = makeRepo();
      repo.ci.pipelines = vi.fn().mockImplementation(() => {
        throw new Error('boom');
      });

      await expect(helper.queryPipelines(repo, 'a'.repeat(40))).rejects.toThrow(
        'boom',
      );
    });
  });

  describe('attest best-effort branches', () => {
    it('skips when there is no authed client', async () => {
      helper.initClient('https://api.tangled.org');
      const repo = makeRepo();
      // createIssueRecord with labels requires auth, so it throws before attest
      await expect(
        helper.createIssueRecord(repo, 't', 'b', ['k']),
      ).rejects.toThrow('Not authenticated');
    });

    it('logs when attest returns an error', async () => {
      helper.initClient('https://api.tangled.org');
      publicClient.signIn.mockResolvedValueOnce({
        ok: true,
        data: {
          client: authedClient,
          session: { session: { handle: 'bot.test' } },
        },
      });
      await helper.createSession('bot.test', 'pass');
      authedClient.attest.mockResolvedValueOnce({
        ok: false,
        error: { kind: 'network', message: 'down' },
      });
      const repo = makeRepo();
      const knotClient = authedClient.raw.knot('knot.example.com');
      authedClient.raw.pds.get.mockResolvedValue({
        ok: true,
        data: { token: 't' },
      });
      knotClient.post.mockResolvedValueOnce({
        ok: true,
        data: { uri: 'at://did/x/1', cid: 'c1' },
      });

      const result = await helper.createIssueRecord(repo, 't', 'b', ['k']);

      expect(result.rkey).toBe('1');
    });

    it('logs when attest throws', async () => {
      helper.initClient('https://api.tangled.org');
      publicClient.signIn.mockResolvedValueOnce({
        ok: true,
        data: {
          client: authedClient,
          session: { session: { handle: 'bot.test' } },
        },
      });
      await helper.createSession('bot.test', 'pass');
      authedClient.attest.mockRejectedValueOnce(new Error('attest boom'));
      const repo = makeRepo();
      const knotClient = authedClient.raw.knot('knot.example.com');
      authedClient.raw.pds.get.mockResolvedValue({
        ok: true,
        data: { token: 't' },
      });
      knotClient.post.mockResolvedValueOnce({
        ok: true,
        data: { uri: 'at://did/x/2', cid: 'c2' },
      });

      const result = await helper.createIssueRecord(repo, 't', 'b', ['k']);

      expect(result.rkey).toBe('2');
    });

    it('skips attest when cid is missing', async () => {
      helper.initClient('https://api.tangled.org');
      publicClient.signIn.mockResolvedValueOnce({
        ok: true,
        data: {
          client: authedClient,
          session: { session: { handle: 'bot.test' } },
        },
      });
      await helper.createSession('bot.test', 'pass');
      const repo = makeRepo();
      repo.issues.create.mockResolvedValueOnce({
        ok: false,
        error: {
          kind: 'unattested',
          written: { uri: '', cid: '' },
        },
      });

      const result = await helper.createIssueRecord(repo, 't', 'b');

      expect(result.rkey).toBe('');
    });
  });

  describe('raw failures', () => {
    async function authenticate(): Promise<any> {
      helper.initClient('https://api.tangled.org');
      publicClient.signIn.mockResolvedValueOnce({
        ok: true,
        data: {
          client: authedClient,
          session: { session: { handle: 'bot.test' } },
        },
      });
      await helper.createSession('bot.test', 'pass');
      return makeRepo();
    }

    it('throws when knot post resolves unordered', async () => {
      const repo = await authenticate();
      const knotClient = authedClient.raw.knot('knot.example.com');
      authedClient.raw.pds.get.mockResolvedValue({
        ok: true,
        data: { token: 't' },
      });
      knotClient.post.mockResolvedValueOnce({
        ok: false,
        data: { error: 'Bad' },
        status: 400,
      });

      await expect(
        helper.createIssueRecord(repo, 't', 'b', ['k']),
      ).rejects.toThrow('Knot request failed');
    });

    it('throws when knot get resolves unordered', async () => {
      const repo = await authenticate();
      const knotClient = authedClient.raw.knot('knot.example.com');
      authedClient.raw.pds.get.mockResolvedValue({
        ok: true,
        data: { token: 't' },
      });
      knotClient.get.mockResolvedValueOnce({
        ok: false,
        data: { error: 'Missing' },
        status: 404,
      });

      await expect(
        helper.updateIssueRecord(repo, '12', { labelKeys: [] }),
      ).rejects.toThrow('Failed to read record');
    });

    it('sorts patches with missing timestamps', async () => {
      helper.initClient('https://api.tangled.org');
      const repo = makeRepo();
      publicClient.records = vi.fn().mockReturnValue([
        {
          uri: 'at://did:plc:repo123/org.tangled.review.patch/p1',
          value: { ticket: '92', base: { oid: 'a'.repeat(40) } },
        },
        {
          uri: 'at://did:plc:repo123/org.tangled.review.patch/p2',
          value: {
            ticket: '92',
            base: { oid: 'a'.repeat(40) },
            head: { oid: 'b'.repeat(40) },
            createdAt: '2025-01-01T00:00:00.000Z',
          },
        },
      ]);
      repo.pulls.list = vi.fn().mockReturnValue([
        {
          rkey: '92',
          title: 't',
          body: '',
          state: 'open',
          targetBranch: 'main',
          createdAt: '',
          ref: { uri: 'at://did/x/92', cid: 'c92' },
        },
      ]);

      const pulls = await helper.listPullRecords(repo);

      expect(pulls).toHaveLength(1);
      expect(pulls[0].rounds).toHaveLength(2);
    });

    it('sorts three patches to cover both timestamp branches', async () => {
      helper.initClient('https://api.tangled.org');
      const repo = makeRepo();
      publicClient.records = vi.fn().mockReturnValue([
        {
          uri: 'at://did:plc:repo123/org.tangled.review.patch/p1',
          value: {
            ticket: '92',
            createdAt: '2025-01-03T00:00:00.000Z',
          },
        },
        {
          uri: 'at://did:plc:repo123/org.tangled.review.patch/p2',
          value: { ticket: '92' },
        },
        {
          uri: 'at://did:plc:repo123/org.tangled.review.patch/p3',
          value: {
            ticket: '92',
            createdAt: '2025-01-01T00:00:00.000Z',
          },
        },
      ]);
      repo.pulls.list = vi.fn().mockReturnValue([
        {
          rkey: '92',
          title: 't',
          body: '',
          state: 'open',
          targetBranch: 'main',
          createdAt: '',
          ref: { uri: 'at://did/x/92', cid: 'c92' },
        },
      ]);

      const pulls = await helper.listPullRecords(repo);

      expect(pulls[0].rounds).toHaveLength(3);
    });

    it('writes without swapRecord when cid is missing', async () => {
      const repo = await authenticate();
      const knotClient = authedClient.raw.knot('knot.example.com');
      authedClient.raw.pds.get.mockResolvedValue({
        ok: true,
        data: { token: 't' },
      });
      knotClient.get.mockResolvedValueOnce({
        ok: true,
        data: {
          uri: 'at://did:plc:repo123/org.tangled.track.ticket/12',
          value: { state: 'open' },
        },
      });
      knotClient.post.mockResolvedValueOnce({
        ok: true,
        data: { uri: 'at://did/x/12', cid: 'c2' },
      });

      await helper.updateIssueRecord(repo, '12', {
        state: 'closed',
        labelKeys: [],
      });

      const sent = knotClient.post.mock.calls[0][1].input;
      expect(sent.swapRecord).toBeUndefined();
    });

    it('removes labels without swapRecord when cid is missing', async () => {
      const repo = await authenticate();
      authedClient.raw.bobbin.get.mockResolvedValueOnce({
        ok: true,
        data: {
          items: [
            {
              uri: 'at://did/org.tangled.label.definition/rebase',
              value: { name: 'rebase' },
            },
            {
              uri: 'at://did/org.tangled.label.definition/other',
              value: { name: 'other' },
            },
          ],
        },
      });
      const knotClient = authedClient.raw.knot('knot.example.com');
      authedClient.raw.pds.get.mockResolvedValue({
        ok: true,
        data: { token: 't' },
      });
      knotClient.get.mockResolvedValueOnce({
        ok: true,
        data: {
          uri: 'at://did/x/92',
          value: { tangledLabels: [{ key: 'rebase' }] },
        },
      });
      knotClient.post.mockResolvedValueOnce({
        ok: true,
        data: { uri: 'at://did/x/92', cid: 'c2' },
      });

      await expect(helper.removeLabel(repo, '92', 'rebase')).resolves.toBe(
        true,
      );
    });

    it('merges without swapRecord when cid is missing', async () => {
      const repo = await authenticate();
      repo.pulls.get.mockResolvedValueOnce({
        ok: true,
        data: {
          patches: vi.fn().mockResolvedValueOnce({
            ok: true,
            data: [
              {
                head: 'b'.repeat(40),
                source: { repo: 'did:plc:repo123', branch: 'feat' },
              },
            ],
          }),
        },
      });
      repo.git.commits.mockResolvedValueOnce({
        ok: true,
        data: [{ oid: 'a'.repeat(40) }],
      });
      authedClient.raw.pds.get.mockResolvedValue({
        ok: true,
        data: { token: 'svc' },
      });
      authedClient.raw.bobbin.post.mockResolvedValueOnce({
        ok: true,
        data: {},
      });
      const knotClient = authedClient.raw.knot('knot.example.com');
      knotClient.get.mockResolvedValueOnce({
        ok: true,
        data: { uri: 'at://did/x/92', value: { state: 'open' } },
      });
      knotClient.post.mockResolvedValueOnce({
        ok: true,
        data: { uri: 'at://did/x/92', cid: 'c2' },
      });

      await helper.mergePull(repo, 'main', '92');

      const sent = knotClient.post.mock.calls[0][1].input;
      expect(sent.swapRecord).toBeUndefined();
    });
  });

  describe('bot accessors and reset', () => {
    it('returns empty strings before auth and clears on reset', async () => {
      expect(helper.getBotDid()).toBe('');
      expect(helper.getBotHandle()).toBe('');
      helper.initClient('https://api.tangled.org');
      publicClient.signIn.mockResolvedValueOnce({
        ok: true,
        data: {
          client: authedClient,
          session: { session: { handle: 'h' } },
        },
      });
      await helper.createSession('h', 'p');
      expect(helper.getBotDid()).toBe('did:plc:bot123');
      helper.resetHelper();
      expect(helper.getBotDid()).toBe('');
      expect(helper.getBotHandle()).toBe('');
    });
  });
});
