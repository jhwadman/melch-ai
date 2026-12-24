/**
 * lib/doctor.ts — the onboarding walkthrough, generated from the truth.
 *
 * WHY this file exists:
 *   The question every newcomer asks — "which keys do I need?" — used to be
 *   answered by prose in four documents that drift. The doctor answers it
 *   from the YAMLs and the environment: every syndicate the loader can see,
 *   every agent's model, the provider that id routes to, whether that path
 *   is funded (direct key, gateway, or local), and which declared
 *   server-side tools the path will drop, and which tools need an OAuth
 *   grant before they work (ADR 0112). Then it says exactly what to set,
 *   grouped by how much each variable unlocks.
 *
 * WHAT IT NEVER DOES:
 *   - edit .env or any file;
 *   - send a request (demo_model_optionality.ts is the live proof);
 *   - print a key VALUE. Only names of env vars appear (secrets-hygiene).
 *
 * The routing and capability judgments are not re-implemented here: they
 * come from lib/models/gateway.ts and lib/models/capabilities.ts, the same
 * modules the registry and the A2A server use, so the report cannot
 * disagree with what a run would do. The runtime line comes from
 * lib/runtime/runtimeFlag.ts, which a turn reads (ADR 0107): a leftover
 * MELCHIZEDEK_RUNTIME=adk is a problem.
 */

import fs from 'node:fs';
import path from 'node:path';

import { DECISIONS_DIR, loadDecision } from './decisions/config.ts';
import type { DecisionConfig } from './decisions/config.ts';
import { decisionProvider } from './decisions/providers.ts';
import { resolveDecisions } from './decisions/references.ts';
import { loadSyndicate } from './loadSyndicate.ts';
import type { SyndicateYamlConfig } from './loadSyndicate.ts';
import { SyndicateValidationError } from './syndicateSchema.ts';
import { LEGACY_MEMORY_APP_NAME } from './memory/namespace.ts';
import { createRequire } from 'node:module';
import { CAPABILITY_LABELS, capabilityGaps, describeCapabilities } from './models/capabilities.ts';
import { credentialSource, endpointFromEnv, endpointLabel, endpointProblems, PLATFORM_SDK, PLATFORMS_FOR } from './models/endpoints.ts';
import type { Platform, ProviderEndpoint } from './models/endpoints.ts';
import type { AgentNeedsInput, CapabilityGap, CapabilityReport } from './models/capabilities.ts';
import {
  GATEWAY_ENV,
  GATEWAY_KEY_ENV,
  GATEWAYS,
  gatewayConfig,
  gatewayProblem,
  gatewayUsable,
} from './models/gateway.ts';
import { PROVIDERS } from './models/providerMap.ts';
import type { ProviderId } from './models/providerMap.ts';
import { embedderPlan } from './memory/providers.ts';
import type { EmbedderPlan } from './memory/providers.ts';
import { describeRuntime } from './runtime/runtimeFlag.ts';
import { credentialValue } from './models/credentialSource.ts';
import { CHATGPT_SIGNIN_ENV, CHATGPT_SIGNIN_FILE_ENV, chatGptSignInRoutesOpenAi, chatGptSignInStatus } from './chatgpt/state.ts';
import { agentOAuthGrants, oauthEnvNames } from './tools/oauthTools.ts';
import { grantHostProblems, OAUTH_REDIRECT_URI_ENV, oauthEnvProblems } from './a2a/oauthSetup.ts';
import { CREDENTIAL_KEY_ENV } from './tools/credentialCipher.ts';
import { OAUTH_HOSTS_ENV } from './tools/oauthHosts.ts';
import { CREDENTIAL_HOSTS_ENV, credentialHosts } from './tools/credentialHosts.ts';
import { syndicateCredentialUses } from './tools/credentialUses.ts';
import { credentialHostEnvProblems, unboundCredentialWarning } from './a2a/oauthSetup.ts';
import type { RuntimeName, RuntimeSource } from './runtime/runtimeFlag.ts';
import { checkProject, findProject, isIgnored, ProjectManifestError, resolveAgentsDir, type Project, type ProjectCheck } from './project.ts';

// ── Types ────────────────────────────────────────────────────────────────────

/**
 * What a file costs to run: `keyless` (all Ollama), a single provider's id
 * when every agent shares one (`gemini`, `anthropic`, `openai`, `xai` — one
 * key runs it), or `multi-provider` when the models mix.
 */
export type Tier = 'keyless' | Exclude<ProviderId, 'ollama'> | 'multi-provider';

export interface DoctorRow {
  /** Agent name as declared; nested syndicates read "Parent › Child". */
  agent: string;
  /** `decision`: a decision file a workflow node or a script names; `agent` is then its reference. */
  role: 'orchestrator' | 'subagent' | 'decision';
  model: string;
  report: CapabilityReport;
  /**
   * What this agent's YAML asks of its model that the resolved path does not
   * fully give it (lib/models/capabilities.ts, ADR 0019). Gaps never block a
   * syndicate; they are printed so a degraded role is not a surprise.
   */
  gaps: CapabilityGap[];
  /** Advice that blocks nothing. */
  note?: string;
}

/** A decision file (lib/decisions/) and whether its model can be reached here. */
export interface DoctorDecision {
  file: string;
  name: string;
  model?: string;
  report?: CapabilityReport;
  note?: string;
  /** Why it does not load. */
  error?: string;
}

export type VerdictState = 'ready' | 'ready-local' | 'via-gateway' | 'blocked';

/** The `gateway.id` the doctor reports when `MODEL_GATEWAY` names no known gateway; the value itself is never kept. */
const UNRECOGNISED_GATEWAY = 'unrecognised';

/**
 * A tool that sends an OAuth token (ADR 0112): which agent holds it, the
 * provider, and the grant. An authorization_code grant needs each user's
 * consent before the tool works for them; a client_credentials grant needs
 * its variables set. Variable names only, never a value.
 */
export interface DoctorGrant {
  agent: string;
  /** `openapi <spec>` or `mcp <url>`. */
  tools: string;
  provider: string;
  grant: 'authorization_code' | 'client_credentials';
  scopes: string[];
  /** The variables the grant reads that are not set here. */
  missingEnv: string[];
  /** Why the operator's OAuth host allowlist refuses this grant here (ADR 0114); empty when it is permitted. */
  hostProblems: string[];
}

/**
 * The server's OAuth setup under this environment (ADR 0114): which of its
 * variables are set, and what is wrong, names only. Present when a
 * syndicate declares a grant or any of the variables is set.
 */
export interface DoctorOAuth {
  /** Which of MELCHIZEDEK_CREDENTIAL_KEY, OAUTH_REDIRECT_URI and MELCHIZEDEK_OAUTH_HOSTS are set. */
  set: Record<string, boolean>;
  problems: string[];
}

/**
 * The static credential variables the syndicates send, under the operator's
 * credential host allowlist (ADR 0122). Present when any syndicate sends one
 * or MELCHIZEDEK_CREDENTIAL_HOSTS is set. Names and hosts only.
 */
export interface DoctorCredentials {
  /** Whether MELCHIZEDEK_CREDENTIAL_HOSTS is set. */
  set: boolean;
  /** Every variable the syndicates send (an OpenAPI bearer_env or api_key.env, an MCP server's bearer_env or header.env, client_secret_env), sorted. */
  envs: string[];
  /** With no allowlist: the variables sent wherever the YAML says, named. Not a --check failure. */
  warning?: string;
  /** A malformed allowlist, and each use it refuses (`file: agent · tools · role: why`). A --check failure. */
  problems: string[];
}

