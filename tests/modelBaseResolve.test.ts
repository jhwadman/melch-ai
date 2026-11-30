/**
 * tests/modelBaseResolve.test.ts — which base `melchizedek-init --provider
 * auto` picks (autoBase in scripts/init.ts): the first of gemini, anthropic,
 * openai, xai, then the other hosted rows of the tier table, whose own key
 * is set; a gateway key alone is gemini; nothing else is null. Ollama and
 * TypeSafe are never picked. The environment is a plain object: no real key,
 * no network.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AUTO_ORDER, autoBase } from '../scripts/init.ts';
import { setCredentialSource } from '../lib/models/credentialSource.ts';

const env = (...names: string[]): NodeJS.ProcessEnv => Object.fromEntries(names.map((n) => [n, `fake-${n.toLowerCase()}`]));

test('the order: the four named first, then the other hosted rows; never ollama or typesafe', () => {
  assert.deepEqual(AUTO_ORDER, ['gemini', 'anthropic', 'openai', 'xai', 'moonshot', 'deepseek']);
});

test('a Gemini key is Gemini, even beside an Anthropic key', () => {
  assert.deepEqual(autoBase(env('GOOGLE_GENAI_API_KEY')), { base: 'gemini', variable: 'GOOGLE_GENAI_API_KEY', viaGateway: false });
  assert.equal(autoBase(env('ANTHROPIC_API_KEY', 'GOOGLE_GENAI_API_KEY'))?.base, 'gemini');
  assert.deepEqual(autoBase(env('GEMINI_API_KEY')), { base: 'gemini', variable: 'GEMINI_API_KEY', viaGateway: false });
});

test('each provider alone is that provider, by its own variable', () => {
  for (const [name, base] of [['ANTHROPIC_API_KEY', 'anthropic'], ['OPENAI_API_KEY', 'openai'], ['XAI_API_KEY', 'xai'], ['MOONSHOT_API_KEY', 'moonshot'], ['DEEPSEEK_API_KEY', 'deepseek']]) {
    assert.deepEqual(autoBase(env(name)), { base, variable: name, viaGateway: false }, name);
  }
});

test('the first in order wins', () => {
  assert.equal(autoBase(env('XAI_API_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY'))?.base, 'anthropic');
  assert.equal(autoBase(env('DEEPSEEK_API_KEY', 'XAI_API_KEY'))?.base, 'xai');
  assert.equal(autoBase(env('DEEPSEEK_API_KEY', 'MOONSHOT_API_KEY'))?.base, 'moonshot');
});

test('a gateway key alone is Gemini through the gateway; a provider key beats it', () => {
  assert.deepEqual(autoBase(env('MODEL_GATEWAY_API_KEY')), { base: 'gemini', variable: 'MODEL_GATEWAY_API_KEY', viaGateway: true });
  assert.deepEqual(autoBase(env('MODEL_GATEWAY_API_KEY', 'OPENAI_API_KEY')), { base: 'openai', variable: 'OPENAI_API_KEY', viaGateway: false });
});

test('nothing, a TypeSafe key alone, a blank or a placeholder is null', () => {
  assert.equal(autoBase({}), null);
  assert.equal(autoBase(env('TYPESAFE_API_KEY')), null);
  assert.equal(autoBase({ ANTHROPIC_API_KEY: '  ' }), null);
  assert.equal(autoBase({ ANTHROPIC_API_KEY: 'your_anthropic_key_here', OPENAI_API_KEY: '<key>' }), null);
});

test('a key held by the credential source counts', () => {
  setCredentialSource((name) => (name === 'XAI_API_KEY' ? 'fake-held' : undefined));
  try {
    assert.deepEqual(autoBase({}), { base: 'xai', variable: 'XAI_API_KEY', viaGateway: false });
  } finally {
    setCredentialSource(undefined);
  }
});
