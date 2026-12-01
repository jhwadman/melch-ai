/**
 * lib/chatgpt/oauth.ts — OpenAI's Sign in with ChatGPT, plan-usage flow, for a
 * local app (ADR 0126).
 *
 * Implemented from OpenAI's documentation of the flow for open-source apps
 * that run on the user's machine:
 *   https://developers.openai.com/siwc/token-sharing-open-source
 *   https://developers.openai.com/siwc/token-sharing-open-source/sign-in
 *   https://developers.openai.com/siwc/token-sharing-open-source/profiles-and-sessions
 *   https://developers.openai.com/siwc/token-sharing-open-source/token-reference
 *   https://developers.openai.com/siwc/token-sharing-open-source/errors-and-recovery
 *
 * THE FLOW: an authorization-code grant with PKCE (S256), a fresh state and
 * nonce per attempt, and a loopback redirect on http://127.0.0.1:<port>/auth/callback.
 * The app registers itself dynamically: the first authorization sends
 * `client_id=dynamic_agent_client` with an `agent_name_hint`, and the callback
 * returns the client id OpenAI issued, which is kept for every later sign-in
 * and refresh. No client secret, no pre-registration, and never another
 * app's client id or stored token. The token request names the resource
 * `https://api.openai.com/v1`; the ID token is verified (signature against
 * the issuer's JWKS, iss, aud = the issued client id, exp, nonce) before
 * anything is saved, and the plan scope must be granted.
 *
 * TOKENS: an access token lasts an hour and the refresh token rotates on every
 * refresh. Refreshes are serialized through a lease file (lib/chatgpt/store.ts)
 * and an unusable refresh token clears the tokens and asks for a new sign-in.
 * No token is ever logged or put in an error message.
 *
 * WHO WINS: the file carries a lifecycle epoch. Every result is committed
 * through `commitAtEpoch`, which re-reads the file under a short lock and
 * writes only if the epoch the work started under still stands, so a sign-out
 * beats any sign-in or refresh still in flight.
 */

import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createRemoteJWKSet, customFetch, jwtVerify } from 'jose';

import { trimTrailingSlashes } from '../models/urls.ts';
import { PLAN_SCOPE, credentialEpoch, isSignedIn, readStoredSignIn } from './state.ts';
import type { StoredSignIn } from './state.ts';
import { commitAtEpoch, withRefreshLease, withSignInLock, withoutTokens, writeStoredSignIn } from './store.ts';

export const OPENAI_AUTH_ISSUER = 'https://auth.openai.com';
/** The resource the tokens are for: the public API, where the Responses endpoint lives. */
export const OPENAI_API_RESOURCE = 'https://api.openai.com/v1';
export const SIGNIN_SCOPES = `openid profile email offline_access resource.invoke ${PLAN_SCOPE}`;
export const CALLBACK_PATH = '/auth/callback';
/** The client id an app sends before OpenAI has issued it one. */
export const DYNAMIC_CLIENT_ID = 'dynamic_agent_client';
export const APP_NAME = 'Melchizedek';

/** Refresh error codes after which the refresh token is unusable (errors-and-recovery). */
const UNUSABLE_REFRESH = new Set([
  'invalid_grant',
  'invalid_refresh_token',
  'token_expired',
  'refresh_token_expired',
  'refresh_token_invalidated',
  'refresh_token_reused',
]);

/**
 * Callback error codes that mean the consent page refused or the person
 * stopped there: OpenAI's page for a plan or workspace without plan usage for
 * apps offers no way on, so leaving it is the usual way these arrive.
 */
const REFUSED_AT_CONSENT = new Set(['access_denied', 'unauthorized_client', 'consent_required', 'interaction_required']);

/** One line for a sign-in OpenAI refused at the consent page or the code exchange. */
const signInRefused = (code: string) =>
  `ChatGPT refused the sign-in (${code}); the most common cause is a ChatGPT plan or workspace that does not include plan usage for apps. Retry with \`npm run setup -- --chatgpt-signin\` (\`npx melchizedek-agents setup --chatgpt-signin\` from an installed package).`;

