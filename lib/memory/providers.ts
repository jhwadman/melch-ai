/**
 * lib/memory/providers.ts — what computes long-term memory (ADR 0020).
 *
 * WHY this file exists:
 *   Fact extraction and embeddings were hard-wired to Gemini on the server's
 *   own key, outside the model registry and outside the ledger. A deployment
 *   approved for one non-Google provider still sent its transcripts to
 *   Google, and the operator's memory spend never appeared in adk_telemetry.
 *   Both are now small interfaces with the old behaviour as the default:
 *
 *     MemoryExtractor  — any model id, through the same adapters the agents
 *                        use (lib/models/registry.ts resolveModel), so it
 *                        gets every provider, the gateway, and the uniform
 *                        llm.request span for free.
 *     Embedder         — Gemini, or any OpenAI-compatible /embeddings
 *                        endpoint (OpenAI, Ollama, Azure, an internal proxy).
 *
 * Both THROW on failure. The memory service relies on that: a failed call
 * leaves the turns pending for the next ingestion instead of losing them.
 *
 * Configuration (environment; every variable optional):
 *   MEMORY_EXTRACTION_MODEL       model id for extraction (default lib/config.ts)
 *   MEMORY_EMBEDDING_PROVIDER     gemini (default) | openai | ollama | openai-compatible
 *   MEMORY_EMBEDDING_MODEL        default per provider (below)
 *   MEMORY_EMBEDDING_DIMENSIONS   default lib/config.ts EMBEDDING_DIMENSIONS
 *   MEMORY_EMBEDDING_BASE_URL     openai-compatible (required) / ollama override
 *   MEMORY_EMBEDDING_API_KEY      openai-compatible key (else none)
 * The vector column is fixed at creation (db/), so changing the model or the
 * dimension needs a re-embed, not just a new variable.
 *
 * THE GATEWAY (ADR 0146): with no key for the embedding provider, or with
 *   MODEL_GATEWAY_PREFER=gateway, the embedder goes through the configured
 *   gateway's /embeddings when that gateway carries the SAME model (Vercel
 *   carries google/gemini-embedding-001 and openai/text-embedding-3-small
 *   and honours `dimensions`; OpenRouter carries OpenAI's). The vectors are
 *   the model's own, so a store embedded directly and one embedded through
 *   the gateway agree. A gateway that lacks the model changes nothing: the
 *   direct path stays, keyless and failing loudly, never a different model
 *   behind the store's back.
 */

import { endpointFromEnv } from '../models/endpoints.ts';
import type { ProviderEndpoint } from '../models/endpoints.ts';
import { GoogleGenAI } from '@google/genai';
import type { EmbedContentParameters, EmbedContentResponse, GoogleGenAIOptions } from '@google/genai';
import { SpanStatusCode } from '@opentelemetry/api';
import type { ModelAdapter, ModelResponse, ReasoningSetting } from '../models/contract.ts';
import { geminiKeyClient } from '../models/geminiAdapter.ts';
import { llmRequestToModelRequest, modelResponseToLlmResponse } from '../models/genaiMapping.ts';
import type { LlmRequest, LlmResponse } from '../models/genaiMapping.ts';

import { EMBEDDING_DIMENSIONS, EMBEDDING_MODEL, MEMORY_EXTRACTION_MODEL } from '../config.ts';
import { providerForModel } from '../models/providerMap.ts';
import { resolveModel } from '../models/registry.ts';
import { startEngineSpan, traceLlmGeneration } from '../observability/tracer.ts';
import { trimTrailingSlashes } from '../models/urls.ts';
import { credentialEnv, credentialValue } from '../models/credentialSource.ts';
import { GATEWAY_KEY_ENV, gatewayConfig, gatewayEmbedding, gatewayWanted } from '../models/gateway.ts';

// ── Interfaces ───────────────────────────────────────────────────────────────

export interface MemoryExtractor {
  /** The model id, for logs and the ledger. */
  readonly model: string;
  /** Runs the extraction prompt; returns the model's text. Throws on failure. */
  extract(prompt: string): Promise<string>;
}

