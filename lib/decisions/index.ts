/** `melchizedek-agents/decisions` — decision files: check, load and run them (lib/decisions/config.ts, run.ts). */

export { DECISIONS_DIR, RESERVED_OPTION_NAMES, RESERVED_QUESTION_NAMES, decisionSchema, isDecisionFile, loadDecision, validateDecisionConfig } from './config.ts';
export type { DecisionConfig, DecisionQuestion } from './config.ts';
export { DecisionError } from './errors.ts';
export type { DecisionErrorCode } from './errors.ts';
export { answerRoutes, decisionLoader, decisionRefs, resolveDecisions } from './references.ts';
export type { DecisionProblem, LoadDecision } from './references.ts';
export { decisionProvider, decisionTransport } from './providers.ts';
export type { DecisionAnswer, DecisionProvider, DecisionUsage } from './providers.ts';
export { decisionHash, runDecision } from './run.ts';
export type { DecisionResult, RunDecisionOptions } from './run.ts';
