import { createHmac } from 'crypto';
import { secretsMatch } from './mediamtx-credentials';

/**
 * Credentials of the direct visitor-resident call on MediaMTX
 * (docs/modulos/kiosco-voz-gpt-live.md, "Llamada directa con el residente").
 *
 * The backend proxies every WHIP/WHEP request of a direct call and
 * authenticates to MediaMTX with a credential minted for ONE path, ONE action
 * and a short validity:
 *  - user: `vigilia-call-<expiresAtSeconds>`;
 *  - password: `HMAC-SHA256(MEDIAMTX_AUTH_SECRET, "direct-call:<path>:<action>:<expiresAtSeconds>")`
 *    in lowercase hex.
 * The `direct-call:` prefix separates this derivation from any other use of the
 * shared secret. The browser never sees these values (only the backend talks to
 * MediaMTX). `MediamtxAuthService` also checks that the call is still live.
 */

/** Prefix of the Basic user of a direct-call credential (`<prefix><expiresAtSeconds>`). */
export const DIRECT_CALL_MEDIAMTX_USER_PREFIX = 'vigilia-call-';

/** Validity of a minted credential (the request is forwarded right away). */
export const DIRECT_CALL_CREDENTIAL_TTL_SECONDS = 60;

/** A credential further in the future than this is rejected (clock abuse). */
const MAX_FUTURE_SECONDS = DIRECT_CALL_CREDENTIAL_TTL_SECONDS + 5;

/** MediaMTX actions a direct-call credential can grant. */
export type DirectCallMediamtxAction = 'publish' | 'read';

const CALL_PATH_PATTERN =
  /^call\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/(visitor|resident)$/;

/** Parsed `call/<callId>/<side>` path. */
export interface DirectCallPath {
  callId: string;
  side: 'visitor' | 'resident';
}

/** MediaMTX path of one side of a direct call. */
export function directCallPath(
  callId: string,
  side: 'visitor' | 'resident',
): string {
  return `call/${callId}/${side}`;
}

/** `call/<uuid>/<side>` (lowercase uuid) or `null`. */
export function parseDirectCallPath(path: string): DirectCallPath | null {
  const match = CALL_PATH_PATTERN.exec(path);
  if (!match) {
    return null;
  }
  const side = match[2] === 'visitor' ? 'visitor' : 'resident';
  return { callId: match[1], side };
}

/** Is `path` inside the namespace reserved for direct calls (`call/...`)? */
export function isDirectCallNamespace(path: string): boolean {
  return path === 'call' || path.startsWith('call/');
}

function directCallPassword(
  secret: string,
  path: string,
  action: DirectCallMediamtxAction,
  expiresAtSeconds: number,
): string {
  return createHmac('sha256', secret)
    .update(`direct-call:${path}:${action}:${expiresAtSeconds}`, 'utf8')
    .digest('hex');
}

/** Basic credential for one forward to MediaMTX. */
export interface DirectCallCredential {
  user: string;
  password: string;
}

export function mintDirectCallCredential(
  secret: string,
  path: string,
  action: DirectCallMediamtxAction,
  nowMs: number = Date.now(),
): DirectCallCredential {
  const expiresAtSeconds =
    Math.floor(nowMs / 1000) + DIRECT_CALL_CREDENTIAL_TTL_SECONDS;
  return {
    user: `${DIRECT_CALL_MEDIAMTX_USER_PREFIX}${expiresAtSeconds}`,
    password: directCallPassword(secret, path, action, expiresAtSeconds),
  };
}

/** `Authorization` header of a direct-call forward. */
export function directCallBasicAuthorization(
  credential: DirectCallCredential,
): string {
  const token = Buffer.from(
    `${credential.user}:${credential.password}`,
    'utf8',
  ).toString('base64');
  return `Basic ${token}`;
}

/** Why a direct-call credential was rejected (log only). */
export type DirectCallCredentialRejection = 'malformed' | 'expired' | 'bad';

/**
 * Verifies a credential presented to MediaMTX for `path` and `action`. The
 * HMAC comparison always runs (constant time), also for an expired or
 * malformed user, so timing does not tell the cases apart.
 */
export function verifyDirectCallCredential(
  secret: string,
  input: {
    user: string;
    password: string;
    path: string;
    action: DirectCallMediamtxAction;
  },
  nowMs: number = Date.now(),
): { valid: true } | { valid: false; reason: DirectCallCredentialRejection } {
  const suffix = input.user.startsWith(DIRECT_CALL_MEDIAMTX_USER_PREFIX)
    ? input.user.slice(DIRECT_CALL_MEDIAMTX_USER_PREFIX.length)
    : '';
  const expiresAtSeconds = /^[0-9]{1,12}$/.test(suffix)
    ? Number.parseInt(suffix, 10)
    : 0;
  const expected = directCallPassword(
    secret,
    input.path,
    input.action,
    expiresAtSeconds,
  );
  const matches = secretsMatch(input.password, expected);
  if (expiresAtSeconds === 0) {
    return { valid: false, reason: 'malformed' };
  }
  const nowSeconds = Math.floor(nowMs / 1000);
  if (
    expiresAtSeconds < nowSeconds ||
    expiresAtSeconds > nowSeconds + MAX_FUTURE_SECONDS
  ) {
    return { valid: false, reason: 'expired' };
  }
  return matches ? { valid: true } : { valid: false, reason: 'bad' };
}
