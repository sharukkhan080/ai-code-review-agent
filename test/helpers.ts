import { readFileSync } from 'node:fs';
import { ExecutionLog } from '../src/log.js';

export function example(name: string): string {
  return readFileSync(new URL(`../examples/diffs/${name}.diff`, import.meta.url), 'utf8');
}

/** A log that records events without writing to stderr. */
export function quietLog(): ExecutionLog {
  return new ExecutionLog(false);
}

export const NO_PR = { title: '', body: '' };
