import { RefName, Revision, createTangled } from '@tangled-org/sdk';
import * as httpMock from '~test/http-mock.ts';
import * as hostRules from '../host-rules.ts';
import { parseUrl } from '../url.ts';
import { TangledHttp } from './tangled.ts';

const baseUrl = 'https://api.tangled.org';

describe('util/http/tangled', () => {
  let api: TangledHttp;

  beforeEach(() => {
    api = new TangledHttp();
    // Mimics the platform rule Renovate core registers from the endpoint
    // plus username/password config. The AT Protocol app password is not a
    // valid credential for the appview, so it must never be sent.
    hostRules.add({
      hostType: 'tangled',
      matchHost: baseUrl,
      username: 'bot.akimo.dev',
      password: 'app-password',
    });
  });

  it('sends no hostRules-derived auth to the appview', async () => {
    httpMock
      .scope(baseUrl, { badheaders: ['authorization'] })
      .get('/xrpc/org.tangled.repo.getRepoByName')
      .reply(200, {});

    await expect(
      api.getJsonUnchecked(`${baseUrl}/xrpc/org.tangled.repo.getRepoByName`),
    ).resolves.toMatchObject({ statusCode: 200 });
  });

  it('preserves an explicitly set Bearer token', async () => {
    httpMock
      .scope(baseUrl, {
        reqheaders: { authorization: 'Bearer service-auth-token' },
      })
      .post('/xrpc/com.atproto.repo.createRecord')
      .reply(200, {});

    await expect(
      api.postJson(`${baseUrl}/xrpc/com.atproto.repo.createRecord`, {
        headers: { authorization: 'Bearer service-auth-token' },
      }),
    ).resolves.toMatchObject({ statusCode: 200 });
  });

  it('accepts a custom hostType', async () => {
    const customApi = new TangledHttp('custom');
    httpMock
      .scope(baseUrl, { badheaders: ['authorization'] })
      .get('/xrpc/test')
      .reply(200, {});

    await expect(
      customApi.getJsonUnchecked(`${baseUrl}/xrpc/test`),
    ).resolves.toMatchObject({ statusCode: 200 });
  });

  describe('fetch', () => {
    it('gets with a string input', async () => {
      httpMock.scope(baseUrl).get('/xrpc/string').reply(200, { ok: true });

      const res = await api.fetch(`${baseUrl}/xrpc/string`);

      expect(res.status).toBe(200);
      expect(res.ok).toBe(true);
      await expect(res.json()).resolves.toEqual({ ok: true });
    });

    it('gets with a URL input', async () => {
      httpMock.scope(baseUrl).get('/xrpc/url').reply(200, 'hello');

      const res = await api.fetch(parseUrl(`${baseUrl}/xrpc/url`)!);

      expect(res.status).toBe(200);
      await expect(res.text()).resolves.toBe('hello');
    });

    it('gets with a Request input', async () => {
      httpMock.scope(baseUrl).get('/xrpc/request').reply(200, 'hi');

      const res = await api.fetch(new Request(`${baseUrl}/xrpc/request`));

      expect(res.status).toBe(200);
      await expect(res.text()).resolves.toBe('hi');
    });

    it('gets with init but without method', async () => {
      httpMock
        .scope(baseUrl, { reqheaders: { 'x-foo': 'bar' } })
        .get('/xrpc/init-no-method')
        .reply(200, 'ok');

      const res = await api.fetch(`${baseUrl}/xrpc/init-no-method`, {
        headers: { 'x-foo': 'bar' },
      });

      expect(res.status).toBe(200);
    });

    it('is assignable to global fetch', async () => {
      httpMock.scope(baseUrl).get('/xrpc/assign').reply(200, 'ok');
      async function f(
        input: string | URL | Request,
        init?: RequestInit,
      ): Promise<Response> {
        return api.fetch(input, init);
      }
      const fetchFn: typeof globalThis.fetch = f;

      const res = await fetchFn(`${baseUrl}/xrpc/assign`);

      expect(res.ok).toBe(true);
    });

    it('posts a JSON string body', async () => {
      httpMock
        .scope(baseUrl)
        .post('/xrpc/post-json', { a: 1 })
        .reply(200, { ok: true });

      const res = await api.fetch(`${baseUrl}/xrpc/post-json`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ a: 1 }),
      });

      expect(res.status).toBe(200);
      await expect(res.json()).resolves.toEqual({ ok: true });
    });

    it('posts a Uint8Array body', async () => {
      httpMock.scope(baseUrl).post('/xrpc/post-u8').reply(200, 'ok');

      const res = await api.fetch(`${baseUrl}/xrpc/post-u8`, {
        method: 'POST',
        body: new TextEncoder().encode('binary'),
      });

      expect(res.status).toBe(200);
      await expect(res.text()).resolves.toBe('ok');
    });

    it('posts an ArrayBuffer body', async () => {
      httpMock.scope(baseUrl).post('/xrpc/post-ab').reply(200, 'ok');

      const res = await api.fetch(`${baseUrl}/xrpc/post-ab`, {
        method: 'POST',
        body: new TextEncoder().encode('ab').buffer,
      });

      expect(res.status).toBe(200);
    });

    it('posts a DataView body', async () => {
      httpMock.scope(baseUrl).post('/xrpc/post-view').reply(200, 'ok');
      const bytes = new TextEncoder().encode('view');
      const view = new DataView(bytes.buffer, bytes.byteOffset, 2);

      const res = await api.fetch(`${baseUrl}/xrpc/post-view`, {
        method: 'POST',
        body: view,
      });

      expect(res.status).toBe(200);
    });

    it('posts URLSearchParams without content-type', async () => {
      httpMock
        .scope(baseUrl, {
          reqheaders: {
            'content-type': 'application/x-www-form-urlencoded;charset=UTF-8',
          },
        })
        .post('/xrpc/post-params', 'a=1&b=2')
        .reply(200, 'ok');

      const res = await api.fetch(`${baseUrl}/xrpc/post-params`, {
        method: 'POST',
        body: new URLSearchParams({ a: '1', b: '2' }),
      });

      expect(res.status).toBe(200);
    });

    it('posts URLSearchParams with an explicit content-type', async () => {
      httpMock
        .scope(baseUrl, {
          reqheaders: { 'content-type': 'text/plain' },
        })
        .post('/xrpc/post-params-ct', 'a=1')
        .reply(200, 'ok');

      const res = await api.fetch(`${baseUrl}/xrpc/post-params-ct`, {
        method: 'POST',
        headers: { 'content-type': 'text/plain' },
        body: new URLSearchParams({ a: '1' }),
      });

      expect(res.status).toBe(200);
    });

    it('posts a Blob body', async () => {
      httpMock.scope(baseUrl).post('/xrpc/post-blob').reply(200, 'ok');

      const res = await api.fetch(`${baseUrl}/xrpc/post-blob`, {
        method: 'POST',
        body: new Blob(['blob-body']),
      });

      expect(res.status).toBe(200);
    });

    it('posts a ReadableStream body', async () => {
      httpMock.scope(baseUrl).post('/xrpc/post-stream').reply(200, 'ok');
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('stream-body'));
          controller.close();
        },
      });

      const res = await api.fetch(`${baseUrl}/xrpc/post-stream`, {
        method: 'POST',
        body: stream,
      });

      expect(res.status).toBe(200);
    });

    it('sends a Request body when init has no body', async () => {
      httpMock
        .scope(baseUrl)
        .post('/xrpc/post-req-body', 'from-request')
        .reply(200, 'ok');

      const req = new Request(`${baseUrl}/xrpc/post-req-body`, {
        method: 'POST',
        body: 'from-request',
      });
      const res = await api.fetch(req);

      expect(res.status).toBe(200);
    });

    it('lets init override Request properties', async () => {
      httpMock
        .scope(baseUrl, { reqheaders: { 'x-init': 'yes' } })
        .post('/xrpc/post-override', 'override')
        .reply(200, 'ok');

      const req = new Request(`${baseUrl}/xrpc/post-override`, {
        method: 'POST',
        headers: { 'x-init': 'no' },
        body: 'original',
      });
      const res = await api.fetch(req, {
        method: 'POST',
        headers: { 'x-init': 'yes' },
        body: 'override',
      });

      expect(res.status).toBe(200);
    });

    it('sends no body when init body is null', async () => {
      httpMock.scope(baseUrl).get('/xrpc/null-body').reply(200, 'ok');

      const res = await api.fetch(`${baseUrl}/xrpc/null-body`, {
        body: null,
      });

      expect(res.status).toBe(200);
    });

    it('preserves an explicit Bearer token', async () => {
      httpMock
        .scope(baseUrl, {
          reqheaders: { authorization: 'Bearer service-auth-token' },
        })
        .post('/xrpc/fetch-auth')
        .reply(200, 'ok');

      const res = await api.fetch(`${baseUrl}/xrpc/fetch-auth`, {
        method: 'POST',
        headers: { authorization: 'Bearer service-auth-token' },
        body: '{}',
      });

      expect(res.status).toBe(200);
    });

    it('merges Request headers with init headers', async () => {
      httpMock
        .scope(baseUrl, {
          reqheaders: { 'x-a': '1', 'x-b': 'override' },
        })
        .get('/xrpc/merge-headers')
        .reply(200, 'ok');

      const req = new Request(`${baseUrl}/xrpc/merge-headers`, {
        headers: { 'x-a': '1', 'x-b': 'original' },
      });
      const res = await api.fetch(req, { headers: { 'x-b': 'override' } });

      expect(res.status).toBe(200);
    });

    it('sends no hostRules auth', async () => {
      httpMock
        .scope(baseUrl, { badheaders: ['authorization'] })
        .get('/xrpc/fetch-no-auth')
        .reply(200, 'ok');

      const res = await api.fetch(`${baseUrl}/xrpc/fetch-no-auth`);

      expect(res.status).toBe(200);
    });

    it('resolves 4xx without throwing', async () => {
      httpMock
        .scope(baseUrl)
        .get('/xrpc/not-found')
        .reply(404, { message: 'not found' });

      const res = await api.fetch(`${baseUrl}/xrpc/not-found`);

      expect(res.ok).toBe(false);
      expect(res.status).toBe(404);
      await expect(res.json()).resolves.toEqual({ message: 'not found' });
    });

    it('resolves 5xx without throwing', async () => {
      httpMock.scope(baseUrl).get('/xrpc/boom-status').reply(500, 'err');

      const res = await api.fetch(`${baseUrl}/xrpc/boom-status`);

      expect(res.ok).toBe(false);
      expect(res.status).toBe(500);
      await expect(res.text()).resolves.toBe('err');
    });

    it('handles 204 without throwing', async () => {
      httpMock.scope(baseUrl).get('/xrpc/empty').reply(204);

      const res = await api.fetch(`${baseUrl}/xrpc/empty`);

      expect(res.status).toBe(204);
      await expect(res.text()).resolves.toBe('');
    });

    it('handles HEAD without throwing', async () => {
      httpMock.scope(baseUrl).head('/xrpc/head').reply(200);

      const res = await api.fetch(`${baseUrl}/xrpc/head`, { method: 'HEAD' });

      expect(res.status).toBe(200);
    });

    it('converts multi-value response headers', async () => {
      httpMock
        .scope(baseUrl)
        .get('/xrpc/multi')
        .reply(200, 'ok', { 'set-cookie': ['a=1', 'b=2'] });

      const res = await api.fetch(`${baseUrl}/xrpc/multi`);

      expect(res.headers.getSetCookie()).toEqual(['a=1', 'b=2']);
    });

    it('ignores undefined response headers', async () => {
      vi.spyOn(api, 'getBuffer').mockResolvedValue({
        statusCode: 200,
        body: new TextEncoder().encode('ok'),
        headers: { 'x-ok': 'yes', 'x-missing': undefined },
      });

      const res = await api.fetch(`${baseUrl}/xrpc/spy`);

      expect(res.headers.get('x-ok')).toBe('yes');
      expect(res.headers.has('x-missing')).toBe(false);
    });

    it('sends followRedirect false for manual redirect', async () => {
      httpMock
        .scope(baseUrl)
        .get('/xrpc/redir')
        .reply(302, '', { location: `${baseUrl}/xrpc/target` });

      const res = await api.fetch(`${baseUrl}/xrpc/redir`, {
        redirect: 'manual',
      });

      expect(res.status).toBe(302);
      expect(res.headers.get('location')).toBe(`${baseUrl}/xrpc/target`);
    });

    it('sends followRedirect false for manual Request redirect', async () => {
      httpMock
        .scope(baseUrl)
        .get('/xrpc/redir-req')
        .reply(302, '', { location: `${baseUrl}/xrpc/target` });

      const req = new Request(`${baseUrl}/xrpc/redir-req`, {
        redirect: 'manual',
      });
      const res = await api.fetch(req);

      expect(res.status).toBe(302);
    });

    it('rejects redirects when redirect is error', async () => {
      httpMock
        .scope(baseUrl)
        .get('/xrpc/redir-error')
        .reply(302, '', { location: `${baseUrl}/xrpc/target` });

      await expect(
        api.fetch(`${baseUrl}/xrpc/redir-error`, { redirect: 'error' }),
      ).rejects.toThrow('Unexpected redirect');
    });

    it('resolves non-redirects when redirect is error', async () => {
      httpMock.scope(baseUrl).get('/xrpc/no-redir').reply(200, 'ok');

      const res = await api.fetch(`${baseUrl}/xrpc/no-redir`, {
        redirect: 'error',
      });

      expect(res.status).toBe(200);
      await expect(res.text()).resolves.toBe('ok');
    });

    it('rejects a pre-aborted signal', async () => {
      const controller = new AbortController();
      controller.abort();

      await expect(
        api.fetch(`${baseUrl}/xrpc/aborted`, {
          signal: controller.signal,
        }),
      ).rejects.toMatchObject({ name: 'AbortError' });
    });

    it('rejects with the abort reason when it is an Error', async () => {
      const controller = new AbortController();
      controller.abort(new Error('custom-abort'));

      await expect(
        api.fetch(`${baseUrl}/xrpc/aborted-reason`, {
          signal: controller.signal,
        }),
      ).rejects.toThrow('custom-abort');
    });

    it('rejects with an AbortError for a non-Error abort reason', async () => {
      const controller = new AbortController();
      controller.abort('plain-string');

      await expect(
        api.fetch(`${baseUrl}/xrpc/aborted-string`, {
          signal: controller.signal,
        }),
      ).rejects.toMatchObject({ name: 'AbortError' });
    });

    it('rejects a pre-aborted Request signal', async () => {
      const controller = new AbortController();
      controller.abort();
      const req = new Request(`${baseUrl}/xrpc/aborted-req`, {
        signal: controller.signal,
      });

      await expect(api.fetch(req)).rejects.toMatchObject({
        name: 'AbortError',
      });
    });

    it('succeeds with a non-aborted signal', async () => {
      httpMock.scope(baseUrl).get('/xrpc/signal-ok').reply(200, 'ok');
      const controller = new AbortController();

      const res = await api.fetch(`${baseUrl}/xrpc/signal-ok`, {
        signal: controller.signal,
      });

      expect(res.status).toBe(200);
    });

    it('rejects when aborting in flight', async () => {
      vi.spyOn(api, 'getBuffer').mockRejectedValue(new Error('underlying'));
      const controller = new AbortController();
      const promise = api.fetch(`${baseUrl}/xrpc/slow`, {
        signal: controller.signal,
      });
      controller.abort();

      await expect(promise).rejects.toMatchObject({ name: 'AbortError' });
    });

    it('rejects in flight with an Error reason', async () => {
      vi.spyOn(api, 'getBuffer').mockRejectedValue(new Error('underlying'));
      const controller = new AbortController();
      const promise = api.fetch(`${baseUrl}/xrpc/slow-reason`, {
        signal: controller.signal,
      });
      controller.abort(new Error('inflight-abort'));

      await expect(promise).rejects.toThrow('inflight-abort');
    });

    it('rethows non-abort errors', async () => {
      httpMock.scope(baseUrl).get('/xrpc/boom').replyWithError('boom');

      await expect(api.fetch(`${baseUrl}/xrpc/boom`)).rejects.toThrow('boom');
    });

    it('rethows non-abort errors with a signal', async () => {
      httpMock.scope(baseUrl).get('/xrpc/boom-signal').replyWithError('boom2');
      const controller = new AbortController();

      await expect(
        api.fetch(`${baseUrl}/xrpc/boom-signal`, {
          signal: controller.signal,
        }),
      ).rejects.toThrow('boom2');
    });

    it('bypasses memCache', async () => {
      httpMock.scope(baseUrl).get('/xrpc/cached').times(2).reply(200, 'ok');

      const first = await api.fetch(`${baseUrl}/xrpc/cached`);
      await expect(first.text()).resolves.toBe('ok');
      const second = await api.fetch(`${baseUrl}/xrpc/cached`);
      await expect(second.text()).resolves.toBe('ok');
    });
  });

  describe('integration with @tangled-org/sdk', () => {
    const repoDid = 'did:plc:repo123';
    const knot = 'knot.example.com';

    function mockRepo(): void {
      httpMock
        .scope(baseUrl, { badheaders: ['authorization'] })
        .get('/xrpc/org.tangled.repo.getRepoByRepoDid')
        .query(true)
        .reply(200, {
          uri: `at://${repoDid}/org.tangled.repo.manifest/self`,
          knot,
          value: {
            declaration: { owner: 'did:plc:owner123', name: 'my-repo' },
          },
        });
    }

    it('reads branches and files without hostRules auth', async () => {
      mockRepo();
      httpMock
        .scope(baseUrl, { badheaders: ['authorization'] })
        .get('/xrpc/org.tangled.temp.git.listBranches')
        .query(true)
        .reply(200, {
          defaultBranch: 'main',
          branches: [{ name: 'main', oid: 'a'.repeat(40) }],
        });
      httpMock
        .scope(baseUrl, { badheaders: ['authorization'] })
        .get('/xrpc/org.tangled.temp.git.getBlob')
        .query(true)
        .reply(200, '{"name":"test"}', {
          'content-type': 'application/octet-stream',
        });

      const tngl = createTangled({
        appview: baseUrl,
        fetch: (input, init) => api.fetch(input, init),
        retry: false,
      });
      const repoRes = await tngl.repo(repoDid);
      expect(repoRes.ok).toBe(true);
      if (!repoRes.ok) {
        return;
      }
      const repo = repoRes.data;

      const branchesRes = await repo.git.branches();
      expect(branchesRes.ok).toBe(true);

      const file = repo.git.file('package.json', {
        at: Revision.branch(RefName.assert('main')),
      });
      const textRes = await file.text();
      expect(textRes).toEqual({ ok: true, data: '{"name":"test"}' });
    });

    it('maps a missing file to a not-found result', async () => {
      mockRepo();
      httpMock
        .scope(baseUrl, { badheaders: ['authorization'] })
        .get('/xrpc/org.tangled.temp.git.getBlob')
        .query(true)
        .reply(404, { error: 'NotFound', message: 'missing' });

      const tngl = createTangled({
        appview: baseUrl,
        fetch: (input, init) => api.fetch(input, init),
        retry: false,
      });
      const repo = await tngl.repo(repoDid).ok();
      const file = repo.git.file('package.json', {
        at: Revision.branch(RefName.assert('main')),
      });
      const res = await file.text();

      expect(res).toMatchObject({ ok: false, error: { kind: 'not-found' } });
    });
  });
});