export interface DoctorSyndicate {
  /** Path relative to the agents dir, e.g. "examples/council.yaml". */
  file: string;
  name: string;
  tier: Tier;
  /** The `# tier:` header comment, when the file declares one. */
  declaredTier?: string;
  rows: DoctorRow[];
  verdict: { state: VerdictState; detail: string };
  /** `npm run <script>` when package.json has an alias for this file. */
  runCommand?: string;
  /**
   * A load, parse or validation error (every problem, one per line). Rows
   * are empty when the file itself failed; a nested failure keeps the rows
   * that did resolve.
   */
  error?: string;
  /**
   * Long-term memory only: the namespace its facts are filed under
   * (ADR 0020), and what is wrong with it, if anything.
   */
  memory?: { namespace: string; declared: boolean; issue?: string };
  /** The tools that need an OAuth grant (ADR 0112), when any do. */
  grants?: DoctorGrant[];
  /** The static credential variables its tools send (ADR 0122), and what the allowlist refuses; when it sends any. */
  credentials?: { envs: string[]; problems: string[] };
}

export interface Unlock {
  env: string;
  provider: ProviderId;
  label: string;
  consoleUrl: string;
  /** Syndicates this one variable would move from blocked to ready. */
  syndicates: string[];
}

/** The runtime a turn would run on here, and where that came from (ADR 0107). */
export interface DoctorRuntime {
  /** The runtime in use; undefined when MELCHIZEDEK_RUNTIME holds a value no turn accepts (`problem` says so). */
  runtime?: RuntimeName;
  /** Where it came from: MELCHIZEDEK_RUNTIME, or the default (a turn's own option is the caller's, not the environment's). */
  source?: RuntimeSource;
  /** Why no turn would run as configured, if none would. */
  problem?: string;
}

export interface DoctorResult {
  agentsDir: string;
  /** The runtime in use. */
  runtime: DoctorRuntime;
  syndicates: DoctorSyndicate[];
  /** Every decision file the loader can see. */
  decisions: DoctorDecision[];
  unlocks: Unlock[];
  gateway: { id: string; label: string; usable: boolean; problem?: string } | null;
  /** Every provider not on its default endpoint: a cloud platform or a proxy (ADR 0023). */
  endpoints: DoctorEndpoint[];
  counts: Record<VerdictState, number>;
  /** The OAuth setup, when any syndicate declares a grant or its variables are set. */
  oauth?: DoctorOAuth;
  /** The credential host allowlist (ADR 0122), when any syndicate sends a static credential or it is set. */
  credentials?: DoctorCredentials;
  /** How each provider would be reached here: the providers line, as data. */
  providers: ProviderPath[];
  /** How the A2A server would authenticate and bill, when any of its variables is set. */
  serving?: DoctorServing;
  /** A stored Sign in with ChatGPT credential (ADR 0126), when one is present or its variables are set. */
  chatgpt?: DoctorChatGpt;
  /** The project manifest (ADR 0138) found from the working directory, when there is one. */
  project?: DoctorProject;
  /** Long-term memory's embedder (ADR 0147), when any syndicate here is long-term or MEMORY_EMBEDDING_PROVIDER is set. */
  memory?: DoctorMemory;
}

/** What would embed long-term memory here: the plan, and how many of this directory's syndicates need it. */
export interface DoctorMemory {
  longTerm: number;
  embedder: EmbedderPlan;
}

/** A `melchizedek.json` at or above the working directory: its checks, or why it does not load. */
export type DoctorProject = ProjectCheck | { root: string; error: string; problems: string[]; warnings: string[] };

/**
 * A Sign in with ChatGPT credential (ADR 0126): where it is, whether it is
 * signed in and carries OpenAI ids here, and what stops it. Never a token.
 */
export interface DoctorChatGpt {
  file: string;
  /** False when MELCHIZEDEK_CHATGPT_SIGNIN=off. */
  enabled: boolean;
  present: boolean;
  signedIn: boolean;
  /** OpenAI ids run on it here (no OPENAI_API_KEY, OpenAI on its own API). */
  routesOpenAi: boolean;
  /** Epoch milliseconds the stored access token expires (it refreshes on use). */
  expiresAt?: number;
  /** A served configuration on it, or a file that cannot be used. `--check` fails on any. */
  problems: string[];
}

/**
 * How one provider would be reached under this environment (the doctor's
 * providers line): funded or not, directly or through the gateway, and on
 * which platform. `melchizedek-setup --auto` reads its levels from this.
 */
export interface ProviderPath {
  provider: ProviderId;
  label: string;
  funded: boolean;
  transport: 'direct' | 'gateway';
  /** The gateway id when transport is 'gateway'. */
  gateway?: string;
  /** `local` for Ollama; a cloud platform (vertex, bedrock, azure) or `direct` otherwise. */
  platform: Platform | 'local';
  keyEnv: string | null;
  /** `chatgpt-signin` when a stored Sign in with ChatGPT funds the provider instead of its key (ADR 0126). */
  credential?: 'chatgpt-signin';
}

/**
 * The A2A server's identity and billing settings (scripts/a2a_server.ts),
 * names and presence only: which `A2A_AUTH` mode, whether the secret and the
 * mode's own variables are set, and who pays (`A2A_KEY_MODE`).
 */
export interface DoctorServing {
  /** A2A_AUTH as set, or `secret` (the server's default). */
  auth: string;
  /** True when A2A_AUTH is set explicitly. */
  authDeclared: boolean;
  /** A2A_KEY_MODE as set, or `server`. */
  keyMode: string;
  /** Which of the serving variables are set (never their values). */
  set: Record<string, boolean>;
  /** What the server would refuse to start on, by variable name. */
  problems: string[];
}

export interface DoctorEndpoint {
  provider: ProviderId;
  platform: Platform | 'invalid';
  label: string;
  /** How it authenticates; a cloud credential chain is not exercised by the doctor. */
  credential: string;
  /** The platform SDK it needs beyond the provider's own, and whether it resolves. */
  sdk?: { module: string; installed: boolean };
  problems: string[];
  /** Cloud platforms are tested against mocks only (ADR 0023). */
  liveVerified: boolean;
}

function resolvable(module: string): boolean {
  try {
    createRequire(import.meta.url).resolve(module);
    return true;
  } catch {
    return false;
  }
}

/**
 * The runtime a turn would run on under this environment (lib/runtime/
 * runtimeFlag.ts), and where that came from. MELCHIZEDEK_RUNTIME=adk is a
 * problem: every turn, and the server's startup, would fail
 * (RuntimeRemovedError, ADR 0107).
 */
export function runtimeReport(env: NodeJS.ProcessEnv = process.env): DoctorRuntime {
  try {
    return describeRuntime(undefined, env);
  } catch (err) {
    return { problem: err instanceof Error ? err.message : String(err) };
  }
}

