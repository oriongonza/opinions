import { notFound, OpinionsError, validationError } from './errors.ts';
import { CSS, renderErrorPage, renderHome, renderTakePage } from './render.ts';
import type { CommentDraft, TakePageOptions } from './render.ts';
import type { OpinionsStore } from './store.ts';
import type { Comment, TakeDetail, TakeSummary, TakeVersion } from './types.ts';
import { isCommentId } from './validate.ts';

const BODY_LIMIT = 32 * 1024;
const HTML_CSP = [
  "default-src 'none'",
  "style-src 'self'",
  "img-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

const COMMON_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
};

export interface RateLimitOptions {
  limit: number;
  windowMs: number;
}

export interface AppOptions {
  rateLimit?: RateLimitOptions | false;
  trustProxy?: boolean;
  repoUrl?: string | null;
}

type Handler = (request: Request, clientIp?: string) => Promise<Response>;

interface RateBucket {
  start: number;
  count: number;
}

function htmlResponse(
  html: string,
  status = 200,
  extraHeaders: Record<string, string> = {},
): Response {
  return new Response(html, {
    status,
    headers: {
      ...COMMON_HEADERS,
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': HTML_CSP,
      'Cache-Control': 'no-store',
      ...extraHeaders,
    },
  });
}

function jsonResponse(
  value: unknown,
  status = 200,
  extraHeaders: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      ...COMMON_HEADERS,
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...extraHeaders,
    },
  });
}

function methodNotAllowed(api: boolean): Response {
  const headers = { Allow: 'GET, POST' };
  if (api) return jsonResponse({ error: 'method not allowed' }, 405, headers);
  return new Response('Method not allowed', {
    status: 405,
    headers: {
      ...COMMON_HEADERS,
      'Content-Type': 'text/plain; charset=utf-8',
      ...headers,
    },
  });
}

async function readBody(request: Request): Promise<string> {
  const declared = request.headers.get('content-length');
  if (declared !== null && Number(declared) > BODY_LIMIT) {
    throw new OpinionsError('request body is too large', 413);
  }
  if (!request.body) return '';
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > BODY_LIMIT) {
        await reader.cancel();
        throw new OpinionsError('request body is too large', 413);
      }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
  } finally {
    reader.releaseLock();
  }
  return text;
}

function contentType(request: Request): string {
  return request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() ?? '';
}

function requiredString(value: unknown, field: string): string {
  if (typeof value !== 'string') throw validationError(`${field} must be a string`);
  return value;
}

function optionalString(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw validationError(`${field} must be a string`);
  return value;
}

function parseCommentFields(fields: Record<string, unknown>, allowHoneypot: boolean): {
  author: string;
  body: string;
  replyTo: string | undefined;
  takeVersion: string | undefined;
  honeypot: string;
} {
  const honeypot = allowHoneypot ? optionalString(fields.website, 'website') ?? '' : '';
  return {
    author: requiredString(fields.author, 'author'),
    body: requiredString(fields.body, 'body'),
    replyTo: optionalString(fields.replyTo, 'replyTo'),
    takeVersion: optionalString(fields.takeVersion, 'takeVersion'),
    honeypot,
  };
}

