#!/usr/bin/env node
/**
 * scripts/init.ts — the `melchizedek-init` bin and `npm run init`.
 *
 * Starts a project from a shipped template or example in one command, so a
 * first run is not "find a YAML inside node_modules and copy it by hand":
 *
 *   npx melchizedek-agents init                       # the conversational template
 *   npx melchizedek-agents init --template support_triage    # any template or example name
 *   npx melchizedek-agents init --template research_brief --as brief
 *   npx melchizedek-agents init --list
 *   npx melchizedek-agents init --provider anthropic         # the models moved to Anthropic's tiers
 *   npx melchizedek-agents init --model gpt-6.1-sol          # every agent on one model
 *
 * It writes `config/agents/<name>.yaml` (and any syndicate the template nests
 * through `yaml_reference`), points the file at the published JSON Schema so
 * an editor validates it as you type, gives a long-term-memory syndicate its
 * own `memory_namespace` (ADR 0020: two copies of one template must not share
 * memory in one database), creates `.env` from the template when there is
 * none, and prints the commands to run next. It never overwrites a file
 * unless --force is given.
 *
 * The copy runs on the provider the person has a key for. `--provider auto`
 * (the default) reads the environment after loadEnv, so a key in the
 * project's `.env` counts, and picks the first of gemini, anthropic, openai,
 * xai, then the remaining hosted rows of lib/modelTiers.ts, whose own key
 * variable is set; a gateway key with no provider key counts as gemini; with
 * neither the file is kept as shipped. `--provider <name>` names the base.
 * The copy (and each file it nests) is rebased onto it with lib/modelBase.ts:
 * Gemini models move to the base's ids for their tier, and a local
 * `ollama/…` model is read as the light tier first. Ollama and TypeSafe are
 * never picked; `--provider ollama` keeps the file as shipped. `--model <id>`
 * instead sets every agent's own model to that one id.
 */

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isMap, isScalar, isSeq, parse, parseDocument, type Pair, type Scalar, type YAMLMap } from 'yaml';

import { decisionRefs } from '../lib/decisions/references.ts';
import { loadEnv, isPlaceholderValue } from '../lib/loadEnv.ts';
import { assignMemoryNamespace } from '../lib/memory/namespace.ts';
import { fitSampling, rebase } from '../lib/modelBase.ts';
import { BASES, MODEL_TIERS, modelFor, type Base } from '../lib/modelTiers.ts';
import { credentialValue } from '../lib/models/credentialSource.ts';
import { GATEWAY_KEY_ENV } from '../lib/models/gateway.ts';
import { PROVIDERS } from '../lib/models/providerMap.ts';

const SHIPPED_DIRS = ['templates', 'examples'] as const;

/** The package (or clone) root this script ships in. */
function packageRoot(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 5; i++) {
    if (existsSync(join(dir, 'config', 'agents', 'syndicate.schema.json'))) return dir;
    dir = dirname(dir);
  }
  throw new Error('config/agents/ not found next to this package');
}

/** Shipped syndicate names, by directory. */
export function shippedSyndicates(root = packageRoot()): Record<(typeof SHIPPED_DIRS)[number], string[]> {
  const list = (dir: string) =>
    existsSync(join(root, 'config', 'agents', dir))
      ? readdirSync(join(root, 'config', 'agents', dir)).filter((f) => f.endsWith('.yaml')).map((f) => f.slice(0, -5)).sort()
      : [];
  return { templates: list('templates'), examples: list('examples') };
}

function findShipped(root: string, name: string): string | undefined {
  for (const dir of SHIPPED_DIRS) {
    const p = join(root, 'config', 'agents', dir, `${name}.yaml`);
    if (existsSync(p)) return p;
  }
  return undefined;
}


// ── Which provider the copy runs on ───────────────────────────────────────

/** The bases `auto` tries, in order: the four named first, then the other hosted rows of the tier table. Ollama has no ids, so it is never one. */
export const AUTO_ORDER: readonly Base[] = [
  ...(['gemini', 'anthropic', 'openai', 'xai'] as const),
  ...BASES.filter((b) => !['gemini', 'anthropic', 'openai', 'xai'].includes(b)),
].filter((b) => MODEL_TIERS[b].standard.id !== '');

