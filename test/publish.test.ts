import { describe, expect, it } from 'vitest';
import { GitHubClient, GitHubError, parsePullRequestRef } from '../src/github/client.js';
import { approve, checkApproval, createPlan, type ReviewPlan, type Source } from '../src/plan.js';
import { MockProvider } from '../src/providers/mock.js';
import { publishPlan } from '../src/publish.js';
import { marker } from '../src/review/fingerprint.js';
import { runReview } from '../src/review/run.js';
import { example, NO_PR, quietLog } from './helpers.js';

const SHA = 'a'.repeat(40);
const prSource: Source = {
  type: 'pull-request',
  owner: 'acme',
  repo: 'shop',
  number: 7,
  headSha: SHA,
};

async function plan(source: Source = prSource): Promise<ReviewPlan> {
  const result = await runReview({
    diffText: example('sql-injection'),
    pr: NO_PR,
    provider: new MockProvider(),
    log: quietLog(),
  });
  return createPlan(source, result, []);
}

interface Call {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: unknown;
}

/** A fake GitHub API: records calls and answers from simple state. */
function fakeGitHub(state: { headSha?: string; prState?: string; comments?: string[] } = {}) {
  const calls: Call[] = [];
  const fetchImpl: typeof fetch = (input, init = {}) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = init.method ?? 'GET';
    calls.push({
      method,
      url,
      headers: init.headers as Record<string, string>,
      body: typeof init.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
    });
    const json = (data: unknown, status = 200) =>
      Promise.resolve(new Response(JSON.stringify(data), { status }));
    if (method === 'POST' && url.endsWith('/reviews')) {
      return json({ html_url: 'https://github.com/acme/shop/pull/7#pullrequestreview-1' });
    }
    if (url.includes('/comments')) return json((state.comments ?? []).map((body) => ({ body })));
    if (url.endsWith('/pulls/7')) {
      return json({
        title: 'Orders',
        body: null,
        state: state.prState ?? 'open',
        head: { sha: state.headSha ?? SHA },
      });
    }
    return json({ message: 'Not Found' }, 404);
  };
  return { client: new GitHubClient('test-token', fetchImpl), calls };
}

describe('approval', () => {
  it('is required, and is bound to the plan content', async () => {
    const draft = await plan();
    expect(checkApproval(draft)).toMatch(/not been approved/);

    const approved = approve(draft, 'reviewer');
    expect(checkApproval(approved)).toBeNull();

    const edited = structuredClone(approved);
    edited.result.findings[0]!.title = 'Something milder';
    expect(checkApproval(edited)).toMatch(/changed after it was approved/);
  });
});

describe('publishPlan', () => {
  it('refuses an unapproved plan without calling GitHub', async () => {
    const { client, calls } = fakeGitHub();
    const outcome = await publishPlan(await plan(), client, quietLog());
    expect(outcome).toMatchObject({ status: 'refused' });
    expect(calls).toHaveLength(0);
  });

  it('refuses when the pull request moved on or closed', async () => {
    const approved = approve(await plan(), 'reviewer');
    const moved = await publishPlan(
      approved,
      fakeGitHub({ headSha: 'b'.repeat(40) }).client,
      quietLog(),
    );
    expect(moved).toMatchObject({
      status: 'refused',
      reason: expect.stringMatching(/new commits/) as unknown,
    });
    const closed = await publishPlan(
      approved,
      fakeGitHub({ prState: 'closed' }).client,
      quietLog(),
    );
    expect(closed).toMatchObject({ status: 'refused', reason: 'The pull request is closed.' });
  });

  it('refuses a plan made from a local diff file', async () => {
    const approved = approve(await plan({ type: 'diff-file', path: 'x.diff' }), 'reviewer');
    expect(await publishPlan(approved, fakeGitHub().client, quietLog())).toMatchObject({
      status: 'refused',
    });
  });

  it('dry run shows the review and posts nothing', async () => {
    const { client, calls } = fakeGitHub();
    const outcome = await publishPlan(approve(await plan(), 'reviewer'), client, quietLog(), {
      dryRun: true,
    });
    expect(outcome).toMatchObject({ status: 'dry-run' });
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it('posts one COMMENT review at the reviewed commit, skipping comments already there', async () => {
    const approved = approve(await plan(), 'reviewer');
    const already = approved.result.findings[0]!;
    const { client, calls } = fakeGitHub({ comments: [`old\n${marker(already.fingerprint)}`] });

    const outcome = await publishPlan(approved, client, quietLog());
    expect(outcome).toEqual({
      status: 'posted',
      url: 'https://github.com/acme/shop/pull/7#pullrequestreview-1',
      comments: 2,
    });
    const post = calls.find((c) => c.method === 'POST')!;
    expect(post.url).toBe('https://api.github.com/repos/acme/shop/pulls/7/reviews');
    expect(post.headers['Authorization']).toBe('Bearer test-token');
    const body = post.body as {
      event: string;
      commit_id: string;
      comments: { path: string; line: number; side: string; body: string }[];
    };
    expect(body.event).toBe('COMMENT');
    expect(body.commit_id).toBe(SHA);
    expect(body.comments.map((c) => [c.path, c.line, c.side])).toEqual([
      ['src/orders/repository.ts', 13, 'RIGHT'],
      ['src/orders/repository.ts', 26, 'RIGHT'],
    ]);
    expect(body.comments[0]!.body).toMatch(/<!-- ai-review:fp=[a-f0-9]{16} -->$/);
  });

  it('posts nothing when every finding is already on the pull request', async () => {
    const approved = approve(await plan(), 'reviewer');
    const comments = approved.result.findings.map((f) => marker(f.fingerprint));
    const { client, calls } = fakeGitHub({ comments });
    expect(await publishPlan(approved, client, quietLog())).toEqual({ status: 'nothing-to-post' });
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
  });
});

describe('GitHubClient', () => {
  it('parses pull request references', () => {
    expect(parsePullRequestRef('acme/shop#7')).toEqual({ owner: 'acme', repo: 'shop', number: 7 });
    expect(parsePullRequestRef('https://github.com/acme/shop/pull/7/files')).toEqual({
      owner: 'acme',
      repo: 'shop',
      number: 7,
    });
    expect(() => parsePullRequestRef('shop 7')).toThrow(/owner\/repo#123/);
  });

  it('surfaces API failures with their status', async () => {
    const { client } = fakeGitHub();
    await expect(
      client.pullRequest({ owner: 'acme', repo: 'shop', number: 8 }),
    ).rejects.toBeInstanceOf(GitHubError);
  });
});
