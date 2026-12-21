#!/usr/bin/env node
/**
 * scripts/validate.ts — `melchizedek-agents validate [file|dir] [--json]`.
 *
 * Checks agent files the way the loader will: a parse, the syndicate schema,
 * and every nested yaml_reference, with no environment and no model call
 * (lib/authoring.ts). Every problem is printed with its path in the file;
 * exit 1 when any file has one. The default path is the project's agents
 * folder (MELCHIZEDEK_AGENTS_DIR, the project manifest, else
 * config/agents); a folder means the agent files at its root.
 *
 * Two portability warnings never fail a file: an MCP server url on
 * 127.0.0.1:7318, and an absolute skills.dir. Under --json, stdout carries
 * `{ files: [{ file, ok, problems }] }` and nothing else; warnings go to
 * stderr.
 */
import { existsSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { agentFilesIn, validateAgentFile } from '../lib/authoring.ts';
import type { FileReport } from '../lib/authoring.ts';
import { resolveAgentsDir } from '../lib/project.ts';

export const USAGE = `Usage: melchizedek-agents validate [file|dir] [--json]

Checks agent files without a key or a model call: the YAML, the syndicate schema
and every nested yaml_reference and decision file. Default: the project's agents folder (its root files).
Each problem is printed as "path — message"; exit 1 when any file has one.

  --json   print { files: [{ file, ok, problems }] } on stdout and nothing else
           (warnings, which never fail a file, go to stderr)`;

const label = (abs: string) => {
  const rel = path.relative(process.cwd(), abs);
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel : abs;
};

/** Validate what argv names. Returns the reports, or a usage error. */
export function runValidate(argv: string[]): { json: boolean; files: FileReport[]; note?: string } | { error: string } | { help: true } {
  let json = false;
  const paths: string[] = [];
  for (const a of argv) {
    if (a === '--help' || a === '-h') return { help: true };
    if (a === '--json') json = true;
    else if (a === '--') continue;
    else if (a.startsWith('-')) return { error: `Unknown flag ${a}` };
    else paths.push(a);
  }
  if (paths.length > 1) return { error: 'Give one file or folder.' };
  const agentsDir = resolveAgentsDir();
  const target = paths[0] ? path.resolve(paths[0]) : agentsDir;
  if (!existsSync(target)) {
    if (!paths[0]) return { json, files: [], note: `No agents folder at ${label(target)}: nothing to validate.` };
    return { json, files: [{ file: label(target), ok: false, problems: ['(file) — not found'], warnings: [] }] };
  }
  if (statSync(target).isDirectory()) {
    const files = agentFilesIn(target);
    return {
      json,
      files: files.map((f) => validateAgentFile(f, target, label(path.join(target, f)))),
      ...(files.length ? {} : { note: `No agent files at the root of ${label(target)}.` }),
    };
  }
  // A file: nested references resolve against the agents folder when the file is inside it, else beside the file.
  const realTarget = realpathSync(target);
  const realAgents = existsSync(agentsDir) ? realpathSync(agentsDir) : agentsDir;
  const root = realTarget.startsWith(realAgents + path.sep) ? realAgents : path.dirname(realTarget);
  return { json, files: [validateAgentFile(path.relative(root, realTarget), root, label(target))] };
}

export function main(argv: string[] = process.argv.slice(2)): number {
  const r = runValidate(argv);
  if ('help' in r) {
    console.log(USAGE);
    return 0;
  }
  if ('error' in r) {
    console.error(`✗ ${r.error}\n\n${USAGE}`);
    return 2;
  }
  if (r.note) console.error(r.note);
  if (r.json) {
    for (const f of r.files) for (const w of f.warnings) console.error(`⚠ ${f.file}: ${w}`);
    process.stdout.write(`${JSON.stringify({ files: r.files.map(({ file, ok, problems }) => ({ file, ok, problems })) })}\n`);
  } else {
    for (const f of r.files) {
      console.log(`${f.ok ? '✓' : '✗'} ${f.file}`);
      for (const p of f.problems) console.log(`    ${p}`);
      for (const w of f.warnings) console.log(`    ⚠ ${w}`);
    }
  }
  return r.files.some((f) => !f.ok) ? 1 : 0;
}

const invokedAsMain = (() => {
  if (!process.argv[1]) return false;
  try {
    return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
  } catch {
    return import.meta.url === `file://${process.argv[1]}`;
  }
})();

if (invokedAsMain) process.exitCode = main();
