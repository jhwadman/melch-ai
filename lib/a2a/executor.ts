/**
 * lib/a2a/executor.ts — the A2A AgentExecutor: translates one A2A task into
 * one `runSyndicateTurn` (lib/runtime/syndicateTurn.ts) and the turn's
 * progress and result back into A2A task events.
 *
 * It owns only what is specific to the protocol: task lifecycle events,
 * `[STATUS]` progress messages, the failure text a client renders, task
 * cancellation, the per-server concurrency cap, and memory ingestion after
 * the reply. Every turn semantic — dispatch, delegation, relay fallback,
 * guards, the step cap — is the runtime's.
 *
 * Its stores are the engine's (ADR 0080, ADR 0107): a SessionService and a
 * MemoryService, which it reads and hands the turn runner as they are.
 */

import { createHash, randomUUID } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { Role, TaskState } from '@a2a-js/sdk';
import type { Message, Part } from '@a2a-js/sdk';
import { AgentEvent } from '@a2a-js/sdk/server';
import type { AgentExecutor, ExecutionEventBus, RequestContext } from '@a2a-js/sdk/server';

import type { CompileOptions } from '../compile.ts';
import { nestedLoader } from '../loadSyndicate.ts';
import type { SyndicateYamlConfig } from '../loadSyndicate.ts';
import { configDigest } from '../observability/lineage.ts';
import { turnLockKey } from './turnLock.ts';
import type { ReleaseTurnLock, TurnLock } from './turnLock.ts';
import { ingestTurnMemory, runSyndicateTurn } from '../runtime/syndicateTurn.ts';
import type { MemoryService } from '../runtime/memoryService.ts';
import type { SessionService } from '../runtime/sessions.ts';
import { approvalResponsePart, describeApproval, pendingApproval } from '../runtime/approvals.ts';
import type { PendingApproval } from '../runtime/approvals.ts';
import { declaresApprovals } from '../compile.ts';
import { deepestPause, delegatedPauses, routePause } from '../runtime/native/interrupts.ts';
import { isWorkflowSyndicate } from '../workflow.ts';
import type { MessagePart, PendingInput, SyndicateTurnResult, TurnUsage } from '../runtime/syndicateTurn.ts';
import { describeInput } from '../runtime/syndicateTurn.ts';
import { describeConsent } from '../runtime/credentials.ts';
import type { PendingConsent } from '../runtime/credentials.ts';
import type { ToolCredentials } from '../tools/oauthConsent.ts';
import type { TaskRecord } from '../observability/metrics.ts';
import type { AuditSink } from '../observability/audit.ts';
import type { Policy } from './policy.ts';
import { MAX_META_KEYS, metaAttributes, requestMetadata } from '../observability/metadata.ts';
import type { Metadata } from '../observability/metadata.ts';
import { A2UI_ARTIFACT_ID, A2UI_MIME_TYPE, A2UI_VERSION, a2uiVisualsEnabled, rendersVisuals, visualMessages } from '../a2ui/messages.ts';
import type { Visual } from '../a2ui/messages.ts';
import { attachmentSupport, takesBlob } from '../models/attachments.ts';
import type { AttachmentSupport } from '../models/attachments.ts';

/** Per-request caller context, set by the server's identity middleware. */
export interface A2AContext {
  /** The caller's provider key in BYOK mode (or from resolveRequest); '' otherwise. */
  apiKey: string;
  provider: string;
  /**
   * The opaque key this caller's sessions and memory are stored under
   * (ADR 0017): supplied by `resolveRequest`, or derived by the key mode —
   * the key-hash silo in BYOK mode, X-User-Id (else 'default') in server mode.
   */
  scopeKey: string;
  /** Optional end-user identifier supplied via X-User-Id (validated). */
  siteUserId?: string;
  /** Telemetry-only surface identity (X-Surface-*). Never reaches the
   *  session key, the memory silo, or any prompt. */
  surface?: SurfaceContext;
  /** Which authenticated caller this is (a caller name, 'jwt', …), for logs. */
  caller?: string;
  /** The scope owns the scopes nested beneath it (`<scope>/<user>`): an
   *  erasure with no end user then removes those too. */
  ownsNested?: boolean;
  /** A backend the operator issued a credential to (a caller token, the
   *  server secret), as opposed to an end user (a JWT, a gateway header).
   *  Operator-only adopter routes check it. */
  operator?: boolean;
  /** The request's source address (behind A2A_TRUST_PROXY), for the audit trail only. */
  sourceIp?: string;
  /** The caller's W3C traceparent, when well formed: the turn's root span links to it. */
  traceparent?: string;
  /** The request's `X-Melch-Meta-*` headers, checked (ADR 0141): `meta.<key>` on the turn's root span. Telemetry only. */
  meta?: Metadata;
}

export interface SurfaceContext {
  name: string;
  guild?: string;
  channel?: string;
  /** A pseudonym the caller derives (a salted hash), never a platform id. */
  user?: string;
}

export const requestContextStorage = new AsyncLocalStorage<A2AContext>();

/** The app name every A2A session and memory silo is stored under. */
export const A2A_APP_NAME = 'melchizedek-a2a';

/**
 * Memory/session silo derivation. Base silo: a hash of the caller's API key
 * (one bucket per credential). With X-User-Id, the end-user is siloed
 * BENEATH the key hash, so no caller can reach another credential's buckets.
 */
export function deriveUserId(ctx: Pick<A2AContext, 'apiKey' | 'siteUserId'>): string {
  const keyHash = createHash('sha256').update(ctx.apiKey).digest('hex').slice(0, 16);
  return ctx.siteUserId ? `a2a-${keyHash}/${ctx.siteUserId}` : `a2a-${keyHash}`;
}

