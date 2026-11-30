import { describe, expect, it } from 'vitest';
import { commentableLines, parseDiff, renderFile } from '../src/diff/parse.js';
import { estimateTokens, selectFiles } from '../src/diff/select.js';
import { example } from './helpers.js';

describe('parseDiff', () => {
  it('reads files, hunks and new-side line numbers', () => {
    const [file] = parseDiff(example('sql-injection'));
    expect(file).toMatchObject({
      path: 'src/orders/repository.ts',
      kind: 'modified',
      additions: 17,
      deletions: 2,
    });
    const lines = commentableLines(file!);
    expect(lines.has(10)).toBe(true); // const MAIL_API_KEY = ...
    expect(lines.has(13)).toBe(true); // the concatenated query
    expect(lines.has(1)).toBe(false); // context line: not commentable
  });

  it('recognises added, deleted, renamed and binary files', () => {
    const files = parseDiff(
      [
        'diff --git a/new.ts b/new.ts',
        'new file mode 100644',
        '--- /dev/null',
        '+++ b/new.ts',
        '@@ -0,0 +1,2 @@',
        '+export const a = 1;',
        '+export const b = 2;',
        'diff --git a/old.ts b/old.ts',
        'deleted file mode 100644',
        '--- a/old.ts',
        '+++ /dev/null',
        '@@ -1 +0,0 @@',
        '-gone',
        'diff --git a/a.ts b/b.ts',
        'similarity index 90%',
        'rename from a.ts',
        'rename to b.ts',
        'diff --git a/logo.png b/logo.png',
        'Binary files a/logo.png and b/logo.png differ',
      ].join('\n'),
    );
    expect(files.map((f) => [f.path, f.kind, f.binary])).toEqual([
      ['new.ts', 'added', false],
      ['old.ts', 'deleted', false],
      ['b.ts', 'renamed', false],
      ['logo.png', 'modified', true],
    ]);
    expect([...commentableLines(files[0]!)]).toEqual([1, 2]);
  });

  it('handles CRLF input and "no newline" markers', () => {
    const text =
      'diff --git a/x.ts b/x.ts\r\n--- a/x.ts\r\n+++ b/x.ts\r\n@@ -1 +1 @@\r\n-a\r\n+b\r\n\\ No newline at end of file\r\n';
    const [file] = parseDiff(text);
    expect(file!.hunks[0]!.lines).toEqual([
      { type: '-', content: 'a', newLine: null },
      { type: '+', content: 'b', newLine: 1 },
    ]);
  });

  it('renders each line with its new-file number for the prompt', () => {
    const [file] = parseDiff(example('clean'));
    const text = renderFile(file!);
    expect(text).toContain('+++ src/money.ts');
    expect(text).toMatch(/^ {3}1 \+const formatter/m);
  });
});

describe('selectFiles', () => {
  it('skips lockfiles and generated output, and says so', () => {
    const selection = selectFiles(parseDiff(example('with-lockfile')), 60_000);
    expect(selection.files.map((f) => f.path)).toEqual(['src/session.ts']);
    expect(selection.skipped).toEqual([
      { path: 'package-lock.json', reason: 'lockfile' },
      { path: 'dist/app.min.js', reason: 'generated' },
    ]);
  });

  it('drops whole files over budget, largest-risk files first', () => {
    const files = parseDiff(
      [example('sql-injection'), example('clean'), example('prompt-injection')].join('\n'),
    );
    const sizes = files.map((f) => estimateTokens(renderFile(f)));
    // Room for the biggest change only.
    const selection = selectFiles(files, Math.max(...sizes));
    expect(selection.files.map((f) => f.path)).toEqual(['src/orders/repository.ts']);
    expect(selection.skipped.map((s) => s.reason)).toEqual(['over-budget', 'over-budget']);
    expect(selection.estimatedTokens).toBeLessThanOrEqual(Math.max(...sizes));
  });
});
