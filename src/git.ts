import { spawnSync } from 'node:child_process';
import { storeError } from './errors.ts';

export function runGit(
  cwd: string,
  args: string[],
  env: Record<string, string> = {},
): string {
  const result = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...env },
    maxBuffer: 32 * 1024 * 1024,
  });
  if (result.error) {
    throw storeError(`git ${args[0] ?? ''} failed: ${result.error.message}`);
  }
  if (result.status !== 0) {
    const detail = `${result.stderr ?? ''}${result.stdout ?? ''}`.trim();
    throw storeError(`git ${args.slice(0, 2).join(' ')} failed: ${detail || `exit ${result.status}`}`);
  }
  return result.stdout;
}

export function tryGit(cwd: string, args: string[]): string | null {
  const result = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    maxBuffer: 32 * 1024 * 1024,
  });
  if (result.error || result.status !== 0) return null;
  return result.stdout;
}

export function changedFiles(cwd: string, commit: string): string[] {
  const output = runGit(cwd, ['show', '--name-only', '--format=', '--no-renames', commit]);
  return output
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

export function webUrlFromRemote(remote: string): string | null {
  const trimmed = remote.trim();
  if (!trimmed) return null;

  const scp = /^(?:ssh:\/\/)?git@([^/:]+)[:/](.+?)(?:\.git)?\/?$/.exec(trimmed);
  if (scp) return `https://${scp[1]}/${scp[2]}`;

  if (/^https?:\/\//.test(trimmed)) {
    return trimmed.replace(/\.git\/?$/, '').replace(/\/$/, '');
  }
  return null;
}
