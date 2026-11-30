import { createHash } from 'node:crypto';
import type { Finding } from './schema.js';

/**
 * Duplicate prevention across runs. Each posted comment carries a hidden marker
 * with a fingerprint of the finding. Before posting, existing comments on the
 * pull request are read and any finding whose fingerprint is already there is
 * skipped, so re-running the review (for example after a new push) does not
 * repeat itself.
 *
 * The fingerprint uses the file, the category and the normalised title, plus
 * the line rounded to a 10-line bucket, so a finding that moves by a line or two
 * after an unrelated edit is still recognised.
 */

const MARKER = /<!--\s*ai-review:fp=([a-f0-9]{16})\s*-->/g;

function normalise(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function fingerprint(finding: Finding): string {
  const bucket = Math.floor(finding.line / 10);
  const basis = [finding.file, finding.category, normalise(finding.title), String(bucket)].join(
    '|',
  );
  return createHash('sha256').update(basis).digest('hex').slice(0, 16);
}

export function marker(fp: string): string {
  return `<!-- ai-review:fp=${fp} -->`;
}

/** Fingerprints found in existing comment bodies. */
export function existingFingerprints(bodies: string[]): Set<string> {
  const found = new Set<string>();
  for (const body of bodies) {
    for (const match of body.matchAll(MARKER)) {
      if (match[1]) found.add(match[1]);
    }
  }
  return found;
}
