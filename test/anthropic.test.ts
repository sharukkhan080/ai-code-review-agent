import Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it } from 'vitest';
import { AnthropicProvider } from '../src/providers/anthropic.js';
import { ProviderError } from '../src/providers/provider.js';
import type { ReviewPrompt } from '../src/review/prompt.js';

const prompt: ReviewPrompt = { system: 'SYSTEM', user: 'USER', boundary: 'b' };

type Create = (params: Record<string, unknown>) => Promise<unknown>;

/** A stand-in for the SDK client's beta.messages.create, recording each request. */
function fakeClient(respond: Create) {
  const requests: Record<string, unknown>[] = [];
  const client = {
    beta: {
      messages: {
        create: (params: Record<string, unknown>) => {
          requests.push(params);
          return respond(params);
        },
      },
    },
  } as unknown as Pick<Anthropic, 'beta'>;
  return { client, requests };
}

const message = (over: Record<string, unknown> = {}) => ({
  model: 'claude-opus-5-5',
  stop_reason: 'end_turn',
  stop_details: null,
  content: [
    { type: 'thinking', thinking: '' },
    { type: 'text', text: '{"summary":"ok","findings":[]}' },
  ],
  usage: { input_tokens: 1200, output_tokens: 80 },
  ...over,
});

describe('AnthropicProvider', () => {
  it('sends one tool-free structured-output request with refusal fallback', async () => {
    const { client, requests } = fakeClient(() => Promise.resolve(message()));
    const result = await new AnthropicProvider({ client }).review(prompt);

    expect(result).toEqual({
      raw: { summary: 'ok', findings: [] },
      model: 'claude-opus-5-5',
      usage: { inputTokens: 1200, outputTokens: 80 },
      fellBack: false,
    });
    const request = requests[0]!;
    expect(request).toMatchObject({
      model: 'claude-opus-5-5',
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      thinking: { type: 'adaptive' },
      system: 'SYSTEM',
      messages: [{ role: 'user', content: 'USER' }],
      output_config: { effort: 'high', format: { type: 'json_schema' } },
    });
    expect(request).not.toHaveProperty('tools');
  });

  it('reports when a fallback model answered', async () => {
    const { client } = fakeClient(() =>
      Promise.resolve(
        message({
          model: 'claude-opus-4-8',
          usage: { input_tokens: 1, output_tokens: 1, iterations: [{ type: 'fallback_message' }] },
        }),
      ),
    );
    const result = await new AnthropicProvider({ client }).review(prompt);
    expect(result.fellBack).toBe(true);
    expect(result.model).toBe('claude-opus-4-8');
  });

  it('turns refusals, truncation and bad JSON into typed errors', async () => {
    const cases: [Record<string, unknown>, ProviderError['code']][] = [
      [{ stop_reason: 'refusal', stop_details: { category: 'cyber' }, content: [] }, 'refused'],
      [{ stop_reason: 'max_tokens' }, 'truncated'],
      [{ content: [{ type: 'text', text: 'Here is my review: ...' }] }, 'invalid_json'],
    ];
    for (const [over, code] of cases) {
      const { client } = fakeClient(() => Promise.resolve(message(over)));
      await expect(new AnthropicProvider({ client }).review(prompt)).rejects.toMatchObject({
        code,
      });
    }
  });

  it('marks rate limits and server errors as retryable, client errors as not', async () => {
    const cases: [number, boolean][] = [
      [429, true],
      [529, true],
      [400, false],
    ];
    for (const [status, retryable] of cases) {
      const error = Anthropic.APIError.generate(status, {}, 'failed', new Headers());
      const { client } = fakeClient(() => Promise.reject(error));
      await expect(new AnthropicProvider({ client }).review(prompt)).rejects.toMatchObject({
        code: 'api_error',
        retryable,
      });
    }
  });

  it('refuses to start without credentials', () => {
    expect(() => new AnthropicProvider()).toThrow(/ANTHROPIC_API_KEY/);
  });
});