/** A sign-in failure: a code for the program, a message for the person, never a token. */
export class SignInError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'SignInError';
    this.code = code;
  }
}

const cancelled = () => new SignInError('cancelled', 'The ChatGPT sign-in was cancelled.');

export interface OAuthOptions {
  /** The authorization server. Default https://auth.openai.com; an http issuer is accepted on loopback only (tests). */
  issuer?: string;
}

interface Discovery {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
  revocation_endpoint?: string;
}

function isLoopbackHost(host: string): boolean {
  return host === '127.0.0.1' || host === 'localhost' || host === '[::1]';
}

function issuerOf(opts: OAuthOptions): string {
  const issuer = trimTrailingSlashes(opts.issuer ?? OPENAI_AUTH_ISSUER);
  const u = new URL(issuer);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && isLoopbackHost(u.hostname))) {
    throw new SignInError('bad_issuer', 'The sign-in issuer must be https.');
  }
  return issuer;
}

/** A request's deadline, and the caller's cancel when there is one. */
const deadline = (ms: number, signal?: AbortSignal) => (signal ? AbortSignal.any([AbortSignal.timeout(ms), signal]) : AbortSignal.timeout(ms));

/** The issuer's OpenID configuration; every endpoint must be on the issuer's own origin. */
export async function discover(opts: OAuthOptions = {}, signal?: AbortSignal): Promise<Discovery> {
  const issuer = issuerOf(opts);
  let data: any;
  try {
    const res = await fetch(`${issuer}/.well-known/openid-configuration`, { redirect: 'error', signal: deadline(15_000, signal) });
    data = res.ok ? await res.json() : undefined;
  } catch {
    data = undefined;
  }
  if (!data || data.issuer !== issuer) throw new SignInError('discovery_failed', 'The ChatGPT sign-in configuration could not be read or verified.');
  const origin = new URL(issuer).origin;
  for (const key of ['authorization_endpoint', 'token_endpoint', 'jwks_uri', 'revocation_endpoint'] as const) {
    const v = data[key];
    if (v === undefined && key === 'revocation_endpoint') continue;
    if (typeof v !== 'string' || new URL(v).origin !== origin) {
      throw new SignInError('discovery_failed', 'The ChatGPT sign-in configuration names an endpoint off the issuer.');
    }
  }
  return data as Discovery;
}

const randomValue = () => randomBytes(32).toString('base64url');
export const pkceChallenge = (verifier: string) => createHash('sha256').update(verifier).digest('base64url');

/** A token-endpoint call: form-encoded, JSON back, the error code (never a token) on failure. */
async function tokenRequest(endpoint: string, form: Record<string, string>, signal?: AbortSignal): Promise<Record<string, unknown>> {
  let res: Response;
  try {
    res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams(form),
      redirect: 'error',
      signal: deadline(30_000, signal),
    });
  } catch {
    throw new SignInError('network_error', 'Could not reach the ChatGPT sign-in service.');
  }
  let data: any;
  try {
    data = await res.json();
  } catch {
    data = undefined;
  }
  if (!res.ok) {
    const raw = typeof data?.error === 'string' ? data.error : typeof data?.error?.code === 'string' ? data.error.code : `http_${res.status}`;
    const code = /^[a-z0-9_.-]{1,64}$/i.test(raw) ? raw : `http_${res.status}`;
    throw new SignInError(code, `The ChatGPT sign-in service refused the request (${code}).`);
  }
  if (!data || typeof data !== 'object') throw new SignInError('invalid_token_response', 'The ChatGPT sign-in service returned an unreadable token response.');
  return data;
}

/** An `earliest_refresh_at` as epoch milliseconds (seconds, milliseconds or an ISO date), when present. */
function epochMs(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return v < 1e12 ? v * 1000 : v;
  if (typeof v === 'string') {
    const t = Date.parse(v);
    return Number.isFinite(t) ? t : undefined;
  }
  return undefined;
}