/** The key variables a base answers to: its own (PROVIDERS), and GEMINI_API_KEY beside Gemini's, as the engine reads it. */
const keyNames = (base: Base): string[] => {
  const own = PROVIDERS[base].keyEnv;
  return [...(own ? [own] : []), ...(base === 'gemini' ? ['GEMINI_API_KEY'] : [])];
};

const isSet = (name: string, env: NodeJS.ProcessEnv): boolean => {
  const v = credentialValue(name, env);
  return !!v && !!v.trim() && !isPlaceholderValue(v);
};

/**
 * What `--provider auto` picks from `env`: the base and the variable that decided it (a name, never a value),
 * or null when no provider key and no gateway key is set. Pure apart from the credential source.
 */
export function autoBase(env: NodeJS.ProcessEnv = process.env): { base: Base; variable: string; viaGateway: boolean } | null {
  for (const base of AUTO_ORDER) {
    const variable = keyNames(base).find((n) => isSet(n, env));
    if (variable) return { base, variable, viaGateway: false };
  }
  if (isSet(GATEWAY_KEY_ENV, env)) return { base: 'gemini', variable: GATEWAY_KEY_ENV, viaGateway: true };
  return null;
}

/** The names `--provider` takes. */
export const PROVIDER_CHOICES: readonly string[] = ['auto', ...BASES];

// ── Editing model lines in place ──────────────────────────────────────────

const pairOf = (map: YAMLMap, key: string): Pair | undefined => map.items.find((p) => isScalar(p.key) && p.key.value === key) as Pair | undefined;
const stringScalar = (node: unknown): Scalar | null => (isScalar(node) && typeof node.value === 'string' ? node : null);

/** The orchestrator and each subagent written as a mapping. */
function agentMaps(root: YAMLMap): YAMLMap[] {
  const out: YAMLMap[] = [];
  const orch = pairOf(root, 'orchestrator')?.value;
  if (isMap(orch)) out.push(orch);
  const subs = pairOf(root, 'subagents')?.value;
  if (isSeq(subs)) for (const s of subs.items) if (isMap(s)) out.push(s);
  return out;
}

/**
 * `text` with each model scalar `pick` returns an id for rewritten, at its source position in its own quotes, so
 * every other byte stays. `agentModelsOnly` limits it to each agent's own `model`; otherwise fallback_model,
 * context.summary_model and memory_extraction_model are offered too.
 */
function rewriteModels(text: string, pick: (model: string) => string | null, agentModelsOnly: boolean): { text: string; changed: number } {
  const doc = parseDocument(text);
  if (doc.errors.length || !isMap(doc.contents)) return { text, changed: 0 };
  const root = doc.contents;
  const nodes: Scalar[] = [];
  for (const a of agentMaps(root)) {
    const own = stringScalar(pairOf(a, 'model')?.value);
    if (own) nodes.push(own);
    if (agentModelsOnly) continue;
    const fb = stringScalar(pairOf(a, 'fallback_model')?.value);
    if (fb) nodes.push(fb);
    const ctx = pairOf(a, 'context')?.value;
    const sum = isMap(ctx) ? stringScalar(pairOf(ctx, 'summary_model')?.value) : null;
    if (sum) nodes.push(sum);
  }
  if (!agentModelsOnly) {
    const mem = stringScalar(pairOf(root, 'memory_extraction_model')?.value);
    if (mem) nodes.push(mem);
  }
  const edits = nodes
    .map((n) => ({ n, to: pick(String(n.value).trim()) }))
    .filter((e): e is { n: Scalar; to: string } => !!e.to && e.to !== e.n.value && !!e.n.range)
    .sort((a, b) => b.n.range![0] - a.n.range![0]);
  let out = text;
  for (const { n, to } of edits) {
    const [start, end] = n.range!;
    const q = out[start] === '"' || out[start] === "'" ? out[start] : '';
    const body = q === '"' ? JSON.stringify(to).slice(1, -1) : q === "'" ? to.replace(/'/g, "''") : to;
    out = out.slice(0, start) + q + body + q + out.slice(end);
  }
  return { text: out, changed: edits.length };
}

/** A model id as an agent file writes it: written into the YAML as typed, so nothing that could end the scalar. */
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/@-]*$/;

