/**
 * tests/connect.test.ts — `melchizedek-agents connect` (lib/connect.ts), in
 * temp folders: each target's file and entry, the merge beside other
 * servers, unchanged, a differing entry skipped (and replaced under force),
 * a file that does not parse left alone, the Codex TOML append and skip,
 * dry-run, the exit codes, and no write through a symlink.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { CODEX_BLOCK, CONNECT_TARGETS, MCP_COMMAND, connect, connectMain } from '../lib/connect.ts';

const ARGS = MCP_COMMAND.slice(1);

function project(): string {
  return mkdtempSync(join(tmpdir(), 'melch-connect-'));
}
const json = (dir: string, file: string) => JSON.parse(readFileSync(join(dir, file), 'utf-8'));
const run = (argv: string[], cwd: string) => {
  const lines: string[] = [];
  const prev = process.cwd();
  process.chdir(cwd);
  try {
    const code = connectMain(argv, (l) => lines.push(l), (l) => lines.push(l));
    return { code, out: lines.join('\n') };
  } finally {
    process.chdir(prev);
  }
};

test('the default run writes the skills, the four default configs and AGENTS.md', () => {
  const dir = project();
  try {
    const r = connect({ projectRoot: dir });
    assert.deepEqual(r.skipped, []);
    assert.deepEqual(r.wrote, ['.claude/skills/', '.agents/skills/', '.mcp.json', '.codex/config.toml', '.agents/mcp_config.json', 'opencode.json', 'AGENTS.md']);
    assert.ok(existsSync(join(dir, '.claude/skills/melchizedek/SKILL.md')));
    assert.ok(existsSync(join(dir, '.agents/skills/melchizedek/SKILL.md')));
    assert.deepEqual(json(dir, '.mcp.json'), { mcpServers: { melchizedek: { command: 'npx', args: ARGS } } });
    assert.deepEqual(json(dir, '.agents/mcp_config.json'), { mcpServers: { melchizedek: { command: 'npx', args: ARGS } } });
    assert.deepEqual(json(dir, 'opencode.json'), { mcp: { servers: { melchizedek: { type: 'local', command: [...MCP_COMMAND] } } } });
    assert.equal(readFileSync(join(dir, '.codex/config.toml'), 'utf-8'), `${CODEX_BLOCK}\n`);
    assert.equal(CODEX_BLOCK, '[mcp_servers.melchizedek]\ncommand = "npx"\nargs = ["-y", "-p", "melchizedek-agents", "melchizedek-mcp"]');
    assert.match(readFileSync(join(dir, 'AGENTS.md'), 'utf-8'), /melchizedek-skills:begin/);
    assert.ok(!existsSync(join(dir, '.cursor')) && !existsSync(join(dir, '.gemini')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('--for cursor,gemini writes those two configs only', () => {
  const dir = project();
  try {
    const r = connect({ projectRoot: dir, targets: ['cursor', 'gemini'], agentsMd: false });
    assert.deepEqual(r.wrote, ['.claude/skills/', '.agents/skills/', '.cursor/mcp.json', '.gemini/settings.json']);
    assert.deepEqual(json(dir, '.cursor/mcp.json').mcpServers.melchizedek, { command: 'npx', args: ARGS });
    assert.deepEqual(json(dir, '.gemini/settings.json').mcpServers.melchizedek, { command: 'npx', args: ARGS });
    assert.ok(!existsSync(join(dir, '.mcp.json')) && !existsSync(join(dir, 'AGENTS.md')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('an existing config is merged: other servers and keys stay', () => {
  const dir = project();
  try {
    writeFileSync(join(dir, '.mcp.json'), JSON.stringify({ mcpServers: { other: { command: 'other-mcp' } }, extra: true }));
    writeFileSync(join(dir, 'opencode.json'), JSON.stringify({ $schema: 'https://opencode.ai/config.json', model: 'x', mcp: { servers: { db: { type: 'remote', url: 'https://db' } } } }));
    mkdirSync(join(dir, '.gemini'));
    writeFileSync(join(dir, '.gemini/settings.json'), JSON.stringify({ theme: 'dark' }));
    const r = connect({ projectRoot: dir, targets: ['claude', 'opencode', 'gemini'], agentsMd: false });
    assert.deepEqual(r.skipped, []);
    assert.deepEqual(json(dir, '.mcp.json'), { mcpServers: { other: { command: 'other-mcp' }, melchizedek: { command: 'npx', args: ARGS } }, extra: true });
    const oc = json(dir, 'opencode.json');
    assert.equal(oc.model, 'x');
    assert.deepEqual(oc.mcp.servers.db, { type: 'remote', url: 'https://db' });
    assert.deepEqual(oc.mcp.servers.melchizedek, { type: 'local', command: [...MCP_COMMAND] });
    assert.deepEqual(json(dir, '.gemini/settings.json'), { theme: 'dark', mcpServers: { melchizedek: { command: 'npx', args: ARGS } } });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a second run reports every path unchanged and exits 0', () => {
  const dir = project();
  try {
    connect({ projectRoot: dir, targets: ['claude', 'antigravity', 'opencode'] });
    const r = connect({ projectRoot: dir, targets: ['claude', 'antigravity', 'opencode'] });
    assert.deepEqual(r.wrote, []);
    assert.deepEqual(r.skipped, []);
    assert.deepEqual(r.unchanged, ['.claude/skills/', '.agents/skills/', '.mcp.json', '.agents/mcp_config.json', 'opencode.json', 'AGENTS.md']);
    const cli = run(['--for', 'claude,antigravity,opencode'], dir);
    assert.equal(cli.code, 0, cli.out);
    assert.match(cli.out, /^unchanged \.mcp\.json$/m);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a differing melchizedek entry is skipped, and replaced under force', () => {
  const dir = project();
  try {
    const mine = { mcpServers: { melchizedek: { command: 'node', args: ['local.js'] }, other: { command: 'x' } } };
    writeFileSync(join(dir, '.mcp.json'), JSON.stringify(mine));
    const r = connect({ projectRoot: dir, targets: ['claude'], agentsMd: false });
    assert.deepEqual(r.skipped.map((s) => s.path), ['.mcp.json']);
    assert.match(r.skipped[0].reason, /different mcpServers\.melchizedek entry.*--force/);
    assert.deepEqual(json(dir, '.mcp.json'), mine);
    const forced = connect({ projectRoot: dir, targets: ['claude'], agentsMd: false, force: true });
    assert.ok(forced.wrote.includes('.mcp.json'));
    assert.deepEqual(json(dir, '.mcp.json'), { mcpServers: { melchizedek: { command: 'npx', args: ARGS }, other: { command: 'x' } } });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a file that does not parse is left alone and reported', () => {
  const dir = project();
  try {
    writeFileSync(join(dir, '.mcp.json'), '{ "mcpServers": { // a comment\n');
    writeFileSync(join(dir, 'opencode.json'), '[1, 2]');
    const r = connect({ projectRoot: dir, targets: ['claude', 'opencode'], agentsMd: false, force: true });
    assert.deepEqual(r.skipped.map((s) => s.path), ['.mcp.json', 'opencode.json']);
    assert.match(r.skipped[0].reason, /does not parse as JSON/);
    assert.match(r.skipped[1].reason, /not a JSON object/);
    assert.equal(readFileSync(join(dir, '.mcp.json'), 'utf-8'), '{ "mcpServers": { // a comment\n');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('codex: the block is appended to an existing config.toml, and skipped when its table is there', () => {
  const dir = project();
  try {
    mkdirSync(join(dir, '.codex'));
    const existing = 'model = "o4"\n\n[mcp_servers.other]\ncommand = "other"';
    writeFileSync(join(dir, '.codex/config.toml'), existing);
    const r = connect({ projectRoot: dir, targets: ['codex'], agentsMd: false });
    assert.ok(r.wrote.includes('.codex/config.toml'));
    assert.equal(readFileSync(join(dir, '.codex/config.toml'), 'utf-8'), `${existing}\n\n${CODEX_BLOCK}\n`);
    // A table of that name, however its body reads, is never edited: no TOML parser.
    writeFileSync(join(dir, '.codex/config.toml'), 'model = "o4"\n  [mcp_servers.melchizedek]  \ncommand = "node"\n');
    const again = connect({ projectRoot: dir, targets: ['codex'], agentsMd: false, force: true });
    assert.deepEqual(again.skipped.map((s) => s.path), ['.codex/config.toml']);
    assert.match(again.skipped[0].reason, /already has a \[mcp_servers\.melchizedek\] table/);
    assert.equal(readFileSync(join(dir, '.codex/config.toml'), 'utf-8'), 'model = "o4"\n  [mcp_servers.melchizedek]  \ncommand = "node"\n');
    // A mention that is not the table's header line does not count.
    writeFileSync(join(dir, '.codex/config.toml'), '# see [mcp_servers.melchizedek] below\n');
    assert.ok(connect({ projectRoot: dir, targets: ['codex'], agentsMd: false }).wrote.includes('.codex/config.toml'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('--dry-run prints would write, writes nothing and exits 0', () => {
  const dir = project();
  try {
    const r = run(['--dry-run'], dir);
    assert.equal(r.code, 0, r.out);
    for (const p of ['.claude/skills/', '.agents/skills/', '.mcp.json', '.codex/config.toml', '.agents/mcp_config.json', 'opencode.json', 'AGENTS.md']) {
      assert.match(r.out, new RegExp(`^would write ${p.replace(/\./g, '\\.')}$`, 'm'));
    }
    assert.deepEqual(readdirSync(dir), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('--no-mcp and --no-agents-md leave those files alone; the run prints the next sentence', () => {
  const dir = project();
  try {
    const r = run(['--no-mcp', '--no-agents-md'], dir);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /^wrote \.claude\/skills\/$/m);
    assert.match(r.out, /Next: open your coding agent/);
    assert.deepEqual(readdirSync(dir).sort(), ['.agents', '.claude']);
    assert.ok(!existsSync(join(dir, '.agents/mcp_config.json')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('exit 1 only when nothing could be written; a usage error exits 2', () => {
  const dir = project();
  try {
    // Every path blocked: the skill folders and the config are files where folders must go, AGENTS.md a symlink.
    writeFileSync(join(dir, '.claude'), 'x');
    writeFileSync(join(dir, '.agents'), 'x');
    writeFileSync(join(dir, '.mcp.json'), 'not json');
    symlinkSync(join(tmpdir(), 'melch-connect-elsewhere.md'), join(dir, 'AGENTS.md'));
    const r = run(['--for', 'claude'], dir);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /skipped AGENTS\.md: .*symlink/);
    assert.ok(!existsSync(join(tmpdir(), 'melch-connect-elsewhere.md')));
    assert.equal(run(['--for', 'vim'], dir).code, 2);
    assert.equal(run(['--bogus'], dir).code, 2);
    assert.deepEqual([...CONNECT_TARGETS], ['claude', 'codex', 'antigravity', 'opencode', 'cursor', 'gemini']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a config that is a symlink is not written through', () => {
  const dir = project();
  const outside = mkdtempSync(join(tmpdir(), 'melch-connect-out-'));
  try {
    writeFileSync(join(outside, 'mcp.json'), '{}');
    symlinkSync(join(outside, 'mcp.json'), join(dir, '.mcp.json'));
    symlinkSync(outside, join(dir, '.cursor'));
    const r = connect({ projectRoot: dir, targets: ['claude', 'cursor'], agentsMd: false });
    assert.deepEqual(r.skipped.map((s) => s.path), ['.mcp.json', '.cursor/mcp.json']);
    assert.equal(readFileSync(join(outside, 'mcp.json'), 'utf-8'), '{}');
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test('a skill file or folder that is a symlink is not written through, even under force', () => {
  const dir = project();
  const outside = mkdtempSync(join(tmpdir(), 'melch-connect-out-'));
  try {
    mkdirSync(join(dir, '.claude/skills'), { recursive: true });
    writeFileSync(join(outside, 'SKILL.md'), 'mine');
    mkdirSync(join(dir, '.claude/skills/melchizedek'));
    symlinkSync(join(outside, 'SKILL.md'), join(dir, '.claude/skills/melchizedek/SKILL.md'));
    mkdirSync(join(outside, 'author'));
    mkdirSync(join(dir, '.agents/skills'), { recursive: true });
    symlinkSync(join(outside, 'author'), join(dir, '.agents/skills/melchizedek-author'));
    const r = connect({ projectRoot: dir, mcp: false, agentsMd: false, force: true });
    const link = r.skipped.find((s) => s.path === '.claude/skills/melchizedek/SKILL.md');
    assert.match(link?.reason ?? '', /symlink.*not written through/, JSON.stringify(r.skipped));
    const out = r.skipped.find((s) => s.path.startsWith('.agents/skills/melchizedek-author/'));
    assert.match(out?.reason ?? '', /leads out of the skills folder/, JSON.stringify(r.skipped));
    assert.equal(readFileSync(join(outside, 'SKILL.md'), 'utf-8'), 'mine');
    assert.deepEqual(readdirSync(join(outside, 'author')), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});
