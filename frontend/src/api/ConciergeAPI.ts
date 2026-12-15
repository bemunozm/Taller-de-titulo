import { isAxiosError, type AxiosRequestConfig } from 'axios';
import api from '@/lib/axios';
import { KIOSK_VOICE_START_REQUEST_TIMEOUT_MS } from '@/helpers/kioskTimings';
import { syncServerClockFrom } from '@/helpers/serverClock';
import { kioskCredentialStore, type KioskCredential } from '@/services/kioskCredentialStore';

export interface ToolExecutionResponse {
  success: boolean;
  data?: unknown;
  error?: string;
}

/** `POST /concierge/voice/sessions` (voz gpt-live-1: el backend media el SDP). */
export interface StartVoiceSessionRequest {
  houseNumber: string;
  sdpOffer: string;
  socketId?: string;
}

export interface StartVoiceSessionResponse {
  sessionId: string;
  sdpAnswer: string;
  maxCallSeconds: number;
}

/** Motivo con el que el kiosko cierra la sesión de voz (`POST .../end`). */
export type VoiceEndReason = 'completed' | 'cancelled' | 'timeout';

export type VoiceCallEndReason = 'finalized' | 'timeout' | 'closed' | 'error';

/**
 * Payload del evento de socket `concierge:voice_event` (namespace `/hub`).
 * `tool_result.result` es `{ success, data, error }` (resultado de la tool en el servidor).
 */
export type ConciergeVoiceEvent =
  | { type: 'tool_result'; sessionId: string; tool: string; result: ToolExecutionResponse }
  | { type: 'awaiting_resident'; sessionId: string; waiting: boolean }
  | { type: 'call_ended'; sessionId: string; reason: VoiceCallEndReason };

export const CONCIERGE_VOICE_EVENT = 'concierge:voice_event';

const VOICE_END_REASONS: readonly string[] = ['finalized', 'timeout', 'closed', 'error'];

/** Valida el payload del socket: lo que no cumple el contrato se descarta. */
export function parseConciergeVoiceEvent(payload: unknown): ConciergeVoiceEvent | null {
  if (typeof payload !== 'object' || payload === null) {
    return null;
  }
  const event = payload as Record<string, unknown>;
  if (typeof event.sessionId !== 'string') {
    return null;
  }
  switch (event.type) {
    case 'tool_result': {
      const result = event.result;
      if (typeof event.tool !== 'string' || typeof result !== 'object' || result === null) {
        return null;
      }
      if (typeof (result as Record<string, unknown>).success !== 'boolean') {
        return null;
      }
      return {
        type: 'tool_result',
        sessionId: event.sessionId,
        tool: event.tool,
        result: result as ToolExecutionResponse,
      };
    }
    case 'awaiting_resident':
      return typeof event.waiting === 'boolean'
        ? { type: 'awaiting_resident', sessionId: event.sessionId, waiting: event.waiting }
        : null;
    case 'call_ended':
      return typeof event.reason === 'string' && VOICE_END_REASONS.includes(event.reason)
        ? { type: 'call_ended', sessionId: event.sessionId, reason: event.reason as VoiceCallEndReason }
        : null;
    default:
      return null;
  }
}

export type ResidentResponseStatus = 'pending' | 'approved' | 'denied';

/**
 * `POST /concierge/session/:id/status`. La llaman el residente (cookie) y el
 * kiosko (headers de hub, solo para su propia sesión). `active`/`reason` son
 * los campos previos a la P4; `visitId`, `residentResponse` y
 * `entryRegistered` los agrega la P4 (respaldo por polling del kiosko).
 * No trae datos del visitante: esos vienen en la notificación.
 *
 * Con `residentResponse: 'approved'`, `entryRegistered` es un valor persistido:
 * `null` = aún procesando, `true` = acceso efectivo (ingreso registrado y
 * apertura ordenada), `false` = definitivo (aprobada sin apertura).
 */
export interface SessionStatusResponse {
  active: boolean;
  reason?: string;
  visitId: string | null;
  residentResponse: ResidentResponseStatus | null;
  entryRegistered: boolean | null;
}