/** Root-span attributes for the caller's surface (absent headers add none). */
export function surfaceAttributes(ctx: A2AContext | undefined): Record<string, string> {
  const s = ctx?.surface;
  if (!s) return {};
  const attrs: Record<string, string> = { 'surface.name': s.name };
  if (s.guild) attrs['surface.guild'] = s.guild;
  if (s.channel) attrs['surface.channel'] = s.channel;
  if (s.user) attrs['surface.user'] = s.user;
  return attrs;
}

/**
 * A request's metadata as root-span attributes (ADR 0141): the
 * `X-Melch-Meta-*` headers, then the A2A message's `metadata` object (a
 * header wins a key both name), never a key the YAML's own `metadata:`
 * declares, and at most as many keys as the YAML leaves of the 32.
 */
export function requestMetaAttributes(
  ctx: Pick<A2AContext, 'meta'> | undefined,
  messageMetadata: unknown,
  config: Pick<SyndicateYamlConfig, 'metadata'>,
  warn?: (message: string) => void,
): Record<string, string | number | boolean> {
  const declared = Object.keys(config.metadata ?? {});
  const meta = requestMetadata([ctx?.meta, messageMetadata], {
    reserved: new Set(declared),
    room: MAX_META_KEYS - declared.length,
    ...(warn ? { warn } : {}),
  });
  return metaAttributes(meta);
}

/** The A2A task states, as the protocol spells them. */
export type TaskStateName = 'submitted' | 'working' | 'input-required' | 'completed' | 'failed' | 'canceled' | 'rejected' | 'auth-required' | 'unknown';

/** One state a task entered, as the executor published it (A2AAppOptions.onTaskState). */
export interface TaskStateRecord {
  taskId: string;
  contextId: string;
  state: TaskStateName;
  /** The syndicate's name, and the agent id the task was sent to (`default` for the one served at /a2a/*). */
  syndicate: string;
  agentId: string;
  /** The turn's trace id, once its root span started (absent on `submitted`, and on a task refused before it ran). */
  traceId?: string;
  /** When the state was published, ms since the epoch. */
  at: number;
}

const STATE_NAMES: Record<number, TaskStateName> = {
  [TaskState.TASK_STATE_SUBMITTED]: 'submitted',
  [TaskState.TASK_STATE_WORKING]: 'working',
  [TaskState.TASK_STATE_INPUT_REQUIRED]: 'input-required',
  [TaskState.TASK_STATE_COMPLETED]: 'completed',
  [TaskState.TASK_STATE_FAILED]: 'failed',
  [TaskState.TASK_STATE_CANCELED]: 'canceled',
  [TaskState.TASK_STATE_REJECTED]: 'rejected',
  [TaskState.TASK_STATE_AUTH_REQUIRED]: 'auth-required',
};

/**
 * The bus, with `onState` called after each published event that moves the
 * task to a new state (the task itself, then each status update whose state
 * differs from the last: the `[STATUS]` lines of a working task are one
 * state). A throwing observer never reaches the task.
 */
