/**
 * lib/authoring.ts — check and describe agent files without a key, an
 * environment or a model call. One implementation behind two surfaces:
 * `melchizedek-agents validate` (scripts/validate.ts) and the MCP tools
 * `melch_validate` and `melch_describe` (lib/mcp/server.ts).
 *
 * Validation is a parse plus `validateSyndicateConfig` (inside
 * `loadSyndicate`) with every nested `yaml_reference` and decision file resolved and checked
 * the same way. Each problem is worded as the validator words it,
 * `path — message`. Two things that load but run only on the machine that
 * wrote them are warnings, never failures: an MCP server url on
 * 127.0.0.1:7318 (or localhost:7318), and an absolute `skills.dir`.
 *
 * A description names what an application needs to call the agent: its
 * agents with their models and tools, the environment variable NAMES its
 * models and tools read (never a value), and its output schema.
 */
import { existsSync, readdirSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';

import { loadDecision } from './decisions/config.ts';
import { resolveDecisions } from './decisions/references.ts';
import { loadSyndicate, readSyndicateFile } from './loadSyndicate.ts';
import type { SyndicateYamlConfig } from './loadSyndicate.ts';
import { SyndicateValidationError } from './syndicateSchema.ts';
import { PROVIDERS, providerForModel } from './models/registry.ts';
import { syndicateCredentialUses } from './tools/credentialUses.ts';
import { agentOAuthGrants, oauthEnvNames } from './tools/oauthTools.ts';

export interface FileReport {
  /** The file as given (relative to the working directory when it is under it). */
  file: string;
  ok: boolean;
  /** Each as the validator words it: `path — message`. */
  problems: string[];
  /** Portability notes; never a failure. */
  warnings: string[];
}

export interface AgentDescription {
  name: string;
  description: string;
  agents: Array<{ name: string; model: string | null; tools: string[] }>;
  env: string[];
  output_schema?: unknown;
}

const isYaml = (f: string) => /\.ya?ml$/i.test(f);

/** Agent files at a folder's root: what melchizedek-mcp serves (the schema document excluded). */
export function agentFilesIn(dir: string): string[] {
  try {
    return readdirSync(dir).filter((f) => isYaml(f) && f !== 'syndicateSchema.yaml' && statSync(path.join(dir, f)).isFile()).sort();
  } catch {
    return [];
  }
}

/**
 * `file` as a path inside `agentsDir`, or an error. Only a .yaml/.yml name,
 * and the containment is checked on the real path too, so a symlink cannot
 * lead out of the folder.
 */
export function resolveInsideAgents(agentsDir: string, file: string): { rel: string } | { error: string } {
  if (typeof file !== 'string' || !file.trim()) return { error: 'file is required: an agent file in the agents folder.' };
  if (!isYaml(file)) return { error: 'file must be a .yaml or .yml agent file.' };
  const root = path.resolve(agentsDir);
  const full = path.resolve(root, file);
  const outside = (p: string, r: string) => p !== r && !p.startsWith(r + path.sep);
  if (outside(full, root)) return { error: `${file} is outside the agents folder; only files inside it are read.` };
  if (existsSync(full)) {
    try {
      if (outside(realpathSync(full), realpathSync(root))) return { error: `${file} is outside the agents folder; only files inside it are read.` };
    } catch {
      return { error: `${file} could not be read.` };
    }
  }
  return { rel: path.relative(root, full) };
}

const LOCAL_ONLY_PORT = /^(127\.0\.0\.1|localhost|\[::1\]):7318$/i;

type AgentLike = Record<string, any>;

function agentsOf(config: AgentLike): Array<{ at: string; agent: AgentLike }> {
  const out: Array<{ at: string; agent: AgentLike }> = [];
  if (config?.orchestrator && typeof config.orchestrator === 'object') out.push({ at: 'orchestrator', agent: config.orchestrator });
  (Array.isArray(config?.subagents) ? config.subagents : []).forEach((s: unknown, i: number) => {
    if (s && typeof s === 'object') out.push({ at: `subagents[${i}]`, agent: s as AgentLike });
  });
  return out;
}

/** The two portability warnings, read from the file as written. */
export function portabilityWarnings(raw: unknown): string[] {
  const out: string[] = [];
  for (const { at, agent } of agentsOf(raw as AgentLike)) {
    const urls: Array<[string, unknown]> = [[`${at}.mcp_server_url`, agent.mcp_server_url]];
    (Array.isArray(agent.mcp_servers) ? agent.mcp_servers : []).forEach((s: AgentLike, j: number) => urls.push([`${at}.mcp_servers[${j}].url`, s?.url]));
    for (const [where, url] of urls) {
      if (typeof url !== 'string') continue;
      let host = '';
      try {
        host = new URL(url).host;
      } catch {
        continue;
      }
      if (LOCAL_ONLY_PORT.test(host)) out.push(`${where} — ${host} is a server on this machine only; the agent runs only where that server runs`);
    }
    const dir = agent.skills?.dir;
    if (typeof dir === 'string' && (path.isAbsolute(dir) || /^[A-Za-z]:[\\/]/.test(dir))) {
      out.push(`${at}.skills.dir — an absolute path (${dir}) exists only on this machine; a path relative to the project travels with it`);
    }
  }
  return out;
}

function problemsOf(err: unknown): string[] {
  if (err instanceof SyndicateValidationError) return err.issues;
  if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return ['(file) — not found'];
  const message = err instanceof Error ? err.message : String(err);
  return [`(file) — ${message.split('\n')[0]}`];
}

/** Validate one agent file, `rel` inside `agentsDir`, with its nested references. */
export function validateAgentFile(rel: string, agentsDir: string, label: string = rel): FileReport {
  const report: FileReport = { file: label, ok: true, problems: [], warnings: [] };
  const loaderWarnings: string[] = [];
  const load = (ref: string, shippedFallback: boolean) =>
    loadSyndicate(ref, { agentsDir, shippedFallback, onWarning: (w: string) => loaderWarnings.push(w) });
  try {
    report.warnings.push(...portabilityWarnings(readSyndicateFile(rel, { agentsDir, shippedFallback: false }).raw));
  } catch (err) {
    report.problems.push(...problemsOf(err).map((p) => (p.startsWith('(file) — ') && !p.includes('not found') ? p.replace('(file) — ', '(file) — does not parse: ') : p)));
    report.ok = false;
    return report;
  }
  let config: SyndicateYamlConfig;
  try {
    config = load(rel, false);
  } catch (err) {
    report.problems.push(...problemsOf(err));
    report.ok = false;
    return report;
  }
  // Every nested reference, once, as a loader would reach it.
  const seen = new Set<string>([rel]);
  const visit = (cfg: SyndicateYamlConfig, via: string) => {
    for (const p of resolveDecisions(cfg, (ref) => loadDecision(ref, { agentsDir })).problems) {
      report.problems.push(`${via}${p.path.map(String).join('.')} — ${p.message}`);
    }
    (cfg.subagents ?? []).forEach((sub, i) => {
      const ref = sub.yaml_reference;
      if (!ref || seen.has(ref)) return;
      seen.add(ref);
      const at = `${via}subagents[${i}].yaml_reference (${ref})`;
      try {
        report.warnings.push(...portabilityWarnings(readSyndicateFile(ref, { agentsDir }).raw).map((w) => `${at} › ${w}`));
        visit(load(ref, true), `${at} › `);
      } catch (err) {
        report.problems.push(...problemsOf(err).map((p) => `${at} › ${p}`));
      }
    });
  };
  visit(config, '');
  report.warnings.push(...loaderWarnings);
  report.ok = report.problems.length === 0;
  return report;
}

/** Describe one agent file: what an application needs to call it. Throws on a file that does not load. */
export function describeAgentFile(rel: string, agentsDir: string): AgentDescription {
  const load = (ref: string) => loadSyndicate(ref, { agentsDir, onWarning: () => {} });
  const config = loadSyndicate(rel, { agentsDir, shippedFallback: false, onWarning: () => {} });
  const loadQuiet = (ref: string) => {
    try {
      return load(ref);
    } catch {
      return {};
    }
  };
  const agents: AgentDescription['agents'] = [];
  const env = new Set<string>();
  const models = new Set<string>();
  const seen = new Set<string>([rel]);
  const walk = (cfg: SyndicateYamlConfig, prefix: string) => {
    const orch = cfg.orchestrator as AgentLike | undefined;
    const orchModel: string | undefined = orch?.model;
    const add = (agent: AgentLike, model: string | undefined) => {
      agents.push({ name: `${prefix}${agent.name ?? ''}`, model: model ?? null, tools: (Array.isArray(agent.tools) ? agent.tools : []).filter((t: unknown) => typeof t === 'string') });
      if (model) models.add(model);
      for (const g of agentOAuthGrants(agent, prefix)) for (const n of oauthEnvNames(g.oauth2)) env.add(n);
    };
    if (orch) add(orch, orchModel);
    for (const sub of (cfg.subagents ?? []) as AgentLike[]) {
      if (sub.a2a_agent_url) {
        agents.push({ name: `${prefix}${sub.name ?? ''}`, model: null, tools: [] });
        continue;
      }
      if (sub.yaml_reference) {
        if (seen.has(sub.yaml_reference)) continue;
        seen.add(sub.yaml_reference);
        try {
          walk(load(sub.yaml_reference), `${prefix}${sub.name ?? sub.yaml_reference} › `);
        } catch {
          agents.push({ name: `${prefix}${sub.name ?? sub.yaml_reference}`, model: null, tools: [] });
        }
        continue;
      }
      add(sub, sub.model ?? orchModel);
    }
    if (!orchModel) models.add('gemini');
    for (const decision of resolveDecisions(cfg, (ref) => loadDecision(ref, { agentsDir })).decisions.values()) models.add(decision.model);
  };
  walk(config, '');
  for (const m of models) {
    const keyEnv = PROVIDERS[providerForModel(m === 'gemini' ? 'gemini-2.5-flash' : m)]?.keyEnv;
    if (keyEnv) env.add(keyEnv);
  }
  for (const use of syndicateCredentialUses([config], loadQuiet)) env.add(use.env);
  const o = config.orchestrator as AgentLike;
  const outputSchema = o?.outputSchema ?? o?.output?.schema;
  return {
    name: path.basename(rel).replace(/\.ya?ml$/i, ''),
    description: String(o?.description ?? '').trim(),
    agents,
    env: [...env].sort(),
    ...(outputSchema !== undefined ? { output_schema: outputSchema } : {}),
  };
}
