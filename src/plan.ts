import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { z } from 'zod';
import type { LogEvent } from './log.js';
import type { ReviewResult } from './review/run.js';

/**
 * The review plan: everything a person needs to decide whether a review should
 * be posted, written to a JSON file. Nothing reaches the pull request until the
 * plan is approved, and the approval is bound to the plan's content by a hash:
 * editing the findings after approval (or approving a plan for an older commit)
 * means publishing refuses.
 */

export type Source =
  | { type: 'pull-request'; owner: string; repo: string; number: number; headSha: string }
  | { type: 'diff-file'; path: string };

export interface Approval {
  approved: boolean;
  approvedBy: string | null;
  approvedAt: string | null;
  contentHash: string | null;
}

export interface ReviewPlan {
  version: 1;
  createdAt: string;
  source: Source;
  result: ReviewResult;
  approval: Approval;
  log: LogEvent[];
}

export function createPlan(source: Source, result: ReviewResult, log: LogEvent[]): ReviewPlan {
  return {
    version: 1,
    createdAt: new Date().toISOString(),
    source,
    result,
    approval: { approved: false, approvedBy: null, approvedAt: null, contentHash: null },
    log,
  };
}

/** Hash of exactly what would be posted: source, summary and new findings. */
export function contentHash(plan: ReviewPlan): string {
  const postable = plan.result.findings
    .filter((f) => f.status === 'new')
    .map(({ file, line, severity, category, title, explanation, suggestion, fingerprint }) => ({
      file,
      line,
      severity,
      category,
      title,
      explanation,
      suggestion,
      fingerprint,
    }));
  const basis = JSON.stringify({ source: plan.source, summary: plan.result.summary, postable });
  return createHash('sha256').update(basis).digest('hex');
}

export function approve(plan: ReviewPlan, by: string): ReviewPlan {
  return {
    ...plan,
    approval: {
      approved: true,
      approvedBy: by,
      approvedAt: new Date().toISOString(),
      contentHash: contentHash(plan),
    },
  };
}

export function checkApproval(plan: ReviewPlan): string | null {
  if (!plan.approval.approved) return 'The plan has not been approved.';
  if (plan.approval.contentHash !== contentHash(plan)) {
    return 'The plan changed after it was approved. Review it again and re-approve.';
  }
  return null;
}

// Loose structural check when reading a plan back from disk.
const planFileSchema = z.object({
  version: z.literal(1),
  source: z.object({ type: z.enum(['pull-request', 'diff-file']) }).loose(),
  result: z.object({ findings: z.array(z.object({}).loose()) }).loose(),
  approval: z.object({ approved: z.boolean() }).loose(),
});

export async function readPlan(path: string): Promise<ReviewPlan> {
  const data: unknown = JSON.parse(await readFile(path, 'utf8'));
  planFileSchema.parse(data);
  return data as ReviewPlan;
}

export async function writePlan(path: string, plan: ReviewPlan): Promise<void> {
  await writeFile(path, `${JSON.stringify(plan, null, 2)}\n`, 'utf8');
}