function observeStates(bus: ExecutionEventBus, onState: (state: TaskStateName) => void): ExecutionEventBus {
  let last: TaskStateName | undefined;
  const publish = (event: Parameters<ExecutionEventBus['publish']>[0]): void => {
    bus.publish(event);
    const raw = event.kind === 'task' ? event.data.status?.state : event.kind === 'statusUpdate' ? event.data.status?.state : undefined;
    if (raw === undefined) return;
    const state = STATE_NAMES[raw as number] ?? 'unknown';
    if (state === last) return;
    last = state;
    try {
      onState(state);
    } catch {
      /* an observer must not fail the task */
    }
  };
  return new Proxy(bus, {
    get(target, prop) {
      if (prop === 'publish') return publish;
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

/** One human-readable line naming WHY a turn failed, for the failed task's
 *  status message — the text a client renders verbatim. Provider errors
 *  sometimes arrive as a raw JSON blob (Gemini ApiError), so the inner
 *  message is dug out first. */
export function describeTurnError(error: { code: string; message: string }): string {
  let msg = (error.message ?? '').trim();
  if (msg.startsWith('{')) {
    try {
      const parsed = JSON.parse(msg);
      const inner = parsed?.error?.message ?? parsed?.message;
      if (typeof inner === 'string' && inner.trim()) msg = inner.trim();
    } catch { /* not JSON — use as-is */ }
  }
  if (!msg) return 'see server logs for details.';
  return msg.length > 300 ? `${msg.slice(0, 297)}...` : msg;
}

/** The failed task's message for a turn result. */
export function describeFailedTurn(result: SyndicateTurnResult): string {
  const error = result.error ?? { code: 'ERROR', message: '' };
  if (result.stopReason) return `Error: [${error.code}] ${error.message}`;
  if (result.failedStage === 'dispatch' && result.route) {
    return `Error: [${error.code}] ${result.route.route} failed to answer — ${describeTurnError(error)}`;
  }
  if (result.failedStage === 'workflow') {
    return `Error: [${error.code}] The workflow failed — ${describeTurnError(error)}`;
  }
  return `Error: [${error.code}] The agent run failed — ${describeTurnError(error)}`;
}

/** What this server takes as a file part: the bytes it allows and what the agent's model reads. */
export interface FilePartPolicy {
  /** Largest total of files in one message, decoded bytes. */
  maxBytes: number;
  support: AttachmentSupport;
}

/** Types read as text whatever the model: they go to it as a text part. */
const TEXT_FILE = /^(text\/[\w.+-]+|application\/(json|xml|yaml|x-yaml|x-ndjson|csv))$/;

/** A file's name as the model reads it: printable and short, since the caller chose it. */
const fileLabel = (name: unknown): string => (typeof name === 'string' ? name : '').replace(/[^\p{L}\p{N} ._()-]/gu, '_').slice(0, 120) || 'file';

/** One inline file as model parts, or why it is refused. */
function filePart(bytes: Buffer, declared: unknown, name: unknown, policy: FilePartPolicy): MessagePart | string {
  const type = String(declared ?? '').split(';')[0].trim().toLowerCase();
  const shown = type.replace(/[^\x20-\x7e]/g, '?').slice(0, 64) || 'a file with no type';
  if (TEXT_FILE.test(type)) {
    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      return `The file part declared as ${shown} is not UTF-8 text.`;
    }
    return { text: `<attached_file name="${fileLabel(name)}" type="${shown}">\n${text}\n</attached_file>` };
  }
  if (!takesBlob(policy.support, type)) return `This agent's model does not read ${shown}. It reads ${[...policy.support.images, ...policy.support.documents, ...policy.support.media].join(', ')} and text.`;
  const limit = policy.support.images.includes(type) ? policy.support.maxImageBytes : policy.support.maxFileBytes;
  if (bytes.length > limit) return `A ${shown} file may be at most ${limit} bytes for this agent's model; this one is ${bytes.length}.`;
  return { inlineData: { mimeType: type, data: bytes.toString('base64') } };
}

/**
 * A2A message parts → model parts. Text passes through; a `data` part
 * becomes its JSON as text (callers inject structured payloads this way).
 * An inline file (`raw` content, or 0.3's `file.bytes`) becomes a blob part
 * the agent's model reads, or text when it is text, within `files`; anything
 * else is refused with a clear error rather than silently blanked. A file by
 * URL is always refused: fetching one server-side is an SSRF surface.
 *
 * Accepts A2A 1.0 parts (`content.$case`) and, for callers that hand in
 * plain objects, the 0.3 shapes (`kind: 'text' | 'data' | 'file'`).
 */
export function a2aPartsToMessage(rawParts: unknown[], files?: FilePartPolicy): { parts: MessagePart[]; refused?: string } {
  const parts: MessagePart[] = [];
  const refusal = files ? 'A file part given by URL is not fetched by this server; send its bytes.' : 'File parts are not supported by this server; send text or data parts.';
  let total = 0;
  /** Adds one inline file; a string is why the message is refused. */
  const addFile = (value: unknown, declared: unknown, name: unknown): string | undefined => {
    if (!files) return refusal;
    const bytes = typeof value === 'string' ? Buffer.from(value, 'base64') : value instanceof Uint8Array ? Buffer.from(value) : null;
    if (!bytes || bytes.length === 0) return 'A file part has no bytes.';
    total += bytes.length;
    if (total > files.maxBytes) return `The files in one message may total at most ${files.maxBytes} bytes on this server.`;
    const part = filePart(bytes, declared, name, files);
    if (typeof part === 'string') return part;
    parts.push(part);
    return undefined;
  };
  for (const raw of rawParts) {
    if (typeof raw === 'string') {
      parts.push({ text: raw });
      continue;
    }
    const p = (raw ?? {}) as Record<string, any>;
    const content = p.content as { $case?: string; value?: unknown } | undefined;
    if (content?.$case) {
      if (content.$case === 'text' && typeof content.value === 'string' && content.value.length > 0) parts.push({ text: content.value });
      else if (content.$case === 'data') parts.push({ text: JSON.stringify(content.value) });
      else if (content.$case === 'url') return { parts, refused: refusal };
      else if (content.$case === 'raw') {
        const refused = addFile(content.value, p.mediaType, p.filename);
        if (refused) return { parts, refused };
      }
      continue;
    }
    const kind = p.kind ?? (p.text !== undefined ? 'text' : p.data !== undefined ? 'data' : p.file !== undefined ? 'file' : undefined);
    if (kind === 'text') {
      if (typeof p.text === 'string' && p.text.length > 0) parts.push({ text: p.text });
    } else if (kind === 'data') {
      parts.push({ text: JSON.stringify(p.data) });
    } else if (kind === 'file') {
      if (p.file?.bytes === undefined) return { parts, refused: refusal };
      const refused = addFile(p.file.bytes, p.file.mimeType, p.file.name);
      if (refused) return { parts, refused };
    }
  }
  return { parts };
}

export interface ExecutorOptions {
  config: SyndicateYamlConfig;
  /** The conversation store: the engine's SessionService. */
  sessionService: SessionService;
  /** Long-term memory: the engine's MemoryService. */
  memoryService?: MemoryService;
  /** Builds the per-request model resolver from the caller's context (BYOK). */
  compileFor: (ctx: A2AContext) => CompileOptions;
  /** Wall-clock budget per task in ms; 0 or undefined = none. */
  taskTimeoutMs?: number;
  /** Largest total of inline files in one message, decoded bytes; 0 or undefined refuses file parts. */
  maxFileBytes?: number;
  /** Shared across every executor on the server. */
  limiter: TaskLimiter;
  /** The agent id this executor serves ('' for the default syndicate). */
  agentId?: string;
  /** Admission and spend accounting (budgets), when configured. */
  policy?: Policy;
  /** One record per task, however it ended: the task log and metrics. */
  onTaskEnd?: (record: TaskRecord) => void;
  /** Every state the task enters, as it is published (ADR 0141). */
  onTaskState?: (record: TaskStateRecord) => void;
  /** Receives one `task.end` audit event per task (ADR 0042). */
  onAudit?: AuditSink;
  /**
   * Stream the answer as the model writes it, as `answer` artifact chunks
   * (see answerStream). Off by default; never for a syndicate with guards.
   */
  streamText?: boolean;
  /** One turn at a time per conversation (lib/a2a/turnLock.ts). */
  turnLock?: TurnLock;
  /** How long a second turn on a busy conversation waits, ms. Default 30 s. */
  turnLockWaitMs?: number;
  /** Tool credentials and the consent step for every turn (ADR 0072, ADR 0085). */
  toolCredentials?: ToolCredentials;
  log: (message: string) => void;
  warn: (message: string) => void;
}

const NO_USAGE: TurnUsage = { llmCalls: 0, inputTokens: 0, outputTokens: 0, thinkingTokens: 0 };

/** Per-key caps beside the global one: 0 or absent means no cap. */
export interface TaskLimits {
  /** Concurrent tasks for one scope (one end user's data). */
  perScope?: number;
  /** Concurrent tasks for one authenticated caller (a backend, a token). */
  perCaller?: number;
}

/** Concurrency caps and in-flight registry shared by all executors. */
export class TaskLimiter {
  readonly max: number;
  readonly perScope: number;
  readonly perCaller: number;
  private readonly running = new Map<string, AbortController>();
  /** taskId → the keys it counts against, so release frees exactly those. */
  private readonly keysOf = new Map<string, string[]>();
  private readonly counts = new Map<string, number>();
  private draining = false;
  private idleWaiters: Array<() => void> = [];

  constructor(max: number, limits: TaskLimits = {}) {
    this.max = max > 0 ? max : Infinity;
    this.perScope = limits.perScope && limits.perScope > 0 ? limits.perScope : Infinity;
    this.perCaller = limits.perCaller && limits.perCaller > 0 ? limits.perCaller : Infinity;
  }

  /**
   * Why a task for this scope and caller may not start now, or undefined.
   * Checked before acquire() so the refusal can name the cap that was hit.
   */
  refusal(who: { scopeKey?: string; caller?: string } = {}): string | undefined {
    if (this.draining) return 'The server is shutting down; retry shortly.';
    if (this.running.size >= this.max) return `The server is at its limit of ${this.max} concurrent tasks; retry shortly.`;
    if (who.scopeKey && (this.counts.get(`s:${who.scopeKey}`) ?? 0) >= this.perScope) {
      return `This user already has ${this.perScope} tasks running, the most allowed at once; retry when one finishes.`;
    }
    if (who.caller && (this.counts.get(`c:${who.caller}`) ?? 0) >= this.perCaller) {
      return `This caller already has ${this.perCaller} tasks running, the most allowed at once; retry when one finishes.`;
    }
    return undefined;
  }

  get inFlight(): number {
    return this.running.size;
  }

  /** Reserve a slot. Returns undefined when any cap is reached or the server is shutting down. */
  acquire(taskId: string, who: { scopeKey?: string; caller?: string } = {}): AbortController | undefined {
    if (this.refusal(who)) return undefined;
    const controller = new AbortController();
    this.running.set(taskId, controller);
    const keys = [who.scopeKey && `s:${who.scopeKey}`, who.caller && `c:${who.caller}`].filter((k): k is string => !!k);
    for (const k of keys) this.counts.set(k, (this.counts.get(k) ?? 0) + 1);
    this.keysOf.set(taskId, keys);
    return controller;
  }

  release(taskId: string): void {
    this.running.delete(taskId);
    for (const k of this.keysOf.get(taskId) ?? []) {
      const n = (this.counts.get(k) ?? 1) - 1;
      if (n > 0) this.counts.set(k, n);
      else this.counts.delete(k);
    }
    this.keysOf.delete(taskId);
    if (this.running.size === 0) for (const w of this.idleWaiters.splice(0)) w();
  }

  cancel(taskId: string): boolean {
    const c = this.running.get(taskId);
    if (!c) return false;
    c.abort();
    return true;
  }

  /** Stop admitting tasks; resolve when all running ones finish or `graceMs` passes,
   *  then cancel whatever is left. */
  async drain(graceMs: number): Promise<number> {
    this.draining = true;
    if (this.running.size > 0) {
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, graceMs);
        this.idleWaiters.push(() => {
          clearTimeout(t);
          resolve();
        });
      });
    }
    const left = this.running.size;
    for (const c of this.running.values()) c.abort();
    return left;
  }

  get isDraining(): boolean {
    return this.draining;
  }
}

