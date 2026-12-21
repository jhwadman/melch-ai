/** lib/decisions/errors.ts — what a decision fails with. A message never carries a key. */

export type DecisionErrorCode =
  /** Nothing funds the model's route. */
  | 'DECISION_MISSING_KEY'
  /** The file is not a decision the engine can run. */
  | 'DECISION_BAD_FILE'
  | 'DECISION_EMPTY_INPUT'
  /** The provider's safety filter refused the input. */
  | 'DECISION_BLOCKED'
  /** The turn's step limit or its cancel refused the call before it was made. */
  | 'DECISION_REFUSED'
  /** The caller's signal, or the turn's cancel, stopped a call in flight. */
  | 'DECISION_CANCELLED'
  | 'DECISION_HTTP_ERROR'
  | 'DECISION_UNREACHABLE'
  /** An answer that does not match the questions. */
  | 'DECISION_BAD_ANSWER';

export class DecisionError extends Error {
  readonly code: DecisionErrorCode;
  readonly retryable: boolean;
  readonly status?: number;
  /** For DECISION_BAD_FILE: one `<key.path> — <what>` line per problem. */
  readonly problems?: string[];
  constructor(code: DecisionErrorCode, message: string, opts: { retryable?: boolean; status?: number; problems?: string[]; cause?: unknown } = {}) {
    super(message, opts.cause !== undefined ? { cause: opts.cause } : undefined);
    this.name = 'DecisionError';
    this.code = code;
    this.retryable = opts.retryable ?? false;
    if (opts.status !== undefined) this.status = opts.status;
    if (opts.problems !== undefined) this.problems = opts.problems;
  }
}
