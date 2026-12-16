import { isArrayBuffer, isNullOrUndefined, isString } from '@sindresorhus/is';
import { HttpBase } from './http.ts';
import type { HttpMethod, HttpOptions } from './types.ts';

function toAbortError(signal: AbortSignal): Error {
  return signal.reason instanceof Error
    ? signal.reason
    : new DOMException('The operation was aborted.', 'AbortError');
}

export class TangledHttp extends HttpBase {
  constructor(hostType?: string, options?: HttpOptions) {
    // The AT Protocol app password is only valid for PDS login, never for
    // appview or knot XRPC endpoints: Bobbin rejects hostRules-derived Basic
    // auth with 401. Authenticated knot writes set an explicit
    // `Authorization: Bearer` service-auth header per request instead, which
    // still applies when `noAuth` is set.
    super(hostType ?? 'tangled', { noAuth: true, ...options });
  }

  async fetch(
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> {
    const isRequest = input instanceof Request;
    const url = isRequest ? input.url : input.toString();
    const requestMethod = isRequest ? input.method : 'GET';
    const method = (init?.method ?? requestMethod).toLowerCase() as HttpMethod;
    const headers = new Headers(isRequest ? input.headers : undefined);
    if (init?.headers) {
      const initHeaders = new Headers(init.headers);
      for (const [key, value] of initHeaders) {
        headers.set(key, value);
      }
    }

    const requestSignal = isRequest ? input.signal : undefined;
    const signal = init?.signal ?? requestSignal;
    if (signal?.aborted) {
      throw toAbortError(signal);
    }

    const requestRedirect = isRequest ? input.redirect : undefined;
    const redirect = init?.redirect ?? requestRedirect;
    const followRedirect =
      redirect === 'manual' || redirect === 'error' ? false : undefined;

    let body: string | Uint8Array | undefined;
    const initBody = init?.body;
    if (!isNullOrUndefined(initBody)) {
      if (isString(initBody)) {
        body = initBody;
      } else if (initBody instanceof URLSearchParams) {
        body = initBody.toString();
        if (!headers.has('content-type')) {
          headers.set(
            'content-type',
            'application/x-www-form-urlencoded;charset=UTF-8',
          );
        }
      } else if (isArrayBuffer(initBody)) {
        body = new Uint8Array(initBody);
      } else if (ArrayBuffer.isView(initBody)) {
        body = new Uint8Array(
          initBody.buffer,
          initBody.byteOffset,
          initBody.byteLength,
        );
      } else {
        body = await new Response(initBody).bytes();
      }
    } else if (initBody === undefined && isRequest && input.body !== null) {
      body = new Uint8Array(await input.arrayBuffer());
    }

    const flatHeaders: Record<string, string> = {};
    for (const [key, value] of headers) {
      flatHeaders[key.toLowerCase()] = value;
    }

    let res;
    try {
      res = await this.getBuffer(url, {
        throwHttpErrors: false,
        memCache: false,
        method,
        headers: flatHeaders,
        ...(body === undefined ? {} : { body }),
        ...(signal ? { signal } : {}),
        ...(followRedirect === false ? { followRedirect: false } : {}),
      } as HttpOptions);
    } catch (err) {
      if (signal?.aborted) {
        throw toAbortError(signal);
      }
      throw err;
    }

    const resHeaders = new Headers();
    for (const [key, value] of Object.entries(res.headers)) {
      if (value === undefined) {
        continue;
      }
      if (Array.isArray(value)) {
        for (const val of value) {
          resHeaders.append(key, val);
        }
      } else {
        resHeaders.set(key, value);
      }
    }

    const nullBody =
      [204, 205, 304].includes(res.statusCode) || method === 'head';
    if (redirect === 'error' && res.statusCode >= 300 && res.statusCode < 400) {
      throw new TypeError('Unexpected redirect');
    }
    return new Response(nullBody ? null : new Uint8Array(res.body), {
      status: res.statusCode,
      headers: resHeaders,
    });
  }
}
