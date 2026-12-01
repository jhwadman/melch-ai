/**
 * tests/modelTiers.test.ts — the model tiers (lib/modelTiers.ts): each id a
 * tier writes routes to its base through the prefix table and has a price
 * row, and reading an id as a tier and writing that tier lands on the same
 * base. Offline.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BASES, MODEL_TIERS, TIER_UNPRICED, TIERS, localId, modelFor, providerOfModel, tierOf } from '../lib/modelTiers.ts';
import { providerForModel } from '../lib/models/providerMap.ts';

const migrations = join(import.meta.dirname, '..', 'db', 'migrations');
const priced = readdirSync(migrations).map((f) => readFileSync(join(migrations, f), 'utf-8')).join('\n');
const hasRow = (id: string) => priced.includes(`'${id}'`);
const hosted = BASES.filter((b) => b !== 'ollama');
const cells = hosted.flatMap((base) => TIERS.map((tier) => ({ base, tier, ...MODEL_TIERS[base][tier] })));

test('every id in the table routes to its base through the prefix table', () => {
  for (const { base, id, reads } of cells) {
    for (const m of [id, ...reads]) assert.equal(providerForModel(m), base, `${m} routes to ${providerForModel(m)}, not ${base}`);
  }
});

test('every written id has a price row, or is named as unpriced', () => {
  for (const { id } of cells) if (!TIER_UNPRICED.has(id)) assert.ok(hasRow(id), `${id} has no row in model_pricing`);
  for (const id of TIER_UNPRICED) {
    assert.ok(cells.some((c) => c.id === id), `${id} is in TIER_UNPRICED but no tier writes it`);
    assert.ok(!hasRow(id), `${id} is priced now: take it out of TIER_UNPRICED`);
  }
});

test('OpenAI never writes gpt-5-mini', () => {
  for (const tier of TIERS) assert.notEqual(MODEL_TIERS.openai[tier].id, 'gpt-5-mini', 'a ChatGPT sign-in refuses gpt-5-mini');
});

test('an id is read as one tier only, and every written id is read', () => {
  const seen = new Map<string, string>();
  for (const { base, tier, reads } of cells) {
    for (const m of reads) {
      assert.ok(!seen.has(m), `${m} is read as ${seen.get(m)} and ${base}.${tier}`);
      seen.set(m, `${base}.${tier}`);
    }
  }
  for (const { id } of cells) assert.ok(seen.has(id), `${id} is written but read as no tier`);
});

test('tierOf round-trips: the tier an id is read as writes an id on the same base, read as the same tier', () => {
  for (const { base, tier, id } of cells) {
    const t = tierOf(id);
    assert.equal(t?.base, base);
    assert.equal(modelFor(base, t!.tier), modelFor(base, tierOf(modelFor(base, tier)!)!.tier), `${base}.${tier}`);
  }
  for (const { base, tier, reads } of cells) for (const m of reads) assert.deepEqual(tierOf(m), { base, tier });
});

test('both Gemini standard ids are read as standard, before and after the upgrade', () => {
  assert.deepEqual(tierOf('gemini-3.8-flash'), { base: 'gemini', tier: 'standard' });
  assert.deepEqual(tierOf('gemini-4-hydrogen'), { base: 'gemini', tier: 'standard' });
  assert.deepEqual(tierOf('gemini-3.5-flash-lite'), { base: 'gemini', tier: 'light' });
  assert.deepEqual(tierOf('gemini-4-neon'), { base: 'gemini', tier: 'strong' });
  assert.deepEqual(tierOf('gemini-4-argon'), { base: 'gemini', tier: 'strong' }, 'a file written on the earlier strong id still moves');
});

test('Ollama: no fixed ids, every tier is the installed model, and an ollama id has no tier', () => {
  for (const tier of TIERS) {
    assert.equal(modelFor('ollama', tier, 'qwen3:8b'), 'ollama/qwen3:8b');
    assert.equal(modelFor('ollama', tier, 'ollama/qwen3:8b'), 'ollama/qwen3:8b');
    assert.equal(modelFor('ollama', tier), null);
  }
  assert.equal(tierOf('ollama/qwen3:8b'), null);
  assert.equal(localId('qwen3:8b'), 'ollama/qwen3:8b');
  assert.equal(tierOf('jev-latest'), null);
});

test('providerOfModel is the prefix table on every prefix', () => {
  const ids = [...new Set([...cells.flatMap((c) => [c.id, ...c.reads]),
    'ollama/qwen3:8b', 'o3', 'o4-mini', 'jev-latest', 'models/gemini-x', 'mistral-large', '', 'gpt', 'claude'])];
  for (const id of ids) assert.equal(providerOfModel(id), providerForModel(id), id);
});
