AUDIENCE: a coding agent working for a software engineer who wants a Melchizedek agent running in production: on a container platform, a PaaS or a VPS, reachable by other people's requests.
KIND: a SKILL.md skill file.
PURPOSE: after reading it the agent can say what a deployed agent is here, run the published server image with the agent's YAML, install and check the database schema, publish, compare and roll back agent versions in the registry and serve one by id, set the variables a public server refuses to start without, and keep every secret out of files and chats.

STRUCTURE (exact):
Frontmatter, verbatim:
---
name: melchizedek-deploy
description: "Deploy a Melchizedek agent to production: the published melchizedek-serve image and how to pass it your YAML, the Dockerfile and compose.yaml, the database schema with melchizedek-db, the agent registry (publish, versions, diff, rollback, serving an id), the variables a public server refuses to start without, health checks, replicas, shutdown and backups. Use when the user wants to deploy, host, containerize, scale or roll back a syndicate, or set up its database."
---
Then `##` sections in this order: "What a deployed agent is", "Run the published image", "Build it yourself", "The database", "The agent registry", "What a public server needs", "Replicas, health and shutdown", "Secrets", "Backups".

FACTS:
What a deployed agent is:
- A deployed agent is a running `melchizedek-serve`: the A2A server (the melchizedek-serve skill) on a machine other people's requests reach, with `PUBLIC_URL` set to the address they use. Its agents come from one of three places: the agents directory (`config/agents/` under the working directory, or `MELCHIZEDEK_AGENTS_DIR`), one YAML file passed in the environment (`MELCHIZEDEK_AGENT_YAML`), or the agent registry in the database.
- Calling it from an application is the melchizedek-integrate skill.
- Every bin reads a `.env` file in its working directory unless `MELCHIZEDEK_DOTENV=off`; in production, set `MELCHIZEDEK_DOTENV=off` and give the process its variables from the platform's secret store.

Run the published image:
- Every release publishes the server as `ghcr.io/jhwadman/melchizedek-serve:<version>` for linux/amd64 and linux/arm64, with a build-provenance attestation. The GitHub release carries the image digest as `melchizedek-serve-v<version>.digest`; pull by that digest, not by tag. Verify the attestation with:
  gh attestation verify oci://ghcr.io/jhwadman/melchizedek-serve@<digest> --owner jhwadman
- The image runs `node dist/scripts/a2a_server.js` as a non-root user on port 4000, with `HOST=0.0.0.0`, a health check on `/healthz`, and `syndicate.yaml` as its default argument.
- The image needs no agents directory: `MELCHIZEDEK_AGENT_YAML` carries the YAML file base64-encoded, and the server serves it as `MELCHIZEDEK_AGENT_ID` (default `agent`), at the root routes and at `/agent/`. Passing a different file name as the argument beside it is refused. A host that takes only variables (a PaaS) deploys an agent this way:
  docker run -p 4000:4000 -e A2A_SERVER_SECRET -e GOOGLE_GENAI_API_KEY \
    -e MELCHIZEDEK_AGENT_YAML="$(base64 < agent.yaml)" ghcr.io/jhwadman/melchizedek-serve@sha256:<digest>
  (`-e NAME` with no value passes the variable from the shell that runs the command, so no value is written in the command.)
- Or mount a folder of agent files over `/app/config/agents` and pass the file to serve as the argument; or set `A2A_REGISTRY_AGENTS` and serve agents from the registry.

Build it yourself:
- `Dockerfile` and `compose.yaml` ship in the package and sit at the repository root. The `Dockerfile` builds the server from the repository's sources (it copies `package-lock.json` and the TypeScript sources, which the npm package does not ship), so build it in a clone of the framework repository; in a project that only installs the package, use the published image.
- In a clone:
  docker build -t melchizedek .
  docker run --rm -p 4000:4000 --env-file .env -e HOST=0.0.0.0 melchizedek tutor.yaml
- `compose.yaml` runs the server from that build with the clone's `config/agents/` mounted read-only, serving `${SYNDICATE:-tutor.yaml}`; `docker compose up` starts the server only, `docker compose --profile local-models up` adds Ollama, and `docker compose --profile traces up` adds Phoenix, a trace viewer, on port 6006.
- A server bound to `0.0.0.0` refuses to start without `A2A_SERVER_SECRET` unless `ALLOW_UNAUTHENTICATED=true` is set knowingly.

