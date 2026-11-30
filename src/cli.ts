#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { renderReport } from './format.js';
import { GitHubClient, parsePullRequestRef } from './github/client.js';
import { ExecutionLog } from './log.js';
import { approve, createPlan, readPlan, writePlan, type Source } from './plan.js';
import { AnthropicProvider, type Effort } from './providers/anthropic.js';
import { MockProvider } from './providers/mock.js';
import { ProviderError, type ReviewProvider } from './providers/provider.js';
import { publishPlan } from './publish.js';
import { runReview } from './review/run.js';
import { atLeast, SEVERITIES, type Severity } from './review/schema.js';

const USAGE = `ai-review: AI code review with human approval

  ai-review review  (--diff <file> | --pr <owner/repo#123 | URL>) [options]
      --provider anthropic|mock   reviewer (default: anthropic)
      --model <id>                Claude model (default: claude-opus-5-5)
      --effort <level>            low|medium|high|xhigh|max (default: high)
      --budget <tokens>           diff token budget (default: 60000)
      --min-severity <level>      critical|major|minor|nit: lowest severity to post (default: minor)
      --fail-on <level>           exit 1 if a new finding is at least this severe
      --out <file>                plan file (default: review-plan.json)
      --title, --body <text>      PR text when reviewing a diff file

  ai-review approve --plan <file> [--by <name>] [--yes]
  ai-review publish --plan <file> [--dry-run]

Reviews are never posted by "review". A person approves the plan, then "publish"
posts it, refusing if the plan or the pull request changed in between.
Environment: ANTHROPIC_API_KEY (Claude), GITHUB_TOKEN (pull requests).`;

function fail(message: string): never {
  process.stderr.write(`error: ${message}\n`);
  process.exit(2);
}

function severity(value: string | undefined, fallback: Severity): Severity {
  if (value === undefined) return fallback;
  if ((SEVERITIES as readonly string[]).includes(value)) return value as Severity;
  return fail(`unknown severity "${value}" (expected ${SEVERITIES.join(', ')})`);
}

function github(): GitHubClient {
  const token = process.env['GITHUB_TOKEN'];
  if (!token) fail('GITHUB_TOKEN is required for pull requests');
  return new GitHubClient(token);
}

async function reviewCommand(args: string[]): Promise<number> {
  const { values } = parseArgs({
    args,
    options: {
      diff: { type: 'string' },
      pr: { type: 'string' },
      provider: { type: 'string', default: 'anthropic' },
      model: { type: 'string' },
      effort: { type: 'string', default: 'high' },
      budget: { type: 'string', default: '60000' },
      'min-severity': { type: 'string' },
      'fail-on': { type: 'string' },
      out: { type: 'string', default: 'review-plan.json' },
      title: { type: 'string', default: '' },
      body: { type: 'string', default: '' },
    },
  });
  if (!values.diff === !values.pr) fail('give exactly one of --diff or --pr');

  const log = new ExecutionLog();
  let provider: ReviewProvider;
  if (values.provider === 'mock') provider = new MockProvider();
  else if (values.provider === 'anthropic') {
    provider = new AnthropicProvider({
      ...(values.model ? { model: values.model } : {}),
      effort: values.effort as Effort,
    });
  } else return fail(`unknown provider "${values.provider}"`);

  let diffText: string;
  let pr = { title: values.title, body: values.body };
  let existingComments: string[] = [];
  let source: Source;
  if (values.pr) {
    const ref = parsePullRequestRef(values.pr);
    const client = github();
    const details = await client.pullRequest(ref);
    diffText = await client.diff(ref);
    existingComments = await client.commentBodies(ref);
    pr = { title: details.title, body: details.body ?? '' };
    source = { type: 'pull-request', ...ref, headSha: details.head.sha };
    log.record('pull-request.loaded', { ...ref, headSha: details.head.sha, state: details.state });
  } else {
    const path = values.diff ?? '';
    diffText = await readFile(path, 'utf8');
    source = { type: 'diff-file', path };
  }

  const result = await runReview({
    diffText,
    pr,
    provider,
    log,
    budgetTokens: Number(values.budget),
    minSeverity: severity(values['min-severity'], 'minor'),
    existingComments,
  });
  const plan = createPlan(source, result, log.events);
  await writePlan(values.out, plan);
  process.stdout.write(
    `${renderReport(plan)}\n\nPlan written to ${values.out}. Nothing was posted.\n`,
  );

  if (values['fail-on']) {
    const threshold = severity(values['fail-on'], 'critical');
    if (result.findings.some((f) => f.status === 'new' && atLeast(f.severity, threshold))) return 1;
  }
  return 0;
}

async function approveCommand(args: string[]): Promise<number> {
  const { values } = parseArgs({
    args,
    options: {
      plan: { type: 'string', default: 'review-plan.json' },
      by: { type: 'string' },
      yes: { type: 'boolean', default: false },
    },
  });
  const plan = await readPlan(values.plan);
  process.stdout.write(`${renderReport(plan)}\n\n`);
  const by =
    values.by ?? process.env['GITHUB_ACTOR'] ?? process.env['USER'] ?? process.env['USERNAME'];
  if (!by) fail('say who approves with --by');
  if (!values.yes) {
    if (!process.stdin.isTTY) fail('not a terminal: pass --yes to approve non-interactively');
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const answer = await rl.question(`Approve posting this review as ${by}? [y/N] `);
    rl.close();
    if (answer.trim().toLowerCase() !== 'y') {
      process.stdout.write('Not approved.\n');
      return 1;
    }
  }
  await writePlan(values.plan, approve(plan, by));
  process.stdout.write(`Approved by ${by}. Run "ai-review publish --plan ${values.plan}".\n`);
  return 0;
}

async function publishCommand(args: string[]): Promise<number> {
  const { values } = parseArgs({
    args,
    options: {
      plan: { type: 'string', default: 'review-plan.json' },
      'dry-run': { type: 'boolean', default: false },
    },
  });
  const plan = await readPlan(values.plan);
  const log = new ExecutionLog();
  const outcome = await publishPlan(plan, github(), log, { dryRun: values['dry-run'] });
  switch (outcome.status) {
    case 'posted':
      process.stdout.write(`Posted ${String(outcome.comments)} comment(s): ${outcome.url}\n`);
      return 0;
    case 'dry-run':
      process.stdout.write(
        `Dry run: would post this review with ${String(outcome.comments.length)} comment(s):\n\n${outcome.body}\n`,
      );
      return 0;
    case 'nothing-to-post':
      process.stdout.write('Nothing new to post.\n');
      return 0;
    case 'refused':
      process.stderr.write(`Refused: ${outcome.reason}\n`);
      return 1;
  }
}

async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  switch (command) {
    case 'review':
      return reviewCommand(rest);
    case 'approve':
      return approveCommand(rest);
    case 'publish':
      return publishCommand(rest);
    default:
      process.stdout.write(`${USAGE}\n`);
      return command === undefined || command === '--help' || command === '-h' ? 0 : 2;
  }
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (error: unknown) => {
    if (error instanceof ProviderError) fail(`${error.code}: ${error.message}`);
    fail(error instanceof Error ? error.message : String(error));
  },
);