/** One row per provider that is not on its vendor's public API with an env key. */
export function endpointRows(): DoctorEndpoint[] {
  const rows: DoctorEndpoint[] = [];
  for (const provider of Object.keys(PLATFORMS_FOR) as ProviderId[]) {
    let e: ProviderEndpoint;
    try {
      e = endpointFromEnv(provider);
    } catch (err) {
      rows.push({
        provider,
        platform: 'invalid',
        label: PROVIDERS[provider].label,
        credential: '—',
        problems: [err instanceof Error ? err.message : String(err)],
        liveVerified: false,
      });
      continue;
    }
    if (e.platform === 'direct' && !e.baseURL && !e.models) continue;
    const sdkModule =
      PLATFORM_SDK[`${provider}/${e.platform}`] ??
      (provider === 'openai' && e.platform === 'azure' && !e.apiKey ? '@azure/identity' : undefined);
    const sdk = sdkModule ? { module: sdkModule, installed: resolvable(sdkModule) } : undefined;
    const problems = endpointProblems(provider, e);
    if (sdk && !sdk.installed) problems.push(`${sdk.module} is not installed (npm install ${sdk.module})`);
    rows.push({
      provider,
      platform: e.platform,
      label: endpointLabel(provider, e),
      credential: e.platform === 'direct' ? (PROVIDERS[provider].keyEnv ?? 'none') : credentialSource(provider, e),
      ...(sdk ? { sdk } : {}),
      problems,
      liveVerified: e.platform === 'direct',
    });
  }
  return rows;
}

/** One status per provider, probed with an id of its own prefix (the providers line). */
export function providerPaths(): ProviderPath[] {
  return (Object.keys(PROVIDERS) as ProviderId[]).map((p) => {
    const r = describeCapabilities(PROBE_ID[p]);
    return {
      provider: p,
      label: PROVIDERS[p].label,
      funded: r.funded,
      transport: r.transport,
      ...(r.gateway ? { gateway: r.gateway } : {}),
      platform: p === 'ollama' ? 'local' : (r.platform ?? 'direct'),
      keyEnv: r.keyEnv,
      ...(p === 'openai' && r.funded && r.transport === 'direct' && chatGptSignInRoutesOpenAi() ? { credential: 'chatgpt-signin' as const } : {}),
    };
  });
}

/** The serving variables the doctor reports by presence. */
export const SERVING_ENV = [
  'A2A_AUTH',
  'A2A_SERVER_SECRET',
  'A2A_CALLERS',
  'A2A_JWT_ISSUER',
  'A2A_JWT_AUDIENCE',
  'A2A_JWT_JWKS_URL',
  'A2A_JWT_SECRET',
  'A2A_TRUSTED_USER_HEADER',
  'A2A_KEY_MODE',
  'PUBLIC_URL',
] as const;

/**
 * How the A2A server would authenticate callers and who would pay, from the
 * environment; undefined when none of its variables is set. The checks are
 * the ones scripts/a2a_server.ts stops on, reported by name.
 */
export function servingReport(env: NodeJS.ProcessEnv = process.env): DoctorServing | undefined {
  const has = (name: string) => !!env[name]?.trim();
  const set = Object.fromEntries(SERVING_ENV.map((name) => [name, has(name)]));
  if (!Object.values(set).some(Boolean)) return undefined;
  // A value outside the known modes is reported as `invalid`, never echoed:
  // a secret pasted into the wrong variable must not reach the terminal.
  const rawAuth = (env.A2A_AUTH ?? '').trim().toLowerCase() || 'secret';
  const rawKeyMode = (env.A2A_KEY_MODE ?? '').trim().toLowerCase() || 'server';
  const auth = ['secret', 'callers', 'jwt', 'header'].includes(rawAuth) ? rawAuth : 'invalid';
  const keyMode = rawKeyMode === 'server' || rawKeyMode === 'byok' ? rawKeyMode : 'invalid';
  const problems: string[] = [];
  if (auth === 'invalid') problems.push('A2A_AUTH must be secret, callers, jwt or header');
  if (auth === 'callers' && !has('A2A_CALLERS')) problems.push('A2A_AUTH=callers needs A2A_CALLERS');
  if (auth === 'jwt' && (!has('A2A_JWT_ISSUER') || !has('A2A_JWT_AUDIENCE'))) problems.push('A2A_AUTH=jwt needs A2A_JWT_ISSUER and A2A_JWT_AUDIENCE');
  if (auth === 'jwt' && !has('A2A_JWT_JWKS_URL') && !has('A2A_JWT_SECRET')) problems.push('A2A_AUTH=jwt needs A2A_JWT_JWKS_URL or A2A_JWT_SECRET');
  if (auth === 'header' && (!has('A2A_TRUSTED_USER_HEADER') || !has('A2A_SERVER_SECRET'))) problems.push('A2A_AUTH=header needs A2A_TRUSTED_USER_HEADER and A2A_SERVER_SECRET');
  if (keyMode !== 'server' && keyMode !== 'byok') problems.push("A2A_KEY_MODE must be 'server' or 'byok'");
  if (has('PUBLIC_URL') && !has('A2A_AUTH')) problems.push('PUBLIC_URL is set, so A2A_AUTH must be set explicitly (with A2A_SERVED_AGENTS and A2A_TRUST_PROXY)');
  if (auth === 'secret' && !has('A2A_SERVER_SECRET') && keyMode === 'byok') problems.push('A2A_KEY_MODE=byok without A2A_SERVER_SECRET (or caller tokens) serves unauthenticated, loopback only');
  return { auth, authDeclared: has('A2A_AUTH'), keyMode, set, problems };
}

// ── Where to get a key ───────────────────────────────────────────────────────

export const CONSOLE_URLS: Record<ProviderId, string> = {
  gemini: 'https://aistudio.google.com',
  anthropic: 'https://console.anthropic.com',
  openai: 'https://platform.openai.com/api-keys',
  xai: 'https://console.x.ai',
  moonshot: 'https://platform.moonshot.ai',
  deepseek: 'https://platform.deepseek.com/api_keys',
  typesafe: 'https://console.typesafe.ai/keys',
  ollama: 'https://ollama.com',
};

// ── Discovery ────────────────────────────────────────────────────────────────

/**
 * Every syndicate file the loader can see: the root (this deployment's
 * live syndicates), examples/ (the starter pack) and templates/ (the
 * production templates). The schema document
 * and evals/ are skipped — one is not a syndicate, the others exist to be
 * measured, not served (config/agents/README.md).
 */
export function listSyndicateFiles(agentsDir: string): string[] {
  const out: string[] = [];
  const yamlIn = (dir: string, prefix: string) => {
    if (!fs.existsSync(dir)) return;
    for (const f of fs.readdirSync(dir).sort()) {
      if (!f.endsWith('.yaml') && !f.endsWith('.yml')) continue;
      if (f === 'syndicateSchema.yaml') continue;
      out.push(prefix + f);
    }
  };
  yamlIn(agentsDir, '');
  yamlIn(path.join(agentsDir, 'examples'), 'examples/');
  yamlIn(path.join(agentsDir, 'templates'), 'templates/');
  return out;
}

/** Every decision file the loader can see: `decisions/` at the root, in examples/ and in templates/. */
export function listDecisionFiles(agentsDir: string): string[] {
  return ['', 'examples/', 'templates/'].flatMap((prefix) => {
    const dir = path.join(agentsDir, prefix, DECISIONS_DIR);
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir, { recursive: true }).map(String).filter((f) => /\.ya?ml$/.test(f)).sort().map((f) => `${prefix}${DECISIONS_DIR}/${f.split(path.sep).join('/')}`);
  });
}

