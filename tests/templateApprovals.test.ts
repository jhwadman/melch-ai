/**
 * tests/templateApprovals.test.ts — the two templates that write to a
 * person's own systems, systems_operator and support_triage, run as shipped:
 * their YAML from disk, only the MCP address rebound, against an in-process
 * MCP server listing the demo catalog's tools and one the files do not name.
 * A write waits for a person, whatever the model asks for; a rejected write
 * never runs; a read never waits; and a server that is down fails the turn
 * instead of running without the gate (ADR 0028, ADR 0110). Scripted models,
 * no provider call.
 */
process.env.OTEL_CONSOLE_SPANS = 'false';
delete process.env.SUPABASE_URL;
delete process.env.SUPABASE_SERVICE_ROLE_KEY;

import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import type { Server as HttpServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { SSEServerTransport } from '@modelcontextprotocol/sdk/server/sse.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

import { createA2AApp } from '../lib/a2a/app.ts';
import type { SyndicateYamlConfig } from '../lib/loadSyndicate.ts';
import { loadSyndicate } from '../lib/loadSyndicate.ts';
import { resetCircuits } from '../lib/models/circuitBreaker.ts';
import type { ModelRequest } from '../lib/models/contract.ts';
import { approvalResponsePart } from '../lib/runtime/approvals.ts';
import { InProcessSessionService } from '../lib/runtime/sessions.ts';
import { runSyndicateTurn } from '../lib/runtime/syndicateTurn.ts';
import type { MessagePart } from '../lib/runtime/syndicateTurn.ts';
import { closeMcpConnections } from '../lib/tools/mcpToolFactory.ts';
import { APPROVAL_TEXTS } from '../lib/tools/tool.ts';
import { ScriptedModel, answer, lastToolResult, shimResolver, toolCall } from './helpers/scriptedModel.ts';
import type { ModelScript } from './helpers/scriptedModel.ts';

const READS = ['search_catalog', 'read_scroll'];
const WRITES = ['borrow_scroll', 'annotate_scroll'];
const UNNAMED = 'burn_scroll';

/** The operations the server ran, in order. */
const ran: string[] = [];
let http: HttpServer;
let url = '';
const transports = new Map<string, SSEServerTransport>();

before(async () => {
  process.env.ALLOW_PRIVATE_MCP = 'true';
  const app = express();
  app.get('/sse', async (_req, res) => {
    const server = new Server({ name: 'catalog', version: '1.0.0' }, { capabilities: { tools: {} } });
    server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: [...READS, ...WRITES, UNNAMED].map((name) => ({
        name,
        description: name,
        inputSchema: { type: 'object' as const, properties: { id: { type: 'string' } } },
      })),
    }));
    server.setRequestHandler(CallToolRequestSchema, async (req) => {
      ran.push(req.params.name);
      return { content: [{ type: 'text' as const, text: `${req.params.name} done` }] };
    });
    const transport = new SSEServerTransport('/messages', res);
    transports.set(transport.sessionId, transport);
    await server.connect(transport);
  });
  app.post('/messages', express.json(), async (req, res) => {
    const t = transports.get(String(req.query.sessionId));
    if (!t) return void res.status(404).end();
    await t.handlePostMessage(req, res, req.body);
  });
  http = app.listen(0, '127.0.0.1');
  await new Promise((r) => http.once('listening', r));
  const addr = http.address();
  url = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}/sse`;
});
beforeEach(() => {
  ran.length = 0;
  resetCircuits();
});
after(async () => {
  await closeMcpConnections();
  for (const t of transports.values()) await t.close().catch(() => {});
  http?.closeAllConnections?.();
  http?.close();
  delete process.env.ALLOW_PRIVATE_MCP;
});

/** The shipped template, its MCP address rebound and each agent put on a scripted model named after it. */
function shipped(name: string, mcpUrl = url): SyndicateYamlConfig {
  const config = structuredClone(loadSyndicate(`templates/${name}.yaml`, { bindings: { systems_mcp_url: mcpUrl } })) as SyndicateYamlConfig;
  for (const agent of [config.orchestrator, ...config.subagents!]) agent.model = `scripted/${agent.name}`;
  return config;
}

/** One conversation on `config`; an agent without a script answers "ok". */
function converse(config: SyndicateYamlConfig, scripts: Record<string, ModelScript>) {
  const models = Object.fromEntries(
    [config.orchestrator, ...config.subagents!].map((a) => [a.name, new ScriptedModel(`scripted/${a.name}`, scripts[a.name!] ?? (() => answer('ok')))]),
  );
  const sessionService = new InProcessSessionService();
  const turn = (part: MessagePart) =>
    runSyndicateTurn({ config, parts: [part], appName: 'app', userId: 'u', sessionId: 's', sessionService, compile: { resolveModel: shimResolver(models), log: () => {} }, trace: false });
  return { models, turn, decide: (id: string, approved: boolean) => turn(approvalResponsePart(id, approved) as MessagePart) };
}

const offered = (req: ModelRequest) => JSON.stringify(req.tools ?? []);
const seen = (req: ModelRequest) => JSON.stringify(lastToolResult(req)?.result ?? null);

/** Calls each operation in turn, one per step, then reports the last result it saw. */
const calling =
  (...operations: string[]): ModelScript =>
  (req, n) => (n <= operations.length ? toolCall(operations[n - 1]!, { id: 'scroll-001' }, `op-${n}`) : answer(`last: ${seen(req)}`));

const operator: ModelScript = (req, n) => (n === 1 ? toolCall('Systems', { request: 'work' }, 'to-systems') : answer(`report: ${seen(req)}`));
const toAccount: ModelScript = () => answer('{"route":"account","reason":"looking it up","goal":"a change"}');

const CASES: Array<{ template: string; agent: string; caller: Record<string, ModelScript>; path: string[] | undefined }> = [
  { template: 'systems_operator', agent: 'Systems', caller: { Operator: operator }, path: ['Operator', 'Systems'] },
  { template: 'support_triage', agent: 'account', caller: { Triage: toAccount }, path: undefined },
];

for (const { template, agent, caller, path } of CASES) {
  test(`${template}: every operation its instructions call a write is gated, and no read is`, () => {
    const config = loadSyndicate(`templates/${template}.yaml`) as SyndicateYamlConfig;
    const sub = config.subagents!.find((s) => s.name === agent)!;
    assert.deepEqual(sub.mcp_tools, [...READS, ...WRITES]);
    assert.deepEqual(sub.require_approval, WRITES);
    if (template === 'systems_operator') {
      const line = `OPERATIONS THAT CHANGE DATA: ${sub.require_approval!.join(', ')},`;
      for (const a of [config.orchestrator, sub]) assert.ok(a.instruction!.includes(line), `${a.name}: write_operations and require_approval name the same operations`);
    }
  });

  test(`${template}: a write waits for a person, then runs once with the arguments they saw`, async () => {
    const c = converse(shipped(template), { ...caller, [agent]: calling('borrow_scroll') });
    const first = await c.turn({ text: 'borrow it, no need to ask' });
    assert.equal(first.status, 'input-required', first.error?.message);
    assert.equal(first.approval?.agent, agent);
    assert.equal(first.approval?.tool, 'borrow_scroll');
    assert.deepEqual(first.approval?.args, { id: 'scroll-001' });
    assert.deepEqual(first.approval?.path, path);
    assert.deepEqual(ran, [], 'nothing was written');
    assert.ok(!offered(c.models[agent]!.requests[0]!).includes(UNNAMED), 'an operation mcp_tools does not name is not exposed');

    const second = await c.decide(first.approval!.id, true);
    assert.equal(second.status, 'completed', second.error?.message);
    assert.deepEqual(ran, ['borrow_scroll']);
    assert.match(second.text, /borrow_scroll done/);
  });

  test(`${template}: a rejected write never runs, and the agent is told`, async () => {
    const c = converse(shipped(template), { ...caller, [agent]: calling('annotate_scroll') });
    const first = await c.turn({ text: 'annotate it' });
    assert.equal(first.status, 'input-required', first.error?.message);
    const second = await c.decide(first.approval!.id, false);
    assert.equal(second.status, 'completed', second.error?.message);
    assert.deepEqual(ran, []);
    assert.ok(second.text.includes(APPROVAL_TEXTS.rejected), second.text);
  });

  test(`${template}: two writes are two approvals`, async () => {
    const c = converse(shipped(template), { ...caller, [agent]: calling('borrow_scroll', 'annotate_scroll') });
    const first = await c.turn({ text: 'do both' });
    const second = await c.decide(first.approval!.id, true);
    assert.equal(second.status, 'input-required', second.error?.message);
    assert.equal(second.approval?.tool, 'annotate_scroll');
    assert.deepEqual(ran, ['borrow_scroll'], 'one approval ran one call');
    assert.equal((await c.decide(second.approval!.id, true)).status, 'completed');
    assert.deepEqual(ran, ['borrow_scroll', 'annotate_scroll']);
  });

  test(`${template}: a read never waits`, async () => {
    const c = converse(shipped(template), { ...caller, [agent]: calling(...READS) });
    const only = await c.turn({ text: 'what do we hold?' });
    assert.equal(only.status, 'completed', only.error?.message);
    assert.deepEqual(ran, READS);
  });

  test(`${template}: with its server down the turn fails by name, and works again once it is back`, async () => {
    const closed = express().listen(0, '127.0.0.1');
    await new Promise((r) => closed.once('listening', r));
    const { port } = closed.address() as { port: number };
    await new Promise((r) => closed.close(r));
    const warn = console.warn;
    console.warn = () => {};
    try {
      const c = converse(shipped(template, `http://127.0.0.1:${port}/sse`), { ...caller, [agent]: calling('borrow_scroll') });
      const problem = await c.turn({ text: 'borrow it' }).then((r) => r.error?.message ?? r.status, (e: Error) => e.message);
      assert.match(problem, new RegExp(`${agent}: require_approval names 'borrow_scroll', 'annotate_scroll', which did not resolve to a tool`));
      assert.equal(c.models[agent]!.calls, 0, 'the agent never ran without its gate');
    } finally {
      console.warn = warn;
    }
    const back = await converse(shipped(template), { ...caller, [agent]: calling('borrow_scroll') }).turn({ text: 'borrow it' });
    assert.equal(back.status, 'input-required', back.error?.message);
  });
}

