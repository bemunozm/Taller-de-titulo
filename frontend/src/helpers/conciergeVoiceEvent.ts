/**
 * Contrato del evento de socket `concierge:voice_event` (lo emite el backend al dueño de la llamada: el kiosko
 * fijo por `/hub`, el celular de un visitante por `/visitor`). Módulo puro: lo comparten ambos clientes sin
 * arrastrar la API del kiosko fijo.
 */

export interface ToolExecutionResponse {
  success: boolean;
  data?: unknown;
  error?: string;
}

export type VoiceCallEndReason = 'finalized' | 'timeout' | 'closed' | 'error';

/** `tool_result.result` es `{ success, data, error }` (resultado de la tool en el servidor). */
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