/** How a decision file's model is reached here. Vertex AI, which funds a Gemini agent, does not serve a decision. */
function decisionPath(model: string): Pick<DoctorRow, 'report' | 'note'> {
  const report = describeCapabilities(model, []);
  if (report.platform !== 'vertex' || report.transport !== 'direct') return { report };
  return { report: { ...report, funded: false }, note: 'not served on Vertex AI: unset it and use the Gemini API key, or prefer a gateway (MODEL_GATEWAY_PREFER=gateway)' };
}

function diagnoseDecision(file: string, agentsDir: string): DoctorDecision {
  try {
    const config = loadDecision(file, { agentsDir });
    return { file, name: config.decision_name, model: config.model, ...decisionPath(config.model) };
  } catch (err) {
    return { file, name: path.basename(file), error: (err as Error).message };
  }
}

const TIER_RE = /^#\s*tier:\s*([a-z-]+)/im;

/** The `# tier:` comment in the file's leading comment block, if any. */
export function declaredTierOf(filePath: string): string | undefined {
  let text: string;
  try {
    text = fs.readFileSync(filePath, 'utf-8');
  } catch {
    return undefined;
  }
  // Only the header: stop at the first non-comment, non-blank line.
  const header: string[] = [];
  for (const line of text.split('\n')) {
    if (line.trim() === '' || line.startsWith('#')) header.push(line);
    else break;
  }
  const m = header.join('\n').match(TIER_RE);
  return m ? m[1].toLowerCase() : undefined;
}

/** The tier the models actually imply. */
export function tierOf(rows: readonly DoctorRow[]): Tier {
  const providers = [...new Set(rows.map((r) => r.report.provider))];
  if (providers.length === 0) return 'gemini';
  if (providers.length > 1) return 'multi-provider';
  return providers[0] === 'ollama' ? 'keyless' : providers[0];
}

// ── Diagnosis ────────────────────────────────────────────────────────────────

interface WalkOptions {
  load: (file: string) => SyndicateYamlConfig;
  loadDecision: (file: string) => DecisionConfig;
  seen: Set<string>;
  /** Nested `yaml_reference:` files and decision files that failed to load or validate. */
  nestedErrors: string[];
  /** The tools that need an OAuth grant, as the walk finds them. */
  grants: DoctorGrant[];
}

/** The OAuth grants one agent's tools declare, with the variables not set here. */
function grantsOf(agent: Parameters<typeof agentOAuthGrants>[0], prefix: string): DoctorGrant[] {
  return agentOAuthGrants(agent, prefix).map((use) => ({
    agent: use.agent,
    tools: use.tools,
    provider: use.oauth2.provider,
    grant: use.oauth2.grant,
    scopes: [...(use.oauth2.scopes ?? [])],
    // Through the credential source (ADR 0133), as the compile reads them.
    missingEnv: oauthEnvNames(use.oauth2).filter((name) => !credentialValue(name)?.trim()),
    hostProblems: grantHostProblems(use),
  }));
}

/** The first problem, without the file prefix the doctor already shows. */
function firstProblem(err: unknown): string {
  if (err instanceof SyndicateValidationError) return err.issues[0] ?? err.message;
  return (err as Error).message.split('\n')[0];
}

/** The capability-relevant fields of one agent's YAML. */
function needsOf(agent: Partial<AgentNeedsInput> & { tools?: string[] }, delegates = false): AgentNeedsInput {
  return {
    tools: agent.tools ?? [],
    outputSchema: agent.outputSchema,
    generateContentConfig: agent.generateContentConfig,
    reasoning: agent.reasoning,
    thinkingConfig: agent.thinkingConfig,
    delegates,
  };
}

/** An agent on a decision model runs (ADR 0144); a decision file is the shape made for it (ADR 0174). */
function decisionNote(model: string): Pick<DoctorRow, 'note'> {
  return decisionProvider(model) ? { note: 'a decision model as an agent; a file in decisions/ gives it probabilities and an unsure route' } : {};
}

function walk(
  config: SyndicateYamlConfig,
  prefix: string,
  opts: WalkOptions,
  rows: DoctorRow[],
): void {
  const orch = config.orchestrator;
  const orchModel = orch?.model;
  if (orch) opts.grants.push(...grantsOf(orch as Parameters<typeof agentOAuthGrants>[0], prefix));
  if (orch && orchModel) {
    // In DELEGATE mode the orchestrator calls its subagents as tools; under
    // plan-dispatch it is a tool-less classifier and code runs the route; in
    // a workflow it is one node of the graph.
    const delegates = !config.dispatch && !config.workflow && (config.subagents ?? []).length > 0;
    rows.push({
      agent: prefix + orch.name,
      role: 'orchestrator',
      model: orchModel,
      report: describeCapabilities(orchModel, orch.tools ?? []),
      gaps: capabilityGaps(orchModel, needsOf(orch, delegates)),
      ...decisionNote(orchModel),
    });
  }
  const { decisions, problems } = resolveDecisions(config, opts.loadDecision);
  opts.nestedErrors.push(...problems.map((p) => p.message));
  for (const [ref, decision] of decisions) {
    rows.push({ agent: prefix + ref, role: 'decision', model: decision.model, gaps: [], ...decisionPath(decision.model) });
  }
  for (const sub of config.subagents ?? []) {
    // A remote A2A agent runs its own model on someone else's server; there
    // is no local model to fund or to check.
    if ((sub as { a2a_agent_url?: string }).a2a_agent_url) continue;
    if (sub.yaml_reference) {
      if (opts.seen.has(sub.yaml_reference)) continue;
      opts.seen.add(sub.yaml_reference);
      try {
        walk(opts.load(sub.yaml_reference), `${prefix}${sub.name} › `, opts, rows);
      } catch (err) {
        // Recorded, not just shown as a row: a parent whose nested team
        // cannot load cannot run, so it must not reach the ready verdict.
        opts.nestedErrors.push(`nested ${sub.yaml_reference}: ${firstProblem(err)}`);
        rows.push({
          agent: `${prefix}${sub.name}`,
          role: 'subagent',
          model: `(nested ${sub.yaml_reference} failed to load: ${(err as Error).message})`,
          report: describeCapabilities('gemini-unloadable', []),
          gaps: [],
        });
      }
      continue;
    }
    opts.grants.push(...grantsOf(sub as Parameters<typeof agentOAuthGrants>[0], prefix));
    // A subagent without its own model inherits the orchestrator's.
    const model = sub.model ?? orchModel;
    if (!model) continue;
    rows.push({
      agent: prefix + sub.name,
      role: 'subagent',
      model,
      report: describeCapabilities(model, sub.tools ?? []),
      gaps: capabilityGaps(model, needsOf(sub)),
      ...decisionNote(model),
    });
  }
}

