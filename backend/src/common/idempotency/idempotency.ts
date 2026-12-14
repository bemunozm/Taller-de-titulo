import { createHash } from 'crypto';
import {
  BadRequestException,
  ConflictException,
  createParamDecorator,
  type ExecutionContext,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { AuditCaptureRequest } from '../../audit/audit-capture';

/** Cabecera HTTP opcional que identifica un intento de creación (en minúsculas, como la entrega Node). */
export const IDEMPOTENCY_KEY_HEADER = 'idempotency-key';

export const INVALID_IDEMPOTENCY_KEY_MESSAGE =
  'La clave de idempotencia no es válida.';

export const IDEMPOTENT_RECORD_DELETED_MESSAGE =
  'Esta solicitud ya se procesó y el registro fue eliminado.';

/** Repetición de una solicitud vencida: ya no se devuelve el registro ni se crea otro. */
export const IDEMPOTENT_REQUEST_EXPIRED_MESSAGE =
  'Esta solicitud ya se procesó.';

/** La misma clave llegó con otros datos que el primer intento. */
export const IDEMPOTENT_BODY_MISMATCH_MESSAGE =
  'Ya se guardó un registro con los datos del primer intento. Revisa tu lista y edítalo desde ahí.';

/**
 * Cuánto tiempo, desde que se creó el registro, una repetición con la misma
 * clave lo devuelve (24 h). Pasado ese plazo responde 409 y no crea otro.
 */
export const IDEMPOTENT_REPLAY_WINDOW_MS = 24 * 60 * 60 * 1000;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Quién repite qué: la clave solo vale para la persona que la envió (en su
 * condominio), así que la de otra persona nunca coincide.
 */
export interface IdempotencyContext {
  key: string;
  actorId: string;
}

/** Resultado de una creación idempotente: `replayed` = ya existía, no se creó nada. */
export interface IdempotentResult<T> {
  entity: T;
  replayed: boolean;
}

/**
 * Valor de la cabecera `Idempotency-Key`: `null` si no vino; en minúsculas si
 * es un UUID; 400 si viene con otra forma (vacía, repetida, no UUID).
 */
export function parseIdempotencyKey(raw: unknown): string | null {
  if (raw === undefined) {
    return null;
  }
  if (typeof raw !== 'string' || !UUID_PATTERN.test(raw.trim())) {
    throw new BadRequestException(INVALID_IDEMPOTENCY_KEY_MESSAGE);
  }
  return raw.trim().toLowerCase();
}

/** `@IdempotencyKey()`: la clave validada de la cabecera, o `null` si no vino. */
export const IdempotencyKey = createParamDecorator(
  (_data: unknown, context: ExecutionContext): string | null => {
    const request = context
      .switchToHttp()
      .getRequest<{ headers: Record<string, unknown> }>();
    return parseIdempotencyKey(request.headers[IDEMPOTENCY_KEY_HEADER]);
  },
);

/** Copia con las claves de cada objeto ordenadas y sin valores indefinidos (forma estable para hashear). */
function canonicalize(value: unknown): unknown {
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (value !== null && typeof value === 'object') {
    const source = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(source).sort()) {
      if (source[key] !== undefined) {
        sorted[key] = canonicalize(source[key]);
      }
    }
    return sorted;
  }
  return value;
}

/**
 * SHA-256 (hex, 64 caracteres) del cuerpo ya validado y transformado de la
 * creación: no depende del orden de las claves ni de los campos indefinidos.
 * Solo recibe lo que el cliente envía (el DTO), nunca datos que pone el servidor.
 */
export function hashIdempotentBody(body: unknown): string {
  return createHash('sha256')
    .update(JSON.stringify(canonicalize(body)))
    .digest('hex');
}

/** 409 si el registro se creó hace más de `IDEMPOTENT_REPLAY_WINDOW_MS`. */
export function assertReplayNotExpired(
  createdAt: Date,
  now: number = Date.now(),
): void {
  if (now - createdAt.getTime() > IDEMPOTENT_REPLAY_WINDOW_MS) {
    throw new ConflictException(IDEMPOTENT_REQUEST_EXPIRED_MESSAGE);
  }
}

/**
 * 422 si la repetición trae otros datos que el primer intento. Sin huella
 * guardada no hay con qué comparar y se acepta.
 */
export function assertSameBody(
  storedHash: string | null | undefined,
  bodyHash: string,
): void {
  if (storedHash && storedHash !== bodyHash) {
    throw new UnprocessableEntityException(IDEMPOTENT_BODY_MISMATCH_MESSAGE);
  }
}

/**
 * Una repetición no es una creación nueva: se pide a la auditoría que no la
 * registre (la ruta debe declarar `@Auditable({ allowSkip: true })`).
 */
export function skipAuditOnReplay(
  request: AuditCaptureRequest,
  result: IdempotentResult<unknown>,
): void {
  if (result.replayed) {
    request.auditSkip = true;
  }
}