/** What `--model` or `--provider` did to one copied file. */
export interface ModelRewrite {
  file: string;
  changed: number;
  notes: string[];
}

/** `text` moved onto `base`: a local model is read as the light tier (written as Gemini's light id), then rebase() moves Gemini's models. */
export function onBase(text: string, base: Base): { text: string; changed: number; notes: string[] } {
  if (base === 'ollama') return { text, changed: 0, notes: [] };
  const lightGemini = modelFor('gemini', 'light')!;
  const local = rewriteModels(text, (m) => (m.startsWith('ollama/') ? lightGemini : null), false);
  const r = rebase(local.text, base);
  // Off Gemini, rebase's changes include the lines the local step wrote first.
  return { text: r.text, changed: base === 'gemini' ? local.changed : r.changed.length, notes: r.notes };
}

/** `text` with every agent's own model set to `model`, and a note per agent whose settings that model refuses or does not use. */
export function onModel(text: string, model: string): { text: string; changed: number; notes: string[] } {
  const r = rewriteModels(text, () => model, true);
  const notes: string[] = [];
  const doc = parse(r.text) ?? {};
  for (const a of [doc.orchestrator, ...(Array.isArray(doc.subagents) ? doc.subagents : [])]) {
    if (!a || typeof a !== 'object' || a.model !== model) continue;
    const { dropped } = fitSampling(a, model);
    if (dropped.length) notes.push(`${a.name ?? 'an agent'}: ${model} does not take ${dropped.map((d) => d.what).join(' and ')}; remove ${dropped.length === 1 ? 'it' : 'them'} from the file.`);
  }
  return { ...r, notes };
}

export interface InitOptions {
  template: string;
  /** File name for the copy, without .yaml. Default: the template's name. */
  as?: string;
  /** Project directory. Default: the current directory. */
  cwd?: string;
  force?: boolean;
  /** Package root to copy from (tests). */
  root?: string;
  random?: (n: number) => Buffer;
  /** Rebase each copied file onto this base (resolved: never 'auto'). Unset, or 'ollama': as shipped. */
  provider?: Base;
  /** Set every agent in each copied file to this one id. Not with `provider`. */
  model?: string;
}

export interface InitResult {
  written: string[];
  skipped: string[];
  namespace?: string;
  envCreated: boolean;
  /** Per written file, what --provider or --model changed. */
  models: ModelRewrite[];
}