export interface Embedder {
  readonly provider: string;
  readonly model: string;
  /** Vector length every call returns; checked against each result. */
  readonly dimensions: number;
  /** One vector per text, in order. Throws on any failure or wrong length. */
  embed(texts: string[]): Promise<number[][]>;
}

// ── Extraction through the model registry ────────────────────────────────────

export interface ModelExtractorOptions {
  model?: string;
  /** A key for the extraction model's own provider (e.g. the server's Gemini key). */
  apiKey?: string;
  temperature?: number;
  maxOutputTokens?: number;
  /** How hard the extraction model thinks. Default `low`: extraction is filing, not reasoning. */
  reasoning?: ReasoningSetting;
  /** Where a truncated extraction is reported. Default console.warn. */
  onTruncated?: (message: string) => void;
  /** Test seam: produce the adapter. Default lib/models/registry.ts resolveModel. */
  resolve?: (model: string, apiKey?: string) => ModelAdapter;
}

/**
 * Extraction on any model id. The key passed here reaches only a model of
 * the matching provider (resolveModel's BYOK rule); other providers read
 * their own key from the environment, exactly like an agent would. The call
 * is traced as one `llm.request` (traceLlmGeneration), as every model call is.
 */
export function modelExtractor(opts: ModelExtractorOptions = {}): MemoryExtractor {
  const model = opts.model ?? MEMORY_EXTRACTION_MODEL;
  const resolve =
    opts.resolve ??
    ((m: string, apiKey?: string) =>
      resolveModel(m, apiKey ? { apiKey, defaultProvider: providerForModel(m) } : {}));
  return {
    model,
    async extract(prompt: string): Promise<string> {
      const adapter = resolve(model, opts.apiKey);
      const llmRequest: LlmRequest = {
        model,
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        // On a thinking model the cap covers thinking too: the default
        // extraction model thinks 3-4k tokens on a short transcript, so
        // 4096 cut the records off mid-line and the rest were never stored.
        config: { temperature: opts.temperature ?? 0.1, maxOutputTokens: opts.maxOutputTokens ?? 16384 },
        toolsDict: {},
      };
      const request = { ...llmRequestToModelRequest(llmRequest, { model, stream: false }), reasoning: opts.reasoning ?? 'low' };
      const sources = new WeakMap<LlmResponse, ModelResponse>();
      async function* inner(): AsyncGenerator<LlmResponse, void> {
        for await (const response of adapter.generate(request)) {
          const mapped = modelResponseToLlmResponse(response);
          sources.set(mapped, response);
          yield mapped;
        }
      }
      let text = '';
      let truncated = false;
      for await (const response of traceLlmGeneration({ provider: adapter.provider, model, request, source: (r) => sources.get(r) }, inner())) {
        if (response.errorCode) {
          throw new Error(`${model}: ${response.errorCode}${response.errorMessage ? ` — ${response.errorMessage}` : ''}`);
        }
        if (response.partial) continue;
        const source = sources.get(response);
        if (source && !source.partial && source.finishReason === 'max_tokens') truncated = true;
        for (const part of response.content?.parts ?? []) {
          if (part.text && !(part as { thought?: boolean }).thought) text += part.text;
        }
      }
      if (truncated) {
        // The last line stopped mid-record and can still parse as a whole
        // one ("…atorvastatin 40 mg" without "at night"), so it is dropped.
        const cut = text.lastIndexOf('\n');
        text = cut === -1 ? '' : text.slice(0, cut);
        (opts.onTruncated ?? console.warn)(
          `[MemoryService] ${model} hit its ${llmRequest.config?.maxOutputTokens}-token cap; the last record was dropped and any after it were never written`,
        );
      }
      return text;
    },
  };
}

// ── Embedders ────────────────────────────────────────────────────────────────

/**
 * One `llm.request` span per embedding batch, so the operator's memory spend
 * lands in the ledger beside every other model call. It is not charged to a
 * turn's step budget: ingestion runs after the turn, and an embedding is not
 * a reasoning step.
 */