function verdictOf(rows: readonly DoctorRow[]): DoctorSyndicate['verdict'] {
  // A file that resolves to no runnable agent is structurally broken, not
  // ready — the funded checks below are vacuously true on an empty list.
  if (rows.length === 0) return { state: 'blocked', detail: 'invalid — no agents resolved' };
  const blocked = rows.filter((r) => !r.report.funded);
  if (blocked.length > 0) {
    const envs = [...new Set(blocked.map((r) => r.report.keyEnv ?? 'a provider key'))];
    return { state: 'blocked', detail: `set ${envs.join(', ')}` };
  }
  const viaGateway = rows.filter((r) => r.report.transport === 'gateway');
  if (viaGateway.length > 0) {
    const dropped = [...new Set(viaGateway.flatMap((r) => r.report.dropped))];
    const gw = viaGateway[0].report.gateway;
    return {
      state: 'via-gateway',
      detail: dropped.length
        ? `via gateway:${gw}, ${dropped.join(', ')} lost`
        : `via gateway:${gw}`,
    };
  }
  if (rows.length > 0 && rows.every((r) => r.report.provider === 'ollama')) {
    const dropped = [...new Set(rows.flatMap((r) => r.report.dropped))];
    return {
      state: 'ready-local',
      detail: dropped.length ? `local, no ${dropped.join('/')}` : 'local, no key',
    };
  }
  const dropped = [...new Set(rows.flatMap((r) => r.report.dropped))];
  return { state: 'ready', detail: dropped.length ? `${dropped.join(', ')} dropped` : '' };
}

/** `npm run <alias>` for a file, read from package.json scripts. */
export function runCommandFor(
  file: string,
  scripts: Record<string, string> | undefined,
): string | undefined {
  if (!scripts) return undefined;
  const base = path.basename(file).replace(/\.ya?ml$/, '');
  for (const [name, cmd] of Object.entries(scripts)) {
    const m = cmd.match(/--syndicate\s+(\S+)/);
    if (m && m[1].replace(/\.ya?ml$/, '') === base) return `npm run ${name}`;
  }
  return undefined;
}

export function diagnoseSyndicate(
  file: string,
  agentsDir: string,
  scripts?: Record<string, string>,
): DoctorSyndicate {
  const load = (f: string) => loadSyndicate(f, { agentsDir });
  const filePath = path.join(agentsDir, file);
  const declaredTier = declaredTierOf(filePath);
  const runCommand = runCommandFor(file, scripts);
  try {
    const config = load(file);
    const rows: DoctorRow[] = [];
    const nestedErrors: string[] = [];
    const grants: DoctorGrant[] = [];
    walk(config, '', { load, loadDecision: (f) => loadDecision(f, { agentsDir }), seen: new Set([file, path.basename(file)]), nestedErrors, grants }, rows);
    // Static credentials and the credential host allowlist (ADR 0122); a nested file that cannot load is reported above.
    const loadQuiet = (ref: string) => {
      try {
        return load(ref);
      } catch {
        return {};
      }
    };
    const credentialEnvs = [...new Set(syndicateCredentialUses([config], loadQuiet).map((u) => u.env))].sort();
    const credentials = credentialEnvs.length ? { envs: credentialEnvs, problems: credentialHostEnvProblems([config], process.env, loadQuiet) } : undefined;
    const memory =
      config.memory_system === 'long-term'
        ? {
            namespace: config.memory_namespace ?? LEGACY_MEMORY_APP_NAME,
            declared: !!config.memory_namespace,
          }
        : undefined;
    return {
      file,
      name: config.syndicate_name ?? path.basename(file),
      tier: tierOf(rows),
      ...(declaredTier ? { declaredTier } : {}),
      rows,
      verdict: nestedErrors.length
        ? { state: 'blocked', detail: `invalid — ${nestedErrors[0]}` }
        : verdictOf(rows),
      ...(runCommand ? { runCommand } : {}),
      ...(nestedErrors.length ? { error: nestedErrors.join('\n') } : {}),
      ...(memory ? { memory } : {}),
      ...(grants.length ? { grants } : {}),
      ...(credentials ? { credentials } : {}),
    };
  } catch (err) {
    // A schema failure is the author's to fix and names the key; anything
    // else (unreadable file, YAML syntax) keeps the old "failed to load".
    const invalid = err instanceof SyndicateValidationError;
    return {
      file,
      name: path.basename(file),
      tier: 'gemini',
      ...(declaredTier ? { declaredTier } : {}),
      rows: [],
      verdict: {
        state: 'blocked',
        detail: invalid ? `invalid — ${firstProblem(err)}` : 'failed to load',
      },
      ...(runCommand ? { runCommand } : {}),
      error: invalid ? err.issues.join('\n') : (err as Error).message,
    };
  }
}

/**
 * ADR 0020: a long-term syndicate declares the namespace its facts are filed
 * under, and two syndicates share memory only by declaring the same one.
 * Checked for the deployment's own files (the agents-dir root). The shipped
 * examples and templates are copied before use, and a copy gets its own
 * namespace from `npm run doctor -- --fix-namespaces <file>`.
 */
export function flagMemoryNamespaces(syndicates: DoctorSyndicate[]): void {
  const own = syndicates.filter((s) => s.memory && !s.file.includes('/'));
  const byNamespace = new Map<string, DoctorSyndicate[]>();
  for (const s of own) {
    const list = byNamespace.get(s.memory!.namespace) ?? [];
    list.push(s);
    byNamespace.set(s.memory!.namespace, list);
  }
  for (const s of own) {
    const m = s.memory!;
    const others = byNamespace.get(m.namespace)!.filter((o) => o !== s).map((o) => o.file);
    if (!m.declared) {
      m.issue =
        `no memory_namespace: facts are filed under the server-wide "${LEGACY_MEMORY_APP_NAME}"` +
        (others.length ? `, shared with ${others.join(', ')}` : '') +
        ` — npm run doctor -- --fix-namespaces ${s.file} (existing facts stay under the old name until re-keyed)`;
    } else if (others.length) {
      m.issue = `memory_namespace "${m.namespace}" is shared with ${others.join(', ')}: these syndicates read and write the same facts`;
    }
  }
}