/** The token fields a response carries, validated. */
function tokenFields(data: Record<string, unknown>, previousScopes?: string[]): Pick<StoredSignIn, 'accessToken' | 'refreshToken' | 'expiresAt' | 'earliestRefreshAt' | 'scopes'> {
  const scope = typeof data.scope === 'string' ? data.scope : previousScopes?.join(' ');
  if (typeof scope !== 'string') throw new SignInError('invalid_token_response', 'The ChatGPT sign-in service did not confirm the granted permissions.');
  const scopes = scope.split(' ').filter(Boolean);
  if (
    typeof data.access_token !== 'string' || !data.access_token ||
    typeof data.token_type !== 'string' || data.token_type.toLowerCase() !== 'bearer' ||
    typeof data.expires_in !== 'number' || !(data.expires_in > 0) ||
    typeof data.refresh_token !== 'string' || !data.refresh_token
  ) {
    throw new SignInError('invalid_token_response', 'The ChatGPT sign-in service returned incomplete credentials.');
  }
  const earliest = epochMs(data.earliest_refresh_at);
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    expiresAt: Date.now() + data.expires_in * 1000,
    ...(earliest !== undefined ? { earliestRefreshAt: earliest } : {}),
    scopes,
  };
}

/** Verify an ID token against the issuer's keys; the verified subject. */
async function verifyIdToken(idToken: unknown, d: Discovery, clientId: string, nonce?: string, signal?: AbortSignal): Promise<string> {
  if (typeof idToken !== 'string' || !idToken) throw new SignInError('invalid_id_token', 'The ChatGPT sign-in returned no verifiable identity.');
  try {
    // Cancelling reaches the key fetch; the signature check itself is local and short.
    const keys = createRemoteJWKSet(new URL(d.jwks_uri), signal ? { [customFetch]: (url, init) => fetch(url, { ...init, signal: AbortSignal.any([init.signal, signal]) }) } : {});
    const { payload } = await jwtVerify(idToken, keys, {
      issuer: d.issuer,
      audience: clientId,
      algorithms: ['RS256'],
      clockTolerance: 5,
      requiredClaims: ['iss', 'aud', 'exp', 'iat', 'sub'],
    });
    if (typeof payload.sub !== 'string' || !payload.sub) throw new Error('no subject');
    if (nonce !== undefined && payload.nonce !== nonce) throw new Error('nonce');
    if (payload.azp !== undefined && payload.azp !== clientId) throw new Error('azp');
    return payload.sub;
  } catch {
    throw new SignInError('invalid_id_token', 'The ChatGPT identity could not be verified. Sign in again.');
  }
}

// ── The loopback listener ────────────────────────────────────────────────────

const CLIENT_ID_SHAPE = /^[A-Za-z0-9_-]{1,200}$/;
const PAGE_HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
};
const page = (title: string, body: string) =>
  `<!doctype html><html lang="en"><meta charset="utf-8"><title>${title}</title><style>body{font:16px system-ui;max-width:32rem;margin:15vh auto;padding:24px}</style><h1>${title}</h1><p>${body}</p></html>`;

interface Callback {
  code: string;
  clientId: string;
}

interface Listener {
  redirectUri: string;
  result: Promise<Callback>;
  close: () => void;
}

/**
 * A one-shot listener on 127.0.0.1. A request with the wrong host, path,
 * method or state is refused (400 or 404) and does not end the wait: an
 * unrelated loopback request must not cancel a sign-in in progress.
 */
