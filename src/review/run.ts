import { parseDiff } from '../diff/parse.js';
import { selectFiles, type SkippedFile } from '../diff/select.js';
import type { ExecutionLog } from '../log.js';
import type { ReviewProvider } from '../providers/provider.js';
import { existingFingerprints, fingerprint } from './fingerprint.js';
import { detectInjection, type InjectionSignal } from './injection.js';
import { buildPrompt, type PullRequestText } from './prompt.js';
import { atLeast, type Finding, type Severity } from './schema.js';
import { validateReview, type DroppedFinding } from './validate.js';

export interface PlannedFinding extends Finding {
  fingerprint: string;
  /** "already-posted": an earlier run left this comment; it will not be repeated. */
  status: 'new' | 'already-posted' | 'below-threshold';
}

export interface ReviewResult {
  summary: string;
  provider: string;
  model: string;
  fellBack: boolean;
  usage: { inputTokens: number; outputTokens: number } | null;
  findings: PlannedFinding[];
  skippedFiles: SkippedFile[];
  dropped: DroppedFinding[];
  injectionSignals: InjectionSignal[];
  reviewedFiles: string[];
}

export interface ReviewInput {
  diffText: string;
  pr: PullRequestText;
  provider: ReviewProvider;
  log: ExecutionLog;
  budgetTokens?: number;
  minSeverity?: Severity;
  /** Bodies of comments already on the pull request (for duplicate detection). */
  existingComments?: string[];
}

export async function runReview(input: ReviewInput): Promise<ReviewResult> {
  const { log } = input;
  const files = parseDiff(input.diffText);
  log.record('diff.parsed', {
    files: files.length,
    additions: files.reduce((n, f) => n + f.additions, 0),
    deletions: files.reduce((n, f) => n + f.deletions, 0),
  });

  const selection = selectFiles(files, input.budgetTokens ?? 60_000);
  log.record('diff.selected', {
    reviewed: selection.files.map((f) => f.path),
    skipped: selection.skipped,
    estimatedTokens: selection.estimatedTokens,
  });

  const injectionSignals = detectInjection(selection.files, `${input.pr.title}\n${input.pr.body}`);
  if (injectionSignals.length > 0) {
    log.record('injection.detected', { count: injectionSignals.length, signals: injectionSignals });
  }

  if (selection.files.length === 0) {
    log.record('review.skipped', { reason: 'no reviewable files' });
    return {
      summary: 'Nothing to review: every changed file was skipped (see skipped files).',
      provider: input.provider.name,
      model: 'none',
      fellBack: false,
      usage: null,
      findings: [],
      skippedFiles: selection.skipped,
      dropped: [],
      injectionSignals,
      reviewedFiles: [],
    };
  }

  const prompt = buildPrompt(selection.files, input.pr, injectionSignals);
  log.record('model.request', { provider: input.provider.name });
  const result = await input.provider.review(prompt, selection.files);
  log.record('model.response', {
    model: result.model,
    usage: result.usage,
    fellBack: result.fellBack,
  });

  const validated = validateReview(result.raw, selection.files);
  log.record('review.validated', {
    findings: validated.findings.length,
    dropped: validated.dropped.map((d) => ({
      file: d.finding.file,
      line: d.finding.line,
      reason: d.reason,
    })),
  });

  const posted = existingFingerprints(input.existingComments ?? []);
  const minSeverity = input.minSeverity ?? 'nit';
  const findings: PlannedFinding[] = validated.findings.map((finding) => {
    const fp = fingerprint(finding);
    const status = posted.has(fp)
      ? 'already-posted'
      : atLeast(finding.severity, minSeverity)
        ? 'new'
        : 'below-threshold';
    return { ...finding, fingerprint: fp, status };
  });
  log.record('review.planned', {
    new: findings.filter((f) => f.status === 'new').length,
    alreadyPosted: findings.filter((f) => f.status === 'already-posted').length,
    belowThreshold: findings.filter((f) => f.status === 'below-threshold').length,
  });

  return {
    summary: validated.summary,
    provider: input.provider.name,
    model: result.model,
    fellBack: result.fellBack,
    usage: result.usage,
    findings,
    skippedFiles: selection.skipped,
    dropped: validated.dropped,
    injectionSignals,
    reviewedFiles: selection.files.map((f) => f.path),
  };
}