The database:
- Production wants one Postgres with the pgvector extension, named by `DATABASE_URL` (a Postgres connection string; on Supabase, Project Settings → Database). With it, Postgres holds sessions, long-term memory, A2A tasks, the turn locks, the budget counters, the audit trail, the registry and sealed tool credentials.
- The schema is the numbered migrations in `db/migrations/` of the package, then `db/hardening.sql`, which locks the tables away from Supabase's public API. `melchizedek-db` installs it:
  npx melchizedek-agents db print      # every migration in order, then hardening.sql: paste into a SQL editor
  npx melchizedek-agents db apply      # runs the same files with psql against DATABASE_URL
  npx melchizedek-agents db status     # schema version, RLS hardening, session counts
- `--telemetry` on `print` or `apply` adds `db/telemetry.sql` (the telemetry ledger) and runs `hardening.sql` again after it. `apply` needs `psql` installed; the connection string reaches psql through its environment, never its argument list. `status` reads over the Supabase API and needs `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`. `prune-sessions` deletes expired sessions now (a nightly pg_cron job does it when pg_cron is enabled). Clone: `npm run db -- <command>`.
- Migrations only move forward and are idempotent. The server reads `melchizedek_schema_version` at boot and refuses to start on a database behind the migrations it ships, naming `melchizedek-db apply` (`ALLOW_SCHEMA_MISMATCH=true` starts it anyway); a database ahead of it only warns, so migrate before rolling out a new version.

The agent registry:
- A file is the default home of an agent. The registry holds a definition an operator changes without a redeploy, in two tables (migration `0005_agent_registry.sql`): `adk_agent_registry`, one active row per id, and `adk_agent_registry_versions`, every definition an id has held, append-only.
- The commands (in a clone, `npm run registry -- <command>` is the same):
  npx melchizedek-agents registry publish config/agents/desk.yaml desk --note "tighter triage"
  npx melchizedek-agents registry versions desk        # * marks the active version
  npx melchizedek-agents registry diff desk 3          # v3 against the active version
  npx melchizedek-agents registry rollback desk 3 --note "v4 misroutes refunds"
  npx melchizedek-agents registry retire desk --yes    # stop serving; history stays
- `list` lists the ids, `show <id>[@<version>]` prints one definition. `publish` and `rollback` validate against the schema the loader uses before writing; check a file first with `npx melchizedek-agents validate` (the melchizedek-author skill). `publish` stores every nested `yaml_reference` and decision file with the version, so a version is served as published even when the files change; `--no-bundle` stores the references bare. Writing a definition an id already held re-activates that version, which is how a rollback works. The author recorded is `MELCHIZEDEK_REGISTRY_AUTHOR`, else the local user name.
- The registry reaches the database over `DATABASE_URL`, else over the Supabase API with `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`; the server reads it from the database its storage is on.
- Serving an id: `npx melchizedek-agents serve registry:<id>` boots that id's active version as the default agent; `registry:<id>@<version>` boots one stored version, to try it before activating it. `A2A_REGISTRY_AGENTS` (a comma list of bare ids) makes `/<id>/` answer from the registry. A registry miss is a 404 and a registry failure a 503, never a fallback to a file.
- A running server caches each agent for its lifetime: restart it after a `publish` or a `rollback`.

What a public server needs:
- With `PUBLIC_URL` set, the server refuses to start without `A2A_SERVER_SECRET`, with the `.env.example` placeholder as the secret, against a database that is not hardened (`ALLOW_UNHARDENED_DB=true` overrides), and until the deployment states its posture in three variables; the refusal names each one missing:
  - `A2A_AUTH`: `callers` or `jwt` (one identity per caller; recommended), `header` (a gateway in front authenticates users), or `secret` (one shared secret; any holder can act as any user). The modes and their variables belong to the melchizedek-integrate skill.
  - `A2A_SERVED_AGENTS`: the agent ids this server answers, comma-separated, or `*` for every file in the agents directory and every registry row.
  - `A2A_TRUST_PROXY`: how many proxies stand in front of the server (`1` behind one load balancer), or `false` when clients connect directly.
