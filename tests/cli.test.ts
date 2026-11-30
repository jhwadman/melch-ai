/**
 * tests/cli.test.ts — the `melchizedek-agents` dispatcher (scripts/cli.ts):
 * each subcommand reaches its script (its --help is enough), `run <agent>`
 * becomes `--syndicate <agent>`, no arguments and --help list the
 * subcommands, and an unknown subcommand exits 2. Offline: no subcommand
 * here calls a model.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { SUBCOMMANDS, argsFor, scriptPathFor } from '../scripts/cli.ts';

const ROOT = join(import.meta.dirname, '..');
const CLI = join(ROOT, 'scripts', 'cli.ts');

/** The dispatcher in a child, with a minimal environment and an empty project as its cwd. */
function cli(args: string[], cwd: string) {
  const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--disable-warning=DEP0040', '--experimental-strip-types', CLI, ...args], {
    cwd,
    encoding: 'utf-8',
    input: '',
    timeout: 60_000,
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      MELCHIZEDEK_CHATGPT_SIGNIN_FILE: process.env.MELCHIZEDEK_CHATGPT_SIGNIN_FILE,
      MELCHIZEDEK_DOTENV: 'off',
      OTEL_CONSOLE_SPANS: 'false',
      NO_COLOR: '1',
    },
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}`, stdout: r.stdout };
}

test('every subcommand names a script that exists beside the dispatcher', () => {
  for (const [name, s] of Object.entries(SUBCOMMANDS)) {
    if (!s.script) continue;
    assert.ok(existsSync(scriptPathFor(s.script)), `${name}: ${s.script}.ts exists`);
  }
});

test('run <agent> … is melchizedek-chat --syndicate <agent> …', () => {
  assert.deepEqual(argsFor('run', ['tutor', '--json', '--', 'hi']), ['--syndicate', 'tutor', '--json', '--', 'hi']);
  assert.deepEqual(argsFor('run', ['--help']), ['--help']);
  assert.deepEqual(argsFor('doctor', ['--json']), ['--json']);
});

test('no arguments and --help list the subcommands and exit 0', () => {
  const dir = mkdtempSync(join(tmpdir(), 'melch-cli-'));
  try {
    for (const args of [[], ['--help']]) {
      const r = cli(args, dir);
      assert.equal(r.code, 0, r.out);
      for (const name of Object.keys(SUBCOMMANDS)) assert.match(r.stdout, new RegExp(`^  ${name} `, 'm'));
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('an unknown subcommand exits 2 and names it', () => {
  const r = cli(['frobnicate'], tmpdir());
  assert.equal(r.code, 2);
  assert.match(r.out, /unknown subcommand "frobnicate"/);
});

/** What each script's --help (or, for doctor, its run) prints first. */
const REACHED: Record<string, RegExp> = {
  init: /Usage: melchizedek-init/,
  run: /Usage: melchizedek-chat/,
  validate: /Usage: melchizedek-agents validate/,
  doctor: /melchizedek doctor/,
  serve: /Usage: melchizedek-serve/,
  mcp: /Usage: melchizedek-mcp/,
  skills: /melchizedek-skills — install/,
  db: /Usage: melchizedek-db/,
  registry: /usage: melchizedek-registry/,
  setup: /melchizedek-setup/,
  connect: /Usage: melchizedek-agents connect/,
};

for (const name of Object.keys(SUBCOMMANDS)) {
  test(`${name} --help reaches its script`, () => {
    const dir = mkdtempSync(join(tmpdir(), 'melch-cli-'));
    try {
      const r = cli([name, '--help'], dir);
      assert.ok(REACHED[name], `the test knows what ${name} prints`);
      assert.match(r.out, REACHED[name]);
      // These scripts' --help is a usage text and exit 0 (melchizedek-skills named --help an unknown command before).
      if (['connect', 'init', 'validate', 'run', 'serve', 'mcp', 'skills', 'registry', 'setup'].includes(name)) assert.equal(r.code, 0, r.out);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

test('the bin is in package.json and the dispatcher in the package build', () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf-8'));
  const build = JSON.parse(readFileSync(join(ROOT, 'tsconfig.build.json'), 'utf-8'));
  assert.equal(pkg.bin['melchizedek-agents'], 'dist/scripts/cli.js');
  for (const s of Object.values(SUBCOMMANDS)) if (s.script) assert.ok(build.include.includes(`scripts/${s.script}.ts`), `${s.script}.ts is built`);
});