/** `POST /concierge/session/:id/respond` (solo sesión humana, P4). */
export interface RespondToVisitorResponse {
  success: boolean;
  message: string;
  entryRegistered: boolean;
}

/**
 * `GET /concierge/session/:id/request` (solo sesión humana): lo que necesita quien debe responder el
 * citófono para saber quién llama. Nunca trae RUT, teléfono ni motivo.
 */
export interface SessionRequestDetail {
  sessionId: string;
  visitId: string | null;
  /** `false`: ya se respondió o venció. */
  awaitingResponse: boolean;
  visitorName: string;
  /** Patente completa que declaró el visitante; `null` si no dio una. */
  plate: string | null;
  unitIdentifier: string | null;
  requestedAt: string | null;
  expiresAt: string | null;
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

/** Valida la respuesta del detalle de la solicitud; `null` si no sirve. */
export function parseSessionRequest(raw: unknown): SessionRequestDetail | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const data = raw as Record<string, unknown>;
  const sessionId = nonEmptyString(data.sessionId);
  if (!sessionId) return null;
  return {
    sessionId,
    visitId: nonEmptyString(data.visitId),
    awaitingResponse: data.awaitingResponse !== false,
    visitorName: nonEmptyString(data.visitorName) ?? 'Visitante',
    plate: nonEmptyString(data.plate),
    unitIdentifier: nonEmptyString(data.unitIdentifier),
    requestedAt: nonEmptyString(data.requestedAt),
    expiresAt: nonEmptyString(data.expiresAt),
  };
}

export type KioskDeviceType = 'physical-hub' | 'web-kiosk';

/** `GET /concierge/device` (solo `HubAuthGuard`). */
export interface KioskDeviceIdentity {
  hubId: string;
  type: KioskDeviceType;
  organizationId: string | null;
}

export type KioskQrAccess = 'pedestrian' | 'vehicular';

export type KioskQrDenialReason =
  | 'invalid'
  | 'not_yet_valid'
  | 'expired'
  | 'already_inside'
  | 'no_uses_left'
  | 'host_inactive';

/**
 * `POST /concierge/qr/redeem` (solo `web-kiosk`). Sin PII: ni nombre, ni
 * departamento, ni visita. `doorOpened: false` = el canje valió, pero la
 * apertura no llegó a ningún hub (se avisa a conserjería).
 */
export type KioskQrRedeemResult =
  | { status: 'granted'; access: KioskQrAccess; doorOpened: boolean }
  | { status: 'denied'; reason: KioskQrDenialReason }
  /** Demasiados códigos escritos mal seguidos: el teclado se pausa `retryAfterSeconds` (el QR sigue sirviendo). */
  | { status: 'denied'; reason: 'too_many_attempts'; retryAfterSeconds: number };

/** De dónde viene el código canjeado: leído por la cámara o escrito en el teclado del kiosko. */
export type KioskQrSource = 'camera' | 'typed';

/** Timeout de las requests del kiosko: sin red, el visitante no espera más que esto. */
export const KIOSK_REQUEST_TIMEOUT_MS = 10_000;

/** El kiosko intentó llamar al backend sin credencial emparejada. */
export class KioskNotPairedError extends Error {
  constructor() {
    super('El kiosko no está emparejado: ingresa la credencial del dispositivo.');
    this.name = 'KioskNotPairedError';
  }
}

/** `GET /concierge/device` respondió 2xx con un cuerpo que no cumple el contrato. */
export class UnexpectedDeviceResponseError extends Error {
  constructor() {
    super('Respuesta inesperada del servidor al validar el dispositivo.');
    this.name = 'UnexpectedDeviceResponseError';
  }
}

/** `POST /concierge/qr/redeem` respondió 2xx con un cuerpo que no cumple el contrato. */
export class UnexpectedQrRedeemResponseError extends Error {
  constructor() {
    super('Respuesta inesperada del servidor al canjear el código QR.');
    this.name = 'UnexpectedQrRedeemResponseError';
  }
}

