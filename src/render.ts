import { readFileSync } from 'node:fs';
import { marked } from 'marked';
import sanitizeHtml from 'sanitize-html';
import type { Comment, TakeDetail, TakeSummary, TakeVersion } from './types.ts';

const CSS = readFileSync(new URL('./style.css', import.meta.url), 'utf8');

const dateFormatter = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});

export interface CommentDraft {
  author: string;
  body: string;
  replyTo: string | null;
  takeVersion: string;
}

export interface TakePageOptions {
  repoUrl: string | null;
  error?: string;
  draft?: Partial<CommentDraft>;
  replyTo?: string | null;
}

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => {
    switch (character) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return '&quot;';
      case "'":
        return '&#39;';
      default:
        return character;
    }
  });
}

export function renderMarkdown(source: string): string {
  const parsed = marked.parse(source, { async: false, gfm: true, breaks: false }) as string;
  return sanitizeHtml(parsed, {
    allowedTags: [
      'a',
      'p',
      'br',
      'strong',
      'em',
      'del',
      'code',
      'pre',
      'blockquote',
      'ul',
      'ol',
      'li',
      'hr',
      'h2',
      'h3',
      'h4',
      'h5',
      'h6',
    ],
    allowedAttributes: {
      a: ['href', 'title', 'rel', 'target'],
    },
    allowedSchemes: ['http', 'https', 'mailto'],
    allowedSchemesByTag: { a: ['http', 'https', 'mailto'] },
    allowProtocolRelative: false,
    transformTags: {
      a: (tagName, attribs) => ({
        tagName,
        attribs: {
          ...attribs,
          rel: 'nofollow noopener noreferrer',
          target: '_blank',
        },
      }),
    },
  });
}

function safeHttpUrl(value: string | null): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.toString().replace(/\/$/, '');
  } catch {
    return null;
  }
}

function formatDate(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : dateFormatter.format(date);
}