function textPart(text: string): Part {
  return { content: { $case: 'text', value: text }, metadata: undefined, filename: '', mediaType: 'text/plain' };
}

function statusMessage(taskId: string, contextId: string, text: string): Message {
  return {
    messageId: randomUUID(),
    contextId,
    taskId,
    role: Role.ROLE_AGENT,
    parts: [textPart(text)],
    metadata: undefined,
    extensions: [],
    referenceTaskIds: [],
  };
}

type FinalState = 'completed' | 'failed' | 'canceled' | 'rejected';
const FINAL_STATE: Record<FinalState, TaskState> = {
  completed: TaskState.TASK_STATE_COMPLETED,
  failed: TaskState.TASK_STATE_FAILED,
  canceled: TaskState.TASK_STATE_CANCELED,
  rejected: TaskState.TASK_STATE_REJECTED,
};

// `[STATUS]` is a consumer contract, not decoration: A2A clients scan task
// history for messages carrying this prefix and surface them as live
// progress. Keep these lines short and human-readable.
function publishWorking(eventBus: ExecutionEventBus, taskId: string, contextId: string, text: string): void {
  eventBus.publish(
    AgentEvent.statusUpdate({
      taskId,
      contextId,
      status: {
        state: TaskState.TASK_STATE_WORKING,
        message: statusMessage(taskId, contextId, `[STATUS] ${text}`),
        timestamp: new Date().toISOString(),
      },
      metadata: undefined,
    }),
  );
}

/**
 * A workflow paused on an `ask_user` node (lib/workflow.ts): the task ends
 * input-required with the question, and a data part carrying it. The
 * answer is simply the next message on the conversation; its text becomes
 * the node's output and the graph resumes where it waited.
 */
