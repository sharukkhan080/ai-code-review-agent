import Anthropic from '@anthropic-ai/sdk';
import type { ReviewPrompt } from '../review/prompt.js';
import { reviewJsonSchema } from '../review/schema.js';
import { ProviderError, type ProviderResult, type ReviewProvider } from './provider.js';

export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export interface AnthropicOptions {
  model?: string;
  effort?: Effort;
  maxOutputTokens?: number;
  /** Injected in tests; defaults to a client reading ANTHROPIC_API_KEY. */
  client?: Pick<Anthropic, 'beta'>;
}

/**
 * Claude as the reviewer: one Messages API call with a JSON-schema output
 * format. No tools are offered, so nothing in the reviewed code can make the
 * model take an action. Server-side refusal fallback is on, because diffs that
 * contain security-sensitive code can trip a classifier on the primary model.
 */
export class AnthropicProvider implements ReviewProvider {
  readonly name = 'anthropic';
  private readonly client: Pick<Anthropic, 'beta'>;
  private readonly model: string;
  private readonly effort: Effort;
  private readonly maxOutputTokens: number;

  constructor(options: AnthropicOptions = {}) {
    this.model = options.model ?? 'claude-opus-5-5';
    this.effort = options.effort ?? 'high';
    this.maxOutputTokens = options.maxOutputTokens ?? 16_000;
    if (options.client) {
      this.client = options.client;
    } else {
      if (!process.env['ANTHROPIC_API_KEY'] && !process.env['ANTHROPIC_AUTH_TOKEN']) {
        throw new ProviderError(
          'Set ANTHROPIC_API_KEY to use Claude, or run with --provider mock.',
          'no_credentials',
        );
      }
      this.client = new Anthropic();
    }
  }

  async review(prompt: ReviewPrompt): Promise<ProviderResult> {
    let response: Anthropic.Beta.BetaMessage;
    try {
      response = await this.client.beta.messages.create({
        model: this.model,
        max_tokens: this.maxOutputTokens,
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        thinking: { type: 'adaptive' },
        output_config: {
          effort: this.effort,
          format: { type: 'json_schema', schema: reviewJsonSchema() },
        },
        system: prompt.system,
        messages: [{ role: 'user', content: prompt.user }],
      });
    } catch (error) {
      if (error instanceof Anthropic.RateLimitError) {
        throw new ProviderError('Rate limited by the Anthropic API', 'api_error', true);
      }
      if (error instanceof Anthropic.APIError) {
        const retryable = error.status === undefined || error.status >= 500;
        throw new ProviderError(
          `Anthropic API error ${String(error.status)}: ${error.message}`,
          'api_error',
          retryable,
        );
      }
      throw error;
    }

    if (response.stop_reason === 'refusal') {
      const category = response.stop_details?.category ?? 'unspecified';
      throw new ProviderError(`The model declined to review (category: ${category})`, 'refused');
    }
    if (response.stop_reason === 'max_tokens') {
      throw new ProviderError(
        'The review was cut off at the output limit; raise --max-output-tokens or review fewer files',
        'truncated',
      );
    }

    const text = response.content
      .filter((block) => block.type === 'text')
      .map((block) => block.text)
      .join('');
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      throw new ProviderError('The model did not return valid JSON', 'invalid_json');
    }

    const fellBack = (response.usage.iterations ?? []).some(
      (entry) => entry.type === 'fallback_message',
    );
    return {
      raw,
      model: response.model,
      usage: {
        inputTokens: response.usage.input_tokens,
        outputTokens: response.usage.output_tokens,
      },
      fellBack,
    };
  }
}
