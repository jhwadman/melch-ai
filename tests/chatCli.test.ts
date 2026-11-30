/**
 * tests/chatCli.test.ts — melchizedek-chat (and `melchizedek-agents run`) as
 * a coding agent reads it: --help, an unknown flag, --json's one object on
 * stdout, the exit codes, a failure before any turn under --json, and
 * --session refused on in-memory sessions.
 *
 * The model is a stub: an `ollama/*` agent whose OLLAMA_BASE_URL is a
 * chat-completions server this test runs on 127.0.0.1. No key, no network.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..');
const CHAT = join(ROOT, 'scripts', 'syndicate_chat.ts');
const CLI = join(ROOT, 'scripts', 'cli.ts');

let server: Server;
let baseUrl = '';
const project = mkdtempSync(join(tmpdir(), 'melch-chatcli-'));
const agents = join(project, 'config', 'agents');

before(async () => {
  mkdirSync(agents, { recursive: true });
  writeFileSync(join(agents, 'stub.yaml'), [
    'syndicate_name: Stub Desk',
    'orchestrator:',
    '  name: Clerk',
    '  model: ollama/stub',
    '  instruction: Answer.',
    '  tools: [ask_user]',
  ].join('\n'));
  writeFileSync(join(agents, 'keyed.yaml'), [
    'syndicate_name: Keyed',
    'orchestrator:',
    '  name: Clerk',
    '  model: claude-sonnet-4-5',
    '  instruction: Answer.',
  ].join('\n'));
  writeFileSync(join(agents, 'broken.yaml'), 'syndicate_name: Broken\norchestrator: 3\n');
  // The stub model: "ask" in the last user message → an ask_user call; "fail" → a 500; else an answer.
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const messages: Array<{ role: string; content: unknown }> = JSON.parse(body).messages ?? [];
      const last = [...messages].reverse().find((m) => m.role === 'user');
      const said = typeof last?.content === 'string' ? last.content : JSON.stringify(last?.content ?? '');
      if (said.includes('fail')) {
        res.writeHead(500, { 'content-type': 'text/plain' }).end('stub failure');
        return;
      }
      const message = said.includes('ask')
        ? { role: 'assistant', content: null, tool_calls: [{ id: 'call-1', type: 'function', function: { name: 'ask_user', arguments: JSON.stringify({ question: 'Which one?' }) } }] }
        : { role: 'assistant', content: `stub heard: ${said.slice(0, 40)}` };
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        id: 'x', object: 'chat.completion', model: 'stub',
        choices: [{ index: 0, message, finish_reason: message.content === null ? 'tool_calls' : 'stop' }],
        usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 },
      }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  baseUrl = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}/v1`;
});

after(() => {
  server?.close();
  rmSync(project, { recursive: true, force: true });
});

/** The script in a child with a minimal environment: no key, no .env, no Supabase. */
function chat(args: string[], script = CHAT): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--disable-warning=DEP0040', '--experimental-strip-types', script, ...args], {
      cwd: project,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        MELCHIZEDEK_CHATGPT_SIGNIN_FILE: join(project, 'no-signin.json'),
        MELCHIZEDEK_DOTENV: 'off',
        MELCHIZEDEK_AGENTS_DIR: agents,
        OTEL_CONSOLE_SPANS: 'false',
        OLLAMA_BASE_URL: baseUrl,
        NO_COLOR: '1',
        // The stub answers whole, not as server-sent events.
        CHAT_STREAMING: 'false',
      },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => (stdout += c));
    child.stderr.on('data', (c) => (stderr += c));
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

test('--help prints the usage and exits 0', async () => {
  const r = await chat(['--help']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /Usage: melchizedek-chat/);
  assert.match(r.stdout, /--json/);
  assert.match(r.stdout, /--session <id>/);
});

