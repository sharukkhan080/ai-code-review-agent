import { reviewBody, reviewComments } from './format.js';
import type { GitHubClient, ReviewComment } from './github/client.js';
import type { ExecutionLog } from './log.js';
import { checkApproval, type ReviewPlan } from './plan.js';
import { existingFingerprints } from './review/fingerprint.js';

export type PublishOutcome =
  | { status: 'posted'; url: string; comments: number }
  | { status: 'dry-run'; body: string; comments: ReviewComment[] }
  | { status: 'nothing-to-post' }
  | { status: 'refused'; reason: string };

/**
 * Posting an approved plan. Every check runs before anything is written:
 * approval and its content hash, that the plan is for a pull request, that the
 * pull request is still open at the same head commit the review saw, and (read
 * again just before posting) which comments already exist, so two runs racing
 * each other still do not duplicate a comment.
 */
export async function publishPlan(
  plan: ReviewPlan,
  github: GitHubClient,
  log: ExecutionLog,
  options: { dryRun?: boolean } = {},
): Promise<PublishOutcome> {
  const refusal = checkApproval(plan);
  if (refusal) return refused(log, refusal);
  if (plan.source.type !== 'pull-request') {
    return refused(
      log,
      'This plan reviewed a local diff file; there is no pull request to post to.',
    );
  }
  const ref = { owner: plan.source.owner, repo: plan.source.repo, number: plan.source.number };

  const pr = await github.pullRequest(ref);
  if (pr.state !== 'open') return refused(log, `The pull request is ${pr.state}.`);
  if (pr.head.sha !== plan.source.headSha) {
    return refused(
      log,
      `The pull request has new commits (${pr.head.sha.slice(0, 7)}) since the review (${plan.source.headSha.slice(0, 7)}). Review it again.`,
    );
  }

  const posted = existingFingerprints(await github.commentBodies(ref));
  const comments = reviewComments(plan).filter((comment) => {
    const fp = /ai-review:fp=([a-f0-9]{16})/.exec(comment.body)?.[1];
    return !fp || !posted.has(fp);
  });
  log.record('publish.checked', { comments: comments.length, alreadyPosted: posted.size });
  if (comments.length === 0) {
    log.record('publish.skipped', { reason: 'no new findings' });
    return { status: 'nothing-to-post' };
  }

  const body = reviewBody(plan);
  if (options.dryRun) {
    log.record('publish.dry-run', { comments: comments.length });
    return { status: 'dry-run', body, comments };
  }
  const url = await github.createReview(ref, { commitId: plan.source.headSha, body, comments });
  log.record('publish.posted', { url, comments: comments.length });
  return { status: 'posted', url, comments: comments.length };
}

function refused(log: ExecutionLog, reason: string): PublishOutcome {
  log.record('publish.refused', { reason });
  return { status: 'refused', reason };
}
