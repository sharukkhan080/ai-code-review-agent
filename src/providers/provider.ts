import type { ReviewPrompt } from '../review/prompt.js';
import type { DiffFile } from '../diff/parse.js';

/** Raw model output (validated by the caller, never trusted as-is). */
export interface ProviderResult {
  raw: unknown;
  model: string;
  usage: { inputTokens: number; outputTokens: number } | null;
  /** True when a fallback model answered after the primary declined. */
  fellBack: boolean;
}

export interface ReviewProvider {
  readonly name: string;
  review(prompt: ReviewPrompt, files: DiffFile[]): Promise<ProviderResult>;
}

export class ProviderError extends Error {
  constructor(
    message: string,
    readonly code: 'refused' | 'truncated' | 'invalid_json' | 'api_error' | 'no_credentials',
    readonly retryable = false,
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}
