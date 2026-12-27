/**
 * tests/geminiApiVersion.test.ts — which Google API each client calls.
 *
 * `@google/genai` 3 moved the Gemini API's default version from `v1beta` to
 * `v1`. Every place the engine builds a client runs here on the real SDK over
 * a stubbed fetch: each API-key path must reach /v1beta/, and Vertex AI must
 * stay on the SDK's own /v1beta1/, with memory's default embedding model on
 * `:predict`.
 *
 * Offline: fetch is a stub, every key is a fixture, and the Vertex AI clients
 * get a fake auth client, so no Google credential is looked up.
 */

import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { GoogleGenAI } from '@google/genai';
import type { GoogleGenAIOptions } from '@google/genai';

import { geminiEmbedder, vertexEmbeddingClient } from '../lib/memory/providers.ts';
import type { ModelResponse, NativeTool, ToolDeclaration } from '../lib/models/contract.ts';
import { GeminiAdapter } from '../lib/models/geminiAdapter.ts';
import { generateImageContract } from '../lib/tools/generateImageTool.ts';
import { inspectImageContract } from '../lib/tools/inspectImageTool.ts';
import { xApiSearchContract } from '../lib/tools/xApiSearchTool.ts';

const KEY = 'fixture-gemini-key-0123456789';
const GEMINI = 'https://generativelanguage.googleapis.com/v1beta/models/';
const VERTEX = 'https://aiplatform.googleapis.com/v1beta1/projects/acme/locations/global/publishers/google/models/';

const ENV_KEYS = [
  'GOOGLE_GENAI_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GEMINI_PLATFORM', 'GOOGLE_GENAI_USE_VERTEXAI',
  'GOOGLE_GENAI_USE_ENTERPRISE', 'GOOGLE_GENAI_API_VERSION', 'GOOGLE_CLOUD_PROJECT', 'GOOGLE_CLOUD_LOCATION',
  'GOOGLE_GEMINI_BASE_URL', 'GOOGLE_VERTEX_BASE_URL', 'GEMINI_MODEL_MAP', 'OUTPUTS_DIR', 'X_BEARER_TOKEN', 'X_API_VISION_MODEL',
];
const savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
const realFetch = globalThis.fetch;
const realVertexClient = vertexEmbeddingClient.create;
let outputs = '';
/** Every request sent to a Google host. */
let sent: Array<{ url: string; body: any }> = [];

const PNG = Buffer.from('png').toString('base64');
const VALUES = [0.25, 0.5];

