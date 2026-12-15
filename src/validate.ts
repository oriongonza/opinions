import { validationError } from './errors.ts';

const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const VERSION_PATTERN = /^V(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const COMMENT_ID_PATTERN = /^[a-f0-9]{16}$/;
const CONTROL_CHARACTERS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

const MAX_SLUG_LENGTH = 80;
const MAX_TITLE_LENGTH = 200;
const MAX_TAKE_BODY_LENGTH = 200_000;
const MAX_AUTHOR_LENGTH = 80;
const MAX_COMMENT_BODY_LENGTH = 5_000;

export function normalizeSlug(value: string): string {
  if (value.length === 0 || value.length > MAX_SLUG_LENGTH) {
    throw validationError(`slug must be 1-${MAX_SLUG_LENGTH} characters`);
  }
  if (!SLUG_PATTERN.test(value)) {
    throw validationError('slug must be lowercase letters, digits and single hyphens');
  }
  return value;
}

export function normalizeVersion(value: string): string {
  parseVersion(value);
  return value;
}

export function parseVersion(value: string): [number, number, number] {
  const match = VERSION_PATTERN.exec(value);
  if (!match) {
    throw validationError('version must look like V0.1.0');
  }
  const parts = [Number(match[1]), Number(match[2]), Number(match[3])] as const;
  for (const part of parts) {
    if (!Number.isSafeInteger(part)) {
      throw validationError('version component is too large');
    }
  }
  return [parts[0], parts[1], parts[2]];
}

export function formatVersion(parts: readonly [number, number, number]): string {
  return `V${parts[0]}.${parts[1]}.${parts[2]}`;
}

export function compareVersions(a: string, b: string): number {
  const left = parseVersion(a);
  const right = parseVersion(b);
  for (let index = 0; index < 3; index++) {
    if (left[index] !== right[index]) return left[index]! - right[index]!;
  }
  return 0;
}

export function bumpVersion(version: string, kind: 'patch' | 'minor' | 'major'): string {
  const [major, minor, patch] = parseVersion(version);
  if (kind === 'major') return formatVersion([major + 1, 0, 0]);
  if (kind === 'minor') return formatVersion([major, minor + 1, 0]);
  return formatVersion([major, minor, patch + 1]);
}

export function normalizeTitle(value: string): string {
  const title = value.replace(CONTROL_CHARACTERS, '').replace(/\s+/g, ' ').trim();
  if (title.length === 0) throw validationError('title is required');
  if (title.length > MAX_TITLE_LENGTH) {
    throw validationError(`title must be at most ${MAX_TITLE_LENGTH} characters`);
  }
  return title;
}

export function normalizeTakeBody(value: string): string {
  const body = value
    .replace(/\r\n?/g, '\n')
    .replace(CONTROL_CHARACTERS, '')
    .replace(/^\n+/, '')
    .replace(/\n+$/, '');
  if (body.trim().length === 0) throw validationError('body is required');
  if (body.length > MAX_TAKE_BODY_LENGTH) {
    throw validationError(`body must be at most ${MAX_TAKE_BODY_LENGTH} characters`);
  }
  return body;
}

export function normalizeAuthor(value: string): string {
  const author = value.replace(CONTROL_CHARACTERS, '').replace(/\s+/g, ' ').trim();
  if (author.length === 0) throw validationError('author is required');
  if (author.length > MAX_AUTHOR_LENGTH) {
    throw validationError(`author must be at most ${MAX_AUTHOR_LENGTH} characters`);
  }
  if (author.includes('<') || author.includes('>')) {
    throw validationError('author must not contain < or >');
  }
  return author;
}

export function normalizeCommentBody(value: string): string {
  const body = value.replace(/\r\n?/g, '\n').replace(CONTROL_CHARACTERS, '').trim();
  if (body.length === 0) throw validationError('comment body is required');
  if (body.length > MAX_COMMENT_BODY_LENGTH) {
    throw validationError(`comment body must be at most ${MAX_COMMENT_BODY_LENGTH} characters`);
  }
  return body;
}

export function isCommentId(value: string): boolean {
  return COMMENT_ID_PATTERN.test(value);
}

export function normalizeCommentId(value: string): string {
  if (!isCommentId(value)) {
    throw validationError('invalid comment id');
  }
  return value;
}

export function makeCommentId(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}