export function runDoctor(options: {
  agentsDir?: string;
  scripts?: Record<string, string>;
} = {}): DoctorResult {
  const agentsDir = resolveAgentsDir(options.agentsDir);
  const { project, report: projectReport } = projectFromCwd();
  // The manifest's ignore list applies when the doctor reads the project's own folder.
  const kept = (f: string) => !project || agentsDir !== project.agentsDir || !isIgnored(project, path.relative(project.root, path.join(agentsDir, f)));
  const listed = listSyndicateFiles(agentsDir).filter(kept);
  const syndicates = listed.map((f) =>
    diagnoseSyndicate(f, agentsDir, options.scripts),
  );
  const decisions = listDecisionFiles(agentsDir).filter(kept).map((f) => diagnoseDecision(f, agentsDir));

  // Which single variable unlocks what. A syndicate counts toward a
  // variable only when that variable is ALL it is missing.
  const byEnv = new Map<string, Unlock>();
  for (const s of syndicates) {
    if (s.verdict.state !== 'blocked' || s.error) continue;
    const missing = [...new Set(s.rows.filter((r) => !r.report.funded).map((r) => r.report))];
    const envs = [...new Set(missing.map((r) => r.keyEnv).filter((e): e is string => !!e))];
    if (envs.length !== 1) continue;
    const r = missing[0];
    const u = byEnv.get(envs[0]) ?? {
      env: envs[0],
      provider: r.provider,
      label: r.providerLabel,
      consoleUrl: CONSOLE_URLS[r.provider],
      syndicates: [],
    };
    u.syndicates.push(s.name);
    byEnv.set(envs[0], u);
  }
  const unlocks = [...byEnv.values()].sort(
    (a, b) => b.syndicates.length - a.syndicates.length || a.env.localeCompare(b.env),
  );

  const cfg = gatewayConfig();
  const rawGateway = (process.env[GATEWAY_ENV] ?? '').trim();
  const gateway = rawGateway
    ? {
        // An unrecognised value is never echoed: it may be a key pasted into the wrong variable.
        id: cfg?.gateway.id ?? UNRECOGNISED_GATEWAY,
        label: cfg?.gateway.label ?? 'an unrecognised gateway',
        usable: gatewayUsable(),
        ...(gatewayProblem() ? { problem: gatewayProblem() } : {}),
      }
    : null;

  const counts: Record<VerdictState, number> = {
    ready: 0,
    'ready-local': 0,
    'via-gateway': 0,
    blocked: 0,
  };
  for (const s of syndicates) counts[s.verdict.state]++;

  flagMemoryNamespaces(syndicates);

  // Long-term memory's embedder (ADR 0147): what would embed, or what to set, names only.
  const longTerm = syndicates.filter((s) => s.memory).length;
  const memory: DoctorMemory | undefined = longTerm || process.env.MEMORY_EMBEDDING_PROVIDER?.trim() ? { longTerm, embedder: embedderPlan() } : undefined;

  // The server's OAuth setup (ADR 0114): the key, the redirect URI and the allowlist, names only.
  const grants = syndicates.flatMap((s) => s.grants ?? []).map((g) => ({ agent: g.agent, tools: g.tools, oauth2: { provider: g.provider, grant: g.grant, token_url: '' } }));
  const set = Object.fromEntries([CREDENTIAL_KEY_ENV, OAUTH_REDIRECT_URI_ENV, OAUTH_HOSTS_ENV].map((name) => [name, !!process.env[name]?.trim()]));
  const oauth = grants.length || Object.values(set).some(Boolean) ? { set, problems: oauthEnvProblems(grants) } : undefined;

  // The credential host allowlist (ADR 0122): unbound variables named, refusals listed, names and hosts only.
  const credentialSet = !!process.env[CREDENTIAL_HOSTS_ENV]?.trim();
  const envs = [...new Set(syndicates.flatMap((s) => s.credentials?.envs ?? []))].sort();
  let credentials: DoctorCredentials | undefined;
  if (envs.length || credentialSet) {
    const problems: string[] = [];
    try {
      credentialHosts();
    } catch (err) {
      problems.push(err instanceof Error ? err.message : `${CREDENTIAL_HOSTS_ENV} is malformed`);
    }
    if (!problems.length) for (const s of syndicates) for (const p of s.credentials?.problems ?? []) problems.push(`${s.file}: ${p}`);
    const warning = unboundCredentialWarning(envs);
    credentials = { set: credentialSet, envs, ...(warning ? { warning } : {}), problems };
  }

  const serving = servingReport();
  const chatgpt = chatGptReport(!!serving);
  return {
    agentsDir,
    runtime: runtimeReport(),
    syndicates,
    decisions,
    unlocks,
    gateway,
    ...(memory ? { memory } : {}),
    endpoints: endpointRows(),
    counts,
    ...(oauth ? { oauth } : {}),
    ...(credentials ? { credentials } : {}),
    providers: providerPaths(),
    ...(serving ? { serving } : {}),
    ...(chatgpt ? { chatgpt } : {}),
    ...(projectReport ? { project: projectReport } : {}),
  };
}

/** The project at or above the working directory, checked; a broken manifest becomes a problem, not a throw. */
function projectFromCwd(): { project?: Project; report?: DoctorProject } {
  try {
    const project = findProject();
    return project ? { project, report: checkProject(project) } : {};
  } catch (e) {
    if (!(e instanceof ProjectManifestError)) throw e;
    const problem = `melchizedek.json: ${e.issues.join('; ')}`;
    return { report: { root: path.dirname(e.file), error: problem, problems: [problem], warnings: [] } };
  }
}

/**
 * The Sign in with ChatGPT line (ADR 0126), when a credential file is present
 * or one of its variables is set. `served`: a serving variable is set, so
 * this configuration is meant for melchizedek-serve, which refuses to start
 * while the sign-in is the OpenAI path.
 */
export function chatGptReport(served: boolean, env: NodeJS.ProcessEnv = process.env): DoctorChatGpt | undefined {
  const status = chatGptSignInStatus(env);
  if (!status.present && !env[CHATGPT_SIGNIN_FILE_ENV]?.trim() && !env[CHATGPT_SIGNIN_ENV]?.trim()) return undefined;
  const routesOpenAi = chatGptSignInRoutesOpenAi(env);
  const problems: string[] = [];
  if (status.problem) problems.push(status.problem);
  if (served && routesOpenAi) {
    problems.push(
      `Sign in with ChatGPT is local only, and it is the OpenAI path in this served configuration: melchizedek-serve and melchizedek-worker refuse to start. Set OPENAI_API_KEY (or Azure OpenAI), or ${CHATGPT_SIGNIN_ENV}=off for the served process.`,
    );
  }
  return {
    file: status.file,
    enabled: status.enabled,
    present: status.present,
    signedIn: status.signedIn,
    routesOpenAi,
    ...(status.expiresAt ? { expiresAt: status.expiresAt } : {}),
    problems,
  };
}

// ── Rendering ────────────────────────────────────────────────────────────────

