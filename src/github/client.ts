import { z } from 'zod';

/**
 * The few GitHub REST calls the reviewer needs, over fetch. Responses are
 * validated with Zod at the boundary; fetch is injectable for tests.
 */

export interface PullRequestRef {
  owner: string;
  repo: string;
  number: number;
}

const pullSchema = z.object({
  title: z.string(),
  body: z.string().nullable(),
  state: z.string(),
  head: z.object({ sha: z.string() }),
});

const commentSchema = z.object({ body: z.string().nullable() });

export type PullRequest = z.infer<typeof pullSchema>;

export interface ReviewComment {
  path: string;
  line: number;
  side: 'RIGHT';
  body: string;
}

export class GitHubError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'GitHubError';
  }
}

export function parsePullRequestRef(text: string): PullRequestRef {
  const url = /github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)/.exec(text);
  const short = /^([\w.-]+)\/([\w.-]+)#(\d+)$/.exec(text);
  const match = url ?? short;
  if (!match?.[1] || !match[2] || !match[3]) {
    throw new Error(`Expected owner/repo#123 or a pull request URL, got "${text}"`);
  }
  return { owner: match[1], repo: match[2], number: Number(match[3]) };
}

export class GitHubClient {
  constructor(
    private readonly token: string,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly baseUrl = 'https://api.github.com',
  ) {}

  private async request(
    path: string,
    init: RequestInit = {},
    accept = 'application/vnd.github+json',
  ) {
    const response = await this.fetchImpl(`${this.baseUrl}${path}`, {
      ...init,
      headers: {
        Accept: accept,
        Authorization: `Bearer ${this.token}`,
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'ai-code-review-agent',
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      },
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      throw new GitHubError(
        `GitHub ${init.method ?? 'GET'} ${path} failed with ${String(response.status)}: ${detail.slice(0, 200)}`,
        response.status,
      );
    }
    return response;
  }

  private base(ref: PullRequestRef): string {
    return `/repos/${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.repo)}/pulls/${String(ref.number)}`;
  }

  async pullRequest(ref: PullRequestRef): Promise<PullRequest> {
    const response = await this.request(this.base(ref));
    return pullSchema.parse(await response.json());
  }

  async diff(ref: PullRequestRef): Promise<string> {
    const response = await this.request(this.base(ref), {}, 'application/vnd.github.diff');
    return response.text();
  }

  /** Bodies of existing review comments (all pages). */
  async commentBodies(ref: PullRequestRef): Promise<string[]> {
    const bodies: string[] = [];
    for (let page = 1; page <= 20; page++) {
      const response = await this.request(
        `${this.base(ref)}/comments?per_page=100&page=${String(page)}`,
      );
      const items = z.array(commentSchema).parse(await response.json());
      bodies.push(...items.map((item) => item.body ?? ''));
      if (items.length < 100) break;
    }
    return bodies;
  }

  /** Posts one review (event COMMENT: never approves or requests changes). */
  async createReview(
    ref: PullRequestRef,
    review: { commitId: string; body: string; comments: ReviewComment[] },
  ): Promise<string> {
    const response = await this.request(`${this.base(ref)}/reviews`, {
      method: 'POST',
      body: JSON.stringify({
        commit_id: review.commitId,
        event: 'COMMENT',
        body: review.body,
        comments: review.comments,
      }),
    });
    const data = z.object({ html_url: z.string() }).parse(await response.json());
    return data.html_url;
  }
}
