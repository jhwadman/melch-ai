/**
 * lib/connect.ts — `npx melchizedek-agents connect`: make this project
 * usable from a coding agent in one command.
 *
 * It writes, inside the project only:
 *   - the agent skills where the installer's default (`claude,agents`) puts
 *     them, `.claude/skills/` and `.agents/skills/`, which between them every
 *     agent below reads (lib/skills.ts);
 *   - a `melchizedek` MCP server entry in each chosen agent's project config,
 *     launched as `npx -y -p melchizedek-agents melchizedek-mcp`;
 *   - the AGENTS.md pointer block (lib/skills.ts `writeAgentsMdPointer`).
 *
 * A config file is merged, never replaced: other servers and keys stay as
 * they are. An identical `melchizedek` entry is reported unchanged; a
 * differing one is skipped unless `force`; a file that does not parse is
 * left alone and reported. `.codex/config.toml` is handled as text (no TOML
 * parser): created when absent, the block appended when no
 * `[mcp_servers.melchizedek]` line is there, skipped when one is. Nothing is
 * written through a symlink. No network, no key, no `.env`.
 *
 * Not in the package's exports map: the `connect` subcommand of
 * scripts/cli.ts is its one caller.
 */
import { closeSync, constants as fsConstants, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, writeSync, ftruncateSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import { DEFAULT_TARGETS, destinationsFor, installSkills, writeAgentsMdPointer } from './skills.ts';

export type ConnectTarget = 'claude' | 'codex' | 'antigravity' | 'opencode' | 'cursor' | 'gemini';

export const CONNECT_TARGETS: readonly ConnectTarget[] = ['claude', 'codex', 'antigravity', 'opencode', 'cursor', 'gemini'];
/** The agents the site names. */
export const DEFAULT_CONNECT_TARGETS: readonly ConnectTarget[] = ['claude', 'codex', 'antigravity', 'opencode'];

/** The server's name in every agent's config. */
export const MCP_SERVER_NAME = 'melchizedek';
/** How every agent launches it: from the registry, with nothing installed. */
export const MCP_COMMAND = ['npx', '-y', '-p', 'melchizedek-agents', 'melchizedek-mcp'] as const;

/** The Codex block, appended as text. */
export const CODEX_BLOCK = [
  `[mcp_servers.${MCP_SERVER_NAME}]`,
  `command = "${MCP_COMMAND[0]}"`,
  `args = [${MCP_COMMAND.slice(1).map((a) => `"${a}"`).join(', ')}]`,
].join('\n');

/** Where each target's project MCP config lives, the key path to the servers map, and the entry. */
const JSON_CONFIGS: Record<Exclude<ConnectTarget, 'codex'>, { file: string; keys: string[]; entry: Record<string, unknown> }> = {
  claude: { file: '.mcp.json', keys: ['mcpServers'], entry: { command: MCP_COMMAND[0], args: MCP_COMMAND.slice(1) } },
  antigravity: { file: '.agents/mcp_config.json', keys: ['mcpServers'], entry: { command: MCP_COMMAND[0], args: MCP_COMMAND.slice(1) } },
  cursor: { file: '.cursor/mcp.json', keys: ['mcpServers'], entry: { command: MCP_COMMAND[0], args: MCP_COMMAND.slice(1) } },
  gemini: { file: '.gemini/settings.json', keys: ['mcpServers'], entry: { command: MCP_COMMAND[0], args: MCP_COMMAND.slice(1) } },
  opencode: { file: 'opencode.json', keys: ['mcp', 'servers'], entry: { type: 'local', command: [...MCP_COMMAND] } },
};
const CODEX_FILE = '.codex/config.toml';

export interface ConnectOptions {
  /** The project folder (default: the working directory). */
  projectRoot?: string;
  /** Whose MCP config is written (default: DEFAULT_CONNECT_TARGETS). */
  targets?: readonly ConnectTarget[];
  /** Write the MCP configs (default true). */
  mcp?: boolean;
  /** Write the AGENTS.md block (default true). */
  agentsMd?: boolean;
  /** Report what would be written; write nothing. */
  dryRun?: boolean;
  /** Replace a differing `melchizedek` entry, and skill files that differ. */
  force?: boolean;
  /** The skills source (tests); default the package's skills/. */
  skillsSource?: string;
}

/** Paths relative to the project root. Under dryRun, `wrote` is what would be written. */
export interface ConnectResult {
  wrote: string[];
  unchanged: string[];
  skipped: Array<{ path: string; reason: string }>;
}

class Skip extends Error {}

/** A path inside the project whose parent folders are not links out of it. */
function insideProject(root: string, file: string): void {
  let dir = dirname(file);
  while (!existsSync(dir)) dir = dirname(dir);
  const real = realpathSync(dir);
  const realRoot = realpathSync(root);
  if (real !== realRoot && !real.startsWith(realRoot + sep)) throw new Skip('its folder resolves outside the project');
}

/** Whether `dir`'s nearest existing folder resolves inside `root`. */
function isInside(root: string, dir: string): boolean {
  while (!existsSync(dir) && dirname(dir) !== dir) dir = dirname(dir);
  try {
    const real = realpathSync(dir);
    const realRoot = realpathSync(root);
    return real === realRoot || real.startsWith(realRoot + sep);
  } catch {
    return false;
  }
}

function isLink(file: string): boolean {
  try {
    return lstatSync(file).isSymbolicLink();
  } catch {
    return false;
  }
}

type Outcome = 'wrote' | 'unchanged' | { skipped: string };

/**
 * Read a project file and, when `plan` says so, rewrite it, on ONE handle:
 * the file read is the file written, and a symlink is never opened
 * (O_NOFOLLOW). `plan` gets the text (undefined when the file is absent or
 * empty) and returns the outcome and, for 'wrote', the new text. Under
 * dryRun the file is only read.
 */
function editFile(root: string, file: string, dryRun: boolean | undefined, plan: (text: string | undefined) => { outcome: Outcome; next?: string }): Outcome {
  insideProject(root, file);
  if (!dryRun) mkdirSync(dirname(file), { recursive: true });
  const flags = dryRun ? fsConstants.O_RDONLY : fsConstants.O_RDWR | fsConstants.O_CREAT;
  let fd: number;
  try {
    fd = openSync(file, flags | (fsConstants.O_NOFOLLOW ?? 0), 0o644);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ELOOP') throw new Skip('is a symlink; not written through');
    if (code === 'ENOENT' && dryRun) return plan(undefined).outcome;
    if (code === 'EISDIR') throw new Skip('is not a regular file');
    throw err;
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Skip('is not a regular file');
    const text = stat.size > 0 ? readFileSync(fd, 'utf-8') : undefined;
    const { outcome, next } = plan(text);
    if (outcome === 'wrote' && !dryRun && next !== undefined) {
      ftruncateSync(fd, 0);
      writeSync(fd, next, 0);
    }
    return outcome;
  } finally {
    closeSync(fd);
  }
}

function connectJson(root: string, target: Exclude<ConnectTarget, 'codex'>, opts: ConnectOptions): Outcome {
  const { file, keys, entry } = JSON_CONFIGS[target];
  return editFile(root, join(root, file), opts.dryRun, (text) => {
    let doc: Record<string, unknown>;
    if (text === undefined || !text.trim()) doc = {};
    else {
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        return { outcome: { skipped: 'does not parse as JSON; left as it is' } };
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { outcome: { skipped: 'is not a JSON object; left as it is' } };
      doc = parsed as Record<string, unknown>;
    }
    let servers: Record<string, unknown> = doc;
    for (const key of keys) {
      const next = servers[key];
      if (next === undefined) servers[key] = {};
      else if (!next || typeof next !== 'object' || Array.isArray(next)) return { outcome: { skipped: `${keys.join('.')} is not an object; left as it is` } };
      servers = servers[key] as Record<string, unknown>;
    }
    const existing = servers[MCP_SERVER_NAME];
    if (existing !== undefined) {
      if (isDeepStrictEqual(existing, entry)) return { outcome: 'unchanged' };
      if (!opts.force) return { outcome: { skipped: `has a different ${[...keys, MCP_SERVER_NAME].join('.')} entry (use --force to replace it)` } };
    }
    servers[MCP_SERVER_NAME] = entry;
    return { outcome: 'wrote', next: `${JSON.stringify(doc, null, 2)}\n` };
  });
}

function connectCodex(root: string, opts: ConnectOptions): Outcome {
  const header = `[mcp_servers.${MCP_SERVER_NAME}]`;
  return editFile(root, join(root, CODEX_FILE), opts.dryRun, (text) => {
    if (text !== undefined && text.split(/\r?\n/).some((line) => line.trim() === header)) {
      return { outcome: { skipped: `already has a ${header} table; edit it by hand` } };
    }
    const next = text === undefined || !text.trim() ? `${CODEX_BLOCK}\n` : `${text}${text.endsWith('\n') ? '' : '\n'}\n${CODEX_BLOCK}\n`;
    return { outcome: 'wrote', next };
  });
}

export function connect(opts: ConnectOptions = {}): ConnectResult {
  const root = resolve(opts.projectRoot ?? process.cwd());
  const result: ConnectResult = { wrote: [], unchanged: [], skipped: [] };
  const record = (path: string, outcome: Outcome) => {
    if (outcome === 'wrote') result.wrote.push(path);
    else if (outcome === 'unchanged') result.unchanged.push(path);
    else result.skipped.push({ path, reason: outcome.skipped });
  };
  const guarded = (path: string, run: () => Outcome) => {
    try {
      record(path, run());
    } catch (err) {
      record(path, { skipped: err instanceof Skip ? err.message : `could not be written (${(err as Error).message.split('\n')[0]})` });
    }
  };

  // ── The skills, where the installer's default puts them ───────────────────
  const skillOpts = { targets: DEFAULT_TARGETS, projectRoot: root, ...(opts.force ? { force: true } : {}), ...(opts.dryRun ? { dryRun: true } : {}), ...(opts.skillsSource ? { source: opts.skillsSource } : {}) };
  for (const dest of destinationsFor(skillOpts)) {
    const label = `${relative(root, dest)}/`;
    try {
      insideProject(root, dest);
    } catch (err) {
      record(label, { skipped: (err as Error).message });
      continue;
    }
    try {
      const [r] = installSkills({ ...skillOpts, dir: dest });
      if (r.written.length) record(label, 'wrote');
      for (const f of r.skipped) {
        const linked = isLink(join(dest, f)) || !isInside(dest, dirname(join(dest, f)));
        record(`${label}${f}`, { skipped: linked ? 'is a symlink or leads out of the skills folder; not written through' : 'exists with different content (use --force to overwrite)' });
      }
      if (!r.written.length && !r.skipped.length) record(label, 'unchanged');
    } catch (err) {
      record(label, { skipped: `could not be written (${(err as Error).message.split('\n')[0]})` });
    }
  }

  // ── Each chosen agent's MCP config ─────────────────────────────────────────
  if (opts.mcp !== false) {
    for (const target of opts.targets ?? DEFAULT_CONNECT_TARGETS) {
      if (target === 'codex') guarded(CODEX_FILE, () => connectCodex(root, opts));
      else if (Object.hasOwn(JSON_CONFIGS, target)) guarded(JSON_CONFIGS[target].file, () => connectJson(root, target, opts));
      else throw new Error(`unknown target "${target}" (known: ${CONNECT_TARGETS.join(', ')})`);
    }
  }

  // ── The AGENTS.md pointer ─────────────────────────────────────────────────
  if (opts.agentsMd !== false) {
    guarded('AGENTS.md', () => {
      insideProject(root, join(root, 'AGENTS.md'));
      const r = writeAgentsMdPointer(root, destinationsFor(skillOpts), { ...(opts.dryRun ? { dryRun: true } : {}) });
      return r.status === 'unchanged' ? 'unchanged' : 'wrote';
    });
  }
  return result;
}

// ── The subcommand ─────────────────────────────────────────────────────────

export const CONNECT_USAGE = `Usage: melchizedek-agents connect [--for <targets>] [--no-mcp] [--no-agents-md] [--dry-run] [--force]

Writes, inside this folder: the agent skills (.claude/skills/ and .agents/skills/),
a "${MCP_SERVER_NAME}" MCP server entry (${MCP_COMMAND.join(' ')}) in each chosen
agent's project config, and the melchizedek block in AGENTS.md.

  --for <list>     whose MCP config to write, comma list of: ${CONNECT_TARGETS.join(', ')}
                   (default: ${DEFAULT_CONNECT_TARGETS.join(',')})
                     claude → .mcp.json        codex → .codex/config.toml
                     antigravity → .agents/mcp_config.json   opencode → opencode.json
                     cursor → .cursor/mcp.json gemini → .gemini/settings.json
  --no-mcp         write no MCP config
  --no-agents-md   leave AGENTS.md alone
  --dry-run        print what would be written; write nothing
  --force          replace a differing "${MCP_SERVER_NAME}" entry and skill files that differ

Other servers in a config are never touched. Exit 1 only when nothing could be written.`;

/** The `connect` subcommand: parse, run, print one line per path. Returns the exit code. */
export function connectMain(argv: string[], out: (line: string) => void = console.log, err: (line: string) => void = console.error): number {
  const opts: ConnectOptions = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') {
      out(CONNECT_USAGE);
      return 0;
    }
    if (a === '--for') {
      const v = argv[++i];
      if (v === undefined || v.startsWith('--')) {
        err('✗ --for needs a comma list of targets');
        return 2;
      }
      const list = v.split(',').map((s) => s.trim()).filter(Boolean);
      const unknown = list.filter((t) => !(CONNECT_TARGETS as readonly string[]).includes(t));
      if (unknown.length || !list.length) {
        err(`✗ unknown target ${unknown.join(', ') || '(none)'} (known: ${CONNECT_TARGETS.join(', ')})`);
        return 2;
      }
      opts.targets = list as ConnectTarget[];
    } else if (a === '--no-mcp') opts.mcp = false;
    else if (a === '--no-agents-md') opts.agentsMd = false;
    else if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--force') opts.force = true;
    else {
      err(`✗ unknown argument ${a}\n\n${CONNECT_USAGE}`);
      return 2;
    }
  }
  let r: ConnectResult;
  try {
    r = connect(opts);
  } catch (e) {
    err(`✗ ${(e as Error).message}`);
    return 1;
  }
  for (const p of r.wrote) out(`${opts.dryRun ? 'would write' : 'wrote'} ${p}`);
  for (const p of r.unchanged) out(`unchanged ${p}`);
  for (const s of r.skipped) out(`skipped ${s.path}: ${s.reason}`);
  if (opts.dryRun) return 0;
  if (!r.wrote.length && !r.unchanged.length) {
    err('✗ nothing could be written');
    return 1;
  }
  out('');
  out('Next: open your coding agent in this folder (restart it if it is running, so it loads the melchizedek MCP server) and say:');
  out('  "Use the melchizedek skills to set up an agent in this project."');
  return 0;
}
