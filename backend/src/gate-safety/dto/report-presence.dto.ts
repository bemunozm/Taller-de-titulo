import { ApiProperty } from '@nestjs/swagger';
import {
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

/** Largo máximo de `cameraId` (UUID o mountPath; el mountPath admite 150). */
export const MAX_PRESENCE_CAMERA_ID_LENGTH = 160;
/** Tope de `observedAt`: epoch ms del año 2100 (descarta basura obvia). */
export const MAX_PRESENCE_OBSERVED_AT = 4_102_444_800_000;

/**
 * Body de `POST /gate-safety/presence` (lo envía el worker Guardián con la API
 * key de servicio). Claves desconocidas: 400 (whitelist del ValidationPipe).
 */
export class ReportPresenceDto {
  @ApiProperty({
    description:
      'UUID o mountPath de la cámara (el worker ya quita el sufijo _guardia)',
    maxLength: MAX_PRESENCE_CAMERA_ID_LENGTH,
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_PRESENCE_CAMERA_ID_LENGTH)
  cameraId: string;

  @ApiProperty({
    description: 'true si hay al menos una persona tocando la zona gate-safety',
  })
  @IsBoolean()
  occupied: boolean;

  @ApiProperty({
    description: 'Instante de la observación, epoch en milisegundos',
    example: 1767225600000,
  })
  @IsInt()
  @Min(1)
  @Max(MAX_PRESENCE_OBSERVED_AT)
  observedAt: number;
}