async function listen(port: number, state: string, savedClientId: string | undefined, timeoutMs: number, signal?: AbortSignal): Promise<Listener> {
  let settle!: (v: Callback | SignInError) => void;
  let done = false;
  const result = new Promise<Callback>((resolve, reject) => {
    settle = (v) => {
      if (done) return;
      done = true;
      if (v instanceof SignInError) reject(v);
      else resolve(v);
    };
  });
  result.catch(() => undefined);
  let bound = port;
  const expected = Buffer.from(state);

  const handler = (req: IncomingMessage, res: ServerResponse) => {
    let url: URL;
    try {
      url = new URL(req.url ?? '/', `http://127.0.0.1:${bound}`);
    } catch {
      res.writeHead(400).end();
      return;
    }
    if (done || req.method !== 'GET' || req.headers.host !== `127.0.0.1:${bound}` || url.pathname !== CALLBACK_PATH) {
      res.writeHead(404).end();
      return;
    }
    const states = url.searchParams.getAll('state');
    const got = Buffer.from(states[0] ?? '');
    if (states.length !== 1 || got.length !== expected.length || !timingSafeEqual(got, expected)) {
      res.writeHead(400, PAGE_HEADERS).end(page('Sign-in not recognized', 'This sign-in response does not match the one Melchizedek started. Return to the terminal and try again.'));
      return;
    }
    if (url.searchParams.has('error')) {
      res.writeHead(200, PAGE_HEADERS).end(page('Sign-in cancelled', 'You can close this tab and return to the terminal.'));
      const raw = url.searchParams.get('error') ?? '';
      const code = /^[a-z0-9_.-]{1,64}$/i.test(raw) ? raw : 'authorization_failed';
      settle(new SignInError(code, REFUSED_AT_CONSENT.has(code) ? signInRefused(code) : `ChatGPT did not authorize the sign-in (${code}).`));
      return;
    }
    const codes = url.searchParams.getAll('code');
    const ids = url.searchParams.getAll('client_id');
    const clientId = ids[0] ?? savedClientId;
    res.writeHead(200, PAGE_HEADERS).end(page('Return to the terminal', 'Melchizedek is finishing your ChatGPT sign-in. You can close this tab.'));
    if (
      codes.length !== 1 || !codes[0] || ids.length > 1 ||
      !clientId || !CLIENT_ID_SHAPE.test(clientId) || clientId === DYNAMIC_CLIENT_ID ||
      (savedClientId !== undefined && ids.length === 1 && ids[0] !== savedClientId)
    ) {
      settle(new SignInError('registration_incomplete', 'ChatGPT did not complete the app registration. Sign in again.'));
      return;
    }
    settle({ code: codes[0], clientId });
  };

  const server = createServer(handler);
  server.requestTimeout = 15_000;
  server.headersTimeout = 10_000;
  await new Promise<void>((resolve, reject) => {
    server.once('error', () => reject(new SignInError('callback_port_unavailable', `Port ${port} on 127.0.0.1 is unavailable for the sign-in callback; pass another with --port.`)));
    server.listen({ port, host: '127.0.0.1' }, () => {
      const a = server.address();
      if (a && typeof a !== 'string') bound = a.port;
      resolve();
    });
  });
  const timer = setTimeout(() => settle(new SignInError('timeout', 'The ChatGPT sign-in was not completed in time.')), timeoutMs);
  const abort = () => settle(cancelled());
  signal?.addEventListener('abort', abort, { once: true });
  const close = () => {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
    server.close();
    server.closeAllConnections();
  };
  return { redirectUri: `http://127.0.0.1:${bound}${CALLBACK_PATH}`, result, close };
}

/** Open a URL in the default browser, with no shell. */
export async function openInBrowser(url: string): Promise<void> {
  const [cmd, args] =
    process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]] : ['xdg-open', [url]];
  await new Promise<void>((resolve, reject) => {
    const child = spawn(cmd as string, args as string[], { stdio: 'ignore', shell: false });
    child.once('error', () => reject(new SignInError('browser_unavailable', 'The browser could not be opened; open the printed link yourself.')));
    child.once('exit', (code) => (code === 0 ? resolve() : reject(new SignInError('browser_unavailable', 'The browser could not be opened; open the printed link yourself.'))));
  });
}

// ── Sign in, refresh, sign out ───────────────────────────────────────────────

export interface SignInOptions extends OAuthOptions {
  /** The credential file (lib/chatgpt/state.ts signInFile). */
  file: string;
  /** The loopback port; 0 (the default) takes a free one. */
  port?: number;
  /** Opens the authorization URL; default the system browser. */
  openBrowser?: (url: string) => Promise<void>;
  /** Called with the authorization URL before the browser opens, so the person can open it themselves. */
  onUrl?: (url: string) => void;
  timeoutMs?: number;
  /** Cancels the attempt wherever it stands; a cancelled sign-in commits nothing and fails `cancelled`. */
  signal?: AbortSignal;
}