async function traced<T>(provider: string, model: string, count: number, fn: () => Promise<T>): Promise<T> {
  const span = startEngineSpan('melchizedek-tracer', 'llm.request');
  span.setAttribute('llm.provider', provider);
  span.setAttribute('llm.model', model);
  span.setAttribute('llm.purpose', 'memory_embedding');
  span.setAttribute('gen_ai.system', provider);
  span.setAttribute('gen_ai.request.model', model);
  span.setAttribute('gen_ai.operation.name', 'embeddings');
  span.setAttribute('llm.embedding.inputs', count);
  try {
    return await fn();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    span.setAttribute('llm.error_message', message);
    span.setStatus({ code: SpanStatusCode.ERROR, message });
    throw err;
  } finally {
    span.end();
  }
}

function checkLength(vector: number[], dimensions: number, model: string): number[] {
  if (vector.length === 0) throw new Error(`${model} returned an empty embedding`);
  if (vector.length !== dimensions) {
    throw new Error(
      `${model} returned ${vector.length} dimensions, but memory is configured for ${dimensions} ` +
        '(MEMORY_EMBEDDING_DIMENSIONS, and the vector column it was created with)',
    );
  }
  return vector;
}

/** Makes the Vertex AI client; a test swaps it for one with fake credentials. */
export const vertexEmbeddingClient = {
  create: (options: GoogleGenAIOptions): GoogleGenAI => new GoogleGenAI(options),
};

/**
 * One text's embedding. On Vertex AI the SDK's embedContent sends
 * gemini-embedding-001 to `:embedContent` since 3.1, which the `global`
 * location is reported to answer with a 404 while `:predict` still works
 * there (googleapis/js-genai#2292). No public option asks for `:predict`, so this calls the SDK's
 * own private method for it. The exact pin and the wire test in
 * tests/geminiApiVersion.test.ts guard that; drop it once the issue is fixed.
 */
function embedOne(genai: GoogleGenAI, params: EmbedContentParameters): Promise<EmbedContentResponse> {
  if (!genai.vertexai || params.model !== 'gemini-embedding-001') return genai.models.embedContent(params);
  const models = genai.models as unknown as {
    embedContentInternal(p: EmbedContentParameters & { embeddingApiType: 'PREDICT' }): Promise<EmbedContentResponse>;
  };
  return models.embedContentInternal({ ...params, embeddingApiType: 'PREDICT' });
}

export function geminiEmbedder(opts: { apiKey?: string; model?: string; dimensions?: number; endpoint?: ProviderEndpoint }): Embedder {
  const model = opts.model ?? EMBEDDING_MODEL;
  const dimensions = opts.dimensions ?? EMBEDDING_DIMENSIONS;
  // On Vertex AI (ADR 0023) embeddings authenticate the way the agents do,
  // so a deployment never needs an AI Studio key it did not choose.
  const e = opts.endpoint ?? endpointFromEnv('gemini');
  const genai =
    e.platform === 'vertex'
      ? vertexEmbeddingClient.create({ vertexai: true, project: e.project, location: e.location })
      : geminiKeyClient(opts.apiKey);
  return {
    provider: 'gemini',
    model,
    dimensions,
    embed: (texts) =>
      traced('gemini', model, texts.length, async () => {
        const out: number[][] = [];
        for (const text of texts) {
          const response = await embedOne(genai, {
            model,
            contents: text,
            config: { outputDimensionality: dimensions },
          });
          out.push(checkLength(response.embeddings?.[0]?.values ?? [], dimensions, model));
        }
        return out;
      }),
  };
}

/**
 * Any endpoint speaking OpenAI's POST /embeddings: OpenAI itself, Ollama's
 * /v1, Azure-style proxies, LiteLLM, an internal gateway. `dimensions` is
 * sent for models that can shorten their output (text-embedding-3-*);
 * a model that cannot must already produce that length.
 */
