import {
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  Validate,
} from 'class-validator';
import { IsHouseNumber } from '../../common/validation/house-number';
import { SdpOfferConstraint } from './sdp-offer.constraint';
import type { DirectCallVisitorEvent } from '../direct-call/direct-call.types';

/**
 * Contrato del kiosko con la voz Live (OpenAI gpt-live-1), ver
 * docs/modulos/kiosco-voz-gpt-live.md. El navegador solo hace audio WebRTC y
 * UI: las tools las ejecuta el backend por el sideband y el navegador nunca
 * recibe una credencial de OpenAI.
 */

/** Tope del SDP offer (un offer de audio + data channel pesa ~2 KB). */
export const MAX_SDP_OFFER_BYTES = 32 * 1024;

/** Largo máximo del `socketId` (los de socket.io miden 20). */
export const MAX_SOCKET_ID_LENGTH = 128;

/** `POST /concierge/voice/sessions` — body. */
export class CreateLiveVoiceSessionDto {
  @IsHouseNumber()
  houseNumber: string;

  /** SDP offer del navegador: `m=audio` obligatorio, máximo 32 KB. */
  @IsString()
  @Validate(SdpOfferConstraint)
  sdpOffer: string;

  @IsOptional()
  @IsString()
  @MaxLength(MAX_SOCKET_ID_LENGTH)
  socketId?: string;
}

/** Motivos con los que el kiosko cierra la llamada (mismos estados finales que el `/end` legacy). */
export const LIVE_VOICE_END_REASONS = [
  'completed',
  'cancelled',
  'timeout',
] as const;

export type LiveVoiceEndReason = (typeof LIVE_VOICE_END_REASONS)[number];

/** `POST /concierge/voice/sessions/:sessionId/end` — body opcional. */
export class EndLiveVoiceSessionDto {
  @IsOptional()
  @IsIn(LIVE_VOICE_END_REASONS)
  reason?: LiveVoiceEndReason;
}

/** `POST /concierge/voice/sessions` — 201. */
export interface CreateLiveVoiceSessionResponseDto {
  sessionId: string;
  sdpAnswer: string;
  maxCallSeconds: number;
}

/**
 * `code` of the error body of `POST /concierge/voice/sessions` when a VISITOR
 * call (virtual kiosk) is rejected by a limit. The frontend tells the cases
 * apart by this field, never by the message. `house_unavailable` is the SAME
 * answer for an unknown house, a house without residents and a house over its
 * cap (no oracle to enumerate houses).
 */
export const LIVE_VOICE_ERROR_CODES = {
  /** 409: this phone already has a call in progress. */
  CALL_ALREADY_ACTIVE: 'call_already_active',
  /** 409: the condominium already has its maximum of simultaneous visitor calls. */
  LINE_BUSY: 'line_busy',
  /** 429: the condominium reached its daily cap of visitor calls. */
  DAILY_LIMIT_REACHED: 'daily_limit_reached',
  /** 409: that house cannot be called right now (cause not disclosed). */
  HOUSE_UNAVAILABLE: 'house_unavailable',
  /** 429: too many call starts from this IP. */
  TOO_MANY_CALLS: 'too_many_calls',
} as const;

export type LiveVoiceErrorCode =
  (typeof LIVE_VOICE_ERROR_CODES)[keyof typeof LIVE_VOICE_ERROR_CODES];

/** Error body of a rejected visitor call. */
export interface LiveVoiceErrorResponseDto {
  statusCode: number;
  message: string;
  code: LiveVoiceErrorCode;
}

/** Nombre del evento de socket (canal del kiosko, solo al kiosko dueño de la llamada). */
export const LIVE_VOICE_EVENT = 'concierge:voice_event';

/**
 * Por qué terminó la llamada. `handoff`: un residente tomó una llamada directa;
 * terminó SOLO la voz de Sofía (la sesión y la solicitud siguen): el cliente
 * cierra el par de OpenAI, conserva el micrófono y sigue con los eventos
 * `direct_call`.
 */
export type LiveVoiceCallEndReason =
  | 'finalized'
  | 'timeout'
  | 'closed'
  | 'error'
  | 'handoff';

/**
 * Por qué el servidor inició el cierre ordenado (`closing`): despedida del
 * visitante, silencio del visitante en fase de cierre, tope post-desenlace o
 * `finalizar_llamada`.
 */
export type LiveVoiceClosingReason = 'farewell' | 'silence' | 'max' | 'tool';

/**
 * Resultado de una tool, con la MISMA forma que `POST .../execute-tool` le
 * devuelve hoy al kiosko (`ToolResultDto`).
 */
export interface LiveVoiceToolResult {
  success: boolean;
  data?: unknown;
  error?: string;
}

/** Payload de `concierge:voice_event` (unión discriminada por `type`). */
export type LiveVoiceEvent =
  | {
      type: 'tool_result';
      sessionId: string;
      tool: string;
      result: LiveVoiceToolResult;
    }
  | { type: 'awaiting_resident'; sessionId: string; waiting: boolean }
  /**
   * El servidor decidió cerrar: el cliente muestra "La llamada terminará en
   * unos segundos" y, si puede medir el audio, cuelga con `/end` cuando Sofía
   * terminó de sonar y el visitante no habla. `deadlineMs`: el servidor corta
   * solo a más tardar en ese plazo. `expectFarewell`: Sofía todavía va a
   * decir la despedida (el cliente espera oírla antes de contar el silencio).
   */
  | {
      type: 'closing';
      sessionId: string;
      reason: LiveVoiceClosingReason;
      deadlineMs: number;
      expectFarewell: boolean;
    }
  /** El cierre anunciado se canceló (el visitante siguió hablando o se volvió a esperar). */
  | { type: 'closing_cancelled'; sessionId: string }
  | {
      type: 'call_ended';
      sessionId: string;
      reason: LiveVoiceCallEndReason;
    }
  /** Direct visitor-resident call (`direct-call/direct-call.types.ts`). */
  | DirectCallVisitorEvent;
