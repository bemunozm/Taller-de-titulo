import { ConflictException } from '@nestjs/common';
import { ApiProperty } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, IsUUID, Validate } from 'class-validator';
import {
  STREAM_QUALITIES,
  type StreamQuality,
} from '../../streams/dto/whep-offer.dto';
import {
  ValidatorConstraint,
  type ValidatorConstraintInterface,
} from 'class-validator';

/** Maximum size of a WHIP/WHEP offer of the direct call (same as the voice). */
export const MAX_DIRECT_CALL_SDP_BYTES = 32 * 1024;

/**
 * Offer of the direct call: UTF-8 text up to 32 KB with exactly what an audio
 * call needs: at least one `m=audio` section and NO video or data sections
 * (the call is audio only; the camera of the access is out of scope).
 */
@ValidatorConstraint({ name: 'directCallSdpOffer', async: false })
export class DirectCallSdpOfferConstraint
  implements ValidatorConstraintInterface
{
  validate(value: unknown): boolean {
    return (
      typeof value === 'string' &&
      value.length > 0 &&
      Buffer.byteLength(value, 'utf8') <= MAX_DIRECT_CALL_SDP_BYTES &&
      value.startsWith('v=0') &&
      /^m=audio /m.test(value) &&
      !/^m=(?!audio )/m.test(value)
    );
  }

  defaultMessage(): string {
    return 'offer debe ser un SDP de hasta 32 KB solo con audio (m=audio)';
  }
}

/** Body of `POST .../direct-call/whip` and `.../direct-call/whep`. */
export class DirectCallSignalingDto {
  @ApiProperty({
    description: 'Id de la llamada directa (lo entrega el evento ringing)',
    format: 'uuid',
  })
  @IsUUID('4')
  callId: string;

  @ApiProperty({
    description:
      'Oferta SDP del navegador (application/sdp), solo audio, hasta 32 KB, con los candidatos ICE ya reunidos (sin trickle)',
  })
  @IsString()
  @Validate(DirectCallSdpOfferConstraint)
  offer: string;
}

/**
 * WHEP offer to watch an entrance camera: UTF-8 up to 32 KB, receive-only
 * video (what the camera player sends: one `m=video`, no audio or data).
 */
@ValidatorConstraint({ name: 'entranceCameraSdpOffer', async: false })
export class EntranceCameraSdpOfferConstraint
  implements ValidatorConstraintInterface
{
  validate(value: unknown): boolean {
    return (
      typeof value === 'string' &&
      value.length > 0 &&
      Buffer.byteLength(value, 'utf8') <= MAX_DIRECT_CALL_SDP_BYTES &&
      value.startsWith('v=0') &&
      /^m=video /m.test(value) &&
      !/^m=(?!video )/m.test(value)
    );
  }

  defaultMessage(): string {
    return 'offer debe ser un SDP de hasta 32 KB solo con video (m=video)';
  }
}

/** Body of `POST .../direct-call/entrance-camera/whep`. */
export class DirectCallCameraOfferDto {
  @ApiProperty({ description: 'Id de la llamada directa', format: 'uuid' })
  @IsUUID('4')
  callId: string;

  @ApiProperty({
    description:
      'Id de una de las cámaras de la entrada (entranceCameras de la respuesta de "Hablar")',
    format: 'uuid',
  })
  @IsUUID('all')
  cameraId: string;

  @ApiProperty({
    description:
      'Oferta SDP del navegador, solo video (recvonly), hasta 32 KB, con los candidatos ICE ya reunidos',
  })
  @IsString()
  @Validate(EntranceCameraSdpOfferConstraint)
  offer: string;

  @ApiProperty({
    description:
      "Calidad pedida. Por defecto 'sub' (sub-stream liviano, pensado para 4G); si la cámara no lo tiene se sirve 'main'.",
    enum: STREAM_QUALITIES,
    required: false,
    default: 'sub',
  })
  @IsOptional()
  @IsIn(STREAM_QUALITIES)
  quality?: StreamQuality;
}

/** Answer of the entrance camera WHEP. */
export class DirectCallCameraAnswerDto {
  @ApiProperty({ description: 'Respuesta SDP de MediaMTX' })
  answer: string;

  @ApiProperty({
    enum: STREAM_QUALITIES,
    description: 'Calidad realmente servida',
  })
  quality: StreamQuality;
}

/** Answer of WHIP/WHEP. */
export class DirectCallSignalingResponseDto {
  @ApiProperty({ description: 'Respuesta SDP de MediaMTX' })
  answer: string;
}

/**
 * `code` of the 409 bodies of the direct-call routes (same pattern as
 * `LIVE_VOICE_ERROR_CODES`). The frontend tells the cases apart by this field;
 * the message is only a fallback.
 */
export const DIRECT_CALL_ERROR_CODES = {
  /** "Hablar": the session already had a direct call (another resident, or this one already talked). */
  DIRECT_CALL_TAKEN: 'direct_call_taken',
  /** "Hablar": the visitor is no longer on the voice call with Sofía. */
  VISITOR_GONE: 'visitor_gone',
  /** "Hablar": the request is no longer waiting for an answer (decided, expired or closed). */
  REQUEST_NOT_WAITING: 'request_not_waiting',
  /** WHEP: the other side has not published yet; retry within the connect window. */
  PEER_NOT_READY: 'peer_not_ready',
} as const;

export type DirectCallErrorCode =
  (typeof DIRECT_CALL_ERROR_CODES)[keyof typeof DIRECT_CALL_ERROR_CODES];

/** Messages of the direct-call 409s (shown only as a fallback; the client maps `code`). */
export const DIRECT_CALL_TAKEN_MESSAGE =
  'Otro residente ya tomó la llamada con esta visita';
/** The same resident taps "Hablar" again after their call ended (one direct call per request). */
export const DIRECT_CALL_ALREADY_YOURS_MESSAGE =
  'Ya hablaste con esta visita: la llamada directa es una sola por solicitud';
export const DIRECT_CALL_VISITOR_GONE_MESSAGE =
  'La visita ya no está en la llamada: no se puede hablar con ella ahora';
export const DIRECT_CALL_REQUEST_NOT_WAITING_MESSAGE =
  'La solicitud ya no está esperando una respuesta';

/** Error body of a direct-call 409. */
export interface DirectCallErrorResponseDto {
  statusCode: 409;
  message: string;
  code: DirectCallErrorCode;
}

/** 409 with the stable `code` (`{ statusCode, message, code }`). */
export function directCallConflict(
  code: DirectCallErrorCode,
  message: string,
): ConflictException {
  const body: DirectCallErrorResponseDto = { statusCode: 409, message, code };
  return new ConflictException(body);
}