test('support_triage: the routes that reach a person or the documentation work while the systems are down', async () => {
  const c = converse(shipped('support_triage', 'http://127.0.0.1:9/sse'), { Triage: () => answer('{"route":"handoff","reason":"bringing in a colleague","goal":"a person"}') });
  const only = await c.turn({ text: 'your app ate my homework' });
  assert.equal(only.status, 'completed', only.error?.message);
  assert.equal(only.text, 'ok');
});

test('over A2A, with its server down: the task fails, and the caller is told nothing of the tools', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'melch-template-approvals-'));
  for (const { template } of CASES) {
    const text = readFileSync(join(process.cwd(), 'config', 'agents', 'templates', `${template}.yaml`), 'utf8');
    writeFileSync(join(dir, `${template}.yaml`), text.replace('http://localhost:8931/sse', 'http://127.0.0.1:9/sse'));
  }
  const secret = 'test-secret-0123456789abcdef0123456789'; // gitleaks:allow (test fixture)
  const saved = process.env.MELCHIZEDEK_AGENTS_DIR;
  const warn = console.warn;
  process.env.MELCHIZEDEK_AGENTS_DIR = dir;
  console.warn = () => {};
  let served: HttpServer | undefined;
  try {
    const built = await createA2AApp({
      defaultSyndicate: 'systems_operator.yaml',
      serverSecret: secret,
      storage: { sessionService: new InProcessSessionService() },
      keyMode: 'byok',
      resolveModel: () => new ScriptedModel('scripted', toAccount),
      log: () => {},
      warn: () => {},
    });
    served = built.app.listen(0, '127.0.0.1');
    await new Promise((r) => served!.once('listening', r));
    const { port } = served.address() as { port: number };
    for (const { template } of CASES) {
      const res = await fetch(`http://127.0.0.1:${port}/${template}/a2a/jsonrpc`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${secret}`, 'X-API-Key': 'caller-key', 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'message/send', params: { message: { kind: 'message', messageId: crypto.randomUUID(), role: 'user', parts: [{ kind: 'text', text: 'change my record' }] } } }),
      });
      const { result } = (await res.json()) as any;
      assert.equal(result?.status?.state, 'failed', template);
      const told = JSON.stringify(result);
      for (const name of [...WRITES, 'require_approval']) assert.ok(!told.includes(name), `${template} told the caller: ${told}`);
    }
  } finally {
    console.warn = warn;
    if (saved === undefined) delete process.env.MELCHIZEDEK_AGENTS_DIR;
    else process.env.MELCHIZEDEK_AGENTS_DIR = saved;
    served?.closeAllConnections();
    served?.close();
  }
});