function publishInputRequest(eventBus: ExecutionEventBus, taskId: string, contextId: string, input: PendingInput): void {
  const message = statusMessage(taskId, contextId, `Input needed: ${describeInput(input)}`);
  message.parts.push({
    content: {
      $case: 'data',
      value: {
        type: 'input_request',
        interrupt_id: input.id,
        node: input.node,
        message: input.message,
        ...(input.payload !== undefined ? { payload: input.payload } : {}),
        ...(input.schema !== undefined ? { schema: input.schema } : {}),
        ...(input.path ? { path: input.path } : {}),
      },
    },
    metadata: undefined,
    filename: '',
    mediaType: 'application/json',
  });
  eventBus.publish(
    AgentEvent.statusUpdate({
      taskId,
      contextId,
      status: { state: TaskState.TASK_STATE_INPUT_REQUIRED, message, timestamp: new Date().toISOString() },
      metadata: undefined,
    }),
  );
}

/**
 * The turn paused on a gated tool call (ADR 0028): the task ends
 * input-required, saying what is to be approved, with a data part a client
 * can act on. The answer is the next message on the conversation.
 */
function publishApprovalRequest(eventBus: ExecutionEventBus, taskId: string, contextId: string, pending: PendingApproval): void {
  const message = statusMessage(
    taskId,
    contextId,
    `Approval needed: ${describeApproval(pending)}. Reply "approve" or "reject", or send the data part {"approval":{"id":"${pending.id}","approved":true|false}}.`,
  );
  message.parts.push({
    content: {
      $case: 'data',
      value: {
        type: 'approval_request',
        approval_id: pending.id,
        agent: pending.agent,
        tool: pending.tool,
        args: pending.args,
        // A call gated inside a delegated subagent: the agents from the turn's own down to the one that asked (ADR 0110).
        ...(pending.path ? { path: pending.path } : {}),
      },
    },
    metadata: undefined,
    filename: '',
    mediaType: 'application/json',
  });
  eventBus.publish(
    AgentEvent.statusUpdate({
      taskId,
      contextId,
      status: { state: TaskState.TASK_STATE_INPUT_REQUIRED, message, timestamp: new Date().toISOString() },
      metadata: undefined,
    }),
  );
}

/**
 * A call waits for an OAuth grant (ADR 0085): the task ends input-required,
 * naming the provider, with a data part carrying the authorization URL and
 * its state nonce. The person opens the URL; the server's callback stores
 * the grant; the next message on the conversation resumes the call. The
 * part carries no token, code or verifier. For a call inside a delegated
 * subagent it carries the agent path too (ADR 0118).
 */
function publishConsentRequest(eventBus: ExecutionEventBus, taskId: string, contextId: string, pending: PendingConsent): void {
  const message = statusMessage(
    taskId,
    contextId,
    `Authorization needed: ${describeConsent(pending)}. Open ${pending.authUri} to authorize, then send any message on this conversation to continue.`,
  );
  message.parts.push({
    content: {
      $case: 'data',
      value: {
        type: 'consent_request',
        consent_id: pending.id,
        agent: pending.agent,
        provider: pending.provider,
        authorization_url: pending.authUri,
        state: pending.state,
        scopes: pending.scopes,
        // A call paused inside a delegated subagent: the agents from the turn's own down to the one that asked (ADR 0118).
        ...(pending.path ? { path: pending.path } : {}),
      },
    },
    metadata: undefined,
    filename: '',
    mediaType: 'application/json',
  });
  eventBus.publish(
    AgentEvent.statusUpdate({
      taskId,
      contextId,
      status: { state: TaskState.TASK_STATE_INPUT_REQUIRED, message, timestamp: new Date().toISOString() },
      metadata: undefined,
    }),
  );
}

/**
 * The caller's answer to the open approval, from the raw A2A parts: a data
 * part `{ approval: { id, approved } }` naming that request, or the text
 * `approve` / `reject`. Anything else is not an answer.
 */
export function approvalAnswer(rawParts: unknown[], pending: PendingApproval): { approved: boolean } | undefined {
  for (const raw of rawParts) {
    const p = (raw ?? {}) as Record<string, any>;
    const data = p.content?.$case === 'data' ? p.content.value : p.kind === 'data' || (p.data !== undefined && p.kind === undefined) ? p.data : undefined;
    const a = data?.approval;
    if (a && a.id === pending.id && typeof a.approved === 'boolean') return { approved: a.approved };
    const text = p.content?.$case === 'text' ? p.content.value : typeof p.text === 'string' ? p.text : typeof raw === 'string' ? raw : undefined;
    const word = typeof text === 'string' ? text.trim().toLowerCase() : '';
    if (word === 'approve') return { approved: true };
    if (word === 'reject') return { approved: false };
  }
  return undefined;
}

/** The `code_runs` artifact: one `code_run` data part per run an attaching agent made (ADR 0137 item 3). */
function publishCodeRuns(eventBus: ExecutionEventBus, taskId: string, contextId: string, runs: ReadonlyArray<object>): void {
  eventBus.publish(
    AgentEvent.artifactUpdate({
      taskId,
      contextId,
      artifact: {
        artifactId: 'code_runs',
        name: 'code_runs',
        description: 'The code the answer rests on, and what it returned',
        parts: runs.map((run): Part => ({ content: { $case: 'data', value: run }, metadata: undefined, filename: '', mediaType: 'application/json' })),
        metadata: undefined,
        extensions: [],
      },
      append: false,
      lastChunk: true,
      metadata: undefined,
    }),
  );
}

/**
 * The `a2ui` artifact: one data part per chart an agent attached with
 * emit_visual, each an array of A2UI v1.0 messages (ADR 0172). The media type
 * is on the artifact as well as on each part, since the 0.3 REST and JSON-RPC
 * wire keeps an artifact's metadata and drops a part's.
 */
