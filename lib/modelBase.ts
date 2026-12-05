/**
 * lib/modelBase.ts — moving an agent file onto another provider (a "base"):
 * each agent's model is read as a tier (lib/modelTiers.ts) and written as
 * that base's id for the tier. The file is edited as text at the parsed
 * nodes' source positions, so comments, key order, quoting and every byte
 * not named in the result stay as they were; a `model:` line inside an
 * instruction is prose and never moves (templates/prompt_writer.yaml holds
 * whole example files there).
 *
 * With the model go the settings the new model refuses or does not use
 * (fitSampling, below), and the Gemini-only tools that have a
 * provider-neutral equivalent (google_search → web_search, url_context →
 * web_extract). Pure: no files, no network, no environment.
 */
import { isMap, isScalar, isSeq, LineCounter, parseDocument, type Pair, type Scalar, type YAMLMap, type YAMLSeq } from 'yaml';
import { modelFor, providerOfModel, tierOf, type Base } from './modelTiers.ts';

// ── Sampling settings that do not carry across providers ─────────────────
//
// A setting the agent's new model refuses or does not use comes out with the
// move. What each provider does with temperature, top_p and stop as the
// adapters send them (lib/models/):
//
//   Claude            none of the three is sent (ADR 0049): unused.
//   OpenAI gpt-5*, o*  temperature and top_p are not sent (gptAdapter acceptsSampling): unused.
//   Gemini 3 and later temperature is sent and accepted, and does not change the answers: unused.
//   Gemini 4          top_p is sent and ignored as well: unused.
//   Moonshot kimi-*   Moonshot refuses any temperature but 1 and any top_p but 0.95: the turn fails.
//   DeepSeek          thinking is on by default; in it temperature does nothing and top_p is
//                     fixed (deepseek-flash raises anything under 0.95 to 0.95).
//   TypeSafe jev-*    a decision model (ADR 0144): no setting is sent.
//   Gemini 2.x, Grok, Ollama, other GPT: sent and honoured.

export type SamplingKey = 'temperature' | 'top_p' | 'stop';

/** What a model does with a setting: refuses the request, or takes it and does nothing with it. */
export type SamplingFate = 'rejected' | 'ignored';

/** The two spellings an agent may write a setting in: YAML v2 `sampling:` and v1 `generateContentConfig:`. */
const SPELLINGS: Record<SamplingKey, Array<[string, string]>> = {
  temperature: [['sampling', 'temperature'], ['generateContentConfig', 'temperature']],
  top_p: [['sampling', 'top_p'], ['generateContentConfig', 'topP']],
  stop: [['sampling', 'stop'], ['generateContentConfig', 'stopSequences']],
};

const geminiMajor = (model: string): number | null => {
  const m = /^gemini-(\d+)/.exec(model);
  return m ? Number(m[1]) : null;
};

/** What `model` does with `key` set to `value`, or null when it uses it as written. */
export function samplingFate(model: string, key: SamplingKey, value: unknown): { fate: SamplingFate; why: string } | null {
  if (model.startsWith('ollama/') || /^grok-/.test(model)) return null;
  if (/^claude-/.test(model)) return { fate: 'ignored', why: 'Claude models do not use sampling settings: the engine does not send them.' };
  if (/^jev-/.test(model)) return { fate: 'ignored', why: 'Jev is a decision model: it takes no sampling settings, and the engine sends none.' };
  if (/^gpt-5|^o\d/.test(model)) {
    return key === 'stop' ? null : { fate: 'ignored', why: `OpenAI's reasoning models do not use ${key}: the engine does not send it.` };
  }
  if (/^kimi-/.test(model)) {
    if (key === 'temperature' && value !== 1) return { fate: 'rejected', why: 'Moonshot refuses any temperature but 1 on Kimi models, so every turn fails.' };
    if (key === 'top_p' && value !== 0.95) return { fate: 'rejected', why: 'Moonshot refuses any top_p but 0.95 on Kimi models, so every turn fails.' };
    return null;
  }
  if (/^deepseek-/.test(model)) {
    if (key === 'temperature') return { fate: 'ignored', why: 'DeepSeek thinks by default, and a thinking turn does not use temperature.' };
    if (key === 'top_p' && !(model === 'deepseek-flash' && typeof value === 'number' && value >= 0.95)) {
      return { fate: 'ignored', why: model === 'deepseek-flash' ? 'deepseek-flash raises any top_p under 0.95 to 0.95 while it thinks.' : 'DeepSeek fixes top_p while it thinks.' };
    }
    return null;
  }
  if (/^gpt-/.test(model)) return null;
  const major = geminiMajor(model);
  if (major !== null && major >= 3 && key === 'temperature') {
    return { fate: 'ignored', why: 'Gemini 3 and later accept a temperature but do not use it: answers vary the same at any value.' };
  }
  if (major !== null && major >= 4 && key === 'top_p') {
    return { fate: 'ignored', why: 'Gemini 4 accepts a top_p but does not use it.' };
  }
  return null;
}

