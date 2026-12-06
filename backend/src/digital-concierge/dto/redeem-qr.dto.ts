import { ApiProperty } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, Matches } from 'class-validator';

/** Cómo llegó el código al kiosko: leído por la cámara o tecleado. */
export const REDEEM_QR_SOURCES = ['camera', 'typed'] as const;
export type RedeemQrSource = (typeof REDEEM_QR_SOURCES)[number];

/**
 * Body de `POST /concierge/qr/redeem`. El código es el del QR de una visita
 * (alfanumérico) o el código corto escrito (8 símbolos; con o sin guion o
 * espacios). Se acota a 8-64 caracteres sin símbolos raros para descartar
 * basura antes de tocar la BD.
 */
export class RedeemQrDto {
  @ApiProperty({
    description:
      'Código leído del QR de la visita (alfanumérico) o código corto escrito (con o sin guion); 8 a 64 caracteres',
    minLength: 8,
    maxLength: 64,
  })
  @IsString()
  @Matches(/^[A-Za-z0-9-]{8,64}$/, {
    message:
      'qrCode debe ser alfanumérico de 8 a 64 caracteres (se permite el guion)',
  })
  qrCode: string;

  @ApiProperty({
    required: false,
    enum: REDEEM_QR_SOURCES,
    default: 'camera',
    description:
      'Solo informativo (queda en la auditoría). La pausa por fallos seguidos y la respuesta genérica las decide el servidor por la FORMA del código (8 símbolos = código corto), no por este campo.',
  })
  @IsOptional()
  @IsIn(REDEEM_QR_SOURCES)
  source?: RedeemQrSource;
}

/** Motivo por el que el kiosko NO abre (sin PII: solo la categoría). */
export type RedeemQrDenialReason =
  | 'invalid'
  | 'not_yet_valid'
  | 'expired'
  | 'already_inside'
  | 'no_uses_left'
  | 'host_inactive'
  | 'too_many_attempts';

/** Respuesta 200 de `POST /concierge/qr/redeem`. */
export type RedeemQrResponse =
  | {
      status: 'granted';
      access: 'pedestrian' | 'vehicular';
      doorOpened: boolean;
    }
  | {
      status: 'denied';
      reason: Exclude<RedeemQrDenialReason, 'too_many_attempts'>;
    }
  | {
      status: 'denied';
      reason: 'too_many_attempts';
      /** Segundos que faltan para poder volver a teclear un código. */
      retryAfterSeconds: number;
    };

/** Documentación Swagger de `RedeemQrResponse` (la unión no se infiere). */
export class RedeemQrResponseDto {
  @ApiProperty({ enum: ['granted', 'denied'] })
  status: 'granted' | 'denied';

  @ApiProperty({ enum: ['pedestrian', 'vehicular'], required: false })
  access?: 'pedestrian' | 'vehicular';

  @ApiProperty({
    required: false,
    description:
      'false si ningún hub físico recibió la orden (se alertó a conserjería)',
  })
  doorOpened?: boolean;

  @ApiProperty({
    required: false,
    enum: [
      'invalid',
      'not_yet_valid',
      'expired',
      'already_inside',
      'no_uses_left',
      'host_inactive',
      'too_many_attempts',
    ],
  })
  reason?: RedeemQrDenialReason;

  @ApiProperty({
    required: false,
    description:
      'Solo con `too_many_attempts`: segundos de pausa del código escrito',
  })
  retryAfterSeconds?: number;
}
