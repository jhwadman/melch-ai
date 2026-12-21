/**
 * lib/decisions/references.ts — the decision files a syndicate names, and
 * how they load.
 *
 * A workflow names one on a node (`decision: decisions/x.yaml`), a script
 * lists them (`script.decisions`). `decisionLoader` reads them from the
 * definition's own `bundled_decisions` when it carries any (a registry
 * version is one unit, as its nested syndicates are), else from the agents
 * folder. `resolveDecisions` loads every one and checks what the syndicate's
 * own schema cannot, since it reads no other file: the routed question
 * exists, and the routing map names answers it can give and leaves none out.
 */

import { nestedLoader } from '../loadSyndicate.ts';
import type { SyndicateYamlConfig } from '../loadSyndicate.ts';
import { DEFAULT_ROUTE_KEY, UNSURE_ROUTE_KEY, isWorkflowSyndicate, nodeKind } from '../workflowConfig.ts';
import { loadDecision, validateDecisionConfig } from './config.ts';
import type { DecisionConfig, DecisionQuestion } from './config.ts';
import { DecisionError } from './errors.ts';

export type LoadDecision = (ref: string) => DecisionConfig;

type Refs = Pick<SyndicateYamlConfig, 'workflow' | 'script'>;

/** Every decision file a syndicate itself names (not its nested syndicates'), once each. */
export function decisionRefs(config: Partial<Refs>): string[] {
  const nodes = config.workflow && typeof config.workflow === 'object' ? Object.values(config.workflow.nodes ?? {}) : [];
  const listed = config.script && typeof config.script === 'object' && Array.isArray(config.script.decisions) ? config.script.decisions : [];
  return [...new Set([...nodes.map((n) => n?.decision), ...listed].filter((ref): ref is string => typeof ref === 'string'))];
}

/** How a definition's decisions load: from its bundle only, when it was published as a unit, else from files. */
export function decisionLoader(config: Partial<Pick<SyndicateYamlConfig, 'bundled_references' | 'bundled_decisions'>>, fromFiles: LoadDecision = (ref) => loadDecision(ref)): LoadDecision {
  const bundle = config.bundled_decisions ?? (config.bundled_references ? {} : undefined);
  if (!bundle) return fromFiles;
  return (ref) => {
    if (!Object.hasOwn(bundle, ref)) {
      throw new DecisionError('DECISION_BAD_FILE', `Decision '${ref}' is not in this definition's bundle; republish it so the bundle is complete.`);
    }
    return validateDecisionConfig(bundle[ref], `bundled:${ref}`);
  };
}

/** The nested syndicates in a bundle that name a decision, with their own variables filled in as a run fills them. */
export function nestedWithDecisions(references: Record<string, unknown> = {}): Array<{ ref: string; config: SyndicateYamlConfig }> {
  const load = nestedLoader({ bundled_references: references } as SyndicateYamlConfig);
  return Object.entries(references)
    .filter(([, raw]) => raw !== null && typeof raw === 'object' && decisionRefs(raw as Partial<Refs>).length > 0)
    .map(([ref]) => ({ ref, config: load(ref) }));
}

/**
 * The decisions a definition and the nested syndicates in `references` name,
 * read from the agents folder and checked, for the registry publisher to
 * store with it. Undefined when they name none.
 */
export function bundleDecisions(config: unknown, references: Record<string, unknown> = {}, options: { agentsDir?: string } = {}): Record<string, DecisionConfig> | undefined {
  const own = config && typeof config === 'object' ? decisionRefs(config as Partial<Refs>) : [];
  const refs = new Set([...own, ...nestedWithDecisions(references).flatMap((n) => decisionRefs(n.config))]);
  return refs.size ? Object.fromEntries([...refs].map((ref) => [ref, loadDecision(ref, options)])) : undefined;
}

export interface DecisionProblem {
  path: readonly PropertyKey[];
  message: string;
}

/** Loads every decision a syndicate names, and lists what is wrong with how it uses them. */
export function resolveDecisions(config: SyndicateYamlConfig, load: LoadDecision = decisionLoader(config)): { decisions: Map<string, DecisionConfig>; problems: DecisionProblem[] } {
  const decisions = new Map<string, DecisionConfig>();
  const problems: DecisionProblem[] = [];
  const read = (ref: string, path: readonly PropertyKey[]): DecisionConfig | undefined => {
    if (!decisions.has(ref)) {
      try {
        decisions.set(ref, load(ref));
      } catch (err) {
        problems.push({ path, message: err instanceof Error ? err.message : String(err) });
      }
    }
    return decisions.get(ref);
  };
  (config.script?.decisions ?? []).forEach((ref, i) => read(ref, ['script', 'decisions', i]));
  if (!isWorkflowSyndicate(config)) return { decisions, problems };

  const nodes = config.workflow.nodes ?? {};
  for (const [name, node] of Object.entries(nodes)) {
    if (nodeKind(node) !== 'decision') continue;
    const at = ['workflow', 'nodes', name] as const;
    const decision = read(node.decision!, [...at, 'decision']);
    if (!decision || node.route_key === undefined) continue;
    const question = Object.hasOwn(decision.questions, node.route_key) ? decision.questions[node.route_key]! : undefined;
    if (!question) {
      problems.push({ path: [...at, 'route_key'], message: `${node.decision} has no question '${node.route_key}' (it asks: ${Object.keys(decision.questions).join(', ')})` });
      continue;
    }
    config.workflow.edges.forEach((chain, i) =>
      chain.forEach((element, j) => {
        if (typeof element !== 'object' || Array.isArray(element) || chain[j - 1] !== name) return;
        for (const message of routingMapProblems(node.route_key!, question, Object.keys(element))) problems.push({ path: ['workflow', 'edges', i, j], message });
      }),
    );
  }
  return { decisions, problems };
}

/** The routes a question's answer can take, as text. */
export function answerRoutes(question: DecisionQuestion): string[] {
  if (question.type === 'yes_no') return ['true', 'false'];
  return question.type === 'choice' ? Object.keys(question.options) : question.levels.map((_, level) => String(level));
}

function routingMapProblems(name: string, question: DecisionQuestion, keys: string[]): string[] {
  const answers = answerRoutes(question);
  // The graph reads an integer-shaped key as a number (adkRouteString), so '007' and '7' are one route there.
  const renumbered = answers.filter((a) => /^-?\d+$/.test(a) && String(Number(a)) !== a);
  if (renumbered.length) return [`${renumbered.map((a) => `'${a}'`).join(', ')} would be read as a number in a route; rename the option in '${name}' (for example code_${renumbered[0]})`];
  const strange = keys.filter((k) => k !== DEFAULT_ROUTE_KEY && k !== UNSURE_ROUTE_KEY && !answers.includes(k));
  const out = strange.map((k) => `'${k}' is not an answer to '${name}' (${answers.join(', ')}, ${UNSURE_ROUTE_KEY} or ${DEFAULT_ROUTE_KEY})`);
  if (keys.includes(DEFAULT_ROUTE_KEY)) return out;
  // With no default, an answer the map leaves out would end the walk without a word.
  const missing = [...answers, ...(question.min_confidence !== undefined ? [UNSURE_ROUTE_KEY] : [])].filter((a) => !keys.includes(a));
  if (missing.length) out.push(`no route for ${missing.map((m) => `'${m}'`).join(', ')}; add ${missing.length === 1 ? 'it' : 'them'} or a ${DEFAULT_ROUTE_KEY}`);
  return out;
}
