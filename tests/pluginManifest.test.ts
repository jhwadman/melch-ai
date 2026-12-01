/**
 * The plugin manifests a coding agent installs from: Claude Code's
 * `.claude-plugin/plugin.json` and `marketplace.json`, Antigravity's root
 * `plugin.json` and `mcp_config.json`. Each parses, names only paths that
 * exist, and declares the one `melchizedek` MCP server; and the package
 * tarball carries the manifests and every skill, and no Scribe brief.
 * Offline: `npm pack --dry-run --ignore-scripts` reads the file list only.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { listSkills } from '../lib/skills.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (rel: string): any => JSON.parse(readFileSync(join(ROOT, rel), 'utf-8'));
const isDir = (rel: string): boolean => existsSync(join(ROOT, rel)) && statSync(join(ROOT, rel)).isDirectory();

const SERVER = { command: 'npx', args: ['-y', '-p', 'melchizedek-agents', 'melchizedek-mcp'] };
const pkg = readJson('package.json');
const SKILL_NAMES = listSkills(join(ROOT, 'skills')).map((s) => s.name);

test('the suite has thirteen skills', () => {
  assert.strictEqual(SKILL_NAMES.length, 13);
});

test('Claude Code plugin.json: name, skills directory that exists, the melchizedek server', () => {
  const m = readJson('.claude-plugin/plugin.json');
  assert.strictEqual(m.name, 'melchizedek');
  const skills: string[] = Array.isArray(m.skills) ? m.skills : [m.skills];
  for (const p of skills) {
    assert.ok(p.startsWith('./'), `${p} starts with ./`);
    assert.ok(isDir(p), `${p} is a directory`);
  }
  assert.deepStrictEqual(Object.keys(m.mcpServers), ['melchizedek']);
  assert.deepStrictEqual(m.mcpServers.melchizedek, SERVER);
  // The server is declared inline: no root .mcp.json joins this repository's own sessions.
  assert.ok(!existsSync(join(ROOT, '.mcp.json')));
  // The bin the server runs is one the package ships.
  assert.ok(pkg.bin['melchizedek-mcp']);
});

test('Claude Code marketplace.json: one plugin at the root, named as the manifest', () => {
  const m = readJson('.claude-plugin/marketplace.json');
  assert.ok(m.name && m.owner?.name);
  assert.strictEqual(m.plugins.length, 1);
  const [entry] = m.plugins;
  assert.strictEqual(entry.name, readJson('.claude-plugin/plugin.json').name);
  assert.strictEqual(entry.source, './');
  assert.ok(existsSync(join(ROOT, entry.source, '.claude-plugin', 'plugin.json')));
});

test('Antigravity plugin.json and mcp_config.json: same name and server, skills in the default folder', () => {
  const m = readJson('plugin.json');
  assert.strictEqual(m.name, 'melchizedek');
  assert.match(m.name, /^[a-zA-Z0-9_-]+$/);
  const allowed = new Set(['$schema', 'name', 'displayName', 'description', 'version', 'skills', 'author', 'homepage', 'repository', 'license', 'keywords']);
  for (const k of Object.keys(m)) assert.ok(allowed.has(k), `plugin.json key ${k} is one Antigravity documents`);
  // Antigravity scans <plugin-root>/skills by default.
  assert.ok(isDir('skills'));
  for (const p of m.skills ?? []) assert.ok(isDir(p), `${p} is a directory`);
  // .antigravity-plugin/plugin.json would shadow the root manifest.
  assert.ok(!existsSync(join(ROOT, '.antigravity-plugin')));
  const mcp = readJson('mcp_config.json');
  assert.deepStrictEqual(Object.keys(mcp.mcpServers), ['melchizedek']);
  assert.deepStrictEqual(mcp.mcpServers.melchizedek, SERVER);
});

test('the tarball lists every skill and manifest, Dockerfile and compose.yaml, and no brief', () => {
  const out = execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], {
    cwd: ROOT,
    encoding: 'utf-8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  const files = new Set<string>(JSON.parse(out)[0].files.map((f: { path: string }) => f.path));
  for (const name of SKILL_NAMES) assert.ok(files.has(`skills/${name}/SKILL.md`), `skills/${name}/SKILL.md ships`);
  for (const f of ['.claude-plugin/plugin.json', '.claude-plugin/marketplace.json', 'plugin.json', 'mcp_config.json', 'Dockerfile', 'compose.yaml']) {
    assert.ok(files.has(f), `${f} ships`);
  }
  const leaked = [...files].filter((p) => p.startsWith('skill-briefs/') || p.split('/').includes('briefs'));
  assert.deepStrictEqual(leaked, []);
  // The maintainer skills stay out of the package.
  assert.ok(![...files].some((p) => p.startsWith('.claude/') || p.startsWith('.agents/')));
});
