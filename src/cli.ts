#!/usr/bin/env bun
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { OpinionsError } from './errors.ts';
import { OpinionsStore } from './store.ts';

const BOOLEAN_FLAGS = new Set(['push', 'json', 'help', 'trust-proxy']);
const VALUE_FLAGS = new Set([
  'repo',
  'body',
  'body-file',
  'title',
  'version',
  'author',
  'reply-to',
  'take-version',
  'port',
  'host',
  'rate-limit',
  'rate-window-seconds',
]);

const HELP = `opinions — versioned takes; comments are commits

Usage:
  opinions new <slug> <title> --body <text> [--body-file <path>] [--version V0.1.0]
  opinions revise <slug> [--title <title>] [--body <text> | --body-file <path>] [--version V0.1.1]
  opinions comment <slug> --author <name> --body <text> [--reply-to <id>] [--take-version <version>]
  opinions list [--json]
  opinions verify
  opinions push
  opinions serve [--port 3000] [--host 127.0.0.1]

Common options:
  --repo <path>    Repository root (default: $OPINIONS_REPO or the current directory)
  --push           Push each new commit to the remote after creating it
  --json           Machine-readable output for list
  --help           Show this help

Use --body - or --body-file - to read a body from standard input.

The repository is the source of truth. Every take version is one commit and
every comment is its own commit. Do not edit published versions or comments in
place; use "opinions revise" or add a new comment.
`;

interface ParsedArgs {
  flags: Record<string, string | boolean>;
  positionals: string[];
}

function parse(argv: string[]): ParsedArgs {
  const flags: Record<string, string | boolean> = {};
  const positionals: string[] = [];
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index]!;
    if (argument === '--') {
      positionals.push(...argv.slice(index + 1));
      break;
    }
    if (argument.startsWith('--')) {
      const body = argument.slice(2);
      const equals = body.indexOf('=');
      const name = equals === -1 ? body : body.slice(0, equals);
      if (BOOLEAN_FLAGS.has(name)) {
        if (equals !== -1) throw new Error(`--${name} does not take a value`);
        flags[name] = true;
      } else if (VALUE_FLAGS.has(name)) {
        if (equals !== -1) {
          flags[name] = body.slice(equals + 1);
        } else {
          const value = argv[++index];
          if (value === undefined) throw new Error(`--${name} requires a value`);
          flags[name] = value;
        }
      } else {
        throw new Error(`unknown option: --${name}`);
      }
      continue;
    }
    if (argument.startsWith('-') && argument !== '-') {
      throw new Error(`unknown option: ${argument}`);
    }
    positionals.push(argument);
  }
  return { flags, positionals };
}

function stringFlag(flags: Record<string, string | boolean>, name: string): string | undefined {
  const value = flags[name];
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw new Error(`--${name} requires a value`);
  return value;
}

function boolFlag(flags: Record<string, string | boolean>, name: string): boolean {
  return flags[name] === true;
}

function readBody(flags: Record<string, string | boolean>): string | undefined {
  const inline = stringFlag(flags, 'body');
  const file = stringFlag(flags, 'body-file');
  if (inline !== undefined && file !== undefined) {
    throw new Error('use either --body or --body-file, not both');
  }
  if (file !== undefined) {
    if (file === '-') return readFileSync(0, 'utf8');
    return readFileSync(resolve(process.cwd(), file), 'utf8');
  }
  if (inline === '-') return readFileSync(0, 'utf8');
  return inline;
}

function repoRoot(flags: Record<string, string | boolean>): string {
  return resolve(stringFlag(flags, 'repo') ?? process.env.OPINIONS_REPO ?? process.cwd());
}

function shouldPush(flags: Record<string, string | boolean>): boolean {
  return boolFlag(flags, 'push') || process.env.OPINIONS_PUSH === '1';
}

function storeFor(flags: Record<string, string | boolean>): OpinionsStore {
  return new OpinionsStore(repoRoot(flags), {
    push: shouldPush(flags),
    remote: process.env.OPINIONS_REMOTE,
    serviceName: process.env.OPINIONS_SERVICE_NAME,
    serviceEmail: process.env.OPINIONS_SERVICE_EMAIL,
  });
}

function integer(value: string | undefined, fallback: number, label: string): number {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new Error(`${label} must be a non-negative integer`);
  }
  return parsed;
}

function expectPositionals(positionals: string[], count: number, usage: string): void {
  if (positionals.length !== count) throw new Error(`usage: ${usage}`);
}