type AgentRecord = Record<string, any>;

/**
 * An agent moved to `model`: every setting the new model refuses or does not
 * use, taken out (an emptied block goes too, as the schema refuses an empty
 * `sampling:`). Returns the agent otherwise as it was, what was removed (for
 * the person) and where (YAML paths under the agent: [block, field], or
 * [block] when the block emptied, for editing the file in place).
 */
export function fitSampling(agent: AgentRecord, model: string): { agent: AgentRecord; dropped: Array<{ what: string; fate: SamplingFate }>; removed: string[][] } {
  const next: AgentRecord = { ...agent, model };
  const dropped: Array<{ what: string; fate: SamplingFate }> = [];
  const removed: string[][] = [];
  for (const key of Object.keys(SPELLINGS) as SamplingKey[]) {
    for (const [block, field] of SPELLINGS[key]) {
      const value = next[block]?.[field];
      if (value === undefined) continue;
      const f = samplingFate(model, key, value);
      if (!f) continue;
      const { [field]: _gone, ...rest } = next[block];
      if (Object.keys(rest).length) {
        next[block] = rest;
        removed.push([block, field]);
      } else {
        delete next[block];
        removed.push([block]);
      }
      dropped.push({ what: `${key} ${JSON.stringify(value)}`, fate: f.fate });
    }
  }
  return { agent: next, dropped, removed };
}

/** One sentence for the person about what a model change took out of the file, or null when it took nothing. */
export function fitLine(model: string, dropped: Array<{ what: string; fate: SamplingFate }>): string | null {
  const said = (fate: SamplingFate) => dropped.filter((d) => d.fate === fate).map((d) => d.what);
  const parts = [
    ...(said('rejected').length ? [`${said('rejected').join(' and ')}, which it refuses`] : []),
    ...(said('ignored').length ? [`${said('ignored').join(' and ')}, which it does not use`] : []),
  ];
  return parts.length ? `Model set to ${model}: removed ${parts.join('; ')}.` : null;
}

// ── Rebasing a file ───────────────────────────────────────────────────────

export interface RebaseOptions {
  /** The installed Ollama model the three tiers write on the `ollama` base (`qwen3:8b` or `ollama/qwen3:8b`). */
  local?: string | null;
  /**
   * The bases whose models move. Default Gemini's alone: the starter pack is written there, and a file that
   * names other providers on purpose (model_zoo, claude) keeps them. 'any' moves every model with a tier.
   */
  from?: readonly Base[] | 'any';
}

export interface RebaseResult {
  text: string;
  /** Each model scalar rewritten; `line` is 1-based in the source text. */
  changed: Array<{ line: number; path: string; from: string; to: string }>;
  /** Each model left as written on an agent that is not on the base, and why. */
  kept: Array<{ line: number; path: string; model: string; why: string }>;
  /** Each tool entry renamed (`to` the new name) or taken out as a duplicate (`to` null). */
  tools: Array<{ line: number; path: string; from: string; to: string | null; why: string }>;
  /** Source lines deleted, 1-based and inclusive: the settings fitSampling takes out, and duplicate tool entries. */
  removed: Array<{ from: number; to: number; path: string }>;
  notes: string[];
}