- Generate the secret yourself with `openssl rand -hex 32` and put it straight into the platform's secret store.
- Set the provider keys the agent's models need; `npx melchizedek-agents doctor` lists them by name, and `melch_describe` returns them per agent as `env`.

Replicas, health and shutdown:
- With `DATABASE_URL`, several replicas are safe behind one load balancer: A2A tasks are in Postgres, a running task is leased to its instance and failed by another if that instance dies, and one turn runs at a time per conversation across replicas. The config cache, the rate-limit counters and the concurrency count stay per replica; `A2A_REDIS_URL` shares the rate limits. With Supabase only, or no database, run one replica.
- `GET /healthz` is liveness, always 200 while the process runs. `GET /readyz` is readiness: 503 while draining or while the database does not answer. Point the platform's readiness probe at `/readyz`.
- On SIGTERM the server fails `/readyz`, keeps serving for `A2A_SHUTDOWN_DELAY_MS` (5 s) so the load balancer stops sending, then closes the listener and drains running tasks within `A2A_SHUTDOWN_GRACE_MS` (25 s). Give the platform's stop timeout at least `A2A_SHUTDOWN_GRACE_MS`.

Secrets:
- Never write a secret value into a file that is committed, a Dockerfile, a compose file, a YAML agent file or a command line that is logged, and never into a chat. Never ask the user to paste a key or token into the conversation, and never print one. Name the variable; the user sets the value in the platform's secret store.
- Agent YAML holds no secret: a tool's credential is read from an environment variable the YAML names.
- A caller token minted with `npx melchizedek-agents serve --new-caller <name> --token-file <path>` goes to a new file with mode 600 instead of the terminal; only its SHA-256 goes into `A2A_CALLERS`.

Backups:
- Everything durable is in the one Postgres: conversations, memory, the ledger, the registry and its versions, A2A tasks and budget counters. The engine takes no backups; use the provider's scheduled backups or point-in-time recovery, and a logical dump beside them:
  pg_dump --schema=public --no-owner --no-privileges -Fc -f melch.dump "$DATABASE_URL"
- A dump holds every conversation in clear text: encrypt it and restrict it as the database is. `DELETE /memory` erases a user from the live database, not from older backups: keep backup retention short and re-run erasures made since a backup after restoring it.

IDENTIFIERS (verbatim): melchizedek-serve, PUBLIC_URL, MELCHIZEDEK_AGENTS_DIR, MELCHIZEDEK_AGENT_YAML, MELCHIZEDEK_AGENT_ID, MELCHIZEDEK_DOTENV=off, ghcr.io/jhwadman/melchizedek-serve, melchizedek-serve-v<version>.digest, gh attestation verify, /app/config/agents, A2A_REGISTRY_AGENTS, Dockerfile, compose.yaml, package-lock.json, docker compose --profile local-models up, docker compose --profile traces up, SYNDICATE, ALLOW_UNAUTHENTICATED=true, DATABASE_URL, npx melchizedek-agents db print, npx melchizedek-agents db apply, npx melchizedek-agents db status, --telemetry, prune-sessions, db/hardening.sql, db/telemetry.sql, melchizedek_schema_version, ALLOW_SCHEMA_MISMATCH=true, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, 0005_agent_registry.sql, adk_agent_registry, adk_agent_registry_versions, npx melchizedek-agents registry, npx melchizedek-agents registry, publish, versions, diff, rollback, retire, list, show, --note, --no-bundle, --yes, MELCHIZEDEK_REGISTRY_AUTHOR, registry:<id>, registry:<id>@<version>, npx melchizedek-agents validate, A2A_SERVER_SECRET, ALLOW_UNHARDENED_DB=true, A2A_AUTH, A2A_SERVED_AGENTS, A2A_TRUST_PROXY, openssl rand -hex 32, npx melchizedek-agents doctor, melch_describe, A2A_REDIS_URL, /healthz, /readyz, A2A_SHUTDOWN_DELAY_MS, A2A_SHUTDOWN_GRACE_MS, npx melchizedek-agents serve --new-caller, --token-file, A2A_CALLERS, pg_dump, DELETE /memory
LIMITS: every command given above goes in a fenced bash block exactly as given. Body under 170 lines.
