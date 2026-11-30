/**
 * A transparent execution log. Each step is recorded as a structured event and
 * kept in the review plan, so anyone approving a review can see what was sent,
 * what was skipped or dropped and why, which model answered, and what it cost
 * in tokens. Events are also written to stderr as JSON lines (stdout stays free
 * for the review itself).
 */

export interface LogEvent {
  at: string;
  step: string;
  [key: string]: unknown;
}

export class ExecutionLog {
  readonly events: LogEvent[] = [];

  constructor(private readonly echo: boolean = true) {}

  record(step: string, details: Record<string, unknown> = {}): void {
    const event: LogEvent = { at: new Date().toISOString(), step, ...details };
    this.events.push(event);
    if (this.echo) process.stderr.write(`${JSON.stringify(event)}\n`);
  }
}
