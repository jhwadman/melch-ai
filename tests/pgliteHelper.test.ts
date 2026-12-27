/**
 * tests/pgliteHelper.test.ts — the embedded-Postgres helper keeps the event
 * loop alive while PGlite starts. The hang it prevents (nodejs/node#54918) is
 * a race inside Node, so this checks the condition that rules it out.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';

import { createPGlite } from './helpers/pglite.ts';

// getActiveResourcesInfo lists a timer only while it is referenced.
const timers = () => process.getActiveResourcesInfo().filter((r) => r === 'Timeout').length;

test('createPGlite holds a referenced timer until the database is ready, then releases it', async () => {
  const idle = timers();
  const starting = createPGlite();
  assert.equal(timers(), idle + 1);
  const db = await starting;
  try {
    assert.equal(timers(), idle);
  } finally {
    await db.close();
  }
});

test('no suite starts PGlite without the helper', () => {
  const direct = readdirSync('tests')
    .filter((f) => f.endsWith('.test.ts') && f !== 'pgliteHelper.test.ts')
    .filter((f) => /PGlite\.create\(|new PGlite\(/.test(readFileSync(`tests/${f}`, 'utf-8')));
  assert.deepEqual(direct, []);
});