beforeEach(() => {
  for (const k of ENV_KEYS) delete process.env[k];
  outputs = mkdtempSync(join(tmpdir(), 'gemini-api-version-'));
  process.env.OUTPUTS_DIR = outputs;
  process.env.GEMINI_API_KEY = KEY;
  sent = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const { host } = new URL(url);
    if (host === 'pbs.twimg.com') return new Response(Buffer.from('png'), { headers: { 'content-type': 'image/png' } });
    if (host === 'api.x.com') {
      return Response.json({
        data: [{ id: '100000001', author_id: 'u1', text: 'a photo', created_at: '2026-09-19T14:02:11.000Z', attachments: { media_keys: ['3_a'] } }],
        includes: {
          users: [{ id: 'u1', username: 'someone', name: 'Someone' }],
          media: [{ media_key: '3_a', type: 'photo', url: 'https://pbs.twimg.com/media/AAA.jpg' }],
        },
      });
    }
    sent.push({ url, body: JSON.parse(String(init?.body)) });
    if (url.endsWith(':batchEmbedContents')) return Response.json({ embeddings: [{ values: VALUES }] });
    if (url.endsWith(':embedContent')) return Response.json({ embedding: { values: VALUES } });
    if (url.endsWith(':predict')) return Response.json({ predictions: [{ embeddings: { values: VALUES } }] });
    const reply = { candidates: [{ content: { role: 'model', parts: [{ text: 'ok' }, { inlineData: { mimeType: 'image/png', data: PNG } }] }, finishReason: 'STOP' }] };
    return url.includes('alt=sse') ? new Response(`data: ${JSON.stringify(reply)}\n\n`, { headers: { 'content-type': 'text/event-stream' } }) : Response.json(reply);
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  vertexEmbeddingClient.create = realVertexClient;
  rmSync(outputs, { recursive: true, force: true });
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

const LOOKUP: ToolDeclaration = { name: 'lookup', description: 'Looks a word up.', parameters: { type: 'object', properties: {} } };

async function turn(adapter: GeminiAdapter, stream = false, nativeTools?: NativeTool[]): Promise<void> {
  const responses: ModelResponse[] = [];
  const request = { model: adapter.model, stream, messages: [{ role: 'user' as const, parts: [{ type: 'text' as const, text: 'hi' }] }] };
  for await (const r of adapter.generate(nativeTools ? { ...request, tools: [LOOKUP], nativeTools } : request)) responses.push(r);
  const final = responses.at(-1);
  assert.ok(final && !final.partial);
  assert.equal(final.error, undefined);
}

/** The SDK's Vertex AI client with fake credentials. */
const vertexClient = (options: GoogleGenAIOptions): GoogleGenAI =>
  new GoogleGenAI({
    ...options,
    googleAuthOptions: { authClient: { getRequestHeaders: async () => new Headers({ authorization: 'Bearer fixture' }) } as never },
  });

const API_KEY_PATHS: Record<string, { run: () => Promise<unknown>; method: string }> = {
  'the adapter': { run: () => turn(new GeminiAdapter({ model: 'gemini-x', apiKey: KEY })), method: 'generateContent' },
  'the adapter, streaming': { run: () => turn(new GeminiAdapter({ model: 'gemini-x', apiKey: KEY }), true), method: 'streamGenerateContent?alt=sse' },
  'memory embeddings': { run: () => geminiEmbedder({ apiKey: KEY, dimensions: 2 }).embed(['hi']), method: 'batchEmbedContents' },
  generate_image: { run: () => generateImageContract.execute({ prompt: 'a lake' }), method: 'generateContent' },
  inspect_image: {
    run: () => {
      writeFileSync(join(outputs, 'a.png'), 'png');
      return inspectImageContract.execute({ image_path: 'outputs/a.png' });
    },
    method: 'generateContent',
  },
  "x_api_search's photo transcription": {
    run: () => {
      process.env.X_BEARER_TOKEN = 'fixture-x-token';
      return xApiSearchContract.execute({ post: '100000001' });
    },
    method: 'generateContent',
  },
};

for (const [name, { run, method }] of Object.entries(API_KEY_PATHS)) {
  test(`on an API key, ${name} calls /v1beta/, whatever GOOGLE_GENAI_API_VERSION says`, async () => {
    for (const version of [undefined, 'v1']) {
      if (version) process.env.GOOGLE_GENAI_API_VERSION = version;
      sent = [];
      await run();
      assert.equal(sent.length, 1);
      assert.ok(sent[0]!.url.startsWith(GEMINI), sent[0]!.url);
      assert.ok(sent[0]!.url.endsWith(`:${method}`), sent[0]!.url);
    }
  });
}

test("a key client the SDK's own switches turn into a Vertex AI one is not given v1beta", async () => {
  for (const name of ['GOOGLE_GENAI_USE_VERTEXAI', 'GOOGLE_GENAI_USE_ENTERPRISE']) {
    process.env[name] = 'true';
    sent = [];
    await generateImageContract.execute({ prompt: 'a lake' });
    delete process.env[name];
    assert.equal(sent.length, 1);
    assert.ok(sent[0]!.url.startsWith('https://aiplatform.googleapis.com/v1beta1/publishers/google/models/'), sent[0]!.url);
  }
});

test('on Vertex AI the adapter calls /v1beta1/ and leaves includeServerSideToolInvocations off', async () => {
  const adapter = new GeminiAdapter({
    model: 'gemini-x',
    endpoint: { platform: 'vertex', project: 'acme', location: 'global' },
    clientFactory: vertexClient,
  });
  await turn(adapter, false, ['url_context']);
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.url, `${VERTEX}gemini-x:generateContent`);
  assert.deepEqual(sent[0]!.body.tools.slice(1), [{ urlContext: {} }]);
  assert.equal(sent[0]!.body.toolConfig, undefined);
});

test('on Vertex AI gemini-embedding-001 goes to :predict, which the global location serves; other models to :embedContent', async () => {
  vertexEmbeddingClient.create = vertexClient;
  const endpoint = { platform: 'vertex', project: 'acme', location: 'global' } as const;
  assert.deepEqual(await geminiEmbedder({ endpoint, dimensions: 2 }).embed(['hi']), [VALUES]);
  await geminiEmbedder({ endpoint, model: 'gemini-embedding-2', dimensions: 2 }).embed(['hi']);
  assert.deepEqual(sent, [
    { url: `${VERTEX}gemini-embedding-001:predict`, body: { instances: [{ content: 'hi' }], parameters: { outputDimensionality: 2 } } },
    {
      url: `${VERTEX}gemini-embedding-2:embedContent`,
      body: { content: { parts: [{ text: 'hi' }], role: 'user' }, embedContentConfig: { outputDimensionality: 2 } },
    },
  ]);
});
