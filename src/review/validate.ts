import { commentableLines, type DiffFile } from '../diff/parse.js';
import { bySeverity, reviewSchema, type Finding } from './schema.js';

/**
 * Turning raw model output into findings that can be posted. Two gates:
 * 1. The whole response must match the schema (structured outputs make this
 *    likely, not certain, so it is checked again here).
 * 2. Every finding must be anchored: its file was in the reviewed diff and its
 *    line is an added line there. A finding that points anywhere else would land
 *    on the wrong code, so it is dropped and the reason recorded.
 */

export interface DroppedFinding {
  finding: Finding;
  reason: 'unknown-file' | 'line-not-added' | 'duplicate-in-response';
}

export interface ValidatedReview {
  summary: string;
  findings: Finding[];
  dropped: DroppedFinding[];
}

export class InvalidReviewError extends Error {
  constructor(readonly issues: string[]) {
    super(`The review did not match the expected schema: ${issues.slice(0, 5).join('; ')}`);
    this.name = 'InvalidReviewError';
  }
}

export function validateReview(raw: unknown, files: DiffFile[]): ValidatedReview {
  const parsed = reviewSchema.safeParse(raw);
  if (!parsed.success) {
    throw new InvalidReviewError(
      parsed.error.issues.map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`),
    );
  }

  const lines = new Map(files.map((file) => [file.path, commentableLines(file)]));
  const seen = new Set<string>();
  const findings: Finding[] = [];
  const dropped: DroppedFinding[] = [];

  for (const finding of parsed.data.findings) {
    const added = lines.get(finding.file);
    const key = `${finding.file}:${String(finding.line)}:${finding.title.toLowerCase()}`;
    if (!added) dropped.push({ finding, reason: 'unknown-file' });
    else if (!added.has(finding.line)) dropped.push({ finding, reason: 'line-not-added' });
    else if (seen.has(key)) dropped.push({ finding, reason: 'duplicate-in-response' });
    else {
      seen.add(key);
      findings.push(finding);
    }
  }
  return { summary: parsed.data.summary.trim(), findings: findings.sort(bySeverity), dropped };
}