export function openAiCompatibleEmbedder(opts: {
  provider?: string;
  baseUrl: string;
  model: string;
  dimensions?: number;
  apiKey?: string;
  /** Send `dimensions` in the request (default true). Ollama ignores it. */
  sendDimensions?: boolean;
}): Embedder {
  const dimensions = opts.dimensions ?? EMBEDDING_DIMENSIONS;
  const provider = opts.provider ?? 'openai-compatible';
  const url = `${trimTrailingSlashes(opts.baseUrl)}/embeddings`;
  return {
    provider,
    model: opts.model,
    dimensions,
    embed: (texts) =>
      traced(provider, opts.model, texts.length, async () => {
        const res = await fetch(url, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(opts.apiKey ? { authorization: `Bearer ${opts.apiKey}` } : {}),
          },
          body: JSON.stringify({
            model: opts.model,
            input: texts,
            ...(opts.sendDimensions === false ? {} : { dimensions }),
          }),
        });
        if (!res.ok) {
          const detail = (await res.text().catch(() => '')).slice(0, 300);
          throw new Error(`${provider} embeddings returned ${res.status}${detail ? `: ${detail}` : ''}`);
        }
        const json = (await res.json()) as { data?: Array<{ index?: number; embedding?: number[] }> };
        const rows = [...(json.data ?? [])].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
        if (rows.length !== texts.length) {
          throw new Error(`${provider} embeddings returned ${rows.length} vectors for ${texts.length} inputs`);
        }
        return rows.map((r) => checkLength(r.embedding ?? [], dimensions, opts.model));
      }),
  };
}

// ── From the environment ─────────────────────────────────────────────────────

export const DEFAULT_EMBEDDING_MODELS = {
  gemini: EMBEDDING_MODEL,
  openai: 'text-embedding-3-small',
  ollama: 'nomic-embed-text',
} as const;

export interface MemoryProviders {
  extractor: MemoryExtractor;
  embedder: Embedder;
}

/** What the environment's embedder would be, with no client built (the doctor's memory line, ADR 0147). */
export interface EmbedderPlan {
  provider: string;
  model: string;
  dimensions: number;
  /** `none` when nothing funds the embedder. */
  transport: 'direct' | 'gateway' | 'none';
  gateway?: string;
  funded: boolean;
  /** For a person: what funds it, or what to set. Never a key. */
  detail: string;
}

/**
 * The embedder `memoryProvidersFromEnv` would build, as a plan: provider,
 * model, dimension, the path and whether it is funded, with the fix when it
 * is not. The OpenRouter case gets its documented answer: OpenRouter carries
 * no Gemini embedding model, so `MEMORY_EMBEDDING_PROVIDER=openai` embeds
 * `text-embedding-3-small` through it, with the re-embed caveat for a store
 * already embedded with Gemini (ADR 0147).
 */
