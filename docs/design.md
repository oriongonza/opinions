# Design

`opinions` makes the repository the database. This document records the data
model, the commit protocol and the invariants that `opinions verify` checks.

## Goals

1. A public opinion should have a visible, immutable version history.
2. A comment should be as durable, attributable and inspectable as the take it
   comments on.
3. The canonical state should be portable: clone, fork or archive the Git
   repository and nothing is lost.
4. The public web layer should be replaceable without a migration.

## Non-goals

- A relational database or a search index.
- Authentication and verified identity.
- In-place edits of a published version or comment.
- A general-purpose forum.

## Objects

### Take

A take is a slug and a chain of versions. It is not stored as a mutable object;
its current state is the latest version in the chain.

```text
takes/<slug>/versions/V0.1.0.json
takes/<slug>/versions/V0.1.0.md
takes/<slug>/versions/V0.1.1.json
takes/<slug>/versions/V0.1.1.md
```

Metadata:

```json
{
  "schema": "opinions.take.v0.1.0",
  "slug": "versioned-takes",
  "version": "V0.1.1",
  "title": "Versioned takes",
  "previous": "V0.1.0",
  "createdAt": "2026-12-15T10:00:00.000Z"
}
```

The Markdown body is stored beside the metadata. Titles are single-line; bodies
are normalized to LF line endings and written with one trailing newline.

### Comment

A comment is one JSON file under `takes/<slug>/comments/`:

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

`takeVersion` records the version that was current when the comment was made.
`replyTo` points to an existing comment in the same take, which makes threads
trees. An id is 16 lowercase hexadecimal characters from a CSPRNG.

## Commit protocol

### Publishing a version

`opinions new` and `opinions revise` write the JSON and Markdown pair and make
one commit.

```text
take(<slug>): publish V0.1.0
take(<slug>): revise to V0.1.1
```

The commit touches exactly the two files of that version. The take author's
configured Git identity is the commit author. A revision must change the title
or body and the new version must be greater than the latest version.

The first version has `previous: null`; every later version points at the
previous version. A version is immutable after publication.

### Adding a comment

`opinions comment`, the web form and the JSON API all use the same path: validate
the fields, write one comment file and make one commit.

```text
comment(<slug>): <id>

take-version: <version>
```

The commit touches exactly that one file. The commit author name is the
commenter's display name, with the service email; the committer is the
`opinions` service identity. The display name is self-reported and unverified.
The stored `author` and the commit author name must agree.

## Invariants

`opinions verify` checks the repository and returns problems rather than
repairing anything.

1. Each version has both a metadata file and a Markdown body.
2. Metadata matches its slug, filename and schema; `createdAt` is a canonical ISO
   timestamp; title and body are canonical.
3. Versions form one chain: the first has `previous: null`; every later version
   points at its predecessor.
4. Each version's two files were created by one commit, and that commit touched
   exactly those two files.
5. Each comment is valid JSON matching its filename and schema; its version and
   reply target exist.
6. Each comment file has exactly one commit in its history, that commit touched
   only that file, and its author name equals the stored author.
7. No file under `takes/` is uncommitted.

The verifier is deliberately conservative. Editing a published file, rewriting a
comment or committing a version together with unrelated files is reported as a
problem even if the current rendered page looks right.

## Web layer

The web layer is a thin view over the store:

- `GET /` lists takes.
- `GET /t/<slug>` renders the latest version.
- `GET /t/<slug>/v/<version>` renders a specific version.
- `POST /t/<slug>/comments` accepts the HTML form and redirects back to the
  version that was commented on.
- `/api/takes`, `/api/takes/<slug>` and
  `POST /api/takes/<slug>/comments` expose the same data and write path as JSON.

The server has no database cache. It reads the repository on each request, which
keeps deployment and recovery simple.

### Rendering and security

- Markdown is rendered by `marked` and passed through `sanitize-html` with an
  explicit tag and attribute allow-list. Images and raw HTML are not rendered.
- Comment bodies and author names are HTML-escaped; comments are not Markdown.
- The site has no client-side JavaScript and sends a restrictive
  `Content-Security-Policy`.
- Paths are derived from validated slugs, versions and comment ids. Git
  arguments are passed as arrays, never through a shell.
- The comment endpoint has an in-memory per-address rate limit and a request
  body limit. Both are process-local.

### Source of truth

The repository is authoritative. The server can only append a comment commit.
It cannot publish or revise a take. When `OPINIONS_PUSH=1` is set, every commit
is pushed to the remote before the request succeeds; if the push fails, the
error is surfaced but the local commit remains. The service therefore needs
write access only to this repository.

## Open questions

- **Moderation.** There is no delete, hide or redact path. Any such path needs a
  new commit (probably a tombstone) so that history remains honest.
- **Authentication.** Author names are unverified. A future integration could
  bind a comment to an external identity without changing the file layout.
- **Multiple writers.** The store assumes one server process. Concurrent server
  processes would need an external lock around the Git index.
- **Signed comments.** Commit signing by the service would let readers verify
  that a comment was created by the running service, not only by a local clone.
