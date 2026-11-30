import { z } from 'zod';

/**
 * The shape of a review. One Zod definition gives both the JSON schema sent to
 * the model (structured outputs) and the validator applied to what comes back:
 * the response is never trusted just because the API constrained it.
 */

export const SEVERITIES = ['critical', 'major', 'minor', 'nit'] as const;
export const CATEGORIES = [
  'bug',
  'security',
  'performance',
  'maintainability',
  'testing',
  'style',
] as const;

export type Severity = (typeof SEVERITIES)[number];

export const findingSchema = z.strictObject({
  file: z.string().min(1).describe('Path exactly as it appears after +++ in the diff'),
  line: z.number().int().positive().describe('New-file line number of an added (+) line'),
  severity: z.enum(SEVERITIES),
  category: z.enum(CATEGORIES),
  title: z.string().min(3).describe('One short sentence naming the problem'),
  explanation: z.string().min(10).describe('Why it is a problem, concretely, in this code'),
  suggestion: z.string().describe('The fix, as text or a short code snippet; empty if none'),
});

export const reviewSchema = z.strictObject({
  summary: z.string().describe('Two or three sentences on the change and its main risks'),
  findings: z.array(findingSchema),
});

export type Finding = z.infer<typeof findingSchema>;
export type ModelReview = z.infer<typeof reviewSchema>;

/**
 * Keywords structured outputs does not accept. They are removed from the schema
 * sent to the API only; Zod still enforces them on the response (validate.ts).
 */
const UNSUPPORTED = new Set(['exclusiveMinimum', 'exclusiveMaximum', 'minimum', 'maximum']);

function strip(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(strip);
  if (node === null || typeof node !== 'object') return node;
  return Object.fromEntries(
    Object.entries(node)
      .filter(([key]) => !UNSUPPORTED.has(key))
      .map(([key, value]) => [key, strip(value)]),
  );
}

/** JSON schema for `output_config.format` (strict objects: additionalProperties false). */
export function reviewJsonSchema(): Record<string, unknown> {
  const schema = strip(z.toJSONSchema(reviewSchema, { target: 'draft-2020-12' })) as Record<
    string,
    unknown
  >;
  delete schema['$schema'];
  return schema;
}

const SEVERITY_RANK: Record<Severity, number> = { critical: 0, major: 1, minor: 2, nit: 3 };

export function bySeverity(a: Finding, b: Finding): number {
  return (
    SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
    a.file.localeCompare(b.file) ||
    a.line - b.line
  );
}

export function atLeast(severity: Severity, threshold: Severity): boolean {
  return SEVERITY_RANK[severity] <= SEVERITY_RANK[threshold];
}
