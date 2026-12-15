export const TAKE_SCHEMA = 'opinions.take.v0.1.0';
export const COMMENT_SCHEMA = 'opinions.comment.v0.1.0';

/** Stored on disk at takes/<slug>/versions/<version>.json. */
export interface TakeVersionFile {
  schema: typeof TAKE_SCHEMA;
  slug: string;
  version: string;
  title: string;
  previous: string | null;
  createdAt: string;
}

/** A take version with its Markdown body and the commit that published it. */
export interface TakeVersion extends TakeVersionFile {
  body: string;
  commit: string;
}

/** Stored on disk at takes/<slug>/comments/<id>.json. */
export interface CommentFile {
  schema: typeof COMMENT_SCHEMA;
  id: string;
  take: string;
  takeVersion: string;
  author: string;
  body: string;
  replyTo: string | null;
  createdAt: string;
}

/** A comment with the commit that created it. */
export interface Comment extends CommentFile {
  commit: string;
}

export interface TakeSummary {
  slug: string;
  title: string;
  latest: string;
  latestCreatedAt: string;
  versionCount: number;
  commentCount: number;
}

export interface TakeDetail {
  slug: string;
  versions: TakeVersion[];
  latest: TakeVersion;
  comments: Comment[];
}

export interface CreateTakeInput {
  slug: string;
  title: string;
  body: string;
  version?: string;
}

export interface ReviseTakeInput {
  title?: string;
  body?: string;
  version?: string;
}

export interface AddCommentInput {
  author: string;
  body: string;
  replyTo?: string | null;
  takeVersion?: string;
}

export interface VerificationResult {
  ok: boolean;
  problems: string[];
}
