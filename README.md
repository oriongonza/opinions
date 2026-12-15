# opinions

**Versioned takes. Comments are commits.**

`opinions` is a small, Git-native publishing system for public opinions. The
repository is the database: a take is a versioned document, each version is a
commit, and each comment is its own commit. The website is a rendering of that
history.

- **Takes are versioned.** A revision appends a new immutable version; it never
  rewrites an old one.
- **Comments are commits.** Each comment adds exactly one file in one commit.
- **Git is the source of truth.** There is no side database and no hidden state.
- **The site is disposable.** Delete the deployment and the history survives in
  the repository.
- **The history is checkable.** `opinions verify` validates the version chains,
  comment commits and file immutability.

The live repository is
[oriongonza/opinions](https://github.com/oriongonza/opinions): it is the source
of truth for Orión's public takes and contains the code that renders them.

## Quick start

```sh
git clone https://github.com/oriongonza/opinions.git
cd opinions
bun install

bun run src/cli.ts new versioned-takes "Versioned takes" \
  --body "All of my public opinions will be versioned."

bun run src/cli.ts comment versioned-takes --author "Ada" \
  --body "A comment is a commit."

bun run src/cli.ts serve
# open http://127.0.0.1:3000
```

`opinions` requires [Bun](https://bun.sh) and `git`. The current directory is
the repository root by default; use `--repo <path>` or `OPINIONS_REPO` to point
elsewhere.

## CLI

Run the CLI with `bun run src/cli.ts <command>` (or install it with
`bun install -g .` and call `opinions`).

| Command | Effect |
|---|---|
| `new <slug> <title> --body <text>` | Create a take at `V0.1.0` in one commit. |
| `revise <slug> --body <text> [--title <title>]` | Append the next patch version. |
| `comment <slug> --author <name> --body <text>` | Add one comment as one commit. |
| `list [--json]` | List takes and their latest versions. |
| `verify` | Check every invariant in the repository. |
| `push` | Push the current branch to the remote. |
| `serve` | Serve the website and comment endpoint. |

Useful options:

- `--body-file <path>` reads the body from a file; `--body -` and
  `--body-file -` read standard input.
- `--version V0.1.1` sets an explicit version. It must be greater than the
  latest version. Without it, `new` starts at `V0.1.0` and `revise` increments
  the patch component.
- `--reply-to <comment-id>` makes a threaded reply.
- `--take-version <version>` records which take version a comment was written
  against. It defaults to the latest version.
- `--push` (or `OPINIONS_PUSH=1`) pushes after each new commit.
- `--repo <path>` selects another repository root.
- `--help` prints the full option list.

Version labels look like `V0.1.0`. Only `major.minor.patch` numbers are used;
the initial convention is `V0.1.0`, with revisions incrementing the patch part.

## Data layout

```text
takes/
  versioned-takes/
    versions/
      V0.1.0.json
      V0.1.0.md
      V0.1.1.json
      V0.1.1.md
    comments/
      1a2b3c4d5e6f7a8b.json
```

A version is a pair of files:

- `V0.1.0.json` is metadata: schema, slug, version, title, `previous` version and
  `createdAt`.
- `V0.1.0.md` is the Markdown body.

A version commit touches exactly those two files. A revision adds a new pair and
points `previous` at the prior version. Old versions are never edited in place.

A comment is one JSON file:

```json
{
  "schema": "opinions.comment.v0.1.0",
  "id": "1a2b3c4d5e6f7a8b",
  "take": "versioned-takes",
  "takeVersion": "V0.1.1",
  "author": "Ada",
  "body": "A comment is a commit.",
  "replyTo": null,
  "createdAt": "2026-12-15T10:00:00.000Z"
}
```

A comment commit touches exactly that one file. Its commit subject is
`comment(<slug>): <id>`. The git author name is the commenter's display name;
the committer is the opinions service. Display names are supplied by the
commenter and are **not verified identities**.

## The website and comments

`opinions serve` renders the repository:

- `/` lists takes.
- `/t/<slug>` shows the latest version.
- `/t/<slug>/v/<version>` shows a specific version.
- Comments are shown with their commit links and version context.
- The comment form writes one new comment commit. `?replyTo=<id>` pre-fills a
  reply.

The JSON API is:

```http
GET  /api/takes
GET  /api/takes/<slug>
POST /api/takes/<slug>/comments
```

`POST` accepts:

```json
{
  "author": "Ada",
  "body": "A comment is a commit.",
  "replyTo": null,
  "takeVersion": "V0.1.1"
}
```

`replyTo` and `takeVersion` are optional; `takeVersion` defaults to the latest
version. A successful post returns `201` with the comment and its commit hash.

Markdown bodies are rendered through `marked` and an allow-list sanitizer.
Comments are plain text and are always escaped. Raw HTML, scripts and images
are not rendered. The site ships no client-side JavaScript.

## Source of truth and deployment

Authoring is Git authoring. A person with write access runs the CLI, commits and
pushes. The web server can only add comments; it cannot publish or revise takes.

For the live site, run one writer against a checkout that can push to the remote:

```sh
OPINIONS_PUSH=1 bun run src/cli.ts serve --host 127.0.0.1 --port 3000
```

With `OPINIONS_PUSH=1`, every new commit is pushed to `origin` (or
`OPINIONS_REMOTE`). GitHub is then the source of truth, not the server's
working tree. A failed push is reported as an error; the local commit remains.

- Give the service a deploy key scoped to this repository only.
- Run a single instance per repository. Concurrent writers can race on the Git
  index.
- Put the service behind a reverse proxy and configure TLS.
- Only set `OPINIONS_TRUST_PROXY=1` (or `--trust-proxy`) when the proxy
  overwrites `X-Forwarded-For`; otherwise the header is client-controlled.
- The rate limiter is in-memory and per process; it resets on restart.

Environment variables:

| Variable | Default | Meaning |
|---|---|---|
| `OPINIONS_REPO` | current directory | Repository root. |
| `OPINIONS_PORT` | `3000` | Server port. |
| `OPINIONS_HOST` | `127.0.0.1` | Server bind address. |
| `OPINIONS_PUSH` | unset | `1` pushes every new commit. |
| `OPINIONS_REMOTE` | `origin` | Remote used for pushes and commit links. |
| `OPINIONS_SERVICE_NAME` | `opinions` | Committer name on comment commits. |
| `OPINIONS_SERVICE_EMAIL` | `comments@opinions.invalid` | Service email on comment commits. |
| `OPINIONS_RATE_LIMIT` | `20` | Comment attempts per window per address. `0` disables. |
| `OPINIONS_RATE_WINDOW_SECONDS` | `600` | Rate-limit window. |
| `OPINIONS_TRUST_PROXY` | unset | `1` trusts the first `X-Forwarded-For` value. |

## Verification

```sh
bun test
bunx tsc --noEmit
bun run verify
```

`verify` checks, among other things:

- every take's version chain is intact and the first version has `previous: null`;
- each version's metadata and Markdown were created by exactly one commit,
  touching exactly those two files;
- each comment was created by exactly one commit touching only its own file;
- a comment's commit author name matches the comment's stored author;
- comments refer to existing versions and existing reply targets;
- no files under `takes/` are uncommitted.

CI runs the same checks. Because the repository is the source of truth, a
verification failure is a content-integrity failure.

## Limitations

- There is no authentication, moderation or deletion path. Comments are
  append-only and public; a commenter's display name proves nothing.
- Comments can only be added through the running service or the CLI. There is
  no account system.
- A comment is one commit, so a per-comment rate limit and a trustworthy proxy
  are the only abuse controls included here.
- There is no pagination, search or syndication yet.
- Markdown supports text, links and code. Remote images and raw HTML are
  intentionally stripped.

## License

MIT. See [LICENSE](LICENSE).
