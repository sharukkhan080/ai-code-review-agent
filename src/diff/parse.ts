/**
 * A small unified-diff parser (the format `git diff` and GitHub's `.diff` media
 * type produce). It keeps exactly what a reviewer needs: which files changed,
 * their hunks, and the new-side line number of every added line, because review
 * comments may only be attached to lines that exist in the diff.
 */

export type ChangeKind = 'added' | 'deleted' | 'modified' | 'renamed';

export interface DiffLine {
  /** '+' added, '-' removed, ' ' context. */
  type: '+' | '-' | ' ';
  content: string;
  /** Line number in the new file (added and context lines only). */
  newLine: number | null;
}

export interface DiffHunk {
  header: string;
  newStart: number;
  lines: DiffLine[];
}

export interface DiffFile {
  /** Path in the new version (the old path for deletions). */
  path: string;
  oldPath: string | null;
  kind: ChangeKind;
  binary: boolean;
  hunks: DiffHunk[];
  additions: number;
  deletions: number;
}

const HUNK = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

function stripPrefix(path: string): string {
  return path.replace(/^[ab]\//, '');
}

export function parseDiff(text: string): DiffFile[] {
  const files: DiffFile[] = [];
  let file: DiffFile | null = null;
  let hunk: DiffHunk | null = null;
  let nextNew = 0;

  for (const raw of text.replace(/\r\n/g, '\n').split('\n')) {
    if (raw.startsWith('diff --git ')) {
      const match = /^diff --git a\/(.+) b\/(.+)$/.exec(raw);
      file = {
        path: match?.[2] ?? '',
        oldPath: match?.[1] ?? null,
        kind: 'modified',
        binary: false,
        hunks: [],
        additions: 0,
        deletions: 0,
      };
      files.push(file);
      hunk = null;
      continue;
    }
    if (!file) continue;

    if (!hunk) {
      if (raw.startsWith('new file mode')) file.kind = 'added';
      else if (raw.startsWith('deleted file mode')) file.kind = 'deleted';
      else if (raw.startsWith('rename from ')) file.kind = 'renamed';
      else if (raw.startsWith('Binary files ') || raw === 'GIT binary patch') file.binary = true;
      else if (raw.startsWith('--- ')) {
        const old = raw.slice(4);
        file.oldPath = old === '/dev/null' ? null : stripPrefix(old);
      } else if (raw.startsWith('+++ ')) {
        const next = raw.slice(4);
        if (next !== '/dev/null') file.path = stripPrefix(next);
      }
    }

    const header = HUNK.exec(raw);
    if (header) {
      nextNew = Number(header[1]);
      hunk = { header: raw, newStart: nextNew, lines: [] };
      file.hunks.push(hunk);
      continue;
    }
    if (!hunk) continue;

    if (raw.startsWith('+')) {
      hunk.lines.push({ type: '+', content: raw.slice(1), newLine: nextNew++ });
      file.additions++;
    } else if (raw.startsWith('-')) {
      hunk.lines.push({ type: '-', content: raw.slice(1), newLine: null });
      file.deletions++;
    } else if (raw.startsWith(' ')) {
      hunk.lines.push({ type: ' ', content: raw.slice(1), newLine: nextNew++ });
    }
    // "\ No newline at end of file" and blank trailing lines carry no content.
  }
  return files;
}

/** New-side line numbers that a review comment may target (added lines). */
export function commentableLines(file: DiffFile): Set<number> {
  const lines = new Set<number>();
  for (const hunk of file.hunks) {
    for (const line of hunk.lines) {
      if (line.type === '+' && line.newLine !== null) lines.add(line.newLine);
    }
  }
  return lines;
}

/** The file re-rendered as diff text (used when building the prompt). */
export function renderFile(file: DiffFile): string {
  const out = [`--- ${file.oldPath ?? '/dev/null'}`, `+++ ${file.path}`];
  for (const hunk of file.hunks) {
    out.push(hunk.header);
    for (const line of hunk.lines) {
      // New-side line numbers make it easy for the reviewer to cite lines exactly.
      const num = line.newLine === null ? '    ' : String(line.newLine).padStart(4);
      out.push(`${num} ${line.type}${line.content}`);
    }
  }
  return out.join('\n');
}