/** Copy a shipped syndicate (and what it nests) into a project. */
export function initProject(opts: InitOptions): InitResult {
  const root = opts.root ?? packageRoot();
  const cwd = resolve(opts.cwd ?? process.cwd());
  const agentsDir = join(cwd, 'config', 'agents');
  const schemaPath = join(root, 'config', 'agents', 'syndicate.schema.json');
  if (opts.provider && opts.model) throw new Error('--provider and --model cannot be used together');
  if (opts.model !== undefined && !MODEL_ID.test(opts.model)) throw new Error(`'${opts.model}' is not a model id.`);
  const result: InitResult = { written: [], skipped: [], envCreated: false, models: [] };
  mkdirSync(agentsDir, { recursive: true });

  const copy = (name: string, targetName: string, top: boolean) => {
    const source = findShipped(root, name);
    if (!source) throw new Error(`No template or example named '${name}'. Run with --list to see them.`);
    const target = join(agentsDir, `${targetName}.yaml`);
    if (existsSync(target) && !opts.force) {
      result.skipped.push(relative(cwd, target));
      return;
    }
    const shipped = readFileSync(source, 'utf-8');
    const moved = opts.model ? onModel(shipped, opts.model) : opts.provider ? onBase(shipped, opts.provider) : null;
    const text = moved ? moved.text : shipped;
    if (moved) result.models.push({ file: relative(cwd, target), changed: moved.changed, notes: moved.notes });
    const modeline = `# yaml-language-server: $schema=${relative(agentsDir, schemaPath)}`;
    writeFileSync(target, text.startsWith('# yaml-language-server:') ? text : `${modeline}\n${text}`);
    result.written.push(relative(cwd, target));
    if (top) {
      const cfg = parse(text) ?? {};
      if (cfg.memory_system === 'long-term') {
        // A copy gets its OWN namespace, even if the shipped file declares an
        // example one: two copies must not share memory in one database.
        const withoutShipped = readFileSync(target, 'utf-8').replace(/^memory_namespace:.*\n/m, '');
        writeFileSync(target, withoutShipped);
        result.namespace = assignMemoryNamespace(target, opts.random).namespace;
      }
    }
    // The decision files it names, as shipped: only a decision model runs one, so none moves to another provider.
    for (const ref of decisionRefs(parse(text) ?? {})) {
      const from = SHIPPED_DIRS.map((dir) => join(root, 'config', 'agents', dir, ref)).find((p) => existsSync(p));
      if (!from) throw new Error(`${name} names '${ref}', which the package does not ship.`);
      const to = join(agentsDir, ref);
      if (existsSync(to) && !opts.force) {
        result.skipped.push(relative(cwd, to));
        continue;
      }
      mkdirSync(dirname(to), { recursive: true });
      copyFileSync(from, to);
      result.written.push(relative(cwd, to));
    }
    // Nested syndicates resolve by name from the same directory.
    const nested = ((parse(text) ?? {}).subagents ?? [])
      .map((s: any) => s?.yaml_reference)
      .filter((r: unknown): r is string => typeof r === 'string');
    for (const ref of nested) copy(ref.replace(/\.ya?ml$/, ''), ref.replace(/\.ya?ml$/, ''), false);
  };
  copy(opts.template, opts.as ?? opts.template, true);

  const envTarget = join(cwd, '.env');
  const envSource = join(root, '.env.example');
  if (!existsSync(envTarget) && existsSync(envSource)) {
    copyFileSync(envSource, envTarget);
    result.envCreated = true;
  }
  return result;
}

const USAGE = 'Usage: melchizedek-init [--template <name>] [--as <file name>] [--provider <auto|name> | --model <id>] [--force] [--list]';

/** A usage error: the message and the usage line on stderr, exit 2. */
class UsageError extends Error {}

/** The base the copy is rebased onto, and the line saying why (variable names only). */
export function chooseProvider(choice: string, env: NodeJS.ProcessEnv = process.env): { base?: Base; line: string } {
  if (choice === 'auto') {
    const found = autoBase(env);
    if (!found) {
      return { line: `· provider: none found (no ${AUTO_ORDER.flatMap(keyNames).join(', ')} or ${GATEWAY_KEY_ENV} is set): the models are kept as shipped` };
    }
    if (found.viaGateway) return { base: 'gemini', line: `✓ provider: gemini through the gateway (${found.variable} is set, no provider key)` };
    return { base: found.base, line: `✓ provider: ${found.base} (${found.variable} is set)` };
  }
  if (!(BASES as readonly string[]).includes(choice)) throw new UsageError(`Unknown provider '${choice}'. One of: ${PROVIDER_CHOICES.join(', ')}.`);
  const base = choice as Base;
  if (base === 'ollama') return { line: '· provider: ollama (--provider): the models are kept as shipped' };
  const set = keyNames(base).some((n) => isSet(n, env)) || isSet(GATEWAY_KEY_ENV, env);
  return { base, line: `✓ provider: ${base} (--provider)${set ? '' : `; ${keyNames(base)[0]} is not set yet`}` };
}

