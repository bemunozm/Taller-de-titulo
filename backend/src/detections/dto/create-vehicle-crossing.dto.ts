import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import {
  CROSSING_DIRECTIONS,
  type CrossingDirection,
} from '../entities/vehicle-crossing.entity';

/** Epoch en ms hasta el año 2100 (descarta unidades equivocadas, p. ej. segundos o microsegundos). */
export const MAX_EPOCH_MS = 4_102_444_800_000;
export const MAX_VEHICLE_UID = 2_147_483_647;

/** Una imagen que no es texto se ignora (no se pierde el cruce por una foto mal formada). */
const stringOrUndefined = ({
  value,
}: {
  value: unknown;
}): string | undefined => (typeof value === 'string' ? value : undefined);

/**
 * Body de `POST /detections/vehicle-crossings` (ingesta del worker LPR).
 * Contrato: `contracts/vehicle-crossings.json` (`ingest`). Validación ESTRICTA
 * de lo que decide (cámara, sentido, instantes; claves desconocidas = 400) y
 * TOLERANTE con las imágenes: una foto inválida o sobre el tope no pierde el
 * cruce (el servicio la descarta y lo guarda sin ella).
 */
export class CreateVehicleCrossingDto {
  @IsString()
  @MaxLength(128)
  @ApiProperty({
    description: 'Id (UUID) o mountPath de la cámara que midió el cruce',
    example: 'porton-hd',
  })
  cameraId: string;

  @IsInt()
  @Min(0)
  @Max(MAX_VEHICLE_UID)
  @ApiProperty({
    description: 'Id canónico del vehículo en el worker',
    example: 42,
  })
  vehicleUid: number;

  @IsIn(CROSSING_DIRECTIONS)
  @ApiProperty({ enum: CROSSING_DIRECTIONS })
  direction: CrossingDirection;

  @IsInt()
  @Min(0)
  @Max(MAX_EPOCH_MS)
  @ApiProperty({
    description: 'Instante del cruce de la línea (ms desde epoch)',
    example: 1766000002500,
  })
  crossedAt: number;

  @IsInt()
  @Min(0)
  @Max(MAX_EPOCH_MS)
  @ApiProperty({
    description:
      'Primer cuadro del vehículo dentro de la zona (ms desde epoch); <= crossedAt',
    example: 1766000000000,
  })
  firstSeenAt: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_EPOCH_MS)
  @ApiPropertyOptional({
    description:
      'Despertar del modo reposo que cubrió al vehículo (ms desde epoch)',
  })
  wokeAt?: number;

  @IsOptional()
  @IsString()
  @MaxLength(16)
  @ApiPropertyOptional({
    description: 'Patente que el worker ya emitió para este vehículo',
    example: 'BBCD12',
  })
  plate?: string;

  @IsOptional()
  @Transform(stringOrUndefined)
  @ApiPropertyOptional({
    description:
      'Recorte del vehículo: JPEG en base64 sin prefijo data: (máx. 3.000.000 caracteres). Inválida = se ignora.',
  })
  snapshot_jpeg_b64?: string;

  @IsOptional()
  @Transform(stringOrUndefined)
  @ApiPropertyOptional({
    description:
      'Cuadro completo con la caja del vehículo: JPEG en base64 sin prefijo data:. Inválida = se ignora.',
  })
  full_frame_jpeg_b64?: string;
}
