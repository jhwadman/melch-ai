#!/usr/bin/env node
/**
 * scripts/cli.ts — the `melchizedek-agents` bin: one entry named for the
 * package, so `npx melchizedek-agents <subcommand>` works with nothing
 * installed.
 *
 *   npx melchizedek-agents connect            # skills, MCP config, AGENTS.md block
 *   npx melchizedek-agents init
 *   npx melchizedek-agents validate [path] [--json]
 *   npx melchizedek-agents run <agent> [--json] -- "message"
 *   npx melchizedek-agents doctor | serve | mcp | skills | db | registry | setup
 *
 * Each subcommand but `connect` is an existing script: the dispatcher sets
 * `process.argv` to `[node, <that script's real path>, ...rest]` and imports
 * it. That runs both kinds of script the package has, those that run on
 * import and those guarded by an is-main check on the realpath of argv[1].
 * `run <agent> …` is `melchizedek-chat --syndicate <agent> …`.
 *
 * The dispatcher writes nothing to stdout on a dispatch: `mcp` owns stdout
 * as its protocol channel.
 */
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** Subcommand → the script it runs (basename under scripts/), and its one-line summary. */
export const SUBCOMMANDS: Record<string, { script: string; about: string }> = {
  connect: { script: '', about: 'install the skills, the melchizedek MCP server entry and the AGENTS.md block into this project' },
  init: { script: 'init', about: 'scaffold a project (melchizedek-init)' },
  validate: { script: 'validate', about: 'check agent files without a key or a model call: validate [file|dir] [--json]' },
  run: { script: 'syndicate_chat', about: 'run an agent: run <agent> [--json] [--session <id>] -- "message" (melchizedek-chat)' },
  doctor: { script: 'doctor', about: 'report which agents your keys unlock (melchizedek-doctor)' },
  serve: { script: 'a2a_server', about: 'serve an agent over A2A (melchizedek-serve)' },
  mcp: { script: 'mcp_server', about: 'serve the agents as MCP tools (melchizedek-mcp)' },
  skills: { script: 'skills_install', about: 'list or install the agent skills (melchizedek-skills)' },
  db: { script: 'db', about: 'install or print the database schema (melchizedek-db)' },
  registry: { script: 'registry', about: 'publish and list registry agents (melchizedek-registry)' },
  setup: { script: 'setup', about: 'pick an authentication level and print its guide (melchizedek-setup)' },
};

export const HELP = [
  'melchizedek-agents — agents defined in YAML, from one command',
  '',
  'Usage: npx melchizedek-agents <subcommand> [args]',
  '',
  ...Object.entries(SUBCOMMANDS).map(([name, s]) => `  ${name.padEnd(9)} ${s.about}`),
  '',
  '<subcommand> --help prints that subcommand\'s own usage.',
].join('\n');

/** The dispatcher's own file extension: `.ts` in a clone, `.js` in the package's dist/. */
function ownExtension(): string {
  return path.extname(fileURLToPath(import.meta.url)) || '.js';
}

/** The real path of a subcommand's script, beside this file. */
export function scriptPathFor(script: string): string {
  const file = fileURLToPath(new URL(`./${script}${ownExtension()}`, import.meta.url));
  try {
    return realpathSync(file);
  } catch {
    return file;
  }
}

/** The argv a subcommand's script sees after the script path: `run <agent> …` becomes `--syndicate <agent> …`. */
export function argsFor(subcommand: string, rest: string[]): string[] {
  if (subcommand !== 'run') return rest;
  const [agent, ...more] = rest;
  if (agent === undefined || agent.startsWith('-')) return rest; // --help, or the script's own usage error
  return ['--syndicate', agent, ...more];
}

export async function dispatch(argv: string[]): Promise<number | undefined> {
  const [sub, ...rest] = argv;
  if (sub === undefined || sub === '--help' || sub === '-h' || sub === 'help') {
    console.log(HELP);
    return 0;
  }
  const entry = Object.hasOwn(SUBCOMMANDS, sub) ? SUBCOMMANDS[sub] : undefined;
  if (!entry) {
    console.error(`✗ unknown subcommand "${sub}"\n\n${HELP}`);
    return 2;
  }
  if (sub === 'connect') {
    const { connectMain } = await import('../lib/connect.ts');
    return connectMain(rest);
  }
  const script = scriptPathFor(entry.script);
  // argv first, then the import: the script reads it when it loads.
  process.argv = [process.argv[0], script, ...argsFor(sub, rest)];
  await import(pathToFileURL(script).href);
  return undefined; // the script owns its exit
}

const invokedAsMain = (() => {
  if (!process.argv[1]) return false;
  try {
    return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
  } catch {
    return import.meta.url === `file://${process.argv[1]}`;
  }
})();

if (invokedAsMain) {
  dispatch(process.argv.slice(2)).then(
    (code) => {
      if (code !== undefined) process.exitCode = code;
    },
    (err: unknown) => {
      console.error(`✗ ${err instanceof Error ? err.message : String(err)}`);
      process.exit(1);
    },
  );
}