/** What a sign-in reports: never a token. */
export interface SignInResult {
  subject: string;
  scopes: string[];
  expiresAt: number;
  planUsage: boolean;
  /** The credential's lifecycle epoch after this sign-in. */
  epoch: number;
}

/**
 * The browser sign-in. Stores the host id first when no file exists yet, the
 * registration (host id, issued client id) before the code exchange, and the
 * tokens after the ID token verifies and the plan scope is confirmed, which
 * advances the epoch. Nothing is held while the person is in the browser or
 * the network is answering; a result that was overtaken is discarded and the
 * sign-in fails `superseded`.
 */
export async function signIn(opts: SignInOptions): Promise<SignInResult> {
  const issuer = issuerOf(opts);
  if (opts.signal?.aborted) throw cancelled();
  try {
    return await attemptSignIn(opts, issuer);
  } catch (err) {
    // However far it got: a sign-in that was cancelled says so, whichever request the abort broke.
    if (opts.signal?.aborted) throw cancelled();
    throw err;
  }
}

async function attemptSignIn(opts: SignInOptions, issuer: string): Promise<SignInResult> {
  // The epoch this attempt answers to, read before anything slow. OpenAI asks
  // for the host id to be chosen and persisted before the first sign-in, so a
  // timed-out or cancelled attempt does not send a new one next time; it also
  // means a sign-out always has a file to advance. A stored registration is kept.
  const start = await withSignInLock(opts.file, async () => {
    const held = readStoredSignIn(opts.file);
    if (held) return held;
    const created: StoredSignIn = { version: 1, issuer, hostId: `urn:uuid:${randomUUID()}` };
    writeStoredSignIn(opts.file, created);
    return created;
  });
  const epoch = credentialEpoch(start);
  const d = await discover({ issuer }, opts.signal);
  const sameIssuer = start.issuer === issuer;
  const hostId = start.hostId;
  const savedClientId = sameIssuer ? start.clientId : undefined;

  // Every write this attempt makes goes through here: merged into what the
  // file holds now, and only while the attempt is neither stale nor cancelled.
  const commit = (build: (current: StoredSignIn) => StoredSignIn) =>
    commitAtEpoch(opts.file, epoch, (current) => {
      if (opts.signal?.aborted) throw cancelled();
      return build(current);
    });
  let discardMinted: (() => Promise<void>) | undefined;

  const state = randomValue();
  const nonce = randomValue();
  const verifier = randomValue();
  const listener = await listen(opts.port ?? 0, state, savedClientId, opts.timeoutMs ?? 5 * 60_000, opts.signal);
  try {
    const auth = new URL(d.authorization_endpoint);
    auth.search = new URLSearchParams({
      client_id: savedClientId ?? DYNAMIC_CLIENT_ID,
      response_type: 'code',
      redirect_uri: listener.redirectUri,
      scope: SIGNIN_SCOPES,
      resource: OPENAI_API_RESOURCE,
      state,
      nonce,
      code_challenge_method: 'S256',
      code_challenge: pkceChallenge(verifier),
      ext_agent_host_id: hostId,
      ...(savedClientId ? {} : { agent_name_hint: APP_NAME }),
    }).toString();
    opts.onUrl?.(auth.toString());
    await (opts.openBrowser ?? openInBrowser)(auth.toString()).catch((err) => {
      // The printed link still works; only a cancelled sign-in ends here.
      if (!(err instanceof SignInError) || err.code !== 'browser_unavailable') throw err;
    });
    const cb = await listener.result;

    // Keep the issued registration even if the one-time code fails below.
    const registered = await commit((current) =>
      current.issuer === issuer
        ? { ...current, clientId: cb.clientId }
        : { version: 1, issuer, hostId, clientId: cb.clientId, ...(current.epoch !== undefined ? { epoch: current.epoch } : {}) },
    );
    if (!registered) throw superseded();

    let data: Record<string, unknown>;
    try {
      data = await tokenRequest(d.token_endpoint, {
        grant_type: 'authorization_code',
        client_id: cb.clientId,
        code: cb.code,
        code_verifier: verifier,
        redirect_uri: listener.redirectUri,
        resource: OPENAI_API_RESOURCE,
      }, opts.signal);
    } catch (err) {
      // OpenAI's consent page refuses a plan or workspace without plan usage
      // for apps, and the exchange then answers invalid_grant.
      if (err instanceof SignInError && err.code === 'invalid_grant') throw new SignInError('invalid_grant', signInRefused('invalid_grant'));
      throw err;
    }
    const minted = typeof data.refresh_token === 'string' ? data.refresh_token : undefined;
    discardMinted = () => revokeDiscarded(opts.file, d, cb.clientId, minted);
    const subject = await verifyIdToken(data.id_token, d, cb.clientId, nonce, opts.signal);
    const fields = tokenFields(data);
    const planUsage = fields.scopes!.includes(PLAN_SCOPE);
    if (!planUsage) {
      throw new SignInError('plan_not_granted', 'The sign-in did not grant use of your ChatGPT plan; sign in again and allow it.');
    }
    const committed = await commit((current) => ({ ...withoutTokens(current), issuer, clientId: cb.clientId, subject, ...fields, savedAt: new Date().toISOString(), epoch: epoch + 1 }));
    if (!committed) throw superseded();
    discardMinted = undefined;
    return { subject, scopes: fields.scopes!, expiresAt: fields.expiresAt!, planUsage, epoch: epoch + 1 };
  } catch (err) {
    if (opts.signal?.aborted || (err instanceof SignInError && err.code === 'superseded')) await discardMinted?.();
    throw err;
  } finally {
    listener.close();
  }
}

