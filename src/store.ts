import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { badGateway, conflict, notFound, storeError, validationError } from './errors.ts';
import { changedFiles, runGit, tryGit, webUrlFromRemote } from './git.ts';
import {
  COMMENT_SCHEMA,
  TAKE_SCHEMA,
  type AddCommentInput,
  type Comment,
  type CommentFile,
  type CreateTakeInput,
  type ReviseTakeInput,
  type TakeDetail,
  type TakeSummary,
  type TakeVersion,
  type TakeVersionFile,
  type VerificationResult,
} from './types.ts';
import {
  bumpVersion,
  compareVersions,
  isCommentId,
  makeCommentId,
  normalizeAuthor,
  normalizeCommentBody,
  normalizeCommentId,
  normalizeSlug,
  normalizeTakeBody,
  normalizeTitle,
  normalizeVersion,
  parseVersion,
} from './validate.ts';

const DEFAULT_SERVICE_EMAIL = 'comments@opinions.invalid';

export interface StoreOptions {
  /** Injectable clock; defaults to the wall clock. */
  now?: () => Date;
  /** Push every new commit to the remote after creating it. */
  push?: boolean;
  /** Git remote used by push and by repoWebUrl(). */
  remote?: string;
  /** Committer name recorded on comment commits. */
  serviceName?: string;
  /** Author/committer email recorded on comment commits. */
  serviceEmail?: string;
}

function invalidStored(label: string, message: string): never {
  throw storeError(`invalid ${label}: ${message}`);
}

function validateTakeVersionValue(
  value: unknown,
  slug: string,
  fileVersion: string,
): TakeVersionFile {
  const label = `take version ${slug}@${fileVersion}`;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    invalidStored(label, 'not an object');
  }
  const raw = value as Record<string, unknown>;
  if (raw.schema !== TAKE_SCHEMA) invalidStored(label, `schema must be ${TAKE_SCHEMA}`);
  if (raw.slug !== slug) invalidStored(label, 'slug does not match its directory');
  if (typeof raw.version !== 'string') invalidStored(label, 'version must be a string');
  try {
    parseVersion(raw.version);
  } catch {
    invalidStored(label, 'version must look like V0.1.0');
  }
  if (raw.version !== fileVersion) invalidStored(label, 'version does not match its filename');
  if (typeof raw.title !== 'string' || raw.title.length === 0) {
    invalidStored(label, 'title must be a non-empty string');
  }
  if (raw.previous !== null && typeof raw.previous !== 'string') {
    invalidStored(label, 'previous must be null or a version string');
  }
  if (typeof raw.previous === 'string') {
    try {
      parseVersion(raw.previous);
    } catch {
      invalidStored(label, 'previous must look like V0.1.0');
    }
  }
  if (typeof raw.createdAt !== 'string' || Number.isNaN(Date.parse(raw.createdAt))) {
    invalidStored(label, 'createdAt must be an ISO timestamp');
  }
  return value as TakeVersionFile;
}

function validateCommentValue(value: unknown, slug: string, fileId: string): CommentFile {
  const label = `comment ${slug}/${fileId}`;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    invalidStored(label, 'not an object');
  }
  const raw = value as Record<string, unknown>;
  if (raw.schema !== COMMENT_SCHEMA) invalidStored(label, `schema must be ${COMMENT_SCHEMA}`);
  if (typeof raw.id !== 'string' || raw.id !== fileId || !isCommentId(raw.id)) {
    invalidStored(label, 'id must match its filename');
  }
  if (raw.take !== slug) invalidStored(label, 'take does not match its directory');
  if (typeof raw.takeVersion !== 'string') invalidStored(label, 'takeVersion must be a string');
  try {
    parseVersion(raw.takeVersion);
  } catch {
    invalidStored(label, 'takeVersion must look like V0.1.0');
  }
  if (typeof raw.author !== 'string' || raw.author.length === 0) {
    invalidStored(label, 'author must be a non-empty string');
  }
  if (typeof raw.body !== 'string' || raw.body.length === 0) {
    invalidStored(label, 'body must be a non-empty string');
  }
  if (raw.replyTo !== null && typeof raw.replyTo !== 'string') {
    invalidStored(label, 'replyTo must be null or a comment id');
  }
  if (typeof raw.replyTo === 'string' && !isCommentId(raw.replyTo)) {
    invalidStored(label, 'replyTo must be null or a comment id');
  }
  if (typeof raw.createdAt !== 'string' || Number.isNaN(Date.parse(raw.createdAt))) {
    invalidStored(label, 'createdAt must be an ISO timestamp');
  }
  return value as CommentFile;
}

