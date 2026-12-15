import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface TestRepository {
  root: string;
  git: (args: string[]) => string;
  remote?: string;
  cleanup: () => void;
}

export function makeTestRepository(): TestRepository {
  const root = mkdtempSync(join(tmpdir(), 'opinions-test-'));
  const git = (args: string[]): string => {
    const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
    if (result.status !== 0) {
      throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
    }
    return result.stdout.trim();
  };
  git(['init', '-b', 'main']);
  git(['config', 'user.name', 'Test Author']);
  git(['config', 'user.email', 'test@example.invalid']);
  return {
    root,
    git,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}
