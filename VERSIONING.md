# Versioning and compatibility

`melchizedek-agents` is past 1.0: since 1.0.0, breaking changes come only in a
major version. This page says what a version number means for an upgrade, so
you can plan one.

## What a version number tells you

- **Patch (x.y.z → x.y.z+1):** fixes only. No setting, default, export,
  bin or YAML key is added or changes meaning. Upgrade without reading more
  than the CHANGELOG entry.
- **Minor (x.y → x.y+1):** additions that break nothing: a new export, bin,
  subcommand, setting or YAML key, or a new value for one. What worked on the
  previous minor works unchanged. Something marked **Deprecated** keeps
  working until the next major (see Deprecation).
- **Major (x → x+1):** a breaking change: something removed, renamed, or
  given a different meaning or default. Every one is listed first in the
  CHANGELOG under **Breaking — read before upgrading**, with what to change.
  A change that makes a deployment refuse to start names the fix in its boot
  message. The one exception is an unsafe default, which can change in a
  minor (see Deprecation).

## What counts as public

The public API is what `package.json`'s `exports` map and the
`lib/index.ts` barrel export, the bins and their environment variables, the
syndicate YAML schema (`config/agents/syndicate.schema.json`), and the SQL
schema in `db/migrations/`. Anything else (file layout under `lib/`,
internal helpers, log wording) can change in any release.

## Deprecation

Where practical, a removal is announced at least one minor release ahead: the
CHANGELOG marks it **Deprecated**, and the code warns at startup or at the
first use. Security fixes are the exception: a default that is unsafe can
change in the next minor without a deprecation period.

## Database migrations

Migrations only move forward and are idempotent. The server refuses to start
against a database behind the migrations it ships and names
`npx melchizedek-db apply`. To undo a migration that succeeded, restore from
backup (DOCUMENTATION §6).

## Which versions get fixes

- **Security fixes** land on the latest minor. When a new minor ships, the
  previous minor also gets security fixes for **30 days**, so you have time
  to plan the upgrade.
- **Other fixes** land on the latest minor only.

## Runtimes and dependencies

- **Node.js:** the active LTS lines, 22 and 24. CI runs both.
- **Google ADK** is not a dependency: 1.0.0 removed it
  ([ADR 0107](wiki/decisions/0107-release-1-0-0-removes-adk.md)).
  `@google/genai` is a regular dependency, used by the Gemini adapter, the
  image tools and memory embeddings.