function samePathSet(left: string[], right: string[]): boolean {
  const a = [...left].sort();
  const b = [...right].sort();
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

export class OpinionsStore {
  readonly root: string;

  readonly #now: () => Date;
  readonly #push: boolean;
  readonly #remote: string;
  readonly #serviceName: string;
  readonly #serviceEmail: string;

  constructor(root: string, options: StoreOptions = {}) {
    this.root = resolve(root);
    if (!existsSync(this.root)) {
      throw storeError(`repository root does not exist: ${this.root}`);
    }
    this.#now = options.now ?? (() => new Date());
    this.#push = options.push ?? false;
    this.#remote = options.remote ?? 'origin';
    this.#serviceName = options.serviceName ?? 'opinions';
    this.#serviceEmail = options.serviceEmail ?? DEFAULT_SERVICE_EMAIL;
  }

  listTakes(): TakeSummary[] {
    const takesDir = this.path('takes');
    if (!existsSync(takesDir)) return [];
    const summaries: TakeSummary[] = [];
    for (const entry of readdirSync(takesDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      let slug: string;
      try {
        slug = normalizeSlug(entry.name);
      } catch {
        continue;
      }
      const versions = this.readVersionMetas(slug);
      const latest = versions[versions.length - 1]!;
      summaries.push({
        slug,
        title: latest.title,
        latest: latest.version,
        latestCreatedAt: latest.createdAt,
        versionCount: versions.length,
        commentCount: this.countCommentFiles(slug),
      });
    }
    summaries.sort(
      (left, right) =>
        right.latestCreatedAt.localeCompare(left.latestCreatedAt) ||
        left.slug.localeCompare(right.slug),
    );
    return summaries;
  }

  getTake(slug: string): TakeDetail {
    const safeSlug = normalizeSlug(slug);
    const versions = this.readVersionData(safeSlug);
    const latest = versions[versions.length - 1]!;
    return {
      slug: safeSlug,
      versions,
      latest,
      comments: this.readComments(safeSlug),
    };
  }

  createTake(input: CreateTakeInput): TakeVersion {
    const slug = normalizeSlug(input.slug);
    const title = normalizeTitle(input.title);
    const body = normalizeTakeBody(input.body);
    const version = normalizeVersion(input.version ?? 'V0.1.0');
    if (existsSync(this.path(`takes/${slug}`))) {
      throw conflict(`take already exists: ${slug}`);
    }
    this.requireIdentity();
    const createdAt = this.nowIso();
    const meta = this.writeVersionFiles(slug, version, title, body, null, createdAt);
    const jsonRel = `takes/${slug}/versions/${version}.json`;
    const mdRel = `takes/${slug}/versions/${version}.md`;
    let commit: string;
    try {
      commit = this.commitPaths([jsonRel, mdRel], `take(${slug}): publish ${version}`);
    } catch (error) {
      this.unstagePaths([jsonRel, mdRel]);
      this.removeFiles([jsonRel, mdRel]);
      this.pruneEmptyDirectories([`takes/${slug}/versions`, `takes/${slug}`]);
      throw error;
    }
    this.pushIfNeeded(commit);
    return { ...meta, body, commit };
  }

  reviseTake(slug: string, input: ReviseTakeInput): TakeVersion {
    const safeSlug = normalizeSlug(slug);
    const versions = this.readVersionData(safeSlug);
    const latest = versions[versions.length - 1]!;
    const title = input.title === undefined ? latest.title : normalizeTitle(input.title);
    const body = input.body === undefined ? latest.body : normalizeTakeBody(input.body);
    if (title === latest.title && body === latest.body) {
      throw validationError('a revision must change the title or the body');
    }
    const version =
      input.version === undefined ? bumpVersion(latest.version, 'patch') : normalizeVersion(input.version);
    if (compareVersions(version, latest.version) <= 0) {
      throw validationError(`version must be greater than ${latest.version}`);
    }
    if (
      existsSync(this.path(`takes/${safeSlug}/versions/${version}.json`)) ||
      existsSync(this.path(`takes/${safeSlug}/versions/${version}.md`))
    ) {
      throw conflict(`take ${safeSlug} already has version ${version}`);
    }
    this.requireIdentity();
    const createdAt = this.nowIso();
    const meta = this.writeVersionFiles(
      safeSlug,
      version,
      title,
      body,
      latest.version,
      createdAt,
    );
    const jsonRel = `takes/${safeSlug}/versions/${version}.json`;
    const mdRel = `takes/${safeSlug}/versions/${version}.md`;
    let commit: string;
    try {
      commit = this.commitPaths([jsonRel, mdRel], `take(${safeSlug}): revise to ${version}`);
    } catch (error) {
      this.unstagePaths([jsonRel, mdRel]);
      this.removeFiles([jsonRel, mdRel]);
      throw error;
    }
    this.pushIfNeeded(commit);
    return { ...meta, body, commit };
  }

  addComment(slug: string, input: AddCommentInput): Comment {
    const safeSlug = normalizeSlug(slug);
    const author = normalizeAuthor(input.author);
    const body = normalizeCommentBody(input.body);
    const versions = this.readVersionData(safeSlug);
    const latest = versions[versions.length - 1]!;
    let takeVersion = latest.version;
    if (input.takeVersion !== undefined) {
      takeVersion = normalizeVersion(input.takeVersion);
      if (!versions.some((version) => version.version === takeVersion)) {
        throw validationError(`take ${safeSlug} has no version ${takeVersion}`);
      }
    }
    let replyTo: string | null = null;
    if (input.replyTo !== undefined && input.replyTo !== null && input.replyTo !== '') {
      replyTo = normalizeCommentId(input.replyTo);
      if (!this.readComments(safeSlug).some((comment) => comment.id === replyTo)) {
        throw validationError('replyTo does not match a comment on this take');
      }
    }

    let id = '';
    let rel = '';
    for (let attempt = 0; attempt < 8; attempt++) {
      const candidate = makeCommentId();
      const candidateRel = `takes/${safeSlug}/comments/${candidate}.json`;
      if (!existsSync(this.path(candidateRel))) {
        id = candidate;
        rel = candidateRel;
        break;
      }
    }
    if (id === '') throw storeError('could not allocate a comment id');

    const createdAt = this.nowIso();
    const file: CommentFile = {
      schema: COMMENT_SCHEMA,
      id,
      take: safeSlug,
      takeVersion,
      author,
      body,
      replyTo,
      createdAt,
    };
    mkdirSync(this.path(`takes/${safeSlug}/comments`), { recursive: true });
    try {
      writeFileSync(this.path(rel), `${JSON.stringify(file, null, 2)}\n`, {
        encoding: 'utf8',
        flag: 'wx',
      });
    } catch (error) {
      throw storeError(`could not write comment ${id}: ${(error as Error).message}`);
    }

    let commit: string;
    try {
      commit = this.commitPaths(
        [rel],
        `comment(${safeSlug}): ${id}\n\ntake-version: ${takeVersion}`,
        {
          authorName: author,
          authorEmail: this.#serviceEmail,
          committerName: this.#serviceName,
          committerEmail: this.#serviceEmail,
        },
      );
    } catch (error) {
      this.unstagePaths([rel]);
      this.removeFiles([rel]);
      this.pruneEmptyDirectories([`takes/${safeSlug}/comments`]);
      throw error;
    }
    this.pushIfNeeded(commit);
    return { ...file, commit };
  }

  push(): void {
    try {
      runGit(this.root, ['push', this.#remote, 'HEAD']);
    } catch (error) {
      throw badGateway(
        `push to ${this.#remote} failed: ${(error as Error).message}`,
      );
    }
  }

  repoWebUrl(): string | null {
    const remote = tryGit(this.root, ['remote', 'get-url', this.#remote]);
    if (remote === null) return null;
    return webUrlFromRemote(remote);
  }

  verify(): VerificationResult {
    const problems: string[] = [];
    const add = (message: string) => {
      problems.push(message);
    };

    try {
      const status = runGit(this.root, ['status', '--porcelain', '--', 'takes']);
      if (status.trim()) {
        add(`uncommitted changes under takes/:\n${status.trimEnd()}`);
      }
    } catch (error) {
      return { ok: false, problems: [(error as Error).message] };
    }

    const takesDir = this.path('takes');
    if (!existsSync(takesDir)) {
      return { ok: problems.length === 0, problems };
    }
    for (const entry of readdirSync(takesDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      let slug: string;
      try {
        slug = normalizeSlug(entry.name);
      } catch {
        add(`takes/${entry.name}: invalid slug`);
        continue;
      }
      this.verifyTake(slug, add);
    }
    return { ok: problems.length === 0, problems };
  }

  private verifyTake(slug: string, add: (message: string) => void): void {
    const versionsRel = `takes/${slug}/versions`;
    const versionsAbs = this.path(versionsRel);
    if (!existsSync(versionsAbs)) {
      add(`take ${slug}: missing versions directory`);
      return;
    }

    const names = readdirSync(versionsAbs);
    const jsonNames = names.filter((name) => name.endsWith('.json')).sort();
    const mdNames = names.filter((name) => name.endsWith('.md')).sort();
    const jsonStems = new Set(jsonNames.map((name) => name.replace(/\.json$/, '')));
    const mdStems = new Set(mdNames.map((name) => name.replace(/\.md$/, '')));
    for (const stem of jsonStems) {
      if (!mdStems.has(stem)) add(`take ${slug}: version ${stem} has no markdown body`);
    }
    for (const stem of mdStems) {
      if (!jsonStems.has(stem)) add(`take ${slug}: version ${stem} has no metadata file`);
    }

    const metas: TakeVersionFile[] = [];
    for (const name of jsonNames) {
      const fileVersion = name.replace(/\.json$/, '');
      let meta: TakeVersionFile;
      try {
        meta = this.readVersionFile(slug, name);
      } catch (error) {
        add(`take ${slug}: ${(error as Error).message}`);
        continue;
      }
      metas.push(meta);

      try {
        if (normalizeTitle(meta.title) !== meta.title) {
          add(`take ${slug}@${fileVersion}: title is not canonical`);
        }
      } catch (error) {
        add(`take ${slug}@${fileVersion}: ${(error as Error).message}`);
      }
      if (new Date(meta.createdAt).toISOString() !== meta.createdAt) {
        add(`take ${slug}@${fileVersion}: createdAt is not a canonical ISO timestamp`);
      }

      const jsonRel = `takes/${slug}/versions/${name}`;
      const mdRel = `takes/${slug}/versions/${fileVersion}.md`;
      const bodyAbs = this.path(mdRel);
      if (!existsSync(bodyAbs)) {
        add(`take ${slug}@${fileVersion}: missing markdown body`);
      } else {
        let bodyText: string;
        try {
          bodyText = readFileSync(bodyAbs, 'utf8');
        } catch (error) {
          add(`take ${slug}@${fileVersion}: ${(error as Error).message}`);
          bodyText = '';
        }
        if (bodyText !== '') {
          if (!bodyText.endsWith('\n')) {
            add(`take ${slug}@${fileVersion}: markdown body must end with one newline`);
          }
          const body = bodyText.endsWith('\n') ? bodyText.slice(0, -1) : bodyText;
          try {
            if (normalizeTakeBody(body) !== body) {
              add(`take ${slug}@${fileVersion}: markdown body is not canonical`);
            }
          } catch (error) {
            add(`take ${slug}@${fileVersion}: ${(error as Error).message}`);
          }
        }
      }

      const history = this.historyFor([jsonRel, mdRel]);
      if (history.length !== 1) {
        add(
          `take ${slug}@${fileVersion}: version files must be created by exactly one commit (found ${history.length})`,
        );
      } else {
        const touched = changedFiles(this.root, history[0]!);
        if (!samePathSet(touched, [jsonRel, mdRel])) {
          add(`take ${slug}@${fileVersion}: version commit must touch exactly ${jsonRel} and ${mdRel}`);
        }
      }
    }

    metas.sort((left, right) => compareVersions(left.version, right.version));
    if (metas.length > 0) {
      if (metas[0]!.previous !== null) {
        add(`take ${slug}: first version ${metas[0]!.version} must have previous null`);
      }
      for (let index = 1; index < metas.length; index++) {
        if (metas[index]!.previous !== metas[index - 1]!.version) {
          add(
            `take ${slug}: version ${metas[index]!.version} must point back to ${metas[index - 1]!.version}`,
          );
        }
      }
    }
    const versionSet = new Set(metas.map((meta) => meta.version));

    const commentsAbs = this.path(`takes/${slug}/comments`);
    if (!existsSync(commentsAbs)) return;
    const commentNames = readdirSync(commentsAbs)
      .filter((name) => name.endsWith('.json'))
      .sort();
    const commentIdSet = new Set(commentNames.map((name) => name.replace(/\.json$/, '')));
    for (const name of commentNames) {
      const fileId = name.replace(/\.json$/, '');
      let comment: CommentFile;
      try {
        comment = this.readCommentFile(slug, name);
      } catch (error) {
        add(`take ${slug}: ${(error as Error).message}`);
        continue;
      }
      try {
        if (normalizeAuthor(comment.author) !== comment.author) {
          add(`comment ${slug}/${fileId}: author is not canonical`);
        }
        if (normalizeCommentBody(comment.body) !== comment.body) {
          add(`comment ${slug}/${fileId}: body is not canonical`);
        }
      } catch (error) {
        add(`comment ${slug}/${fileId}: ${(error as Error).message}`);
      }
      if (new Date(comment.createdAt).toISOString() !== comment.createdAt) {
        add(`comment ${slug}/${fileId}: createdAt is not a canonical ISO timestamp`);
      }
      if (!versionSet.has(comment.takeVersion)) {
        add(`comment ${slug}/${fileId}: takeVersion ${comment.takeVersion} does not exist`);
      }
      if (comment.replyTo !== null) {
        if (comment.replyTo === comment.id) {
          add(`comment ${slug}/${fileId}: cannot reply to itself`);
        } else if (!commentIdSet.has(comment.replyTo)) {
          add(`comment ${slug}/${fileId}: replyTo ${comment.replyTo} does not exist`);
        }
      }

      const rel = `takes/${slug}/comments/${name}`;
      const history = this.historyFor([rel]);
      if (history.length !== 1) {
        add(
          `comment ${slug}/${fileId}: comment must be exactly one commit (found ${history.length})`,
        );
        continue;
      }
      const touched = changedFiles(this.root, history[0]!);
      if (!samePathSet(touched, [rel])) {
        add(`comment ${slug}/${fileId}: comment commit must touch only ${rel}`);
      }
      const authorName = runGit(this.root, ['show', '-s', '--format=%an', history[0]!]).trim();
      if (authorName !== comment.author) {
        add(`comment ${slug}/${fileId}: commit author is not the comment author`);
      }
    }
  }

  private requireIdentity(): void {
    const name = tryGit(this.root, ['config', '--get', 'user.name'])?.trim();
    const email = tryGit(this.root, ['config', '--get', 'user.email'])?.trim();
    if (!name || !email) {
      throw storeError(
        'git user.name and user.email are required to publish a take; set them with git config',
      );
    }
  }

  private writeVersionFiles(
    slug: string,
    version: string,
    title: string,
    body: string,
    previous: string | null,
    createdAt: string,
  ): TakeVersionFile {
    const jsonRel = `takes/${slug}/versions/${version}.json`;
    const mdRel = `takes/${slug}/versions/${version}.md`;
    const jsonAbs = this.path(jsonRel);
    const mdAbs = this.path(mdRel);
    if (existsSync(jsonAbs) || existsSync(mdAbs)) {
      throw conflict(`take ${slug} already has version ${version}`);
    }
    mkdirSync(this.path(`takes/${slug}/versions`), { recursive: true });
    const meta: TakeVersionFile = {
      schema: TAKE_SCHEMA,
      slug,
      version,
      title,
      previous,
      createdAt,
    };
    try {
      writeFileSync(jsonAbs, `${JSON.stringify(meta, null, 2)}\n`, {
        encoding: 'utf8',
        flag: 'wx',
      });
      writeFileSync(mdAbs, `${body}\n`, { encoding: 'utf8', flag: 'wx' });
    } catch (error) {
      rmSync(jsonAbs, { force: true });
      rmSync(mdAbs, { force: true });
      throw storeError(`could not write take ${slug}@${version}: ${(error as Error).message}`);
    }
    return meta;
  }

  private commitPaths(
    paths: string[],
    message: string,
    identity?: {
      authorName: string;
      authorEmail: string;
      committerName: string;
      committerEmail: string;
    },
  ): string {
    runGit(this.root, ['add', '--', ...paths]);
    const env: Record<string, string> = {};
    if (identity) {
      env.GIT_AUTHOR_NAME = identity.authorName;
      env.GIT_AUTHOR_EMAIL = identity.authorEmail;
      env.GIT_COMMITTER_NAME = identity.committerName;
      env.GIT_COMMITTER_EMAIL = identity.committerEmail;
    }
    runGit(this.root, ['commit', '-m', message, '--', ...paths], env);
    return runGit(this.root, ['rev-parse', 'HEAD']).trim();
  }

  private pushIfNeeded(commit: string): void {
    if (!this.#push) return;
    try {
      runGit(this.root, ['push', this.#remote, 'HEAD']);
    } catch (error) {
      throw badGateway(
        `commit ${commit} exists locally but push to ${this.#remote} failed: ${(error as Error).message}`,
      );
    }
  }

  private readVersionMetas(slug: string): TakeVersionFile[] {
    const dir = this.path(`takes/${slug}/versions`);
    if (!existsSync(dir)) throw notFound(`take not found: ${slug}`);
    const names = readdirSync(dir)
      .filter((name) => name.endsWith('.json'))
      .sort();
    if (names.length === 0) throw storeError(`take ${slug} has no versions`);
    const metas = names.map((name) => this.readVersionFile(slug, name));
    metas.sort((left, right) => compareVersions(left.version, right.version));
    return metas;
  }

  private readVersionData(slug: string): TakeVersion[] {
    const metas = this.readVersionMetas(slug);
    return metas.map((meta) => {
      const mdRel = `takes/${slug}/versions/${meta.version}.md`;
      const raw = this.readTextFile(mdRel);
      const body = raw.endsWith('\n') ? raw.slice(0, -1) : raw;
      const jsonRel = `takes/${slug}/versions/${meta.version}.json`;
      return {
        ...meta,
        body,
        commit: this.commitFor(jsonRel),
      };
    });
  }

  private readComments(slug: string): Comment[] {
    const dir = this.path(`takes/${slug}/comments`);
    if (!existsSync(dir)) return [];
    const names = readdirSync(dir)
      .filter((name) => name.endsWith('.json'))
      .sort();
    const comments: Comment[] = names.map((name) => {
      const file = this.readCommentFile(slug, name);
      return {
        ...file,
        commit: this.commitFor(`takes/${slug}/comments/${name}`),
      };
    });
    comments.sort(
      (left, right) => left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id),
    );
    return comments;
  }

  private readVersionFile(slug: string, fileName: string): TakeVersionFile {
    const rel = `takes/${slug}/versions/${fileName}`;
    const fileVersion = fileName.replace(/\.json$/, '');
    return validateTakeVersionValue(this.readJsonFile(rel), slug, fileVersion);
  }

  private readCommentFile(slug: string, fileName: string): CommentFile {
    const rel = `takes/${slug}/comments/${fileName}`;
    const fileId = fileName.replace(/\.json$/, '');
    return validateCommentValue(this.readJsonFile(rel), slug, fileId);
  }

  private readJsonFile(rel: string): unknown {
    let raw: string;
    try {
      raw = readFileSync(this.path(rel), 'utf8');
    } catch (error) {
      throw storeError(`cannot read ${rel}: ${(error as Error).message}`);
    }
    try {
      return JSON.parse(raw) as unknown;
    } catch (error) {
      throw storeError(`invalid JSON in ${rel}: ${(error as Error).message}`);
    }
  }

  private readTextFile(rel: string): string {
    try {
      return readFileSync(this.path(rel), 'utf8');
    } catch (error) {
      throw storeError(`cannot read ${rel}: ${(error as Error).message}`);
    }
  }

  private countCommentFiles(slug: string): number {
    const dir = this.path(`takes/${slug}/comments`);
    if (!existsSync(dir)) return 0;
    return readdirSync(dir).filter((name) => name.endsWith('.json')).length;
  }

  private commitFor(rel: string): string {
    return runGit(this.root, ['log', '-1', '--format=%H', '--', rel]).trim();
  }

  private historyFor(paths: string[]): string[] {
    return runGit(this.root, ['log', '--format=%H', '--', ...paths])
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
  }

  private removeFiles(paths: string[]): void {
    for (const rel of paths) {
      rmSync(this.path(rel), { force: true });
    }
  }

  private unstagePaths(paths: string[]): void {
    try {
      runGit(this.root, ['reset', '-q', '--', ...paths]);
    } catch {
      // The repository may not have a HEAD yet; the files are still removed.
    }
  }

  private pruneEmptyDirectories(directories: string[]): void {
    for (const rel of directories) {
      try {
        rmdirSync(this.path(rel));
      } catch {
        // Directory is non-empty or already gone.
      }
    }
  }

  private nowIso(): string {
    return this.#now().toISOString();
  }

  private path(rel: string): string {
    return join(this.root, ...rel.split('/'));
  }
}
