import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { OpinionsStore } from '../src/store.ts';
import { makeTestRepository } from './helpers.ts';

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

function setup(options: { now?: () => Date; push?: boolean; remote?: string } = {}) {
  const repository = makeTestRepository();
  cleanups.push(repository.cleanup);
  const store = new OpinionsStore(repository.root, options);
  return { repository, store };
}

describe('OpinionsStore', () => {
  test('publishes a take version as one commit', () => {
    const { repository, store } = setup({ now: () => new Date('2026-12-15T10:00:00.000Z') });

    const take = store.createTake({
      slug: 'first-take',
      title: 'First take',
      body: 'Hello **world**.',
    });

    expect(take.version).toBe('V0.1.0');
    expect(take.previous).toBeNull();
    expect(take.createdAt).toBe('2026-12-15T10:00:00.000Z');

    const changed = repository
      .git(['show', '--name-only', '--format=', 'HEAD'])
      .split('\n')
      .filter(Boolean)
      .sort();
    expect(changed).toEqual([
      'takes/first-take/versions/V0.1.0.json',
      'takes/first-take/versions/V0.1.0.md',
    ]);
    expect(repository.git(['log', '-1', '--format=%s'])).toBe('take(first-take): publish V0.1.0');

    const detail = store.getTake('first-take');
    expect(detail.versions).toHaveLength(1);
    expect(detail.latest.body).toBe('Hello **world**.');
    expect(detail.latest.commit).toBe(take.commit);
    expect(detail.comments).toEqual([]);
    expect(store.verify()).toEqual({ ok: true, problems: [] });
  });

  test('revises a take by appending an immutable version', () => {
    const { repository, store } = setup();
    store.createTake({ slug: 'first-take', title: 'First take', body: 'Version one.' });

    const revised = store.reviseTake('first-take', {
      title: 'First take, revised',
      body: 'Version two.',
    });

    expect(revised.version).toBe('V0.1.1');
    expect(revised.previous).toBe('V0.1.0');
    const detail = store.getTake('first-take');
    expect(detail.versions.map((version) => version.version)).toEqual(['V0.1.0', 'V0.1.1']);
    expect(detail.latest.title).toBe('First take, revised');
    expect(detail.latest.body).toBe('Version two.');
    expect(detail.versions[0]!.body).toBe('Version one.');
    expect(repository.git(['log', '--format=%s', '--', 'takes/first-take/versions'])).toBe(
      'take(first-take): revise to V0.1.1\ntake(first-take): publish V0.1.0',
    );
    expect(store.verify().ok).toBe(true);
  });

  test('turns every comment into its own commit', () => {
    const { repository, store } = setup();
    store.createTake({ slug: 'first-take', title: 'First take', body: 'Version one.' });

    const comment = store.addComment('first-take', {
      author: 'Ada Lovelace',
      body: 'A comment with <script>alert(1)</script> in it.',
    });

    expect(comment.takeVersion).toBe('V0.1.0');
    const changed = repository
      .git(['show', '--name-only', '--format=', 'HEAD'])
      .split('\n')
      .filter(Boolean);
    expect(changed).toEqual([`takes/first-take/comments/${comment.id}.json`]);
    expect(repository.git(['log', '-1', '--format=%s'])).toBe(`comment(first-take): ${comment.id}`);
    expect(repository.git(['log', '-1', '--format=%an'])).toBe('Ada Lovelace');
    expect(repository.git(['log', '-1', '--format=%cn'])).toBe('opinions');

    const detail = store.getTake('first-take');
    expect(detail.comments).toHaveLength(1);
    expect(detail.comments[0]!.commit).toBe(comment.commit);
    expect(detail.comments[0]!.body).toBe(comment.body);
    expect(store.verify()).toEqual({ ok: true, problems: [] });
  });

  test('supports replies and rejects missing reply targets', () => {
    const { store } = setup();
    store.createTake({ slug: 'first-take', title: 'First take', body: 'Version one.' });
    const first = store.addComment('first-take', { author: 'Ada', body: 'First.' });
    const reply = store.addComment('first-take', {
      author: 'Bob',
      body: 'A reply.',
      replyTo: first.id,
    });

    expect(reply.replyTo).toBe(first.id);
    expect(store.getTake('first-take').comments.map((comment) => comment.id)).toEqual([
      first.id,
      reply.id,
    ]);
    expect(() =>
      store.addComment('first-take', {
        author: 'Bob',
        body: 'Broken.',
        replyTo: 'ffffffffffffffff',
      }),
    ).toThrow(/replyTo does not match/);
    expect(store.verify().ok).toBe(true);
  });

  test('rejects invalid input and conflicting versions', () => {
    const { store } = setup();
    expect(() => store.createTake({ slug: 'Bad Slug', title: 'x', body: 'y' })).toThrow();
    expect(() => store.createTake({ slug: 'first-take', title: '', body: 'y' })).toThrow();
    store.createTake({ slug: 'first-take', title: 'First take', body: 'Version one.' });
    expect(() => store.createTake({ slug: 'first-take', title: 'Again', body: 'Version two.' })).toThrow(
      /already exists/,
    );
    expect(() => store.reviseTake('first-take', { title: 'First take', body: 'Version one.' })).toThrow();
    expect(() =>
      store.reviseTake('first-take', { body: 'Version two.', version: 'V0.1.0' }),
    ).toThrow(/must be greater/);
    expect(() => store.addComment('first-take', { author: 'Ada', body: '   ' })).toThrow();
    expect(() => store.addComment('missing', { author: 'Ada', body: 'Hi.' })).toThrow(/not found/);
  });

  test('verifies that published files were never rewritten', () => {
    const { repository, store } = setup();
    store.createTake({ slug: 'first-take', title: 'First take', body: 'Version one.' });

    const bodyPath = join(repository.root, 'takes/first-take/versions/V0.1.0.md');
    writeFileSync(bodyPath, 'Rewritten.\n');
    expect(store.verify().ok).toBe(false);

    repository.git(['add', 'takes/first-take/versions/V0.1.0.md']);
    repository.git(['commit', '-m', 'rewrite published body']);
    const result = store.verify();
    expect(result.ok).toBe(false);
    expect(result.problems.join('\n')).toMatch(/exactly one commit/);
  });

  test('pushes new commits when push is enabled', () => {
    const repository = makeTestRepository();
    const remote = mkdtempSync(join(tmpdir(), 'opinions-remote-'));
    cleanups.push(repository.cleanup);
    cleanups.push(() => rmSync(remote, { recursive: true, force: true }));
    const init = spawnSync('git', ['init', '--bare', remote], { encoding: 'utf8' });
    expect(init.status).toBe(0);
    repository.git(['remote', 'add', 'origin', remote]);
    const store = new OpinionsStore(repository.root, { push: true });

    const take = store.createTake({ slug: 'pushed-take', title: 'Pushed take', body: 'Pushed.' });

    const remoteHead = spawnSync('git', ['--git-dir', remote, 'rev-parse', 'refs/heads/main'], {
      encoding: 'utf8',
    });
    expect(remoteHead.status).toBe(0);
    expect(remoteHead.stdout.trim()).toBe(take.commit);
  });
});