function main(): void {
  const argv = process.argv.slice(2).filter((a) => a !== '--');
  const flag = (name: string) => {
    const i = argv.indexOf(`--${name}`);
    if (i < 0) return undefined;
    const v = argv[i + 1];
    if (v === undefined || v.startsWith('--')) throw new UsageError(`--${name} needs a value.`);
    return v;
  };
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(`${USAGE}

  --provider <auto|name>  rewrite the copied models to that provider's tier equivalents.
                          auto (the default) picks the first provider whose key is set:
                          ${AUTO_ORDER.join(', ')}; a gateway key alone counts as gemini;
                          with no key the file is kept as shipped. ollama keeps it as shipped.
  --model <id>            set every agent in the copied files to this one model id.`);
    return;
  }
  if (argv.includes('--list')) {
    const { templates, examples } = shippedSyndicates();
    console.log(`Templates (production starting points):\n  ${templates.join('\n  ')}\n`);
    console.log(`Examples (the starter pack the curriculum teaches):\n  ${examples.join('\n  ')}`);
    return;
  }
  const template = flag('template') ?? 'conversational';
  const name = flag('as') ?? template;
  const providerFlag = flag('provider');
  const model = flag('model');
  if (providerFlag !== undefined && model !== undefined) throw new UsageError('--provider and --model cannot be used together.');
  if (model !== undefined && !MODEL_ID.test(model)) throw new UsageError(`'${model}' is not a model id.`);
  // A key in the project's .env counts for --provider auto.
  loadEnv(import.meta.url);
  const chosen = model === undefined ? chooseProvider(providerFlag ?? 'auto') : undefined;
  const result = initProject({ template, as: name, force: argv.includes('--force'), provider: chosen?.base, model });

  if (chosen) console.log(chosen.line);
  else console.log(`✓ model: ${model} (--model)`);
  for (const f of result.written) console.log(`✓ wrote ${f}`);
  for (const m of result.models) {
    if (m.changed) console.log(`  ${m.file}: ${m.changed} model line${m.changed === 1 ? '' : 's'} rewritten`);
    for (const n of m.notes) console.log(`  ${m.file}: ${n}`);
  }
  for (const f of result.skipped) console.log(`· kept ${f} (exists; --force to overwrite)`);
  if (result.namespace) console.log(`✓ memory_namespace: ${result.namespace}`);
  if (result.envCreated) console.log('✓ created .env from the template — add the keys your models need');
  const inPackage = fileURLToPath(import.meta.url).includes(`${'node_modules'}`);
  console.log(nextSteps(name, inPackage));
}

/**
 * The commands printed after a scaffold. From an installed package or npx
 * (the script under node_modules) they go through the dispatcher, the one
 * name on the registry that is this package; in a clone they are npm scripts.
 */
export function nextSteps(name: string, inPackage: boolean): string {
  const lines = inPackage
    ? [
        ['npx melchizedek-agents doctor', `which keys ${name}.yaml needs, and whether it is ready`],
        [`npx melchizedek-agents run ${name} -- "Hello"`, 'one turn; without a message, a chat'],
        [`npx melchizedek-agents serve ${name}.yaml`, 'serve it over A2A'],
      ]
    : [
        ['npm run doctor --', `which keys ${name}.yaml needs, and whether it is ready`],
        [`npm run chat:syndicate -- --syndicate ${name}`, 'talk to it'],
        [`npm run start:a2a -- ${name}.yaml`, 'serve it over A2A'],
      ];
  const width = Math.max(...lines.map(([cmd]) => cmd.length)) + 3;
  return `\nNext:\n${lines.map(([cmd, what]) => `  ${cmd.padEnd(width)}${what}`).join('\n')}`;
}

const invokedAsMain = (() => {
  if (!process.argv[1]) return false;
  try {
    return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
  } catch {
    return false;
  }
})();
if (invokedAsMain) {
  try {
    main();
  } catch (err: unknown) {
    console.error(`✗ ${err instanceof Error ? err.message : String(err)}`);
    if (err instanceof UsageError) {
      console.error(USAGE);
      process.exit(2);
    }
    process.exit(1);
  }
}
