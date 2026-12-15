import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  createHmac,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
import { isValidHubId } from '../../hub/hub-credentials';

/**
 * Vigencia de una sesión de visitante (20 minutos). Se renueva abriendo otra
 * sesión con el mismo QR; si además se presenta el token vigente, la nueva
 * conserva el `visitorId` (ver `VisitorSessionService.open`).
 */
export const VISITOR_SESSION_TTL_MS = 20 * 60_000;

/** Header HTTP con la sesión de visitante (no `Authorization`: no se mezcla con la sesión humana). */
export const VISITOR_TOKEN_HEADER = 'x-visitor-token';

/** Etiqueta de contexto de la derivación de la clave de firma (HKDF `info`). */
export const VISITOR_SESSION_KEY_LABEL = 'vigilia.visitor-session.v1';

const TOKEN_PREFIX = 'vt1';
const MAX_TOKEN_LENGTH = 1024;
/** Margen para un reloj levemente adelantado entre instancias. */
const MAX_EXP_SKEW_SECONDS = 60;

const BASE64URL = /^[A-Za-z0-9_-]+$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** `randomBytes(16)` en base64url: 22 caracteres. */
const ID_16_BYTES = /^[A-Za-z0-9_-]{22}$/;

/** Contenido firmado de una sesión de visitante (mínimo necesario). */
export interface VisitorSessionClaims {
  /** Versión del formato. */
  v: 1;
  hubId: string;
  organizationId: string;
  /** Identificador aleatorio de ESTE celular/sesión (no de una persona). */
  visitorId: string;
  /** Huella del `publicAccessToken` vigente al abrir la sesión. */
  tokenFingerprint: string;
  /** Vencimiento, en segundos epoch. */
  exp: number;
}

export interface IssuedVisitorSession {
  token: string;
  visitorId: string;
  expiresAt: Date;
}

function readClaims(value: unknown): VisitorSessionClaims | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const raw = value as Record<string, unknown>;
  const { v, hubId, organizationId, visitorId, tokenFingerprint, exp } = raw;
  if (
    v !== 1 ||
    typeof hubId !== 'string' ||
    !isValidHubId(hubId) ||
    typeof organizationId !== 'string' ||
    !UUID.test(organizationId) ||
    typeof visitorId !== 'string' ||
    !ID_16_BYTES.test(visitorId) ||
    typeof tokenFingerprint !== 'string' ||
    !ID_16_BYTES.test(tokenFingerprint) ||
    typeof exp !== 'number' ||
    !Number.isInteger(exp)
  ) {
    return null;
  }
  return { v, hubId, organizationId, visitorId, tokenFingerprint, exp };
}

/**
 * Emisión y verificación de la sesión de visitante: token firmado propio, sin
 * estado, `vt1.<claims base64url>.<HMAC-SHA256 base64url>`.
 *
 * La clave de firma NO es una variable de entorno nueva: se DERIVA con HKDF
 * (SHA-256) desde `BETTER_AUTH_SECRET` (que el backend ya exige) y la etiqueta
 * fija `vigilia.visitor-session.v1`, así que no se puede reutilizar para nada
 * más ni a la inversa. La firma se compara con `timingSafeEqual`. Rotar
 * `BETTER_AUTH_SECRET` invalida todas las sesiones (duran 20 min).
 *
 * La huella (`tokenFingerprint`) es un HMAC del `publicAccessToken` con la
 * misma clave y separación de dominio: no revela el token, y cambia al rotarlo,
 * lo que corta las sesiones previas al instante (ver `VisitorSessionGuard`).
 */
@Injectable()
export class VisitorSessionTokens {
  private readonly key: Buffer;

  constructor(config: ConfigService) {
    const secret = config.get<string>('BETTER_AUTH_SECRET');
    if (!secret) {
      throw new Error(
        'BETTER_AUTH_SECRET es necesaria para firmar las sesiones de visitante',
      );
    }
    this.key = Buffer.from(
      hkdfSync('sha256', secret, '', VISITOR_SESSION_KEY_LABEL, 32),
    );
  }

  /** Huella corta (16 bytes, base64url) de un `publicAccessToken`. */
  fingerprintOf(accessToken: string): string {
    return createHmac('sha256', this.key)
      .update(`fingerprint\0${accessToken}`, 'utf8')
      .digest()
      .subarray(0, 16)
      .toString('base64url');
  }

  issue(
    params: {
      hubId: string;
      organizationId: string;
      accessToken: string;
      /**
       * Renewal only: the `visitorId` of a token this server already verified.
       * Never a value chosen by the client in clear.
       */
      visitorId?: string;
    },
    now: number = Date.now(),
  ): IssuedVisitorSession {
    const visitorId =
      params.visitorId !== undefined && ID_16_BYTES.test(params.visitorId)
        ? params.visitorId
        : randomBytes(16).toString('base64url');
    const exp = Math.floor((now + VISITOR_SESSION_TTL_MS) / 1000);
    const claims: VisitorSessionClaims = {
      v: 1,
      hubId: params.hubId,
      organizationId: params.organizationId,
      visitorId,
      tokenFingerprint: this.fingerprintOf(params.accessToken),
      exp,
    };
    const payload = Buffer.from(JSON.stringify(claims), 'utf8').toString(
      'base64url',
    );
    const signingInput = `${TOKEN_PREFIX}.${payload}`;
    return {
      token: `${signingInput}.${this.sign(signingInput).toString('base64url')}`,
      visitorId,
      expiresAt: new Date(exp * 1000),
    };
  }

  /** Claims si la firma y el vencimiento son válidos; `null` en cualquier otro caso. */
  verify(token: string, now: number = Date.now()): VisitorSessionClaims | null {
    if (token.length === 0 || token.length > MAX_TOKEN_LENGTH) {
      return null;
    }
    const parts = token.split('.');
    if (parts.length !== 3 || parts[0] !== TOKEN_PREFIX) {
      return null;
    }
    const [, payload, signature] = parts;
    if (!BASE64URL.test(payload) || !BASE64URL.test(signature)) {
      return null;
    }

    const expected = this.sign(`${TOKEN_PREFIX}.${payload}`);
    const provided = Buffer.from(signature, 'base64url');
    if (
      provided.length !== expected.length ||
      !timingSafeEqual(provided, expected)
    ) {
      return null;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    } catch {
      return null;
    }
    const claims = readClaims(parsed);
    if (!claims) {
      return null;
    }
    const nowSeconds = Math.floor(now / 1000);
    if (
      claims.exp <= nowSeconds ||
      claims.exp >
        nowSeconds + VISITOR_SESSION_TTL_MS / 1000 + MAX_EXP_SKEW_SECONDS
    ) {
      return null;
    }
    return claims;
  }

  private sign(signingInput: string): Buffer {
    return createHmac('sha256', this.key)
      .update(`token\0${signingInput}`, 'utf8')
      .digest();
  }
}
