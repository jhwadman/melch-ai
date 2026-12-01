# Tracing model-mediated actions

Open this from `security-final-check` when a model calls tools, reads
retrieved or stored content, or has its output rendered or executed. It says
what to trace in code; the framing and the risk lists are in `owasp-security`.

Ground rules:

- Injection alone is not a finding. The finding is the code that lets injected
  text reach another principal's context, use authority the requester lacks,
  disclose data they cannot read, or drive a sink they cannot reach.
- A guardrail sentence in a prompt is not a control. Count only deterministic
  checks, per-resource authorization, isolation and scoped credentials.
- Model output, memory, tool descriptions and MCP responses are untrusted input.

Start at each side-effecting tool (`lib/tools/`, registered in
`lib/toolRegistry.ts`) and walk backward: handler, zod schema, approval, model
context, retrieval, ingestion. Then check:

- **Approval binding**, separate from authorization: does an approval cover the
  exact tool, the complete arguments, the requester and the target? Can a
  retry, a resumed session, a nested or referenced config, or a later model
  turn run something nobody approved?
- **Confused deputy**: the agent runs under a service credential; does the
  handler re-check that this requester may do this to this resource?
- **Schema and handler disagreement**: aliases, extra fields, coercions or
  defaults the schema accepts and the handler reads differently. Validate again
  where a value selects a resource.
- **Arguments into sinks**: model-written arguments reaching SQL, a shell, a
  file path or a URL. Structured output fixes shape, not safety.
- **Memory and retrieval**: who can write what a later, different or more
  privileged session reads? Trace writer to reader; check the owner filter in
  the query and in every cache key.
- **MCP and sub-agent trust**: is a tool or server identified by the
  authenticated connection or by a name anyone can claim? Does a delegated task
  get the whole session's authority or only what it needs? Is what it returns
  treated as untrusted?
- **Unbounded loops**: can one request enqueue repeated spend, sends or writes
  with no per-request budget?
- **Output**: does model output reach HTML, Markdown, a URL or a command
  without the encoding that sink needs?

Compare the direct, queued, retry, resume and delegated paths for the same
action: the strongest gate sits after arguments are final and before every
side effect.
