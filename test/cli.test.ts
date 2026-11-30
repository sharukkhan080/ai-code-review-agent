import { execFile } from 'node:child_process';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('..', import.meta.url));
const tsx = join(root, 'node_modules', 'tsx', 'dist', 'cli.mjs');

function cli(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [tsx, join(root, 'src', 'cli.ts'), ...args],
      { cwd: root, env: { ...process.env, ANTHROPIC_API_KEY: '', GITHUB_TOKEN: '' } },
      (error, stdout, stderr) => {
        resolve({ code: error ? Number(error.code ?? 1) : 0, stdout, stderr });
      },
    );
  });
}

describe('cli', () => {
  it('reviews a diff file, writes a plan, and posts nothing', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ai-review-'));
    const out = join(dir, 'plan.json');
    const run = await cli([
      'review',
      '--diff',
      'examples/diffs/sql-injection.diff',
      '--provider',
      'mock',
      '--out',
      out,
    ]);
    expect(run.code).toBe(0);
    expect(run.stdout).toContain('SQL built from string concatenation');
    expect(run.stdout).toContain('Nothing was posted.');
    // The execution log goes to stderr as JSON lines.
    const steps = run.stderr
      .trim()
      .split('\n')
      .map((line) => (JSON.parse(line) as { step: string }).step);
    expect(steps).toContain('review.validated');

    const plan = JSON.parse(await readFile(out, 'utf8')) as { approval: { approved: boolean } };
    expect(plan.approval.approved).toBe(false);

    const approved = await cli(['approve', '--plan', out, '--by', 'tester', '--yes']);
    expect(approved.code).toBe(0);
    // A local diff has no pull request to post to.
    const publish = await cli(['publish', '--plan', out]);
    expect(publish.code).toBe(2);
    expect(publish.stderr).toContain('GITHUB_TOKEN');
  }, 30_000);

  it('--fail-on gates CI on serious findings', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ai-review-'));
    const common = ['--provider', 'mock', '--out', join(dir, 'p.json'), '--fail-on', 'critical'];
    expect(
      (await cli(['review', '--diff', 'examples/diffs/sql-injection.diff', ...common])).code,
    ).toBe(1);
    expect((await cli(['review', '--diff', 'examples/diffs/clean.diff', ...common])).code).toBe(0);
  }, 30_000);

  it('explains missing credentials instead of crashing', async () => {
    const run = await cli(['review', '--diff', 'examples/diffs/clean.diff']);
    expect(run.code).toBe(2);
    expect(run.stderr).toContain('ANTHROPIC_API_KEY');
  }, 30_000);
});
