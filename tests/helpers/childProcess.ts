/**
 * tests/helpers/childProcess.ts — a child Node process running one ES module
 * body, for the suites that load the package as a consumer would: from
 * source (`.ts`) or from a build (`.js`), with fetch stubbed so nothing
 * leaves the process.
 */

import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

import { ROOT } from './importGraph.ts';

export interface ChildResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

/** Runs `script` (an ES module body) in a child process, from the repository root. */
export function runChild(script: string, options: { env?: Record<string, string> } = {}): ChildResult {
  const result = spawnSync(
    process.execPath,
    ['--disable-warning=DEP0040', '--disable-warning=ExperimentalWarning', '--experimental-strip-types', '--input-type=module', '-e', script],
    {
      cwd: ROOT,
      encoding: 'utf8',
      env: { ...process.env, MODEL_GATEWAY: '', GEMINI_ADAPTER: '', MELCHIZEDEK_RUNTIME: '', ...options.env },
      timeout: 120_000,
    },
  );
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** The last line of a child's stdout, parsed as JSON. */
export function lastJson<T>(stdout: string): T {
  const line = stdout.trim().split('\n').at(-1) ?? '';
  return JSON.parse(line) as T;
}

/** A module path inside `base` as an import specifier: `<base>/<path><ext>`. */
export function moduleUrl(base: string, file: string, ext: '.ts' | '.js'): string {
  return pathToFileURL(`${base}/${file}${ext}`).href;
}

/**
 * The child script that serves one turn of every shipped syndicate, with
 * every model a scripted one that answers "ok", then asks for the removed
 * adk runtime. `base` is the repository (ext `.ts`) or a build's output
 * directory (ext `.js`); syndicates are read from the repository's
 * config/agents, which is what the package ships.
 *
 * No MCP server runs: a file that names one completes its turn without its
 * tools. The exception is a file that puts an MCP tool under
 * require_approval. The engine refuses to run it without the server (the
 * gate would have nothing to hold), so for those files alone fetch answers
 * as a server listing the tools the file names.
 *
 * It prints one JSON line: the default runtime, the scripted calls, the
 * files whose server was asked for (`standIns`), each
 * syndicate's status, and the error the adk runtime raised.
 */
export function everyExampleTurnScript(base: string, ext: '.ts' | '.js', files: readonly string[]): string {
  const m = (file: string) => JSON.stringify(moduleUrl(base, file, ext));
  return `
    // The one shipped call that is no agent's: a decision node's, answered as the provider would.
    process.env.GOOGLE_GENAI_API_KEY = 'fixture';
    const decided = { answers: {
      department: { type: 'choice', choice: 'other', confidence: 0.9, probabilities: { billing: 0.03, technical: 0.03, sales: 0.04, other: 0.9 } },
      urgency: { type: 'score', score: 0.1, confidence: 0.9, probabilities: { 0: 0.9, 1: 0.1, 2: 0 } },
      needs_human: { type: 'noul', noul: 0.1 },
    }, usage: { total_input_tokens: 1, total_output_tokens: 0 } };
    process.env.ALLOW_PRIVATE_MCP = 'true';
    /** The gated MCP agent of the file being run, whose server fetch stands in for. */
    let gated;
    const standIns = new Set();
    let running = '';
    const mcpAnswer = (init) => {
      if (init?.method !== 'POST') return new Response(null, { status: 405 });
      const { id, method, params } = JSON.parse(String(init.body));
      if (id === undefined) return new Response(null, { status: 202 });
      const result = method === 'initialize'
        ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'stand-in', version: '1' } }
        : { tools: gated.mcp_tools.map((name) => ({ name, description: name, inputSchema: { type: 'object', properties: {} } })) };
      return Response.json({ jsonrpc: '2.0', id, result });
    };
    globalThis.fetch = async (url, init) => {
      if (String(url).endsWith('/v1beta/decisions')) return Response.json(decided);
      if (gated && String(url) === gated.mcp_server_url) { standIns.add(running); return mcpAnswer(init); }
      throw new Error('no network in this test: ' + String(url));
    };
    const { runSyndicateTurn, RuntimeRemovedError, DEFAULT_RUNTIME } = await import(${m('lib/runtime/syndicateTurn')});
    const { loadSyndicate } = await import(${m('lib/loadSyndicate')});
    const { InProcessSessionService } = await import(${m('lib/runtime/sessions')});
    await import(${m('lib/index')});
    await import(${m('lib/a2a/app')});
    const scripted = {
      provider: 'scripted',
      model: 'scripted',
      calls: 0,
      async *generate(request) {
        this.calls += 1;
        // An agent with an output schema (a dispatch classifier included) answers JSON.
        const json = request.outputSchema || request.responseSchema || request.config?.responseSchema;
        yield { partial: false, parts: [{ type: 'text', text: json ? '{}' : 'ok' }], finishReason: 'stop' };
      },
    };
    const turns = {};
    for (const file of ${JSON.stringify(files)}) {
      const config = loadSyndicate(file);
      running = file;
      gated = config.subagents?.find((s) => s.mcp_server_url && s.require_approval?.some((name) => s.mcp_tools?.includes(name)));
      try {
        const r = await runSyndicateTurn({
          config,
          parts: ['hello'],
          appName: 'shipped',
          userId: 'u',
          sessionId: 's-' + file,
          sessionService: new InProcessSessionService(),
          compile: { resolveModel: () => scripted },
          trace: false,
        });
        turns[file] = r.error ? r.status + ': ' + r.error.code + ' ' + r.error.message : r.status;
      } catch (err) {
        turns[file] = 'threw: ' + (err?.message ?? String(err)).split('\\n')[0];
      }
    }
    let adkError = '';
    const before = scripted.calls;
    try {
      await runSyndicateTurn({
        config: loadSyndicate(${JSON.stringify(files[0])}),
        parts: ['hello'],
        appName: 'shipped',
        userId: 'u',
        sessionId: 's-adk',
        sessionService: new InProcessSessionService(),
        compile: { resolveModel: () => scripted },
        trace: false,
        runtime: 'adk',
      });
    } catch (err) {
      adkError = (err instanceof RuntimeRemovedError ? 'RuntimeRemovedError: ' : 'other: ') + err.message;
    }
    console.log(JSON.stringify({ defaultRuntime: DEFAULT_RUNTIME, calls: before, standIns: [...standIns], adkCalls: scripted.calls - before, turns, adkError }));
  `;
}
