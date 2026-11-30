/**
 * tests/validateCli.test.ts — `melchizedek-agents validate [file|dir] [--json]`
 * (scripts/validate.ts over lib/authoring.ts), in temp projects with no key
 * and no .env: an empty project, a valid file, problems worded "path —
 * message", a nested reference that fails, YAML that does not parse, the two
 * portability warnings (never a failure), a file or folder named, and the
 * usage errors.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..');
const CLI = join(ROOT, 'scripts', 'cli.ts');

function validate(cwd: string, args: string[]) {
  const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--disable-warning=DEP0040', '--experimental-strip-types', CLI, 'validate', ...args], {
    cwd,
    encoding: 'utf-8',
    timeout: 60_000,
    env: { PATH: process.env.PATH, HOME: process.env.HOME, MELCHIZEDEK_DOTENV: 'off', OTEL_CONSOLE_SPANS: 'false', NO_COLOR: '1' },
  });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

const agent = (lines: string[] = []) => ['syndicate_name: T', 'orchestrator:', '  name: A', '  model: ollama/qwen3:8b', '  instruction: Hi.', ...lines].join('\n');

function project(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'melch-validate-'));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(dir, 'config', 'agents', name, '..'), { recursive: true });
    writeFileSync(join(dir, 'config', 'agents', name), text);
  }
  return dir;
}

test('an empty project: no files, exit 0', () => {
  const dir = mkdtempSync(join(tmpdir(), 'melch-validate-'));
  try {
    const r = validate(dir, ['--json']);
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout), { files: [] });
    assert.match(r.stderr, /No agents folder/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('valid files pass; each problem is "path — message" and fails its file with exit 1', () => {
  const dir = project({
    'good.yaml': agent(),
    'bad.yaml': ['syndicate_name: Bad', 'orchestrator:', '  name: A', '  model: ollama/x', '  instrucion: Hi.'].join('\n'),
    'syndicateSchema.yaml': 'not: an agent',
  });
  try {
    const r = validate(dir, ['--json']);
    assert.equal(r.code, 1, r.stderr);
    const { files } = JSON.parse(r.stdout);
    assert.deepEqual(files.map((f: any) => [f.file, f.ok]), [['config/agents/bad.yaml', false], ['config/agents/good.yaml', true]]);
    assert.deepEqual(Object.keys(files[0]).sort(), ['file', 'ok', 'problems']);
    assert.ok(files[0].problems.some((p: string) => /^orchestrator\.instrucion — unknown key/.test(p)), files[0].problems.join('\n'));
    const human = validate(dir, []);
    assert.equal(human.code, 1);
    assert.match(human.stdout, /^✗ config\/agents\/bad\.yaml$/m);
    assert.match(human.stdout, /^✓ config\/agents\/good\.yaml$/m);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a nested reference is validated too, and YAML that does not parse is a problem', () => {
  const dir = project({
    'parent.yaml': agent(['subagents:', '  - name: team', '    description: The team.', '    yaml_reference: nested/team.yaml']),
    'nested/team.yaml': ['syndicate_name: Team', 'orchestrator:', '  name: Lead', '  model: 7'].join('\n'),
    'syntax.yaml': 'syndicate_name: [unclosed\n',
  });
  try {
    const r = validate(dir, ['--json']);
    assert.equal(r.code, 1);
    const byFile = Object.fromEntries(JSON.parse(r.stdout).files.map((f: any) => [f.file, f]));
    const parent = byFile['config/agents/parent.yaml'];
    assert.equal(parent.ok, false);
    assert.ok(parent.problems.every((p: string) => p.startsWith('subagents[0].yaml_reference (nested/team.yaml) › ')), parent.problems.join('\n'));
    const syntax = byFile['config/agents/syntax.yaml'];
    assert.equal(syntax.ok, false);
    assert.match(syntax.problems[0], /^\(file\) — does not parse: /);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the two portability warnings never fail a file; under --json they go to stderr', () => {
  const dir = project({
    'local.yaml': agent(['  mcp_servers:', '    - name: local', '      url: http://127.0.0.1:7318/mcp', '      tools: [search]', '  skills:', '    dir: /Users/someone/skills']),
  });
  try {
    const r = validate(dir, ['--json']);
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout), { files: [{ file: 'config/agents/local.yaml', ok: true, problems: [] }] });
    assert.match(r.stderr, /orchestrator\.mcp_servers\[0\]\.url — 127\.0\.0\.1:7318 is a server on this machine only/);
    assert.match(r.stderr, /orchestrator\.skills\.dir — an absolute path/);
    const human = validate(dir, []);
    assert.equal(human.code, 0);
    assert.match(human.stdout, /⚠ orchestrator\.mcp_servers\[0\]\.url/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a file or a folder can be named; usage errors exit 2', () => {
  const dir = project({ 'good.yaml': agent(), 'bad.yaml': 'syndicate_name: 3\n' });
  const elsewhere = mkdtempSync(join(tmpdir(), 'melch-validate-else-'));
  writeFileSync(join(elsewhere, 'solo.yaml'), agent());
  try {
    const one = validate(dir, ['config/agents/good.yaml', '--json']);
    assert.equal(one.code, 0, one.stderr);
    assert.deepEqual(JSON.parse(one.stdout).files.map((f: any) => f.file), ['config/agents/good.yaml']);
    const outside = validate(dir, [join(elsewhere, 'solo.yaml'), '--json']);
    assert.equal(outside.code, 0, outside.stderr);
    assert.equal(JSON.parse(outside.stdout).files[0].ok, true);
    const folder = validate(dir, [elsewhere, '--json']);
    assert.equal(folder.code, 0);
    assert.equal(JSON.parse(folder.stdout).files.length, 1);
    const missing = validate(dir, ['nope.yaml', '--json']);
    assert.equal(missing.code, 1);
    assert.deepEqual(JSON.parse(missing.stdout).files[0].problems, ['(file) — not found']);
    assert.equal(validate(dir, ['--bogus']).code, 2);
    assert.equal(validate(dir, ['a.yaml', 'b.yaml']).code, 2);
    const help = validate(dir, ['--help']);
    assert.equal(help.code, 0);
    assert.match(help.stdout, /Usage: melchizedek-agents validate/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(elsewhere, { recursive: true, force: true });
  }
});
