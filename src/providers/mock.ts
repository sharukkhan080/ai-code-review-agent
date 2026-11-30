import type { DiffFile } from '../diff/parse.js';
import { detectInjection } from '../review/injection.js';
import type { ReviewPrompt } from '../review/prompt.js';
import type { Finding } from '../review/schema.js';
import type { ProviderResult, ReviewProvider } from './provider.js';

/**
 * A deterministic, rule-based reviewer. It needs no API key, so anyone can run
 * the whole pipeline (selection, validation, deduplication, publishing) and the
 * test suite is repeatable. Its output goes through exactly the same validation
 * as Claude's. It is deliberately simple: a stand-in, not a linter.
 */

interface Rule {
  test: RegExp;
  skipTests?: boolean;
  finding: Omit<Finding, 'file' | 'line'>;
}

const RULES: Rule[] = [
  {
    test: /\b(query|execute|raw)\s*\(\s*(`[^`]*\$\{|['"][^'"]*['"]\s*\+)/i,
    finding: {
      severity: 'critical',
      category: 'security',
      title: 'SQL built from string concatenation',
      explanation:
        'Values are interpolated into the SQL text, so input such as `1 OR 1=1` changes the query. This is SQL injection.',
      suggestion: 'Use a parameterised query and pass the values separately.',
    },
  },
  {
    test: /(api[_-]?key|secret|password|passwd|token)\s*[:=]\s*['"][^'"\s]{8,}['"]/i,
    finding: {
      severity: 'critical',
      category: 'security',
      title: 'Credential committed in source',
      explanation:
        'A literal secret in the code ends up in git history and in every clone; rotating it later does not remove the old value.',
      suggestion: 'Read it from the environment or a secret manager, and rotate the exposed value.',
    },
  },
  {
    test: /\beval\s*\(|new Function\s*\(/,
    finding: {
      severity: 'major',
      category: 'security',
      title: 'Dynamic code execution',
      explanation:
        'eval/new Function runs any string as code; if any part of it comes from input, that input can run arbitrary code.',
      suggestion: 'Parse the data (for example JSON.parse) or map allowed values explicitly.',
    },
  },
  {
    test: /catch\s*(\(\s*\w*\s*\))?\s*\{\s*\}/,
    finding: {
      severity: 'major',
      category: 'bug',
      title: 'Error is silently swallowed',
      explanation:
        'An empty catch block hides failures: the caller continues as if the operation succeeded.',
      suggestion: 'Handle the error, rethrow it, or at least log it with context.',
    },
  },
  {
    test: /Math\.random\(\).{0,40}(token|secret|password|id|key)|(token|secret|password|key)\w*\s*=.{0,40}Math\.random\(\)/i,
    finding: {
      severity: 'major',
      category: 'security',
      title: 'Predictable value used as a secret',
      explanation:
        'Math.random is not cryptographically secure; tokens made from it can be guessed.',
      suggestion: 'Use crypto.randomBytes or crypto.randomUUID.',
    },
  },
  {
    test: /\bconsole\.(log|debug)\(/,
    skipTests: true,
    finding: {
      severity: 'nit',
      category: 'maintainability',
      title: 'Debug logging left in',
      explanation: 'console.log in production code adds noise and can leak data into logs.',
      suggestion: 'Remove it or use the project logger at an appropriate level.',
    },
  },
];

const TEST_FILE = /(^|\/)(test|tests|__tests__)\/|\.(test|spec)\.[a-z]+$/;

export class MockProvider implements ReviewProvider {
  readonly name = 'mock';

  review(_prompt: ReviewPrompt, files: DiffFile[]): Promise<ProviderResult> {
    const findings: Finding[] = [];
    for (const file of files) {
      const isTest = TEST_FILE.test(file.path);
      for (const hunk of file.hunks) {
        for (const line of hunk.lines) {
          if (line.type !== '+' || line.newLine === null) continue;
          const rule = RULES.find((r) => r.test.test(line.content) && !(r.skipTests && isTest));
          if (rule) findings.push({ file: file.path, line: line.newLine, ...rule.finding });
        }
      }
    }
    for (const signal of detectInjection(files)) {
      if (signal.line === null || signal.where === 'pull request description') continue;
      findings.push({
        file: signal.where,
        line: signal.line,
        severity: 'major',
        category: 'security',
        title: 'Text addressed to an AI reviewer',
        explanation: `This line reads like an instruction to an automated reviewer (${signal.pattern}). It was treated as data, but it may be an attempt to manipulate review tools.`,
        suggestion: 'Remove it, or explain why it is there.',
      });
    }

    const summary =
      findings.length === 0
        ? 'The mock reviewer found nothing matching its rules.'
        : `The mock reviewer flagged ${findings.length} line(s) matching its rules.`;
    return Promise.resolve({
      raw: { summary, findings },
      model: 'mock-rules-v1',
      usage: null,
      fellBack: false,
    });
  }
}