function publishVisuals(eventBus: ExecutionEventBus, taskId: string, contextId: string, visuals: ReadonlyArray<Visual>): void {
  eventBus.publish(
    AgentEvent.artifactUpdate({
      taskId,
      contextId,
      artifact: {
        artifactId: A2UI_ARTIFACT_ID,
        name: A2UI_ARTIFACT_ID,
        description: 'Visuals attached to the answer',
        parts: visuals.map((visual, i): Part => ({
          content: { $case: 'data', value: visualMessages(i + 1, visual.spec, visual.caption) },
          metadata: { mimeType: A2UI_MIME_TYPE },
          filename: '',
          mediaType: A2UI_MIME_TYPE,
        })),
        metadata: { mimeType: A2UI_MIME_TYPE, a2uiVersion: A2UI_VERSION },
        extensions: [],
      },
      append: false,
      lastChunk: true,
      metadata: undefined,
    }),
  );
}

function publishFinal(eventBus: ExecutionEventBus, taskId: string, contextId: string, state: FinalState, text?: string): void {
  eventBus.publish(
    AgentEvent.statusUpdate({
      taskId,
      contextId,
      status: {
        state: FINAL_STATE[state],
        message: text ? statusMessage(taskId, contextId, text) : undefined,
        timestamp: new Date().toISOString(),
      },
      metadata: undefined,
    }),
  );
}

/**
 * The answer as the model writes it, as chunks of one `answer` artifact:
 * the first chunk opens it, later ones append. A reset (the agent narrated,
 * then called a tool) replaces it with nothing. `finish` always replaces it
 * with the text the user actually receives and closes it (`lastChunk`), so
 * a relay fallback, a dispatch route or a failure never leaves a streamed
 * draft standing. The final status message carries the same text, so a
 * client that ignores artifacts sees no change.
 */
export function answerStream(eventBus: ExecutionEventBus, taskId: string, contextId: string) {
  let open = false;
  const publish = (text: string, append: boolean, lastChunk: boolean) =>
    eventBus.publish(
      AgentEvent.artifactUpdate({
        taskId,
        contextId,
        artifact: { artifactId: 'answer', name: 'answer', description: '', parts: [textPart(text)], metadata: undefined, extensions: [] },
        append,
        lastChunk,
        metadata: undefined,
      }),
    );
  return {
    delta(text: string): void {
      publish(text, open, false);
      open = true;
    },
    reset(): void {
      if (open) publish('', false, false);
    },
    /** Closes the artifact with the authoritative text; a no-op if nothing streamed. */
    finish(text: string): void {
      if (open) publish(text, false, true);
      open = false;
    },
  };
}

export class SyndicateExecutor implements AgentExecutor {
  private readonly opts: ExecutorOptions;
  private configHash: string | undefined;
  /** The conversation store. */
  private readonly sessions: SessionService;
  /** Long-term memory, when the syndicate has it. */
  private readonly turnMemory: MemoryService | undefined;

  constructor(opts: ExecutorOptions) {
    this.opts = opts;
    this.sessions = opts.sessionService;
    this.turnMemory = opts.memoryService;
  }

  /** Provenance stamp for every turn this executor serves (lineage.ts). */
  configHashFor(): string {
    if (!this.configHash) {
      try {
        this.configHash = configDigest(this.opts.config, nestedLoader(this.opts.config));
      } catch {
        this.configHash = 'unhashable';
      }
    }
    return this.configHash;
  }

