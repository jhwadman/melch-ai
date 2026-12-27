/**
 * tests/helpers/pglite.ts — the embedded Postgres (with pgvector) the storage
 * suites run on. Create it here, not with PGlite.create.
 *
 * PGlite compiles its WASM off the main thread, and that work does not keep
 * the event loop alive. With nothing else open the loop empties, and Node
 * before 24 then blocks the main thread until every worker task ends. A
 * background JIT task that needs a garbage collection waits for the main
 * thread, so neither moves and the process hangs at 0% CPU
 * (nodejs/node#54918). A referenced timer keeps the loop running instead.
 * It must stay referenced: an unref'd one, or a test timeout, does not help.
 */
import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite-pgvector';

export async function createPGlite(): Promise<PGlite> {
  const keepLoopAlive = setInterval(() => {}, 60_000);
  try {
    return await PGlite.create({ extensions: { vector } });
  } finally {
    clearInterval(keepLoopAlive);
  }
}