test('an unknown --flag before a bare -- exits 2 naming it; after --, it is the message', async () => {
  const r = await chat(['--syndicate', 'stub', '--jsn', 'hi']);
  assert.equal(r.code, 2);
  assert.match(r.stderr, /Unknown flag --jsn/);
  const after = await chat(['--syndicate', 'stub', '--json', '--', '--jsn is just words']);
  assert.equal(after.code, 0, after.stderr);
  assert.match(JSON.parse(after.stdout).text, /stub heard: --jsn is just words/);
});

test('--json with no message exits 2', async () => {
  const r = await chat(['--syndicate', 'stub', '--json']);
  assert.equal(r.code, 2);
  assert.equal(r.stdout, '');
});

test('--json: a completed turn is one object on stdout, exit 0', async () => {
  const r = await chat(['--syndicate', 'stub', '--json', '--', 'hello there']);
  assert.equal(r.code, 0, r.stderr);
  const lines = r.stdout.trim().split('\n');
  assert.equal(lines.length, 1, r.stdout);
  const o = JSON.parse(lines[0]);
  assert.equal(o.status, 'completed');
  assert.match(o.text, /stub heard: hello there/);
  assert.match(o.session_id, /^[0-9a-f-]{36}$/);
  assert.ok(o.usage && typeof o.usage === 'object');
  assert.equal(o.error, undefined);
});

test('--json: input-required carries the question and exits 2', async () => {
  const r = await chat(['--syndicate', 'stub', '--json', '--', 'please ask me']);
  assert.equal(r.code, 2, r.stderr);
  const o = JSON.parse(r.stdout);
  assert.equal(o.status, 'input-required');
  assert.equal(o.input?.question ?? o.input?.message, 'Which one?');
});

test('--json: a failed turn exits 1 with its error', async () => {
  const r = await chat(['--syndicate', 'stub', '--json', '--', 'fail now']);
  assert.equal(r.code, 1, r.stderr);
  const o = JSON.parse(r.stdout);
  assert.equal(o.status, 'failed');
  assert.equal(typeof o.error?.code, 'string');
});

test('without --json a one-shot run sets the same exit codes', async () => {
  assert.equal((await chat(['--syndicate', 'stub', 'hello'])).code, 0);
  assert.equal((await chat(['--syndicate', 'stub', 'please ask me'])).code, 2);
  assert.equal((await chat(['--syndicate', 'stub', 'fail now'])).code, 1);
});

test('--json: a failure before any turn prints { status: failed, error } and exits 1', async () => {
  const keyless = await chat(['--syndicate', 'keyed', '--json', '--', 'hi']);
  assert.equal(keyless.code, 1);
  assert.deepEqual(JSON.parse(keyless.stdout), { status: 'failed', error: { code: 'MISSING_KEY', message: 'ANTHROPIC_API_KEY is not set' } });
  const broken = await chat(['--syndicate', 'broken', '--json', '--', 'hi']);
  assert.equal(broken.code, 1);
  const o = JSON.parse(broken.stdout);
  assert.equal(o.status, 'failed');
  assert.equal(o.error.code, 'INVALID_CONFIG');
  const missing = await chat(['--syndicate', 'nowhere', '--json', '--', 'hi']);
  assert.equal(missing.code, 1);
  assert.equal(JSON.parse(missing.stdout).error.code, 'NOT_FOUND');
});

test('--session on in-memory sessions exits 2 saying so', async () => {
  const r = await chat(['--syndicate', 'stub', '--session', 'abc-123', '--json', '--', 'hi']);
  assert.equal(r.code, 2);
  assert.match(r.stderr, /--session continues a stored session.*in memory/);
  assert.equal(r.stdout, '');
  assert.equal((await chat(['--syndicate', 'stub', '--session', '../x', 'hi'])).code, 2);
});

test('melchizedek-agents run <agent> --json is the same run', async () => {
  const r = await chat(['run', 'stub', '--json', '--', 'via the dispatcher'], CLI);
  assert.equal(r.code, 0, r.stderr);
  assert.match(JSON.parse(r.stdout).text, /stub heard: via the dispatcher/);
});