function countLabel(count: number, singular: string, plural = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function commitLink(commit: string, repoUrl: string | null): string {
  if (!commit) return '';
  const short = escapeHtml(commit.slice(0, 7));
  const base = safeHttpUrl(repoUrl);
  if (!base) return `<code class="commit">${short}</code>`;
  return `<a class="commit" href="${escapeHtml(`${base}/commit/${commit}`)}"><code>${short}</code></a>`;
}

function versionBadge(version: string): string {
  return `<span class="version-badge">${escapeHtml(version)}</span>`;
}

function layout(pageTitle: string, body: string, repoUrl: string | null): string {
  const fullTitle = pageTitle === 'opinions' ? 'opinions' : `${pageTitle} — opinions`;
  const base = safeHttpUrl(repoUrl);
  const source = base
    ? `<p>Source of truth: <a href="${escapeHtml(base)}">${escapeHtml(base.replace(/^https?:\/\//, ''))}</a></p>`
    : '<p>Source of truth: this Git repository.</p>';
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="description" content="Versioned takes. Comments are commits.">
  <title>${escapeHtml(fullTitle)}</title>
  <link rel="stylesheet" href="/style.css">
</head>
<body>
  <header class="page masthead">
    <a class="wordmark" href="/">opinions</a>
    <p class="tagline">Versioned takes. Comments are commits.</p>
  </header>
  <main class="page">
${body}
  </main>
  <footer class="page footer">
    <p>Every version is a commit. Every comment is a commit.</p>
    ${source}
  </footer>
</body>
</html>`;
}

export function renderHome(takes: TakeSummary[], repoUrl: string | null): string {
  let body: string;
  if (takes.length === 0) {
    body = `    <section class="empty">
      <h1>No takes yet.</h1>
      <p>Start one with <code>${escapeHtml('opinions new <slug> "Title" --body "..."')}</code>.</p>
    </section>`;
  } else {
    const items = takes
      .map(
        (take) => `      <li>
        <a class="take-title" href="/t/${escapeHtml(take.slug)}">${escapeHtml(take.title)}</a>
        <div class="meta">
          ${versionBadge(take.latest)}
          <time datetime="${escapeHtml(take.latestCreatedAt)}">${escapeHtml(formatDate(take.latestCreatedAt))}</time>
          <span>${countLabel(take.versionCount, 'version')}</span>
          <span>${countLabel(take.commentCount, 'comment')}</span>
        </div>
      </li>`,
      )
      .join('\n');
    body = `    <header class="page-head">
      <h1>Takes</h1>
      <p class="lede">Public opinions, versioned in Git. Comments are commits.</p>
    </header>
    <ol class="take-list">
${items}
    </ol>`;
  }
  return layout('opinions', body, repoUrl);
}

function renderComment(
  comment: Comment,
  children: Map<string, Comment[]>,
  versionPath: string,
  repoUrl: string | null,
  seen: Set<string>,
): string {
  if (seen.has(comment.id)) return '';
  seen.add(comment.id);
  const kids = (children.get(comment.id) ?? []).filter((child) => !seen.has(child.id));
  const kidsHtml = kids.length
    ? `<div class="replies">${kids
        .map((child) => renderComment(child, children, versionPath, repoUrl, seen))
        .join('')}</div>`
    : '';
  return `          <article class="comment" id="comment-${escapeHtml(comment.id)}">
            <header class="comment-head">
              <span class="comment-author">${escapeHtml(comment.author)}</span>
              <time datetime="${escapeHtml(comment.createdAt)}">${escapeHtml(formatDate(comment.createdAt))}</time>
              <span class="comment-version">on ${escapeHtml(comment.takeVersion)}</span>
              ${commitLink(comment.commit, repoUrl)}
            </header>
            <div class="comment-body">${escapeHtml(comment.body)}</div>
            <footer class="comment-actions"><a href="${escapeHtml(versionPath)}?replyTo=${escapeHtml(comment.id)}#comment-form">Reply</a></footer>
          </article>${kidsHtml}`;
}

function renderComments(
  comments: Comment[],
  versionPath: string,
  repoUrl: string | null,
): string {
  if (comments.length === 0) return '';
  const ids = new Set(comments.map((comment) => comment.id));
  const children = new Map<string, Comment[]>();
  const roots: Comment[] = [];
  for (const comment of comments) {
    if (comment.replyTo && ids.has(comment.replyTo) && comment.replyTo !== comment.id) {
      const list = children.get(comment.replyTo) ?? [];
      list.push(comment);
      children.set(comment.replyTo, list);
    } else {
      roots.push(comment);
    }
  }
  const seen = new Set<string>();
  let html = roots
    .map((comment) => renderComment(comment, children, versionPath, repoUrl, seen))
    .join('\n');
  for (const comment of comments) {
    if (!seen.has(comment.id)) {
      html += `\n${renderComment(comment, children, versionPath, repoUrl, seen)}`;
    }
  }
  return html;
}

export function renderTakePage(
  take: TakeDetail,
  version: TakeVersion,
  options: TakePageOptions,
): string {
  const repoUrl = options.repoUrl;
  const isLatest = version.version === take.latest.version;
  const versionPath = `/t/${escapeHtml(take.slug)}/v/${escapeHtml(version.version)}`;
  const draft = options.draft ?? {};
  const replyToId = draft.replyTo ?? options.replyTo ?? null;
  const replyTarget =
    replyToId === null
      ? null
      : (take.comments.find((comment) => comment.id === replyToId) ?? null);
  const formVersion = draft.takeVersion ?? version.version;

  const versionItems = [...take.versions]
    .reverse()
    .map(
      (entry) => `        <li>
          <a class="version-label" href="/t/${escapeHtml(take.slug)}/v/${escapeHtml(entry.version)}">${escapeHtml(entry.version)}</a>
          <span class="version-title">${escapeHtml(entry.title)}</span>
          <time datetime="${escapeHtml(entry.createdAt)}">${escapeHtml(formatDate(entry.createdAt))}</time>
          ${commitLink(entry.commit, repoUrl)}
          ${entry.version === version.version ? '<span class="version-current">viewing</span>' : ''}
        </li>`,
    )
    .join('\n');

  const oldVersionNotice = isLatest
    ? ''
    : `      <p class="notice">You are reading <strong>${escapeHtml(version.version)}</strong>. The latest version is <a href="/t/${escapeHtml(take.slug)}">${escapeHtml(take.latest.version)}</a>.</p>`;

  const commentsHtml = renderComments(take.comments, versionPath, repoUrl);
  const replyContext = replyTarget
    ? `            <p class="reply-context">Replying to <strong>${escapeHtml(replyTarget.author)}</strong> <a href="${escapeHtml(versionPath)}#comments">Cancel</a></p>
            <input type="hidden" name="replyTo" value="${escapeHtml(replyTarget.id)}">`
    : '';
  const errorHtml =
    options.error === undefined
      ? ''
      : `            <p class="error" role="alert">${escapeHtml(options.error)}</p>\n`;

  const body = `    <article class="take">
      <header class="take-head">
        <h1>${escapeHtml(version.title)}</h1>
        <div class="meta">
          ${versionBadge(version.version)}
          <time datetime="${escapeHtml(version.createdAt)}">${escapeHtml(formatDate(version.createdAt))}</time>
          ${commitLink(version.commit, repoUrl)}
        </div>
      </header>
${oldVersionNotice ? `${oldVersionNotice}\n` : ''}      <div class="take-body">${renderMarkdown(version.body)}</div>
    </article>
    <section class="section" aria-labelledby="versions-title">
      <div class="section-head">
        <h2 id="versions-title">Versions</h2>
        <span class="version-current">${countLabel(take.versions.length, 'version')}</span>
      </div>
      <ol class="versions">
${versionItems}
      </ol>
    </section>
    <section class="section" id="comments" aria-labelledby="comments-title">
      <div class="section-head">
        <h2 id="comments-title">Comments</h2>
        <span class="version-current">${countLabel(take.comments.length, 'comment')}</span>
      </div>
${commentsHtml ? `${commentsHtml}\n` : '      <p class="no-comments">No comments yet.</p>\n'}      <form class="comment-form" method="post" action="/t/${escapeHtml(take.slug)}/comments" id="comment-form">
        <fieldset>
          <legend>Leave a comment</legend>
${errorHtml}${replyContext}          <input type="hidden" name="takeVersion" value="${escapeHtml(formVersion)}">
          <div class="honeypot" aria-hidden="true">
            <label>Website <input type="text" name="website" tabindex="-1" autocomplete="off"></label>
          </div>
          <div class="field">
            <label for="comment-author">Name</label>
            <input id="comment-author" type="text" name="author" maxlength="80" required autocomplete="name" value="${escapeHtml(draft.author ?? '')}">
          </div>
          <div class="field">
            <label for="comment-body">Comment</label>
            <textarea id="comment-body" name="body" maxlength="5000" required>${escapeHtml(draft.body ?? '')}</textarea>
          </div>
          <button type="submit">Commit comment</button>
          <p class="hint">Comments are public. Each comment becomes its own commit. Names are display names, not verified identities.</p>
        </fieldset>
      </form>
    </section>`;

  return layout(`${version.title} (${version.version})`, body, repoUrl);
}

export function renderErrorPage(status: number, message: string, repoUrl: string | null): string {
  const title =
    status === 404
      ? 'Not found'
      : status === 429
        ? 'Slow down'
        : status === 400
          ? 'Invalid request'
          : status === 413
            ? 'Too large'
            : 'Something went wrong';
  return layout(
    `${status}`,
    `    <section class="error-page">
      <p class="error-code">${status}</p>
      <h1>${title}</h1>
      <p>${escapeHtml(message)}</p>
      <p><a href="/">Back to all takes</a></p>
    </section>`,
    repoUrl,
  );
}

export { CSS };