async function run(argv: string[]): Promise<void> {
  const { flags, positionals } = parse(argv);
  if (boolFlag(flags, 'help') || argv.length === 0) {
    process.stdout.write(HELP);
    return;
  }
  const command = positionals.shift();
  switch (command) {
    case 'new': {
      const slug = positionals.shift();
      const title = positionals.shift() ?? stringFlag(flags, 'title');
      if (positionals.length > 0) throw new Error('usage: opinions new <slug> <title> --body <text>');
      if (!slug || !title) throw new Error('usage: opinions new <slug> <title> --body <text>');
      const body = readBody(flags);
      if (body === undefined) throw new Error('new requires --body or --body-file');
      const take = storeFor(flags).createTake({
        slug,
        title,
        body,
        version: stringFlag(flags, 'version'),
      });
      process.stdout.write(`published ${take.slug} ${take.version} ${take.commit}\n`);
      return;
    }
    case 'revise': {
      const slug = positionals.shift();
      if (!slug || positionals.length > 0) throw new Error('usage: opinions revise <slug> [--title ...] [--body ...]');
      const take = storeFor(flags).reviseTake(slug, {
        title: stringFlag(flags, 'title'),
        body: readBody(flags),
        version: stringFlag(flags, 'version'),
      });
      process.stdout.write(`published ${take.slug} ${take.version} ${take.commit}\n`);
      return;
    }
    case 'comment': {
      const slug = positionals.shift();
      if (!slug || positionals.length > 0) {
        throw new Error(
          'usage: opinions comment <slug> --author <name> --body <text> [--reply-to <id>]',
        );
      }
      const author = stringFlag(flags, 'author');
      const body = readBody(flags);
      if (author === undefined || body === undefined) {
        throw new Error('comment requires --author and --body (or --body-file)');
      }
      const comment = storeFor(flags).addComment(slug, {
        author,
        body,
        replyTo: stringFlag(flags, 'reply-to'),
        takeVersion: stringFlag(flags, 'take-version'),
      });
      process.stdout.write(`committed ${comment.id} ${comment.commit} on ${slug}\n`);
      return;
    }
    case 'list': {
      if (positionals.length > 0) throw new Error('usage: opinions list [--json]');
      const takes = storeFor(flags).listTakes();
      if (boolFlag(flags, 'json')) {
        process.stdout.write(`${JSON.stringify(takes, null, 2)}\n`);
        return;
      }
      if (takes.length === 0) {
        process.stdout.write('no takes yet\n');
        return;
      }
      for (const take of takes) {
        process.stdout.write(
          `${take.slug}  ${take.latest}  ${take.latestCreatedAt.slice(0, 10)}  ${take.title}\n`,
        );
      }
      return;
    }
    case 'verify': {
      if (positionals.length > 0) throw new Error('usage: opinions verify');
      const result = storeFor(flags).verify();
      if (result.ok) {
        process.stdout.write('ok\n');
        return;
      }
      for (const problem of result.problems) process.stderr.write(`${problem}\n`);
      process.exitCode = 1;
      return;
    }
    case 'push': {
      if (positionals.length > 0) throw new Error('usage: opinions push');
      storeFor(flags).push();
      process.stdout.write('pushed\n');
      return;
    }
    case 'serve': {
      if (positionals.length > 0) throw new Error('usage: opinions serve [--port ...] [--host ...]');
      const port = integer(stringFlag(flags, 'port') ?? process.env.OPINIONS_PORT, 3000, 'port');
      const host = stringFlag(flags, 'host') ?? process.env.OPINIONS_HOST ?? '127.0.0.1';
      const limit = integer(
        stringFlag(flags, 'rate-limit') ?? process.env.OPINIONS_RATE_LIMIT,
        20,
        'rate limit',
      );
      const windowSeconds = integer(
        stringFlag(flags, 'rate-window-seconds') ?? process.env.OPINIONS_RATE_WINDOW_SECONDS,
        600,
        'rate window',
      );
      if (limit > 0 && windowSeconds === 0) {
        throw new Error('rate window must be greater than zero when rate limiting is enabled');
      }
      const { startServer } = await import('./server.ts');
      const server = startServer({
        root: repoRoot(flags),
        port,
        hostname: host,
        push: shouldPush(flags),
        remote: process.env.OPINIONS_REMOTE,
        rateLimit: limit === 0 ? false : { limit, windowMs: windowSeconds * 1000 },
        trustProxy: boolFlag(flags, 'trust-proxy') || process.env.OPINIONS_TRUST_PROXY === '1',
        serviceName: process.env.OPINIONS_SERVICE_NAME,
        serviceEmail: process.env.OPINIONS_SERVICE_EMAIL,
      });
      process.stdout.write(`opinions serving at http://${host}:${server.port}\n`);
      return;
    }
    default:
      throw new Error(`unknown command: ${command}\n\n${HELP}`);
  }
}

try {
  await run(process.argv.slice(2));
} catch (error) {
  if (error instanceof OpinionsError) {
    process.stderr.write(`error: ${error.message}\n`);
  } else if (error instanceof Error) {
    process.stderr.write(`error: ${error.message}\n`);
  } else {
    process.stderr.write(`error: ${String(error)}\n`);
  }
  process.exitCode = 1;
}
