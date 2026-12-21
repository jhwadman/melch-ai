/**
 * lib/decisions/config.ts — a decision file: its shape, its check, its loader.
 *
 * WHY this file exists:
 *   A decision model reads a text and answers typed questions with
 *   probabilities. It holds no conversation, calls no tool and writes no
 *   prose, so it is not an agent, and a decision is not a syndicate: it is
 *   its own YAML file, told apart by a top-level `decision_name`.
 *
 * WHERE IT LIVES:
 *   In the `decisions/` folder of the agents root (or of the shipped
 *   `examples/` and `templates/`), at any depth below it. The A2A server,
 *   the MCP server, the authoring tools and the project scan read every YAML
 *   at the agents root as a syndicate, so `loadDecision` refuses a decision
 *   anywhere else. Reads go through `readSyndicateFile`, so the path jail and
 *   the shipped-file fallback are the syndicate loader's own.
 *
 * LIMITS are the narrower of the two providers', so a file that loads is
 * valid on either model: 2 to 255 options, 2 to 10 levels.
 */

import path from 'node:path';
import { z } from 'zod';

import { readSyndicateFile } from '../loadSyndicate.ts';
import type { LoadSyndicateOptions } from '../loadSyndicate.ts';
import { resolveAgentsDir } from '../project.ts';
import { DecisionError } from './errors.ts';
import { decisionProvider } from './providers.ts';

/** The folder of the agents root decision files live in. */
export const DECISIONS_DIR = 'decisions';
/** Question names a decision's output keeps for itself. */
export const RESERVED_QUESTION_NAMES: readonly string[] = ['decision', 'input', 'route'];
/** Option names a routing map keeps for itself. */
export const RESERVED_OPTION_NAMES: readonly string[] = ['unsure', 'default'];

const text = z.string().refine((s) => s.trim() !== '', 'must not be empty');
const ask = text.describe('The question, in one sentence.');
const minConfidence = z.number().min(0).max(1).optional().describe('Below this confidence the answer is unsure. Off when absent.');

const yesNo = z
  .strictObject({
    type: z.literal('yes_no'),
    ask,
    yes: text.optional().describe('What yes means. With `no`, or neither.'),
    no: text.optional().describe('What no means. With `yes`, or neither.'),
    min_confidence: minConfidence,
  })
  .refine((q) => (q.yes === undefined) === (q.no === undefined), 'describe both `yes` and `no`, or neither');

const optionName = z
  .string()
  .min(1)
  .max(128)
  .refine((s) => s === s.trim() && !/[\u0000-\u001f\u007f]/.test(s), 'an option name has no leading or trailing space and no control character')
  .refine((s) => !RESERVED_OPTION_NAMES.includes(s), `an option may not be named ${RESERVED_OPTION_NAMES.join(' or ')}: a routing map uses those keys`);

const choice = z.strictObject({
  type: z.literal('choice'),
  ask,
  options: z
    .record(optionName, z.string())
    .refine((o) => Object.keys(o).length >= 2 && Object.keys(o).length <= 255, 'takes 2 to 255 options')
    .describe('Each option and what it means.'),
  min_confidence: minConfidence,
});

const score = z.strictObject({
  type: z.literal('score'),
  ask,
  levels: z.array(text).min(2).max(10).describe('What each level means, lowest first. The answer is a level, from 0.'),
  min_confidence: minConfidence,
});

const questionName = z
  .string()
  .regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/, 'a question name starts with a letter and holds letters, digits, "_" and "-" (at most 64)')
  .refine((s) => !RESERVED_QUESTION_NAMES.includes(s), `a question may not be named ${RESERVED_QUESTION_NAMES.join(' or ')}: the output keeps those keys`);

export const decisionSchema = z.strictObject({
  decision_name: text.describe('Display name.'),
  description: z.string().optional(),
  model: text
    .refine((m) => decisionProvider(m) !== null, 'is not a decision model: use a jev-* or a gemini-decision-* id')
    .describe('A decision model: jev-latest, gemini-decision-2.'),
  context: z.string().optional().describe('Standing guidance, sent before the input on every call.'),
  questions: z
    .record(questionName, z.discriminatedUnion('type', [yesNo, choice, score]))
    .refine((q) => Object.keys(q).length >= 1 && Object.keys(q).length <= 100, 'takes 1 to 100 questions'),
});

export type DecisionConfig = z.infer<typeof decisionSchema>;
export type DecisionQuestion = DecisionConfig['questions'][string];

/** Whether a parsed YAML is a decision file rather than a syndicate. */
export function isDecisionFile(raw: unknown): boolean {
  return raw !== null && typeof raw === 'object' && !Array.isArray(raw) && 'decision_name' in raw;
}

/** The decision a parsed YAML holds; a `DECISION_BAD_FILE` error lists every problem with its key path. */
export function validateDecisionConfig(raw: unknown, file?: string): DecisionConfig {
  const result = decisionSchema.safeParse(raw);
  if (result.success) return result.data;
  const problems = result.error.issues.map((issue) => {
    // A record's key problem carries the reason one level down.
    const nested = 'issues' in issue && Array.isArray(issue.issues) ? (issue.issues as Array<{ message: string }>).map((i) => i.message).join('; ') : '';
    return `${issue.path.map(String).join('.') || '(root)'} — ${nested || issue.message}`;
  });
  const where = file ? `${file}: ` : '';
  throw new DecisionError(
    'DECISION_BAD_FILE',
    problems.length === 1 ? `${where}${problems[0]}` : `${where}${problems.length} problems in this decision:\n  ${problems.join('\n  ')}`,
    { problems },
  );
}

/** Reads and checks one decision file, by its path from the agents root (`decisions/support_triage.yaml`). */
export function loadDecision(file: string, options: Pick<LoadSyndicateOptions, 'agentsDir' | 'shippedFallback'> = {}): DecisionConfig {
  let read: ReturnType<typeof readSyndicateFile>;
  try {
    read = readSyndicateFile(file, options);
  } catch (err) {
    throw new DecisionError('DECISION_BAD_FILE', `${file} could not be read as a decision: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
  }
  const { raw, label, filePath } = read;
  const segments = path.relative(resolveAgentsDir(options.agentsDir), filePath).split(path.sep);
  const folder = segments[0] === 'examples' || segments[0] === 'templates' ? segments.slice(1) : segments;
  if (folder.length < 2 || folder[0] !== DECISIONS_DIR) {
    throw new DecisionError('DECISION_BAD_FILE', `${label}: a decision file lives in the ${DECISIONS_DIR}/ folder of the agents folder`);
  }
  return validateDecisionConfig(raw, label);
}