const KIOSK_QR_DENIAL_REASONS: readonly string[] = [
  'invalid',
  'not_yet_valid',
  'expired',
  'already_inside',
  'no_uses_left',
  'host_inactive',
];

function isKioskQrRedeemResult(value: unknown): value is KioskQrRedeemResult {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const { status, access, doorOpened, reason, retryAfterSeconds } = value as Record<string, unknown>;
  if (status === 'granted') {
    return (access === 'pedestrian' || access === 'vehicular') && typeof doorOpened === 'boolean';
  }
  if (status !== 'denied' || typeof reason !== 'string') {
    return false;
  }
  if (reason === 'too_many_attempts') {
    return typeof retryAfterSeconds === 'number' && Number.isFinite(retryAfterSeconds) && retryAfterSeconds >= 0;
  }
  return KIOSK_QR_DENIAL_REASONS.includes(reason);
}

function isKioskDeviceIdentity(value: unknown): value is KioskDeviceIdentity {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const { hubId, type, organizationId } = value as Record<string, unknown>;
  return (
    typeof hubId === 'string' &&
    hubId !== '' &&
    (type === 'physical-hub' || type === 'web-kiosk') &&
    (organizationId === null || typeof organizationId === 'string')
  );
}

/**
 * Mismos headers que usa `vigilia-hub` (`X-Hub-Secret` + `X-Hub-Id`): el
 * backend enruta a `HubAuthGuard` cuando los recibe.
 */
function hubHeaders(credential: KioskCredential): Record<string, string> {
  return {
    'X-Hub-Id': credential.hubId,
    'X-Hub-Secret': credential.hubSecret,
  };
}

/**
 * Request del kiosko con la credencial emparejada (`kioskCredentialStore`).
 *
 * - `withCredentials: false`: el kiosko es un dispositivo; aunque haya una
 *   cookie de sesión humana en el navegador, no viaja con sus llamadas.
 * - Un 401 HTTP significa que el backend ya no acepta esa credencial (secret
 *   rotado, hub desactivado): se borra y la vista vuelve al emparejamiento.
 *   Solo los 401 HTTP; los errores de socket, de red y los timeouts nunca
 *   tocan la credencial.
 * - `timeout`: 10 s solo aquí; la instancia `api` compartida (administración)
 *   no lo tiene y no se toca.
 */
async function kioskRequest<T>(config: AxiosRequestConfig): Promise<T> {
  const credential = kioskCredentialStore.get();
  if (!credential) {
    throw new KioskNotPairedError();
  }

  try {
    const response = await api.request<T>({
      timeout: KIOSK_REQUEST_TIMEOUT_MS,
      ...config,
      headers: hubHeaders(credential),
      withCredentials: false,
    });
    return response.data;
  } catch (error) {
    if (isAxiosError(error) && error.response?.status === 401) {
      kioskCredentialStore.clearIfCurrent(credential, 'unauthorized');
    }
    throw error;
  }
}

function sessionPath(sessionId: string, action: string): string {
  return `/concierge/session/${encodeURIComponent(sessionId)}/${action}`;
}

/**
 * API del Conserje Digital.
 *
 * Dos clientes distintos:
 * - **Kiosko** (`DigitalConciergeView`, vista pública sin sesión humana):
 *   `startVoiceSession`, `endVoiceSession`,
 *   `getKioskSessionStatus`. Se autentica como dispositivo `web-kiosk` con la
 *   credencial emparejada en runtime (`kioskRequest`).
 * - **Residente** (cookie de better-auth vía la instancia compartida `api`):
 *   `checkSessionStatus`, `respondToVisitor`. `/respond` es solo humano.
 */
