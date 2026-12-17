/**
 * Contrato del evento de socket `concierge:voice_event` (lo emite el backend al dueño de la llamada: el kiosko
 * fijo por `/hub`, el celular de un visitante por `/visitor`). Módulo puro: lo comparten ambos clientes sin
 * arrastrar la API del kiosko fijo.
 */

import { parseDirectCallVisitorEvent, type DirectCallVisitorEvent } from '@/helpers/directCall';

export interface ToolExecutionResponse {
  success: boolean;
  data?: unknown;
  error?: string;
}

/**
 * `handoff`: a resident took a direct call; ONLY Sofía's voice ended (the session and the request go on). The
 * client closes the OpenAI peer, keeps the microphone and follows the `direct_call` events.
 */
export type VoiceCallEndReason = 'finalized' | 'timeout' | 'closed' | 'error' | 'handoff';

/** Por qué el backend inició el cierre ordenado (espejo de `LiveVoiceClosingReason`). */
export type VoiceClosingReason = 'farewell' | 'silence' | 'max' | 'tool';

/** `tool_result.result` es `{ success, data, error }` (resultado de la tool en el servidor). */
export type ConciergeVoiceEvent =
  | { type: 'tool_result'; sessionId: string; tool: string; result: ToolExecutionResponse }
  | { type: 'awaiting_resident'; sessionId: string; waiting: boolean }
  /**
   * El backend decidió cerrar: aviso "La llamada terminará en unos segundos" y corte asistido por el cliente
   * (`callClosingAssist`). `deadlineMs`: el backend corta solo a más tardar en ese plazo. `expectFarewell`: Sofía
   * todavía va a decir la despedida (el cliente espera oírla antes de contar el silencio).
   */
  | { type: 'closing'; sessionId: string; reason: VoiceClosingReason; deadlineMs: number; expectFarewell: boolean }
  /** El cierre anunciado se canceló: el aviso desaparece y el cliente no cuelga. */
  | { type: 'closing_cancelled'; sessionId: string }
  | { type: 'call_ended'; sessionId: string; reason: VoiceCallEndReason }
  /** Direct visitor-resident call (`helpers/directCall.ts`). */
  | DirectCallVisitorEvent;

export const CONCIERGE_VOICE_EVENT = 'concierge:voice_event';

const VOICE_END_REASONS: readonly string[] = ['finalized', 'timeout', 'closed', 'error', 'handoff'];
const VOICE_CLOSING_REASONS: readonly string[] = ['farewell', 'silence', 'max', 'tool'];
/** Tope defensivo del plazo anunciado (el backend usa 8 s o OPENAI_LIVE_HANGUP_DELAY_MS, máx. 60 s). */
const MAX_CLOSING_DEADLINE_MS = 60_000;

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
    case 'closing': {
      const { reason, deadlineMs, expectFarewell } = event;
      if (
        typeof reason !== 'string' ||
        !VOICE_CLOSING_REASONS.includes(reason) ||
        typeof deadlineMs !== 'number' ||
        !Number.isFinite(deadlineMs) ||
        deadlineMs < 0 ||
        deadlineMs > MAX_CLOSING_DEADLINE_MS ||
        typeof expectFarewell !== 'boolean'
      ) {
        return null;
      }
      return { type: 'closing', sessionId: event.sessionId, reason: reason as VoiceClosingReason, deadlineMs, expectFarewell };
    }
    case 'closing_cancelled':
      return { type: 'closing_cancelled', sessionId: event.sessionId };
    case 'call_ended':
      return typeof event.reason === 'string' && VOICE_END_REASONS.includes(event.reason)
        ? { type: 'call_ended', sessionId: event.sessionId, reason: event.reason as VoiceCallEndReason }
        : null;
    case 'direct_call':
      return parseDirectCallVisitorEvent(event, event.sessionId);
    default:
      return null;
  }
}
