import { afterEach, describe, expect, test } from 'bun:test';
import { createApp } from '../src/app.ts';
import { OpinionsStore } from '../src/store.ts';
import { makeTestRepository } from './helpers.ts';

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

function setup(options: Parameters<typeof createApp>[1] = { rateLimit: false, repoUrl: null }) {
  const repository = makeTestRepository();
  cleanups.push(repository.cleanup);
  const store = new OpinionsStore(repository.root, {
    now: () => new Date('2026-12-15T10:00:00.000Z'),
  });
  store.createTake({
    slug: 'first-take',
    title: 'First take',
    body: 'A **strong** take.\n\n<script>alert("take")</script>',
  });
  const app = createApp(store, options);
  return { repository, store, app };
}

function formBody(values: Record<string, string>): string {
  return new URLSearchParams(values).toString();
}

describe('opinions web app', () => {
  test('renders the home page and a take with sanitized markdown', async () => {
    const { app } = setup();

    const home = await app(new Request('http://example.test/'));
    expect(home.status).toBe(200);
    const homeHtml = await home.text();
    expect(homeHtml).toContain('First take');
    expect(homeHtml).toContain('V0.1.0');

    const response = await app(new Request('http://example.test/t/first-take'));
    expect(response.status).toBe(200);
    expect(response.headers.get('content-security-policy')).toContain("default-src 'none'");
    const html = await response.text();
    expect(html).toContain('<strong>strong</strong>');
    expect(html).not.toContain('<script>alert');
    expect(html).toContain('V0.1.0');
  });

  test('turns a form comment into a commit and renders it escaped', async () => {
    const { app, repository, store } = setup();
    const before = repository.git(['rev-list', '--count', 'HEAD']);

    const response = await app(
      new Request('http://example.test/t/first-take/comments', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: formBody({
          author: 'Grace Hopper',
          body: '<script>alert(1)</script>\n\nSecond paragraph',
          takeVersion: 'V0.1.0',
        }),
      }),
    );

    expect(response.status).toBe(303);
    const location = response.headers.get('location') ?? '';
    expect(location).toMatch(/^\/t\/first-take\/v\/V0\.1\.0#comment-[a-f0-9]{16}$/);
    const id = location.split('#comment-')[1]!;
    expect(repository.git(['rev-list', '--count', 'HEAD'])).toBe(
      String(Number(before) + 1),
    );
    expect(store.verify().ok).toBe(true);

    const page = await app(new Request('http://example.test/t/first-take/v/V0.1.0'));
    const html = await page.text();
    expect(html).toContain('Grace Hopper');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain(`id="comment-${id}"`);
  });

  test('supports the JSON comment API and reports invalid comments', async () => {
    const { app, repository } = setup();
    const before = repository.git(['rev-list', '--count', 'HEAD']);

    const created = await app(
      new Request('http://example.test/api/takes/first-take/comments', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ author: 'Ada', body: 'Through the API.' }),
      }),
    );
    expect(created.status).toBe(201);
    const payload = (await created.json()) as {
      comment: { id: string; takeVersion: string; commit: string };
    };
    expect(payload.comment.takeVersion).toBe('V0.1.0');
    expect(payload.comment.commit).toMatch(/^[a-f0-9]{40}$/);
    expect(repository.git(['rev-list', '--count', 'HEAD'])).toBe(
      String(Number(before) + 1),
    );

    const rejected = await app(
      new Request('http://example.test/api/takes/first-take/comments', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ author: '', body: 'Missing a name.' }),
      }),
    );
    expect(rejected.status).toBe(400);
    expect(((await rejected.json()) as { error: string }).error).toContain('author');
    expect(repository.git(['rev-list', '--count', 'HEAD'])).toBe(
      String(Number(before) + 1),
    );
  });

  test('re-renders the form with a validation error and keeps the draft', async () => {
    const { app } = setup();
    const response = await app(
      new Request('http://example.test/t/first-take/comments', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: formBody({ author: '', body: 'Keep this draft.', takeVersion: 'V0.1.0' }),
      }),
    );
    expect(response.status).toBe(400);
    const html = await response.text();
    expect(html).toContain('author is required');
    expect(html).toContain('Keep this draft.');
    expect(html).toContain('role="alert"');
  });

  test('shows reply context and older-version notices', async () => {
    const { app, store } = setup();
    const comment = store.addComment('first-take', { author: 'Ada', body: 'First.' });
    store.reviseTake('first-take', { title: 'First take, revised', body: 'Version two.' });

    const html = await (
      await app(new Request(`http://example.test/t/first-take?replyTo=${comment.id}`))
    ).text();
    expect(html).toContain('Replying to');
    expect(html).toContain(`name="replyTo" value="${comment.id}"`);

    const old = await (
      await app(new Request('http://example.test/t/first-take/v/V0.1.0'))
    ).text();
    expect(old).toContain('You are reading');
    expect(old).toContain('/t/first-take');
    expect(old).toContain('V0.1.1');
  });

  test('rate limits comment submissions per client address', async () => {
    const { store } = setup();
    const app = createApp(store, {
      rateLimit: { limit: 1, windowMs: 60_000 },
      repoUrl: null,
    });
    const request = () =>
      new Request('http://example.test/api/takes/first-take/comments', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ author: 'Ada', body: 'A comment.' }),
      });

    expect((await app(request(), '203.0.113.7')).status).toBe(201);
    const limited = await app(request(), '203.0.113.7');
    expect(limited.status).toBe(429);
    expect(limited.headers.get('retry-after')).toBeTruthy();
  });

  test('serves styles and rejects unknown routes', async () => {
    const { app } = setup();
    const css = await app(new Request('http://example.test/style.css'));
    expect(css.status).toBe(200);
    expect(css.headers.get('content-type')).toContain('text/css');
    expect(await css.text()).toContain('--serif');

    const missing = await app(new Request('http://example.test/nope'));
    expect(missing.status).toBe(404);
    const apiMissing = await app(new Request('http://example.test/api/nope'));
    expect(apiMissing.status).toBe(404);
  });
});