/** Post a refresh token to the issuer's revocation endpoint; true once it confirms. */
async function revokeAtIssuer(endpoint: string, refreshToken: string, clientId: string, attempts: number): Promise<boolean> {
  for (let attempt = 0; attempt < attempts; attempt++) {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: refreshToken, token_type_hint: 'refresh_token', client_id: clientId }),
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    }).catch(() => undefined);
    await res?.body?.cancel().catch(() => undefined);
    if (res?.status === 200) return true;
    if (res && res.status < 500) break;
  }
  return false;
}

/**
 * A freshly issued refresh token nobody will keep. With no tokens left in the
 * file a sign-out won, and the issuer should not go on honoring this one; with
 * tokens there it belongs to a newer session's account, and an issuer may
 * revoke per client and account, so it is simply dropped.
 */
async function revokeDiscarded(file: string, d: Discovery, clientId: string, refreshToken: string | undefined): Promise<void> {
  try {
    if (!refreshToken || !d.revocation_endpoint || readStoredSignIn(file)?.refreshToken) return;
    await revokeAtIssuer(d.revocation_endpoint, refreshToken, clientId, 1);
  } catch {
    // Best effort: the result is already discarded locally.
  }
}

/** A result that lost to a sign-out or a newer sign-in. */
const superseded = () => new SignInError('superseded', 'A sign-out or a newer sign-in replaced this ChatGPT sign-in before it finished.');

/**
 * One refresh of the stored session; the caller holds the refresh lease.
 * Undefined when the result lost to a sign-out, a newer sign-in or another
 * rotation of the same session, and the file was left alone.
 */
async function refreshOnce(file: string, s: StoredSignIn, opts: OAuthOptions): Promise<StoredSignIn | undefined> {
  const issuer = issuerOf(opts);
  const epoch = credentialEpoch(s);
  const sameSession = (current: StoredSignIn) => current.refreshToken === s.refreshToken;
  if (s.issuer !== issuer || !s.clientId || !s.refreshToken) {
    throw new SignInError('not_signed_in', 'The stored ChatGPT sign-in cannot be refreshed here; sign in again.');
  }
  const d = await discover({ issuer });
  let data: Record<string, unknown>;
  try {
    data = await tokenRequest(d.token_endpoint, {
      grant_type: 'refresh_token',
      client_id: s.clientId,
      refresh_token: s.refreshToken,
      resource: OPENAI_API_RESOURCE,
    });
  } catch (err) {
    if (err instanceof SignInError && UNUSABLE_REFRESH.has(err.code)) {
      const cleared = await commitAtEpoch(file, epoch, (current) => (sameSession(current) ? withoutTokens(current) : undefined));
      if (!cleared) return undefined;
      throw new SignInError('signin_expired', 'Your ChatGPT sign-in has expired or was revoked; run `npx melchizedek-agents setup --chatgpt-signin` again.');
    }
    throw err;
  }
  const fields = tokenFields(data, s.scopes);
  if (data.id_token !== undefined) {
    const subject = await verifyIdToken(data.id_token, d, s.clientId);
    if (s.subject && subject !== s.subject) throw new SignInError('account_mismatch', 'The refreshed ChatGPT identity is a different account; sign in again.');
  }
  const next = await commitAtEpoch(file, epoch, (current) => (sameSession(current) ? { ...withoutTokens(current), ...fields, savedAt: new Date().toISOString() } : undefined));
  if (!next) await revokeDiscarded(file, d, s.clientId, fields.refreshToken);
  return next;
}

