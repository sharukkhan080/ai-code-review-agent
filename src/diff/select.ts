import { renderFile, type DiffFile } from './parse.js';

/**
 * Choosing what to send for review within a token budget. Files are kept or
 * dropped whole (a half-file review would comment on code it never saw), and
 * every skipped file is reported with the reason, so a partial review is never
 * mistaken for a complete one.
 */

export interface SkippedFile {
  path: string;
  reason: 'deleted' | 'binary' | 'lockfile' | 'generated' | 'over-budget';
}

export interface Selection {
  files: DiffFile[];
  skipped: SkippedFile[];
  estimatedTokens: number;
}

const LOCKFILES = new Set([
  'package-lock.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'bun.lockb',
  'composer.lock',
  'Gemfile.lock',
  'Cargo.lock',
  'poetry.lock',
  'go.sum',
]);

const GENERATED = [
  /(^|\/)(dist|build|out|coverage|vendor|node_modules)\//,
  /\.min\.(js|css)$/,
  /\.map$/,
  /(^|\/)__snapshots__\//,
  /\.snap$/,
  /(^|\/)generated\//,
];

/**
 * A conservative token estimate (about 3.5 characters per token for code).
 * Used for planning only; the API reports the exact count after the call.
 */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 3.5);
}

function skipReason(file: DiffFile): SkippedFile['reason'] | null {
  if (file.kind === 'deleted') return 'deleted';
  if (file.binary) return 'binary';
  const name = file.path.split('/').pop() ?? file.path;
  if (LOCKFILES.has(name)) return 'lockfile';
  if (GENERATED.some((pattern) => pattern.test(file.path))) return 'generated';
  return null;
}

/** Source files first, then the largest changes (they carry the most risk). */
function priority(file: DiffFile): number {
  const test = /(^|\/)(test|tests|__tests__|e2e)\/|\.(test|spec)\.[a-z]+$/.test(file.path);
  const docs = /\.(md|txt|rst)$/i.test(file.path);
  const weight = docs ? 0.25 : test ? 0.6 : 1;
  return (file.additions + file.deletions) * weight;
}

export function selectFiles(files: DiffFile[], budgetTokens: number): Selection {
  const skipped: SkippedFile[] = [];
  const candidates: DiffFile[] = [];
  for (const file of files) {
    const reason = skipReason(file);
    if (reason) skipped.push({ path: file.path, reason });
    else candidates.push(file);
  }
  candidates.sort((a, b) => priority(b) - priority(a) || a.path.localeCompare(b.path));

  const chosen: DiffFile[] = [];
  let used = 0;
  for (const file of candidates) {
    const cost = estimateTokens(renderFile(file));
    if (used + cost > budgetTokens) {
      skipped.push({ path: file.path, reason: 'over-budget' });
      continue;
    }
    chosen.push(file);
    used += cost;
  }
  // Keep the reviewer's view in a stable, readable order.
  chosen.sort((a, b) => a.path.localeCompare(b.path));
  return { files: chosen, skipped, estimatedTokens: used };
}