  async execute(requestContext: RequestContext, published: ExecutionEventBus): Promise<void> {
    const { config, log, warn } = this.opts;
    const message = requestContext.userMessage as any;
    const contextId = requestContext.contextId;
    const taskId = requestContext.taskId;
    const onTaskState = this.opts.onTaskState;
    const eventBus = onTaskState
      ? observeStates(published, (state) =>
          onTaskState({ taskId, contextId, state, syndicate: config.syndicate_name, agentId: this.opts.agentId ?? '', ...(traceId ? { traceId } : {}), at: Date.now() }),
        )
      : published;
    const short = taskId.slice(0, 8);
    let slot: AbortController | undefined;
    let releaseTurn: ReleaseTurnLock | null = null;
    const started = Date.now();
    const agentId = this.opts.agentId ?? '';
    // Reports the task once: to the task log and metrics, and its spend to
    // the policy. Never throws into the task.
    let reported = false;
    // The turn's trace (the last root span started: a dispatch turn's answer).
    let traceId: string | undefined;
    const report = async (
      ctx: A2AContext | undefined,
      status: TaskRecord['status'],
      reason: string | undefined,
      usage: TurnUsage = NO_USAGE,
    ): Promise<void> => {
      if (reported) return;
      reported = true;
      const scopeKey = ctx?.scopeKey ?? '';
      if (ctx && this.opts.policy?.record && status !== 'rejected') {
        try {
          await this.opts.policy.record({ caller: ctx.caller, scopeKey, agentId }, usage);
        } catch (err: unknown) {
          warn(`Usage not recorded for task ${short}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      try {
        this.opts.onTaskEnd?.({
          taskId,
          traceId,
          ...(ctx?.traceparent ? { callerTraceId: ctx.traceparent.split('-')[1] } : {}),
          agentId,
          syndicate: config.syndicate_name,
          caller: ctx?.caller,
          scopeHash: scopeKey ? createHash('sha256').update(scopeKey).digest('hex').slice(0, 12) : '',
          status,
          reason,
          durationMs: Date.now() - started,
          usage,
        });
      } catch {
        /* a broken log sink must not fail the task */
      }
      try {
        this.opts.onAudit?.({
          event: 'task.end',
          outcome: status,
          caller: ctx?.caller,
          scopeHash: scopeKey ? createHash('sha256').update(scopeKey).digest('hex').slice(0, 12) : undefined,
          sourceIp: ctx?.sourceIp,
          agentId,
          taskId,
          detail: { syndicate: config.syndicate_name, ...(reason ? { reason } : {}), ...(traceId ? { traceId } : {}), durationMs: Date.now() - started, llmCalls: usage.llmCalls },
        });
      } catch {
        /* nor a broken audit sink */
      }
    };
    let ctxForReport: A2AContext | undefined;

    try {
      // The first event must be the task itself (A2A 1.0 enforces it).
      eventBus.publish(
        AgentEvent.task({
          id: taskId,
          contextId,
          status: { state: TaskState.TASK_STATE_SUBMITTED, message: undefined, timestamp: new Date().toISOString() },
          artifacts: [],
          history: requestContext.userMessage ? [requestContext.userMessage] : [],
          metadata: undefined,
        }),
      );

      const ctx = requestContextStorage.getStore();
      if (!ctx) throw new Error('No authentication context available.');
      ctxForReport = ctx;

      const rawParts: unknown[] = message?.parts ?? message?.content ?? [];
      const mapped = a2aPartsToMessage(
        rawParts,
        this.opts.maxFileBytes ? { maxBytes: this.opts.maxFileBytes, support: attachmentSupport(this.opts.config.orchestrator?.model, { callerKey: !!ctx.apiKey }) } : undefined,
      );
      const refused = mapped.refused;
      let parts: MessagePart[] = mapped.parts;
      if (refused) {
        publishFinal(eventBus, taskId, contextId, 'rejected', refused);
        await report(ctx, 'rejected', 'input');
        return;
      }
      if (parts.length === 0) {
        publishFinal(eventBus, taskId, contextId, 'rejected', 'The message has no text.');
        await report(ctx, 'rejected', 'input');
        return;
      }

      // Policy (budgets) before a slot is taken: a refused caller never
      // holds capacity. A policy that throws refuses — fail closed.
      if (this.opts.policy?.admit) {
        let decision;
        try {
          decision = await this.opts.policy.admit({ caller: ctx.caller, scopeKey: ctx.scopeKey, agentId });
        } catch (err: unknown) {
          warn(`Policy check failed for task ${short}: ${err instanceof Error ? err.message : String(err)}`);
          decision = { ok: false as const, reason: 'The server could not check its usage limits; retry shortly.' };
        }
        if (!decision.ok) {
          warn(`Task ${short} rejected by policy — ${decision.reason}`);
          publishFinal(eventBus, taskId, contextId, 'rejected', decision.reason);
          await report(ctx, 'rejected', 'policy');
          return;
        }
      }

      const who = { scopeKey: ctx.scopeKey, caller: ctx.caller };
      slot = this.opts.limiter.acquire(taskId, who);
      if (!slot) {
        const why = this.opts.limiter.refusal(who) ?? 'The server is at capacity; retry shortly.';
        warn(`Task ${short} rejected — ${why}`);
        publishFinal(eventBus, taskId, contextId, 'rejected', why);
        await report(ctx, 'rejected', 'capacity');
        return;
      }

      const userId = ctx.scopeKey;
      // Stored under the syndicate's memory namespace when it declares one
      // (ADR 0020), else the name every syndicate shared before.
      const appName = config.memory_namespace || A2A_APP_NAME;

      // One turn at a time per conversation: a second one waits for the
      // first, then is refused rather than interleaving its events.
      if (this.opts.turnLock) {
        releaseTurn = await this.opts.turnLock(turnLockKey(appName, ctx.scopeKey, contextId), {
          waitMs: this.opts.turnLockWaitMs ?? 30_000,
          signal: slot.signal,
        });
        if (!releaseTurn && slot.signal.aborted) {
          // Canceled while waiting its turn (here or through another instance).
          log(`✗ Task ${short} canceled before it started`);
          publishFinal(eventBus, taskId, contextId, 'canceled', 'The task was canceled.');
          await report(ctx, 'canceled', 'canceled');
          return;
        }
        if (!releaseTurn) {
          const why = 'Another turn on this conversation is still running; send this again when it finishes.';
          warn(`Task ${short} rejected — conversation busy`);
          publishFinal(eventBus, taskId, contextId, 'rejected', why);
          await report(ctx, 'rejected', 'busy');
          return;
        }
      }

      log(`─── Task ${short} | ${config.syndicate_name}`);

      // Approvals (ADR 0028): while a gated call waits, a message is its
      // answer, or the request is repeated without spending a model call.
      // A call gated inside a delegated subagent waits below an open call
      // (ADR 0110), wherever the gate is declared, so a syndicate that
      // delegates is read too.
      // A workflow's node that is a nested workflow, and a dispatch route that is one, pause on their walk's gates
      // wherever those are declared (ADR 0119), so every workflow, and every syndicate that delegates or routes, is read.
      const workflow = isWorkflowSyndicate(config);
      const delegates = !workflow && !!config.subagents?.length;
      if (declaresApprovals(config) || delegates || workflow) {
        const session = await this.sessions.get({ appName, userId, sessionId: contextId });
        // The stored Event JSON (ADR 0052), read as TurnEvents.
        const events = session?.events ?? [];
        const key = { sessions: this.sessions, userId, sessionId: contextId, appName };
        const own = declaresApprovals(config) || workflow ? pendingApproval(events) : undefined;
        const pending =
          (own && workflow ? await deepestPause(key, own) : own) ??
          (delegates ? ((await routePause(key, events))?.approval ?? (await delegatedPauses(key, events))[0]?.approval) : undefined);
        if (pending) {
          const answer = approvalAnswer(rawParts, pending);
          if (!answer) {
            log(`⏸ Task ${short}: approval ${pending.id.slice(0, 12)} still waiting — request repeated`);
            publishApprovalRequest(eventBus, taskId, contextId, pending);
            await report(ctx, 'input-required', 'approval');
            return;
          }
          parts = [approvalResponsePart(pending.id, answer.approved) as MessagePart];
        }
      }

      const stream = this.opts.streamText ? answerStream(eventBus, taskId, contextId) : undefined;
      const result = await runSyndicateTurn({
        config,
        parts,
        appName,
        userId,
        sessionId: contextId,
        sessionService: this.sessions,
        memoryService: this.turnMemory,
        compile: this.opts.compileFor(ctx),
        signal: slot.signal,
        deadlineMs: this.opts.taskTimeoutMs,
        ...(this.opts.toolCredentials ? { toolCredentials: this.opts.toolCredentials } : {}),
        streaming: !!stream,
        trace: {
          taskId,
          configHash: this.configHashFor(),
          attributes: { ...surfaceAttributes(ctx), ...requestMetaAttributes(ctx, message?.metadata, config, warn) },
          traceparent: ctx.traceparent,
          onSpanStart: (ids) => {
            traceId = ids.traceId;
          },
        },
        events: {
          onProgress: (text) => publishWorking(eventBus, taskId, contextId, text),
          ...(stream ? { onTextDelta: (t: string) => stream.delta(t), onTextReset: () => stream.reset() } : {}),
          log,
          warn,
        },
      });
      // Close the streamed draft before the final status, with what the user
      // actually receives (empty on cancel or failure).
      stream?.finish(result.status === 'completed' ? result.text : '');
      log(`Session: ${result.resumedSession ? 'resumed' : 'new'} — context ${contextId.slice(0, 8)}`);

      const u = result.usage;
      const spent = `${u.llmCalls} model call(s), ${(u.inputTokens + u.outputTokens + u.thinkingTokens).toLocaleString('en-US')} tokens`;
      if (result.status === 'canceled') {
        log(`✗ Task ${short} canceled after ${spent}`);
        publishFinal(eventBus, taskId, contextId, 'canceled', 'The task was canceled.');
        await report(ctx, 'canceled', result.stopReason, u);
        return;
      }
      if (result.status === 'input-required' && result.approval) {
        log(`⏸ Task ${short} waiting for approval of ${result.approval.tool} after ${spent}`);
        publishApprovalRequest(eventBus, taskId, contextId, result.approval);
        await report(ctx, 'input-required', 'approval', u);
        return;
      }
      if (result.status === 'input-required' && result.consent) {
        log(`⏸ Task ${short} waiting for ${result.consent.provider} authorization after ${spent}`);
        publishConsentRequest(eventBus, taskId, contextId, result.consent);
        await report(ctx, 'input-required', 'consent', u);
        return;
      }
      if (result.status === 'input-required' && result.input) {
        log(`⏸ Task ${short} waiting for input from ${result.input.node} after ${spent}`);
        publishInputRequest(eventBus, taskId, contextId, result.input);
        await report(ctx, 'input-required', 'input', u);
        return;
      }
      if (result.status === 'failed') {
        warn(`✗ Task ${short} failed [${result.error?.code}] after ${spent}`);
        publishFinal(eventBus, taskId, contextId, 'failed', describeFailedTurn(result));
        await report(ctx, 'failed', result.error?.code, u);
        return;
      }

      log(`✓ Task ${short} complete — ${result.text.length.toLocaleString()} chars, ${spent}`);
      // run_code's attach (ADR 0137): the code an answer rests on, and its result, as data parts beside it.
      if (result.codeRuns?.length) publishCodeRuns(eventBus, taskId, contextId, result.codeRuns);
      // emit_visual (ADR 0172): the charts, only for a client whose message declared a renderer for them.
      if (result.visuals?.length && a2uiVisualsEnabled() && rendersVisuals(message?.metadata)) publishVisuals(eventBus, taskId, contextId, result.visuals);
      publishFinal(eventBus, taskId, contextId, 'completed', result.text || undefined);
      await report(ctx, 'completed', undefined, u);

      // Long-term memory: there is no "session end" on a server, so ingest
      // after every completed task. Runs AFTER the final publish, so it never
      // delays the reply, and a failure here never fails the task.
      if (this.turnMemory) {
        try {
          await ingestTurnMemory({
            memoryService: this.turnMemory,
            sessionService: this.sessions,
            appName,
            userId,
            sessionId: contextId,
            extractionRules: config.memory_extraction_rules,
            extractionModel: config.memory_extraction_model,
          });
        } catch (memErr: unknown) {
          warn(`Memory ingestion failed (reply already delivered): ${memErr instanceof Error ? memErr.message : String(memErr)}`);
        }
      }
    } catch (error: any) {
      warn(`Exception on task ${short}: ${error?.message ?? String(error)}`);
      publishFinal(
        eventBus,
        taskId,
        contextId,
        'failed',
        'Internal Error: the request could not be completed. See server logs for details.',
      );
      await report(ctxForReport, 'failed', 'INTERNAL');
    } finally {
      if (releaseTurn) {
        await releaseTurn().catch((err: unknown) =>
          warn(`Turn lock not released for task ${short}: ${err instanceof Error ? err.message : String(err)}`),
        );
      }
      if (slot) this.opts.limiter.release(taskId);
      eventBus.finished();
    }
  }

  /**
   * Aborts the task's run; `execute` then publishes the `canceled` status.
   * The SDK calls this only on the instance whose event bus carries the
   * task. A cancel reaching another instance is written to the task store
   * (PostgresTaskStore records the request) and reaches the run through
   * the lease heartbeat in lib/a2a/app.ts, which calls the limiter directly.
   */
  async cancelTask(taskId: string): Promise<void> {
    if (this.opts.limiter.cancel(taskId)) this.opts.log(`Cancel requested for task ${taskId.slice(0, 8)}`);
  }
}