/** The keys outside an agent's own `model` that name a model, under the agent. */
const AGENT_MODEL_KEYS: ReadonlyArray<readonly string[]> = [['fallback_model'], ['context', 'summary_model']];

/** Bases whose models drop the native web_search tool with a warning (DOCUMENTATION.md §5). */
const NO_NATIVE_SEARCH: ReadonlySet<Base> = new Set(['moonshot', 'deepseek', 'ollama']);

const BASE_NAME: Record<Base, string> = {
  gemini: 'Gemini', anthropic: 'Anthropic', openai: 'OpenAI', xai: 'xAI', moonshot: 'Moonshot', deepseek: 'DeepSeek', ollama: 'Ollama',
};

/** Gemini-only tools, and the provider-neutral tool each becomes off Gemini. */
const TOOL_SWAP: Record<string, string> = { google_search: 'web_search', url_context: 'web_extract' };

interface Edit { start: number; end: number; text: string }

interface AgentAt {
  path: string;
  map: YAMLMap;
  /** The agent's own model scalar, if it writes one. */
  model: Scalar | null;
  /** Whether the agent names no model and runs on the orchestrator's. */
  inherits: boolean;
}

const pairOf = (map: YAMLMap, key: string): Pair | undefined => map.items.find((p) => isScalar(p.key) && p.key.value === key) as Pair | undefined;
const stringScalar = (node: unknown): Scalar | null => (isScalar(node) && typeof node.value === 'string' ? node : null);
const mapAt = (map: YAMLMap, keys: readonly string[]): unknown => keys.reduce<unknown>((n, k) => (isMap(n) ? pairOf(n, k)?.value : undefined), map);

/** The orchestrator and each subagent written as a mapping, with where it sits. */
function agentsOf(root: YAMLMap): AgentAt[] {
  const out: AgentAt[] = [];
  const orch = pairOf(root, 'orchestrator')?.value;
  if (isMap(orch)) out.push({ path: 'orchestrator', map: orch, model: stringScalar(pairOf(orch, 'model')?.value), inherits: false });
  const subs = pairOf(root, 'subagents')?.value;
  if (isSeq(subs)) {
    subs.items.forEach((s, i) => {
      if (!isMap(s)) return;
      // A remote or nested agent has its own models elsewhere; a subagent with no model of its own runs on the orchestrator's.
      const elsewhere = !!pairOf(s, 'a2a_agent_url') || !!pairOf(s, 'yaml_reference');
      const model = stringScalar(pairOf(s, 'model')?.value);
      out.push({ path: `subagents[${i}]`, map: s, model, inherits: !model && !elsewhere });
    });
  }
  return out;
}

/** Every model scalar the file's agents and root name: what a caller reads to tell which providers a file runs on. */
function modelScalars(root: YAMLMap, agents: AgentAt[] = agentsOf(root)): Array<{ path: string; node: Scalar; agent?: AgentAt }> {
  const out: Array<{ path: string; node: Scalar; agent?: AgentAt }> = [];
  for (const a of agents) {
    if (a.model) out.push({ path: `${a.path}.model`, node: a.model, agent: a });
    for (const keys of AGENT_MODEL_KEYS) {
      const n = stringScalar(mapAt(a.map, keys));
      if (n) out.push({ path: `${a.path}.${keys.join('.')}`, node: n });
    }
  }
  const mem = stringScalar(pairOf(root, 'memory_extraction_model')?.value);
  if (mem) out.push({ path: 'memory_extraction_model', node: mem });
  const scriptModels = mapAt(root, ['script', 'models']);
  if (isSeq(scriptModels)) {
    scriptModels.items.forEach((n, i) => {
      const s = stringScalar(n);
      if (s) out.push({ path: `script.models[${i}]`, node: s });
    });
  }
  return out;
}

function parse(text: string): { root: YAMLMap; lc: LineCounter } | null {
  const lc = new LineCounter();
  const doc = parseDocument(text, { lineCounter: lc });
  if (doc.errors.length || !isMap(doc.contents)) return null;
  return { root: doc.contents, lc };
}

