/**
 * lib/modelTiers.ts — the model tiers: per provider ("base"), the id a light,
 * standard or strong agent is written on, and every id read as that tier.
 * A template names at most three tiers of one provider, so a file moves to
 * another base by reading each agent's tier and writing that base's id for
 * it (lib/modelBase.ts). A model upgrade changes one cell here.
 *
 * Each written id routes to its base by its prefix (lib/models/providerMap.ts)
 * and has a price row (db/migrations, table model_pricing) or is named in
 * TIER_UNPRICED; tests/modelTiers.test.ts checks both. Outside Gemini and
 * Anthropic the ids are ranked by price: the cheapest is light, the
 * provider's default standard, the dearest strong. An id sits in exactly one
 * tier's `reads`, so tierOf is a function; where two tiers write one id, it
 * is read as the one named.
 *
 * Ollama has no fixed ids: its three tiers are whichever installed model the
 * caller passes, and an `ollama/…` id has no tier (it is kept as written).
 * A gateway serves a file's own ids and Jev (typesafe) is a decision model,
 * so neither is a base.
 */
import { providerForModel, type ProviderId } from './models/providerMap.ts';

export type Tier = 'light' | 'standard' | 'strong';
export type Base = Exclude<ProviderId, 'typesafe'>;

export const TIERS: readonly Tier[] = ['light', 'standard', 'strong'];
export const BASES: readonly Base[] = ['gemini', 'anthropic', 'openai', 'xai', 'moonshot', 'deepseek', 'ollama'];

export interface TierCell {
  /** The id this tier writes. Empty on Ollama, whose ids are the installed models. */
  id: string;
  /** Every id read as this tier, the written one included. */
  reads: string[];
}

export const MODEL_TIERS: Record<Base, Record<Tier, TierCell>> = {
  gemini: {
    light: { id: 'gemini-3.5-flash-lite', reads: ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'] },
    // The templates name gemini-4-hydrogen (1.17.0); a file written before still says gemini-3.8-flash, read as standard too.
    standard: { id: 'gemini-4-hydrogen', reads: ['gemini-4-hydrogen', 'gemini-3.8-flash', 'gemini-3.7-flash'] },
    // gemini-4-neon since 1.19.0 (priced in 0028); a file written before still says gemini-4-argon, read as strong too.
    strong: { id: 'gemini-4-neon', reads: ['gemini-4-neon', 'gemini-4-argon'] },
  },
  anthropic: {
    light: { id: 'claude-haiku-4-5', reads: ['claude-haiku-4-5'] },
    standard: { id: 'claude-sonnet-5-5', reads: ['claude-sonnet-5-5', 'claude-sonnet-4-6'] },
    strong: { id: 'claude-opus-5-5', reads: ['claude-opus-5-5', 'claude-fable-5-1'] },
  },
  // Never gpt-5-mini, which a ChatGPT sign-in refuses. Only gpt-6.1-sol is known to answer on a ChatGPT plan
  // (CHANGELOG 1.3.1); gpt-6-luna and gpt-6-astra are priced, not plan-tested.
  openai: {
    light: { id: 'gpt-6-luna', reads: ['gpt-6-luna', 'gpt-5.6-luna', 'gpt-5-mini'] },
    standard: { id: 'gpt-6.1-sol', reads: ['gpt-6.1-sol', 'gpt-6-sol', 'gpt-5.6-sol', 'gpt-5.6-terra'] },
    strong: { id: 'gpt-6-astra', reads: ['gpt-6-astra'] },
  },
  xai: {
    light: { id: 'grok-4.7', reads: [] },
    standard: { id: 'grok-4.7', reads: ['grok-4.7', 'grok-4.5'] },
    strong: { id: 'grok-4.7', reads: [] },
  },
  moonshot: {
    light: { id: 'kimi-k2.6', reads: [] },
    standard: { id: 'kimi-k2.6', reads: ['kimi-k2.6', 'kimi-k2.7-code'] },
    strong: { id: 'kimi-k3', reads: ['kimi-k3'] },
  },
  // Two ids: deepseek-flash, the default, is also the cheapest.
  deepseek: {
    light: { id: 'deepseek-flash', reads: [] },
    standard: { id: 'deepseek-flash', reads: ['deepseek-flash'] },
    strong: { id: 'deepseek-v4-pro', reads: ['deepseek-v4-pro'] },
  },
  ollama: {
    light: { id: '', reads: [] },
    standard: { id: '', reads: [] },
    strong: { id: '', reads: [] },
  },
};

/** Written ids with no price row yet: they cost $0 in the ledger and budgets until they have one. */
export const TIER_UNPRICED = new Set<string>();

/** The provider a model id routes to, by its prefix: providerForModel, the engine's one prefix table. Any id no prefix claims is Gemini's. */
export function providerOfModel(model: string): ProviderId {
  return providerForModel(model);
}

const READS = new Map<string, { base: Base; tier: Tier }>();
for (const base of BASES) for (const tier of TIERS) for (const id of MODEL_TIERS[base][tier].reads) READS.set(id, { base, tier });

/** The base and tier `model` is read as, or null for an id the table does not name (every `ollama/…` id among them). */
export const tierOf = (model: string): { base: Base; tier: Tier } | null => READS.get(model.trim()) ?? null;

/** An installed Ollama model as an agent names it: `qwen3:8b` and `ollama/qwen3:8b` both give `ollama/qwen3:8b`. */
export const localId = (local: string): string => (local.startsWith('ollama/') ? local : `ollama/${local}`);

/** The id `tier` writes on `base`. On Ollama it is `local`; with no local model there, null. */
export function modelFor(base: Base, tier: Tier, local?: string | null): string | null {
  if (base === 'ollama') return local ? localId(local) : null;
  return MODEL_TIERS[base][tier].id;
}