export function embedderPlan(env: NodeJS.ProcessEnv = credentialEnv(), geminiKey?: string): EmbedderPlan {
  const provider = (env.MEMORY_EMBEDDING_PROVIDER?.trim() || 'gemini').toLowerCase();
  const dims = env.MEMORY_EMBEDDING_DIMENSIONS ? Number(env.MEMORY_EMBEDDING_DIMENSIONS) : EMBEDDING_DIMENSIONS;
  const dimensions = Number.isInteger(dims) && dims > 0 ? dims : EMBEDDING_DIMENSIONS;
  const model = env.MEMORY_EMBEDDING_MODEL?.trim();
  const cfg = gatewayConfig(env);
  const gatewayLabel = cfg?.keyPresent ? cfg.gateway.label : undefined;
  const openaiFallback = `MEMORY_EMBEDDING_PROVIDER=openai to embed ${DEFAULT_EMBEDDING_MODELS.openai} (${dimensions}d)${gatewayLabel ? ` through ${gatewayLabel}` : ' on an OpenAI key'}`;
  switch (provider) {
    case 'gemini': {
      const apiKey = geminiKey || env.GOOGLE_GENAI_API_KEY || env.GEMINI_API_KEY || '';
      const id = model ?? EMBEDDING_MODEL;
      const via = gatewayEmbedding('gemini', id, env);
      if (via && (!apiKey || gatewayWanted('gemini', env))) {
        return { provider, model: via.model, dimensions, transport: 'gateway', gateway: via.gateway.id, funded: true, detail: `${via.model} through ${via.gateway.label} (MODEL_GATEWAY_API_KEY)` };
      }
      if (apiKey) return { provider, model: id, dimensions, transport: 'direct', funded: true, detail: `${id} on GOOGLE_GENAI_API_KEY` };
      const why = gatewayLabel ? `${gatewayLabel} carries no Gemini embedding model` : 'no gateway is set';
      return {
        provider, model: id, dimensions, transport: 'none', funded: false,
        detail: `long-term memory has no embedder (${why}): set GOOGLE_GENAI_API_KEY, or ${openaiFallback}, or MEMORY_EMBEDDING_PROVIDER=ollama; a store already embedded with ${id} must be re-embedded if the model changes`,
      };
    }
    case 'openai': {
      const id = model ?? DEFAULT_EMBEDDING_MODELS.openai;
      const proxy = env.MEMORY_EMBEDDING_BASE_URL?.trim();
      const via = !proxy ? gatewayEmbedding('openai', id, env) : undefined;
      if (via && (!env.OPENAI_API_KEY || gatewayWanted('openai', env))) {
        return { provider, model: via.model, dimensions, transport: 'gateway', gateway: via.gateway.id, funded: true, detail: `${via.model} through ${via.gateway.label} (MODEL_GATEWAY_API_KEY)` };
      }
      if (env.OPENAI_API_KEY || proxy) return { provider, model: id, dimensions, transport: 'direct', funded: true, detail: `${id} on ${proxy ? `MEMORY_EMBEDDING_BASE_URL (${proxy})` : 'OPENAI_API_KEY'}` };
      return { provider, model: id, dimensions, transport: 'none', funded: false, detail: `long-term memory has no embedder: set OPENAI_API_KEY, or a MODEL_GATEWAY key (both gateways carry ${id})` };
    }
    case 'ollama': {
      const id = model ?? DEFAULT_EMBEDDING_MODELS.ollama;
      return { provider, model: id, dimensions, transport: 'direct', funded: true, detail: `${id} on Ollama at ${env.MEMORY_EMBEDDING_BASE_URL?.trim() || 'http://localhost:11434/v1'} (must be pulled and running)` };
    }
    case 'openai-compatible': {
      const baseUrl = env.MEMORY_EMBEDDING_BASE_URL?.trim();
      if (!baseUrl || !model) {
        return { provider, model: model ?? '?', dimensions, transport: 'none', funded: false, detail: 'MEMORY_EMBEDDING_PROVIDER=openai-compatible needs MEMORY_EMBEDDING_BASE_URL and MEMORY_EMBEDDING_MODEL' };
      }
      return { provider, model, dimensions, transport: 'direct', funded: true, detail: `${model} at ${baseUrl}${env.MEMORY_EMBEDDING_API_KEY ? ' (MEMORY_EMBEDDING_API_KEY)' : ''}` };
    }
    default:
      return { provider, model: model ?? '?', dimensions, transport: 'none', funded: false, detail: `MEMORY_EMBEDDING_PROVIDER=${provider} is not one of gemini, openai, ollama, openai-compatible` };
  }
}

/**
 * The deployment's extractor and embedder. `geminiKey` is the key the server
 * already passes for memory; it is used only when the configured extraction
 * model or embedder is Gemini.
 */