const ANSI = {
  reset: '\x1b[0m',
  dim: '\x1b[2m',
  bold: '\x1b[1m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  red: '\x1b[31m',
  cyan: '\x1b[36m',
};

/** One id per provider, in that provider's own prefix, for the providers line. */
const PROBE_ID: Record<ProviderId, string> = {
  gemini: 'gemini-x',
  anthropic: 'claude-x',
  openai: 'gpt-x',
  xai: 'grok-x',
  moonshot: 'kimi-x',
  deepseek: 'deepseek-x',
  typesafe: 'jev-x',
  ollama: 'ollama/x',
};

/**
 * Why `melchizedek-doctor --check` exits non-zero, one line each; empty when
 * it passes. A blocked syndicate, a runtime problem, a `MODEL_GATEWAY` that
 * names no gateway (named with the accepted values only: the value may be a
 * key pasted into the wrong variable), the OAuth setup's and the credential
 * allowlist's problems, and each grant whose hosts the OAuth host allowlist
 * refuses (ADR 0114), and the Sign in with ChatGPT line's problems (ADR 0126).
 * Names and hosts only, never a value.
 */
export function checkProblems(result: DoctorResult): string[] {
  const problems: string[] = [];
  if (result.counts.blocked > 0) problems.push(`${result.counts.blocked} syndicate(s) blocked`);
  if (result.runtime.problem) problems.push(result.runtime.problem);
  if (result.gateway?.id === UNRECOGNISED_GATEWAY) {
    problems.push(`gateway: ${GATEWAY_ENV} is set to an unrecognised value (not shown); it must be one of: ${Object.keys(GATEWAYS).join(', ')}`);
  }
  for (const p of result.oauth?.problems ?? []) problems.push(`oauth: ${p}`);
  for (const p of result.credentials?.problems ?? []) problems.push(`credentials: ${p}`);
  for (const p of result.chatgpt?.problems ?? []) problems.push(`chatgpt: ${p}`);
  for (const p of result.project?.problems ?? []) problems.push(`project: ${p}`);
  for (const s of result.syndicates) {
    for (const g of s.grants ?? []) for (const p of g.hostProblems ?? []) problems.push(`${s.file}: ${g.agent} · ${g.provider}: ${p}`);
  }
  return problems;
}

function pad(s: string, n: number): string {
  return s.length >= n ? s.slice(0, n - 1) + '…' : s.padEnd(n);
}

export function renderDoctor(result: DoctorResult, opts: { color?: boolean } = {}): string {
  const c = opts.color
    ? ANSI
    : (Object.fromEntries(Object.keys(ANSI).map((k) => [k, ''])) as typeof ANSI);
  const lines: string[] = [];
  const paint = (state: VerdictState, text: string) =>
    state === 'blocked'
      ? `${c.red}${text}${c.reset}`
      : state === 'via-gateway'
        ? `${c.yellow}${text}${c.reset}`
        : `${c.green}${text}${c.reset}`;

  lines.push(`${c.bold}melchizedek doctor${c.reset} ${c.dim}· ${result.agentsDir}${c.reset}`);
  lines.push('');

  // The project manifest (ADR 0138): the engine pin, and what in it is stale.
  if (result.project) {
    const p = result.project;
    const pin = 'engine' in p ? `${p.engine.matches ? c.green + '✓' : c.red + '✗'}${c.reset} engine ${p.engine.pinned}${p.engine.matches ? '' : `${c.red}, ${p.engine.running} running${c.reset}`} · ${p.syndicates.length} syndicate(s) ` : '';
    lines.push(`project     ${pin}${c.dim}${p.root}${c.reset}`);
    for (const x of p.problems) if (!x.startsWith('engine:')) lines.push(`            ${c.red}✗ ${x}${c.reset}`);
    for (const x of p.warnings) lines.push(`            ${c.yellow}! ${x}${c.reset}`);
  }

  // The runtime a turn would run on, and where that came from (ADR 0107).
  if (result.runtime) {
    const rt = result.runtime;
    const source = rt.source === 'default' ? 'the default' : rt.source;
    lines.push(
      rt.problem
        ? `runtime     ${c.red}✗${c.reset} ${rt.runtime ? `${rt.runtime} ${c.dim}(${source})${c.reset} · ` : ''}${c.red}${rt.problem}${c.reset}`
        : `runtime     ${c.green}✓${c.reset} ${rt.runtime} ${c.dim}(${source})${c.reset}`,
    );
  }

  // Provider line: what is funded, and how. Each provider is probed with an
  // id of its own prefix, so the line names ITS key (a fallthrough once put
  // xAI's key beside Moonshot).
  const providerBits = (result.providers ?? providerPaths()).map((r) => {
    const mark = !r.funded ? `${c.red}✗${c.reset}` : r.transport === 'gateway' ? `${c.yellow}◇${c.reset}` : `${c.green}✓${c.reset}`;
    const how = !r.funded ? `${c.dim}${r.keyEnv} not set${c.reset}` : r.transport === 'gateway' ? `${c.dim}via gateway:${r.gateway}${c.reset}` : r.platform === 'local' ? `${c.dim}local${c.reset}` : r.credential === 'chatgpt-signin' ? `${c.dim}ChatGPT sign-in, local only${c.reset}` : `${c.dim}${r.platform}${c.reset}`;
    return `${mark} ${r.label} ${how}`;
  });
  lines.push('providers   ' + providerBits.join('   '));
  for (const e of result.endpoints ?? []) {
    const mark = e.problems.length ? `${c.red}✗${c.reset}` : `${c.green}✓${c.reset}`;
    const detail = e.problems.length
      ? `${c.red}${e.problems.join('; ')}${c.reset}`
      : `${c.dim}${e.credential}${e.platform === 'direct' ? '' : ' (not checked)'}${e.liveVerified ? '' : ' · tested against mocks, not live-verified'}${c.reset}`;
    lines.push(`endpoint    ${mark} ${e.label} ${detail}`);
  }
  if (result.gateway) {
    lines.push(
      result.gateway.problem
        ? `gateway     ${c.red}✗${c.reset} ${result.gateway.problem}`
        : `gateway     ${c.yellow}◇${c.reset} ${result.gateway.label} fills in for any provider whose direct key is absent ${c.dim}(native search is lost on that path)${c.reset}`,
    );
  }
  if (result.memory) {
    // Long-term memory's embedder (ADR 0147): funded directly, through the gateway, or what to set. Names only.
    const e = result.memory.embedder;
    const n = result.memory.longTerm;
    const who = n ? `${n} long-term syndicate${n === 1 ? '' : 's'}` : 'MEMORY_EMBEDDING_PROVIDER set';
    const mark = !e.funded ? `${c.red}✗${c.reset}` : e.transport === 'gateway' ? `${c.yellow}◇${c.reset}` : `${c.green}✓${c.reset}`;
    lines.push(
      e.funded
        ? `memory      ${mark} embeddings ${e.provider}/${e.model} (${e.dimensions}d)${e.transport === 'gateway' ? ` via gateway:${e.gateway}` : ''} ${c.dim}· ${e.detail} · ${who}${c.reset}`
        : `memory      ${mark} ${c.red}${e.detail}${c.reset} ${c.dim}· ${who}${c.reset}`,
    );
  }
  if (result.serving) {
    // Names only: the A2A identity mode, who pays, and what the server would refuse.
    const sv = result.serving;
    const mark = sv.problems.length ? `${c.red}✗${c.reset}` : `${c.green}✓${c.reset}`;
    const set = Object.entries(sv.set).filter(([, on]) => on).map(([name]) => name).join(', ');
    lines.push(`serving     ${mark} A2A_AUTH=${sv.auth}${sv.authDeclared ? '' : ' (default)'} · A2A_KEY_MODE=${sv.keyMode} ${c.dim}· set: ${set || 'none'}${c.reset}`);
    for (const p of sv.problems) lines.push(`            ${c.red}✗ ${p}${c.reset}`);
  }
  if (result.chatgpt) {
    // Presence and the file's path, never a token (ADR 0126).
    const g = result.chatgpt;
    const mark = g.problems.length ? `${c.red}✗${c.reset}` : g.routesOpenAi ? `${c.green}✓${c.reset}` : `${c.dim}·${c.reset}`;
    const state = !g.enabled
      ? `${CHATGPT_SIGNIN_ENV}=off, ignored`
      : !g.present
        ? 'not signed in'
        : !g.signedIn
          ? 'signed out (run npx melchizedek-agents setup --chatgpt-signin)'
          : g.routesOpenAi
            ? 'signed in · carries OpenAI ids · local only'
            : 'signed in · not used (OPENAI_API_KEY or another OpenAI endpoint wins)';
    lines.push(`chatgpt     ${mark} ${state} ${c.dim}· ${g.file}${c.reset}`);
    for (const p of g.problems) lines.push(`            ${c.red}✗ ${p}${c.reset}`);
  }
  if (result.oauth) {
    // Names only: which variables are set, never their values (ADR 0114).
    const set = Object.entries(result.oauth.set).map(([name, on]) => `${name} ${on ? 'set' : 'unset'}`).join(' · ');
    const mark = result.oauth.problems.length ? `${c.red}✗${c.reset}` : `${c.green}✓${c.reset}`;
    lines.push(`oauth       ${mark} ${c.dim}${set}${c.reset}`);
    for (const p of result.oauth.problems) lines.push(`            ${c.red}✗ ${p}${c.reset}`);
  }
  if (result.credentials) {
    // Names only: which variables are sent, never their values (ADR 0122).
    const cr = result.credentials;
    const mark = cr.problems.length ? `${c.red}✗${c.reset}` : cr.warning ? `${c.yellow}⚠${c.reset}` : `${c.green}✓${c.reset}`;
    lines.push(`credentials ${mark} ${c.dim}${CREDENTIAL_HOSTS_ENV} ${cr.set ? 'set' : 'unset'}${cr.envs.length ? ` · sent: ${cr.envs.join(', ')}` : ''}${c.reset}`);
    if (cr.warning) lines.push(`            ${c.yellow}⚠ ${cr.warning}${c.reset}`);
    for (const p of cr.problems) lines.push(`            ${c.red}✗ ${p}${c.reset}`);
  }
  lines.push('');

  // The table: one line per syndicate (name, verdict, run command), then
  // one indented line per agent.
  const W = { agent: 44, model: 26, prov: 10, needs: 28 };
  lines.push(
    c.dim +
      '  ' +
      pad('agent', W.agent) +
      pad('model', W.model) +
      pad('provider', W.prov) +
      pad('tools (✓ native ✗ dropped)', W.needs) +
      'key' +
      c.reset,
  );
  for (const s of result.syndicates) {
    const head = `${s.name} ${c.dim}(${s.file})${c.reset}`;
    const verdict = paint(s.verdict.state, `${labelOf(s.verdict.state)}${s.verdict.detail ? ` — ${s.verdict.detail}` : ''}`);
    if (s.error) {
      lines.push(`${head}  ${verdict}`);
      const prefix = s.verdict.detail === 'failed to load' ? 'failed to load: ' : '';
      for (const line of s.error.split('\n')) lines.push(`  ${c.red}${prefix}${line}${c.reset}`);
      continue;
    }
    lines.push(`${head}  ${verdict}${s.runCommand ? `  ${c.dim}${s.runCommand}${c.reset}` : ''}`);
    if (s.memory?.issue) {
      lines.push(`  ${c.yellow}⚠ memory: ${s.memory.issue}${c.reset}`);
    }
    for (const g of s.grants ?? []) {
      const scopes = g.scopes.length ? ` ${c.dim}[${g.scopes.join(' ')}]${c.reset}` : '';
      const what =
        g.grant === 'authorization_code'
          ? `needs a grant: each user connects ${g.provider} (consent) before ${g.tools} works for them`
          : `needs a grant: the server's own ${g.provider} token (client_credentials) for ${g.tools}`;
      const missing = g.missingEnv.length ? ` ${c.red}✗ ${g.missingEnv.join(', ')} not set${c.reset}` : '';
      lines.push(`  ${c.cyan}⚿ ${g.agent}${c.reset} ${what}${scopes}${missing}`);
      for (const p of g.hostProblems ?? []) lines.push(`    ${c.red}✗ ${p}${c.reset}`);
    }
    if (s.declaredTier && s.declaredTier !== s.tier) {
      lines.push(`  ${c.yellow}⚠ header says "tier: ${s.declaredTier}" but the models say ${s.tier}${c.reset}`);
    }
    for (const r of s.rows) {
      const rep = r.report;
      const needs = [
        ...rep.native.map((t) => `${t}✓`),
        ...rep.dropped.map((t) => `${t}✗`),
      ].join(' ') || '—';
      const key = !rep.funded ? `${c.red}✗ ${rep.keyEnv}${c.reset}` : rep.transport === 'gateway' ? `${c.yellow}◇ gateway${c.reset}` : rep.provider === 'ollama' ? `${c.green}✓ local${c.reset}` : `${c.green}✓${c.reset}`;
      lines.push(
        '  ' +
          pad(r.agent, W.agent) +
          pad(r.model, W.model) +
          pad(rep.provider, W.prov) +
          pad(needs, W.needs) +
          key,
      );
      for (const g of r.gaps) {
        const mark = g.support === 'unsupported' ? `${c.red}✗` : `${c.yellow}◐`;
        lines.push(
          `      ${mark} ${CAPABILITY_LABELS[g.capability]} ${g.support} on ${g.row}${c.reset}${g.note ? ` ${c.dim}— ${g.note}${c.reset}` : ''}`,
        );
      }
      if (r.note) lines.push(`      ${c.dim}${r.note}${c.reset}`);
    }
  }
  if (result.decisions.length) {
    lines.push('', `${c.bold}decisions${c.reset}`);
    for (const d of result.decisions) {
      if (d.error || !d.report) {
        lines.push(`  ${d.file}`, ...(d.error ?? '').split('\n').map((line) => `    ${c.red}${line}${c.reset}`));
        continue;
      }
      const key = !d.report.funded ? `${c.red}✗ ${d.report.keyEnv}${c.reset}` : d.report.transport === 'gateway' ? `${c.yellow}◇ gateway${c.reset}` : `${c.green}✓${c.reset}`;
      lines.push(`  ${d.file}  ${d.model}  ${key}`);
      if (d.note) lines.push(`      ${c.dim}${d.note}${c.reset}`);
    }
  }
  lines.push('');

  // Summary and what to do next.
  const n = result.syndicates.length;
  const ready = result.counts.ready + result.counts['ready-local'];
  lines.push(
    `${c.bold}${ready}/${n} ready${c.reset}` +
      (result.counts['via-gateway'] ? `, ${result.counts['via-gateway']} via gateway` : '') +
      (result.counts.blocked ? `, ${c.red}${result.counts.blocked} blocked${c.reset}` : ''),
  );
  if (result.unlocks.length > 0) {
    lines.push('');
    lines.push(`${c.bold}To unlock more, set in .env:${c.reset}`);
    for (const u of result.unlocks) {
      lines.push(
        `  ${c.cyan}${u.env}${c.reset}  ${c.dim}${u.label} · ${u.consoleUrl}${c.reset}`,
      );
      lines.push(`    unlocks ${u.syndicates.length}: ${u.syndicates.join(', ')}`);
    }
    if (!result.gateway) {
      lines.push('');
      lines.push(
        `  ${c.dim}Or one key for every cloud provider: ${GATEWAY_ENV}=vercel (or openrouter) + ${GATEWAY_KEY_ENV}.${c.reset}`,
      );
      lines.push(
        `  ${c.dim}A gateway serves any id whose direct key is absent, but native search (Gemini grounding, xAI x_search) is lost on that path.${c.reset}`,
      );
      lines.push(
        `  ${c.dim}${Object.values(GATEWAYS).map((g) => `${g.label}: ${g.consoleUrl}`).join(' · ')}${c.reset}`,
      );
    }
  }
  const first = result.syndicates.find(
    (s) => (s.verdict.state === 'ready' || s.verdict.state === 'ready-local') && s.runCommand,
  );
  if (first) {
    lines.push('');
    lines.push(`${c.bold}Try first:${c.reset} ${first.runCommand}  ${c.dim}(${first.name})${c.reset}`);
  }
  lines.push('');
  lines.push(`${c.dim}Read-only. Nothing was sent, nothing was written, no key value is shown.${c.reset}`);
  return lines.join('\n');
}

function labelOf(state: VerdictState): string {
  switch (state) {
    case 'ready':
      return 'ready';
    case 'ready-local':
      return 'ready';
    case 'via-gateway':
      return 'ready';
    case 'blocked':
      return 'blocked';
  }
}