export function createApp(store: OpinionsStore, options: AppOptions = {}): Handler {
  const repoUrl = options.repoUrl === undefined ? store.repoWebUrl() : options.repoUrl;
  const rateLimit = options.rateLimit === undefined ? { limit: 20, windowMs: 10 * 60 * 1000 } : options.rateLimit;
  const buckets = new Map<string, RateBucket>();

  const checkRateLimit = (request: Request, clientIp?: string): { retryAfter?: number } => {
    if (!rateLimit || rateLimit.limit <= 0) return {};
    const forwarded = options.trustProxy
      ? request.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
      : undefined;
    const ip = forwarded || clientIp;
    if (!ip) return {};
    const now = Date.now();
    let bucket = buckets.get(ip);
    if (!bucket || now - bucket.start >= rateLimit.windowMs) {
      bucket = { start: now, count: 0 };
      buckets.set(ip, bucket);
    }
    if (bucket.count >= rateLimit.limit) {
      return { retryAfter: Math.max(1, Math.ceil((bucket.start + rateLimit.windowMs - now) / 1000)) };
    }
    bucket.count += 1;
    if (buckets.size > 1024) {
      for (const [key, candidate] of buckets) {
        if (now - candidate.start >= rateLimit.windowMs) buckets.delete(key);
      }
    }
    return {};
  };

  const tooMany = (retryAfter: number, api: boolean): Response => {
    const message = `Too many comments. Try again in ${retryAfter} seconds.`;
    const headers = { 'Retry-After': String(retryAfter) };
    if (api) return jsonResponse({ error: message }, 429, headers);
    return htmlResponse(renderErrorPage(429, message, repoUrl), 429, headers);
  };

  const handle = async (request: Request, clientIp?: string): Promise<Response> => {
    const url = new URL(request.url);
    const pathname = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, '') : url.pathname;
    const method = request.method;
    const api = pathname.startsWith('/api/');

    if (method === 'POST' && pathname === '/api/takes') {
      return jsonResponse({ error: 'method not allowed' }, 405, { Allow: 'GET' });
    }

    if (method === 'GET') {
      if (pathname === '/') {
        return htmlResponse(renderHome(store.listTakes(), repoUrl));
      }
      if (pathname === '/style.css') {
        return new Response(CSS, {
          status: 200,
          headers: {
            ...COMMON_HEADERS,
            'Content-Type': 'text/css; charset=utf-8',
            'Cache-Control': 'public, max-age=3600',
          },
        });
      }
      if (pathname === '/health') {
        return jsonResponse({ ok: true });
      }
      if (pathname === '/api/takes') {
        const takes: TakeSummary[] = store.listTakes();
        return jsonResponse({ takes });
      }

      const apiTakeMatch = /^\/api\/takes\/([a-z0-9]+(?:-[a-z0-9]+)*)$/.exec(pathname);
      if (apiTakeMatch) {
        return jsonResponse(store.getTake(apiTakeMatch[1]!));
      }

      const takeVersionMatch =
        /^\/t\/([a-z0-9]+(?:-[a-z0-9]+)*)\/v\/(V(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))$/.exec(
          pathname,
        );
      if (takeVersionMatch) {
        const take = store.getTake(takeVersionMatch[1]!);
        const version = take.versions.find((candidate) => candidate.version === takeVersionMatch[2]);
        if (!version) throw notFound(`take ${take.slug} has no version ${takeVersionMatch[2]}`);
        const replyTo = url.searchParams.get('replyTo');
        return htmlResponse(
          renderTakePage(take, version, {
            repoUrl,
            replyTo: replyTo !== null && isCommentId(replyTo) ? replyTo : null,
          }),
        );
      }

      const takeMatch = /^\/t\/([a-z0-9]+(?:-[a-z0-9]+)*)$/.exec(pathname);
      if (takeMatch) {
        const take = store.getTake(takeMatch[1]!);
        const replyTo = url.searchParams.get('replyTo');
        return htmlResponse(
          renderTakePage(take, take.latest, {
            repoUrl,
            replyTo: replyTo !== null && isCommentId(replyTo) ? replyTo : null,
          }),
        );
      }

      if (
        /^\/t\/[a-z0-9]+(?:-[a-z0-9]+)*\/comments$/.test(pathname) ||
        /^\/api\/takes\/[a-z0-9]+(?:-[a-z0-9]+)*\/comments$/.test(pathname)
      ) {
        return methodNotAllowed(api);
      }
    }

    if (method === 'POST') {
      const formMatch = /^\/t\/([a-z0-9]+(?:-[a-z0-9]+)*)\/comments$/.exec(pathname);
      if (formMatch) {
        const slug = formMatch[1]!;
        const limited = checkRateLimit(request, clientIp);
        if (limited.retryAfter !== undefined) return tooMany(limited.retryAfter, false);
        const take = store.getTake(slug);
        if (contentType(request) !== 'application/x-www-form-urlencoded') {
          throw new OpinionsError('form submissions must use application/x-www-form-urlencoded', 415);
        }
        const form = new URLSearchParams(await readBody(request));
        const fields = {
          author: form.get('author') ?? '',
          body: form.get('body') ?? '',
          replyTo: form.get('replyTo') ?? undefined,
          takeVersion: form.get('takeVersion') ?? undefined,
          website: form.get('website') ?? '',
        };
        const parsed = parseCommentFields(fields, true);
        const requestedVersion = parsed.takeVersion;
        const viewVersion =
          take.versions.find((version) => version.version === requestedVersion) ?? take.latest;
        if (parsed.honeypot.length > 0) {
          return new Response(null, {
            status: 303,
            headers: { ...COMMON_HEADERS, Location: `/t/${slug}/v/${viewVersion.version}#comments` },
          });
        }
        try {
          const comment = store.addComment(slug, {
            author: parsed.author,
            body: parsed.body,
            replyTo: parsed.replyTo,
            takeVersion: parsed.takeVersion,
          });
          return new Response(null, {
            status: 303,
            headers: {
              ...COMMON_HEADERS,
              Location: `/t/${slug}/v/${comment.takeVersion}#comment-${comment.id}`,
            },
          });
        } catch (error) {
          if (error instanceof OpinionsError && error.status === 400) {
            const draft: CommentDraft = {
              author: parsed.author,
              body: parsed.body,
              replyTo: parsed.replyTo ?? null,
              takeVersion: viewVersion.version,
            };
            return htmlResponse(
              renderTakePage(take, viewVersion, {
                repoUrl,
                error: error.message,
                draft,
                replyTo: draft.replyTo,
              }),
              400,
            );
          }
          throw error;
        }
      }

      const apiCommentMatch = /^\/api\/takes\/([a-z0-9]+(?:-[a-z0-9]+)*)\/comments$/.exec(pathname);
      if (apiCommentMatch) {
        const slug = apiCommentMatch[1]!;
        const limited = checkRateLimit(request, clientIp);
        if (limited.retryAfter !== undefined) return tooMany(limited.retryAfter, true);
        if (contentType(request) !== 'application/json') {
          throw new OpinionsError('JSON requests must use application/json', 415);
        }
        let value: unknown;
        try {
          value = JSON.parse(await readBody(request)) as unknown;
        } catch (error) {
          if (error instanceof OpinionsError) throw error;
          throw validationError('request body must be valid JSON');
        }
        if (typeof value !== 'object' || value === null || Array.isArray(value)) {
          throw validationError('request body must be a JSON object');
        }
        const parsed = parseCommentFields(value as Record<string, unknown>, false);
        const comment: Comment = store.addComment(slug, {
          author: parsed.author,
          body: parsed.body,
          replyTo: parsed.replyTo,
          takeVersion: parsed.takeVersion,
        });
        return jsonResponse(
          { comment },
          201,
          { Location: `/t/${slug}/v/${comment.takeVersion}#comment-${comment.id}` },
        );
      }
    }

    if (api) return jsonResponse({ error: 'not found' }, 404);
    if (pathname.startsWith('/t/') && method !== 'GET' && method !== 'POST') {
      return methodNotAllowed(false);
    }
    return htmlResponse(renderErrorPage(404, 'There is nothing at this address.', repoUrl), 404);
  };

  return async (request: Request, clientIp?: string): Promise<Response> => {
    const url = new URL(request.url);
    const api = url.pathname.startsWith('/api/');
    try {
      return await handle(request, clientIp);
    } catch (error) {
      if (error instanceof OpinionsError) {
        if (error.status >= 500) console.error(error);
        const message =
          error.status >= 500 ? 'The server could not complete this request.' : error.message;
        if (api) return jsonResponse({ error: message }, error.status);
        return htmlResponse(renderErrorPage(error.status, message, repoUrl), error.status);
      }
      console.error(error);
      if (api) return jsonResponse({ error: 'internal server error' }, 500);
      return htmlResponse(
        renderErrorPage(500, 'The server could not complete this request.', repoUrl),
        500,
      );
    }
  };
}

export type { TakePageOptions, TakeVersion, TakeDetail };