export function memoryProvidersFromEnv(
  env: NodeJS.ProcessEnv = credentialEnv(),
  geminiKey?: string,
): MemoryProviders {
  const extractionModel = env.MEMORY_EXTRACTION_MODEL?.trim() || MEMORY_EXTRACTION_MODEL;
  const extractor = modelExtractor({
    model: extractionModel,
    ...(geminiKey && providerForModel(extractionModel) === 'gemini' ? { apiKey: geminiKey } : {}),
  });

  const provider = (env.MEMORY_EMBEDDING_PROVIDER?.trim() || 'gemini').toLowerCase();
  const dimensions = env.MEMORY_EMBEDDING_DIMENSIONS ? Number(env.MEMORY_EMBEDDING_DIMENSIONS) : undefined;
  if (dimensions !== undefined && (!Number.isInteger(dimensions) || dimensions <= 0)) {
    throw new Error(`MEMORY_EMBEDDING_DIMENSIONS must be a positive integer, got "${env.MEMORY_EMBEDDING_DIMENSIONS}"`);
  }
  const model = env.MEMORY_EMBEDDING_MODEL?.trim();

  let embedder: Embedder;
  switch (provider) {
    case 'gemini': {
      const apiKey = geminiKey || env.GOOGLE_GENAI_API_KEY || env.GEMINI_API_KEY || '';
      const via = gatewayEmbedding('gemini', model ?? EMBEDDING_MODEL, env);
      if (via && (!apiKey || gatewayWanted('gemini', env))) {
        embedder = openAiCompatibleEmbedder({ provider: 'gemini', baseUrl: via.baseUrl, model: via.model, dimensions, apiKey: credentialValue(GATEWAY_KEY_ENV, env) });
        break;
      }
      embedder = geminiEmbedder({ apiKey, model, dimensions });
      break;
    }
    case 'openai': {
      const via = !env.MEMORY_EMBEDDING_BASE_URL?.trim() ? gatewayEmbedding('openai', model ?? DEFAULT_EMBEDDING_MODELS.openai, env) : undefined;
      if (via && (!env.OPENAI_API_KEY || gatewayWanted('openai', env))) {
        embedder = openAiCompatibleEmbedder({ provider: 'openai', baseUrl: via.baseUrl, model: via.model, dimensions, apiKey: credentialValue(GATEWAY_KEY_ENV, env) });
        break;
      }
      embedder = openAiCompatibleEmbedder({
        provider: 'openai',
        baseUrl: env.MEMORY_EMBEDDING_BASE_URL?.trim() || 'https://api.openai.com/v1',
        model: model ?? DEFAULT_EMBEDDING_MODELS.openai,
        dimensions,
        apiKey: env.OPENAI_API_KEY,
      });
      break;
    }
    case 'ollama':
      embedder = openAiCompatibleEmbedder({
        provider: 'ollama',
        baseUrl: env.MEMORY_EMBEDDING_BASE_URL?.trim() || 'http://localhost:11434/v1',
        model: model ?? DEFAULT_EMBEDDING_MODELS.ollama,
        dimensions,
        sendDimensions: false,
      });
      break;
    case 'openai-compatible': {
      const baseUrl = env.MEMORY_EMBEDDING_BASE_URL?.trim();
      if (!baseUrl || !model) {
        throw new Error('MEMORY_EMBEDDING_PROVIDER=openai-compatible needs MEMORY_EMBEDDING_BASE_URL and MEMORY_EMBEDDING_MODEL');
      }
      embedder = openAiCompatibleEmbedder({ baseUrl, model, dimensions, apiKey: env.MEMORY_EMBEDDING_API_KEY });
      break;
    }
    default:
      throw new Error(
        `MEMORY_EMBEDDING_PROVIDER "${provider}" is not one of gemini, openai, ollama, openai-compatible`,
      );
  }
  return { extractor, embedder };
}

/**
 * Where long-term memory sends a syndicate's transcripts: the provider that
 * extracts facts and the one that embeds them. By default both are Gemini,
 * whatever the agents run on, so a deployment approved for one provider can
 * send transcripts to another without noticing; the server warns when they
 * differ (memoryCrossesProviders).
 */
export function memoryDestinations(
  env: NodeJS.ProcessEnv = process.env,
  override: { extractor?: { model: string }; embedder?: { provider: string } } = {},
): { extraction: string; embeddings: string } {
  const model = override.extractor?.model ?? (env.MEMORY_EXTRACTION_MODEL?.trim() || MEMORY_EXTRACTION_MODEL);
  return {
    extraction: providerForModel(model),
    embeddings: (override.embedder?.provider ?? (env.MEMORY_EMBEDDING_PROVIDER?.trim() || 'gemini')).toLowerCase(),
  };
}

/**
 * The memory destinations a syndicate's own agents do not already use, or []
 * when memory stays with the agents' providers. An embedding endpoint the
 * operator configured themselves (`openai-compatible`) is not counted.
 */
export function memoryCrossesProviders(
  models: Array<string | undefined>,
  dest: { extraction: string; embeddings: string },
): string[] {
  const agents = new Set<string>(models.filter((m): m is string => !!m).map((m) => providerForModel(m)));
  const out = new Set<string>();
  if (!agents.has(dest.extraction)) out.add(dest.extraction);
  if (dest.embeddings !== 'openai-compatible' && !agents.has(dest.embeddings)) out.add(dest.embeddings);
  return [...out];
}