export class ConciergeAPI {
  /**
   * Valida una credencial candidata contra `GET /concierge/device`. Usa la
   * credencial recibida (aún no guardada), no la del store, y no borra nada
   * ante un 401: el emparejamiento decide qué mostrar.
   */
  static async getDeviceIdentity(credential: KioskCredential): Promise<KioskDeviceIdentity> {
    const response = await api.get<unknown>('/concierge/device', {
      headers: hubHeaders(credential),
      withCredentials: false,
      timeout: KIOSK_REQUEST_TIMEOUT_MS,
    });
    if (!isKioskDeviceIdentity(response.data)) {
      throw new UnexpectedDeviceResponseError();
    }
    return response.data;
  }

  /**
   * Latido del kiosko: `GET /concierge/device` con la credencial emparejada.
   * Solo importa si el backend responde; un 401 borra la credencial (como en
   * cualquier request del kiosko) y un error de red no toca nada.
   */
  static async pingDevice(): Promise<void> {
    await kioskRequest<unknown>({ method: 'GET', url: '/concierge/device' });
  }

  /**
   * Canje del QR de una visita en el kiosko (apertura determinista, sin el
   * agente). El código es una credencial de acceso: no se registra en ningún
   * lado. `qrCode` es el contenido del QR o el código corto de 8 caracteres;
   * `source` dice cuál de los dos caminos lo trajo. Un 429 y los errores de
   * red los resuelve quien llama.
   */
  static async redeemVisitQr(qrCode: string, source?: KioskQrSource): Promise<KioskQrRedeemResult> {
    const data = await kioskRequest<unknown>({
      method: 'POST',
      url: '/concierge/qr/redeem',
      data: source ? { qrCode, source } : { qrCode },
    });
    if (!isKioskQrRedeemResult(data)) {
      throw new UnexpectedQrRedeemResponseError();
    }
    return data;
  }

  /** Abre la sesión de voz: el backend intercambia el SDP con OpenAI y devuelve el answer. */
  static async startVoiceSession(request: StartVoiceSessionRequest): Promise<StartVoiceSessionResponse> {
    return kioskRequest<StartVoiceSessionResponse>({
      method: 'POST',
      url: '/concierge/voice/sessions',
      data: request,
      timeout: KIOSK_VOICE_START_REQUEST_TIMEOUT_MS,
    });
  }

  /** Cuelga la sesión de voz (204, idempotente); `reason` es el motivo del cierre. */
  static async endVoiceSession(sessionId: string, reason: VoiceEndReason = 'completed'): Promise<void> {
    await kioskRequest<unknown>({
      method: 'POST',
      url: `/concierge/voice/sessions/${encodeURIComponent(sessionId)}/end`,
      data: { reason },
    });
  }

  /** Estado de la sesión pedido por el kiosko dueño (respaldo por polling). */
  static async getKioskSessionStatus(sessionId: string): Promise<SessionStatusResponse> {
    return kioskRequest<SessionStatusResponse>({
      method: 'POST',
      url: sessionPath(sessionId, 'status'),
    });
  }

  /** Estado de la sesión pedido por un residente notificado (cookie). */
  static async checkSessionStatus(sessionId: string): Promise<SessionStatusResponse> {
    const response = await api.post<SessionStatusResponse>(sessionPath(sessionId, 'status'));
    return response.data;
  }

  /** Quién llama y a qué casa, para quien debe responder (cookie). Lanza si no se puede leer. */
  static async getSessionRequest(sessionId: string): Promise<SessionRequestDetail> {
    const response = await api.get<unknown>(sessionPath(sessionId, 'request'));
    syncServerClockFrom(response.data);
    const detail = parseSessionRequest(response.data);
    if (!detail) throw new Error('Respuesta inválida del detalle de la solicitud');
    return detail;
  }

  /**
   * Respuesta del residente. El body es exactamente `{ approved, visitId }`:
   * quien responde lo identifica el backend por la sesión (cookie), nunca
   * por un id enviado desde el cliente.
   */
  static async respondToVisitor(
    sessionId: string,
    approved: boolean,
    visitId: string
  ): Promise<RespondToVisitorResponse> {
    const response = await api.post<RespondToVisitorResponse>(sessionPath(sessionId, 'respond'), {
      approved,
      visitId,
    });
    return response.data;
  }
}