/** The scalar's source text with `value` in place of its value, in the same quotes. */
function requote(text: string, node: Scalar, value: string): Edit {
  const [start, end] = node.range!;
  const src = text.slice(start, end);
  const q = src[0] === '"' || src[0] === "'" ? src[0] : '';
  const body = q === '"' ? JSON.stringify(value).slice(1, -1) : q === "'" ? value.replace(/'/g, "''") : value;
  return { start, end, text: `${q}${body}${q}` };
}

const lineStart = (text: string, at: number): number => text.lastIndexOf('\n', at - 1) + 1;
const lineEnd = (text: string, at: number): number => {
  const nl = text.indexOf('\n', at);
  return nl < 0 ? text.length : nl + 1;
};

/**
 * The whole lines a block-style item spans, `key:` or `- ` included, as one deletion; null in a flow collection or
 * when the item shares its first line with something else.
 */
function removal(text: string, coll: YAMLMap | YAMLSeq, index: number): Edit | null {
  if (coll.flow) return null;
  const item = coll.items[index] as unknown;
  const s = ((isMap(coll) ? (item as Pair).key : item) as Scalar | undefined)?.range?.[0];
  const e = ((isMap(coll) ? (item as Pair).value : item) as Scalar | undefined)?.range?.[1];
  if (s === undefined || e === undefined) return null;
  const from = lineStart(text, s);
  // Indentation, and a seq item's `- `; a pair that opens a seq item (`- key:`) shares its line.
  const before = text.slice(from, s);
  if (isMap(coll) ? before.trim() : before.replace(/-/g, ' ').trim()) return null;
  return { start: from, end: lineEnd(text, Math.max(s, e - 1)), text: '' };
}

/**
 * Taking items out of a flow list (`[a, b, c]`) and one separating comma for each: every run of adjacent items goes
 * with the comma before it, or, at the head of the list, with the comma after it. The line stays.
 */
function flowDrops(seq: YAMLSeq, indices: number[]): Edit[] {
  const at = (i: number) => (seq.items[i] as Scalar).range!;
  const set = new Set(indices);
  const out: Edit[] = [];
  for (let i = 0; i < seq.items.length; i++) {
    if (!set.has(i)) continue;
    let j = i;
    while (set.has(j + 1)) j++;
    if (i > 0) out.push({ start: at(i - 1)[1], end: at(j)[1], text: '' });
    else if (j + 1 < seq.items.length) out.push({ start: at(0)[0], end: at(j + 1)[0], text: '' });
    i = j;
  }
  return out;
}

const isGemini = (model: string) => providerOfModel(model) === 'gemini';

/** `text` moved onto `base`: see the file comment. A file that does not parse comes back as it was, with a note. */
export function rebase(text: string, base: Base, opts: RebaseOptions = {}): RebaseResult {
  const result: RebaseResult = { text, changed: [], kept: [], tools: [], removed: [], notes: [] };
  const parsed = parse(text);
  if (!parsed) {
    result.notes.push('The file does not parse as an agent file, so its models were left as written.');
    return result;
  }
  if (base === 'ollama' && !opts.local) {
    result.notes.push('No local model is installed, so nothing was moved to Ollama.');
    return result;
  }
  const { root, lc } = parsed;
  const line = (at: number) => lc.linePos(at).line;
  const from = opts.from ?? ['gemini'];
  const moves = (b: Base) => from === 'any' || from.includes(b);
  const edits: Edit[] = [];
  const agents = agentsOf(root);
  const orchestrator = agents.find((a) => a.path === 'orchestrator');
  // A key only a Gemini model takes: an agent with one, or a subagent that runs on the orchestrator's model and has it, stays on Gemini.
  const pinnedBy = (key: string) => (a: AgentAt | undefined) => !!a && (!!pairOf(a.map, key) || (a === orchestrator && agents.some((s) => s.inherits && !!pairOf(s.map, key))));
  const pinned = pinnedBy('code_execution');
  // thinkingConfig is Gemini's payload, and a file that sets it on another model does not load (ADR 0173).
  const pinnedByThinking = pinnedBy('thinkingConfig');

  /** The model `node` moves to, or null when it stays (with why in `kept`, unless it is already on the base). */
  const target = (path: string, node: Scalar, agent?: AgentAt): string | null => {
    const model = String(node.value).trim();
    const provider = providerOfModel(model);
    if (provider === base) return null;
    const keep = (why: string) => {
      result.kept.push({ line: line(node.range![0]), path, model, why });
      return null;
    };
    if (provider === 'typesafe') return keep('Jev is a decision model with no tier on another base.');
    if (provider === 'ollama') return keep('A local model, kept as written.');
    const t = tierOf(model);
    if (!t) return keep(`No tier is set for ${model}.`);
    if (!moves(t.base)) return keep(`On ${BASE_NAME[t.base]} by design; only ${from === 'any' ? 'tiered' : from.map((b) => BASE_NAME[b]).join(' and ')} models move.`);
    if (pinned(agent)) return keep('code_execution runs only on Gemini models, so this agent stays on Gemini.');
    if (pinnedByThinking(agent)) return keep('thinkingConfig is Gemini\'s own payload, so this agent stays on Gemini; write reasoning to move it.');
    return modelFor(base, t.tier, opts.local);
  };

  const moved = new Map<AgentAt, string>();
  for (const { path, node, agent } of modelScalars(root, agents)) {
    const to = target(path, node, agent);
    if (!to || to === node.value) continue;
    edits.push(requote(text, node, to));
    result.changed.push({ line: line(node.range![0]), path, from: String(node.value), to });
    if (agent) moved.set(agent, to);
  }
  const orchTo = orchestrator ? moved.get(orchestrator) : undefined;
  if (orchTo) for (const a of agents) if (a.inherits) moved.set(a, orchTo);

  let imageNote = false;
  const reads: string[] = [];
  const blind: string[] = [];
  for (const [agent, model] of moved) {
    const name = String(agent.map.toJSON()?.name ?? agent.path);
    // Settings: what the new model refuses or does not use comes out.
    const fit = fitSampling(agent.map.toJSON() as Record<string, any>, model);
    const blockEdits: Array<{ path: string; r: Edit }> = [];
    // fitSampling names a field and then its block when the block empties: the block's lines cover the field's.
    const paths = fit.removed.filter((k) => k.length === 1 || !fit.removed.some((o) => o.length === 1 && o[0] === k[0]));
    for (const keys of paths) {
      const [block, field] = keys;
      const blockPair = pairOf(agent.map, block);
      if (!blockPair) continue;
      let r: Edit | null;
      if (field === undefined) r = removal(text, agent.map, agent.map.items.indexOf(blockPair));
      else {
        const inner = blockPair.value;
        r = isMap(inner) ? removal(text, inner, inner.items.findIndex((p) => isScalar(p.key) && p.key.value === field)) : null;
      }
      // A setting in a flow mapping (`sampling: { … }`) is left for the person: taking it out would change a line no entry names.
      if (r) blockEdits.push({ path: `${agent.path}.${keys.join('.')}`, r });
    }
    if (blockEdits.length === paths.length) {
      for (const { path, r } of blockEdits) {
        edits.push(r);
        result.removed.push({ from: line(r.start), to: line(r.end - 1), path });
      }
      const said = fitLine(model, fit.dropped);
      if (said) result.notes.push(`${name}: ${said}`);
    } else if (fit.dropped.length) {
      result.notes.push(`${name}: ${model} does not use ${fit.dropped.map((d) => d.what).join(' and ')}; remove ${fit.dropped.length === 1 ? 'it' : 'them'} from the file.`);
    }

    // Tools: the Gemini-only ones with an equivalent become it off Gemini.
    const toolsNode = pairOf(agent.map, 'tools')?.value;
    if (!isSeq(toolsNode)) continue;
    const names = toolsNode.items.map((n) => (isScalar(n) ? String(n.value) : ''));
    const present = new Set(names);
    const drop: number[] = [];
    if (!isGemini(model)) {
      names.forEach((toolName, i) => {
        const to = TOOL_SWAP[toolName];
        if (!to) return;
        const node = toolsNode.items[i] as Scalar;
        const path = `${agent.path}.tools[${i}]`;
        if (present.has(to)) {
          if (toolsNode.flow) drop.push(i);
          else {
            const r = removal(text, toolsNode, i);
            if (!r) return;
            edits.push(r);
            result.removed.push({ from: line(r.start), to: line(r.end - 1), path });
          }
          result.tools.push({ line: line(node.range![0]), path, from: toolName, to: null, why: `${toolName} runs only on Gemini, and ${to} is already listed.` });
        } else {
          edits.push(requote(text, node, to));
          present.add(to);
          result.tools.push({ line: line(node.range![0]), path, from: toolName, to, why: `${toolName} runs only on Gemini; ${to} does the same on ${BASE_NAME[base]}.` });
        }
        present.delete(toolName);
      });
      edits.push(...flowDrops(toolsNode, drop));
      if (present.has('generate_image')) imageNote = true;
    }
    if (present.has('web_search') && NO_NATIVE_SEARCH.has(base)) (present.has('web_extract') ? reads : blind).push(name);
  }

  if (imageNote) result.notes.push('Images still need a Gemini key: generate_image calls Gemini\'s image model on any base.');
  const many = (names: string[], one: string, more: string) => `${names.join(', ')} ${names.length === 1 ? one : more}`;
  const why = `${BASE_NAME[base]} models have no web_search, so the engine drops it.`;
  if (reads.length) result.notes.push(`${many(reads, 'reads pages but does', 'read pages but do')} not search: ${why}`);
  if (blind.length) result.notes.push(`${many(blind, 'cannot', 'cannot')} search: ${why}`);

  // Last to first, so each edit's offsets still hold.
  edits.sort((a, b) => b.start - a.start);
  let out = text;
  let floor = Infinity;
  for (const e of edits) {
    if (e.end > floor) throw new Error(`rebase: overlapping edits at ${e.start}`);
    out = out.slice(0, e.start) + e.text + out.slice(e.end);
    floor = e.start;
  }
  result.text = out;
  result.changed.sort((a, b) => a.line - b.line);
  result.removed.sort((a, b) => a.from - b.from);
  result.tools.sort((a, b) => a.line - b.line);
  return result;
}

/** The providers the file's model nodes name (agents, their fallbacks and summaries, memory extraction, script models). */
export function basesOf(text: string): Set<ReturnType<typeof providerOfModel>> {
  const parsed = parse(text);
  const out = new Set<ReturnType<typeof providerOfModel>>();
  if (!parsed) return out;
  for (const { node } of modelScalars(parsed.root)) out.add(providerOfModel(String(node.value).trim()));
  return out;
}

/**
 * Why a file rebased onto `base` still needs a Gemini key, in a few words, or null when it does not: a model kept
 * on Gemini, image generation, or code execution. Read it from the rebased text (or the source, which gives the same).
 */
export function needsGemini(text: string, base: Base, opts: RebaseOptions = {}): string | null {
  if (base === 'gemini') return null;
  const parsed = parse(text);
  if (!parsed) return null;
  const r = rebase(text, base, opts);
  const after = parse(r.text);
  if (!after) return null;
  const agents = agentsOf(after.root);
  if (agents.some((a) => !!pairOf(a.map, 'code_execution'))) return 'Code execution needs a Gemini key';
  if (agents.some((a) => !!pairOf(a.map, 'thinkingConfig'))) return 'thinkingConfig needs a Gemini key';
  if (agents.some((a) => {
    const tools = pairOf(a.map, 'tools')?.value;
    return isSeq(tools) && tools.items.some((n) => isScalar(n) && n.value === 'generate_image');
  })) return 'Images need a Gemini key';
  if (modelScalars(after.root).some(({ node }) => isGemini(String(node.value).trim()))) return 'An agent stays on Gemini';
  return null;
}
