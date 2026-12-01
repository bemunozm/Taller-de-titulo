import {
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  Validate,
} from 'class-validator';
import { IsHouseNumber } from '../../common/validation/house-number';
import { SdpOfferConstraint } from './sdp-offer.constraint';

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

/** Nombre del evento de socket (canal del kiosko, solo al kiosko dueño de la llamada). */
export const LIVE_VOICE_EVENT = 'concierge:voice_event';

/** Por qué terminó la llamada. */
export type LiveVoiceCallEndReason =
  | 'finalized'
  | 'timeout'
  | 'closed'
  | 'error';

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
  | {
      type: 'call_ended';
      sessionId: string;
      reason: LiveVoiceCallEndReason;
    };
