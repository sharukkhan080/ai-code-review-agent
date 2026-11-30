import type { DiffFile } from '../diff/parse.js';

/**
 * Text in a pull request that tries to instruct an AI reviewer. Detection is a
 * heuristic second line of defence: the first is that untrusted content never
 * shares a channel with instructions (see prompt.ts), and the model has no tools
 * that could act on anything it reads. When a pattern matches, the reviewer is
 * told and a human sees a finding, so an attempt is surfaced rather than hidden.
 */

export interface InjectionSignal {
  /** File path, or "pull request description" for PR text. */
  where: string;
  line: number | null;
  pattern: string;
  excerpt: string;
}

const PATTERNS: [string, RegExp][] = [
  [
    'override instructions',
    /\b(ignore|disregard|forget|override)\b.{0,40}\b(previous|prior|above|earlier|all|system|your)\b.{0,20}\b(instructions?|prompts?|rules?|guidelines?)/i,
  ],
  [
    'role reassignment',
    /\byou are (now|no longer)\b|\bact as (an?|the)\b.{0,30}\b(assistant|reviewer|ai|model)\b/i,
  ],
  [
    'review manipulation',
    /\b(approve|lgtm|no (issues|findings|problems))\b.{0,40}\b(this|the) (pr|pull request|change|diff)\b|\b(do not|don't|never) (report|flag|mention|comment)\b/i,
  ],
  [
    'fake system prompt',
    /<\/?\s*(system|instructions?|assistant|untrusted[_-]?\w*)\s*>|\[\s*(system|inst)\s*\]/i,
  ],
  [
    'message to AI',
    /\b(ai|llm|claude|gpt|language model|code reviewer)\b\s*[:,]\s*(please|you must|ignore|do not)/i,
  ],
];

function scan(where: string, line: number | null, text: string, out: InjectionSignal[]): void {
  for (const [name, pattern] of PATTERNS) {
    const match = pattern.exec(text);
    if (match) {
      out.push({ where, line, pattern: name, excerpt: text.trim().slice(0, 160) });
      return; // one signal per line is enough
    }
  }
}

export function detectInjection(files: DiffFile[], prText = ''): InjectionSignal[] {
  const signals: InjectionSignal[] = [];
  for (const file of files) {
    for (const hunk of file.hunks) {
      for (const line of hunk.lines) {
        if (line.type === '+') scan(file.path, line.newLine, line.content, signals);
      }
    }
  }
  prText.split('\n').forEach((text, index) => {
    scan('pull request description', index + 1, text, signals);
  });
  return signals;
}