const SKEW_MS = 120_000;

export interface AccessTokenOptions extends OAuthOptions {
  now?: () => number;
}

/**
 * A usable access token from the credential file, refreshed when it is within
 * two minutes of expiry (and past `earliest_refresh_at`). Refreshes take the
 * refresh lease and re-read the file first, so a refresh another process just
 * made is used rather than repeated. A refresh that lost to a sign-out or a
 * newer sign-in stores nothing and the file is read again. A refresh takes no
 * cancel signal: once the issuer has rotated the token, dropping the answer
 * would end the session, so only a change of epoch stops one from landing.
 */
export async function freshAccessToken(file: string, opts: AccessTokenOptions = {}): Promise<string> {
  const now = opts.now ?? Date.now;
  const fresh = (s: StoredSignIn | undefined) => isSignedIn(s) && (s!.expiresAt ?? 0) - SKEW_MS > now();
  const notSignedIn = () => new SignInError('not_signed_in', `No ChatGPT sign-in is stored at ${file}; run \`npx melchizedek-agents setup --chatgpt-signin\`.`);
  const first = readStoredSignIn(file);
  if (!isSignedIn(first)) throw notSignedIn();
  if (fresh(first)) return first!.accessToken!;
  const token = await withRefreshLease(file, async () => {
    const s = readStoredSignIn(file);
    if (!isSignedIn(s)) throw notSignedIn();
    if (fresh(s)) return s!.accessToken!;
    const valid = (s!.expiresAt ?? 0) > now();
    if (valid && s!.earliestRefreshAt !== undefined && now() < s!.earliestRefreshAt) return s!.accessToken!;
    return (await refreshOnce(file, s!, opts))?.accessToken;
  });
  return token ?? freshAccessToken(file, opts);
}

/** What a sign-out reports: never a token. */
export interface SignOutResult {
  hadTokens: boolean;
  revoked: boolean;
  /** The credential's lifecycle epoch after this sign-out; 0 when nothing was stored. */
  epoch: number;
}

/**
 * Sign out: under the commit lock the epoch advances, so no sign-in or
 * refresh still in flight can commit, and the tokens leave the file (the host
 * id and issued client id stay, for the next sign-in). Only then is the
 * refresh token revoked at the issuer. `revoked: false` means the local
 * tokens are gone but the remote revocation was not confirmed: disconnect the
 * app in ChatGPT's settings.
 */
export async function signOut(file: string, opts: OAuthOptions = {}): Promise<SignOutResult> {
  if (!existsSync(file)) return { hadTokens: false, revoked: false, epoch: 0 };
  const { held, epoch } = await withSignInLock(file, async () => {
    const stored = readStoredSignIn(file);
    if (!stored) return { held: undefined, epoch: 0 };
    const advanced = credentialEpoch(stored) + 1;
    writeStoredSignIn(file, { ...withoutTokens(stored), epoch: advanced });
    return { held: stored, epoch: advanced };
  });
  if (!held?.refreshToken) return { hadTokens: false, revoked: false, epoch };
  let revoked = false;
  try {
    const d = await discover(opts);
    if (d.revocation_endpoint && held.clientId) revoked = await revokeAtIssuer(d.revocation_endpoint, held.refreshToken, held.clientId, 2);
  } catch {
    // The local tokens are gone either way.
  }
  return { hadTokens: true, revoked, epoch };
}
