import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  registerDecorator,
} from 'class-validator';
import {
  MAX_CROSSED_AT_FUTURE_SKEW_MS,
  MAX_CROSSED_AT_PAST_AGE_MS,
  MAX_PASSAGE_FACE_B64_LENGTH,
  MAX_PASSAGE_SNAPSHOT_B64_LENGTH,
  MAX_TRACK_ID,
  PASSAGE_DIRECTIONS,
  type PassageDirection,
} from '../pedestrian-passage.types';
import { isJpegBase64 } from '../../storage/jpeg-image';

// Misma regla que toda imagen de ingesta (storage/jpeg-image).
export { isJpegBase64 };

/**
 * Body de `POST /pedestrian-passages` (ingesta del worker Guardián). Contrato:
 * `contracts/pedestrian-passage.json` (`ingest`). Las claves desconocidas se
 * rechazan con 400 (whitelist + forbidNonWhitelisted del ValidationPipe
 * global); a diferencia de `POST /anomalies` (cuerpo sin DTO), acá TODO el
 * cuerpo está tipado: la ruta la llama una API key de servicio y recibe fotos.
 */

/**
 * ¿`crossedAt` (ms epoch) cae dentro de la ventana creíble respecto de `now`?
 * Hasta 5 min en el futuro y hasta 24 h en el pasado.
 */
export function isPlausibleCrossedAt(
  value: unknown,
  now: number = Date.now(),
): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value <= now + MAX_CROSSED_AT_FUTURE_SKEW_MS &&
    value >= now - MAX_CROSSED_AT_PAST_AGE_MS
  );
}

function IsJpegBase64(): PropertyDecorator {
  return (target: object, propertyKey: string | symbol): void => {
    registerDecorator({
      name: 'isJpegBase64',
      target: target.constructor,
      propertyName: String(propertyKey),
      options: {
        message: `snapshot_jpeg_b64 debe ser un JPEG en base64 sin prefijo data: (máx. ${MAX_PASSAGE_SNAPSHOT_B64_LENGTH} caracteres)`,
      },
      validator: {
        validate: (value: unknown): boolean => isJpegBase64(value),
      },
    });
  };
}

function IsFaceJpegBase64(): PropertyDecorator {
  return (target: object, propertyKey: string | symbol): void => {
    registerDecorator({
      name: 'isFaceJpegBase64',
      target: target.constructor,
      propertyName: String(propertyKey),
      options: {
        message: `face_jpeg_b64 debe ser un JPEG en base64 sin prefijo data: (máx. ${MAX_PASSAGE_FACE_B64_LENGTH} caracteres)`,
      },
      validator: {
        validate: (value: unknown): boolean =>
          isJpegBase64(value, MAX_PASSAGE_FACE_B64_LENGTH),
      },
    });
  };
}

function IsPlausibleCrossedAt(): PropertyDecorator {
  return (target: object, propertyKey: string | symbol): void => {
    registerDecorator({
      name: 'isPlausibleCrossedAt',
      target: target.constructor,
      propertyName: String(propertyKey),
      options: {
        message:
          'crossedAt debe estar entre 24 horas atrás y 5 minutos en el futuro respecto de la hora del servidor',
      },
      validator: {
        validate: (value: unknown): boolean => isPlausibleCrossedAt(value),
      },
    });
  };
}

export class CreatePedestrianPassageDto {
  @ApiProperty({
    description:
      'Id (UUID) de la cámara o su mountPath (el worker puede agregar el sufijo `_guardia`); debe ser del condominio de la API key',
    maxLength: 255,
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  cameraId: string;

  @ApiProperty({ enum: PASSAGE_DIRECTIONS })
  @IsIn(PASSAGE_DIRECTIONS, {
    message: `direction debe ser uno de: ${PASSAGE_DIRECTIONS.join(', ')}`,
  })
  direction: PassageDirection;

  @ApiProperty({
    description:
      'Instante del cruce en milisegundos desde epoch (entero); entre 24 h atrás y 5 min en el futuro',
    example: 1796420000000,
  })
  @IsInt({ message: 'crossedAt debe ser un entero (milisegundos desde epoch)' })
  @IsPlausibleCrossedAt()
  crossedAt: number;

  @ApiPropertyOptional({ minimum: 0, maximum: MAX_TRACK_ID })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_TRACK_ID)
  trackId?: number | null;

  @ApiPropertyOptional({ minimum: 0, maximum: 1 })
  @IsOptional()
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0)
  @Max(1)
  confidence?: number | null;

  @ApiPropertyOptional({
    description: `JPEG en base64 sin prefijo data: (máx. ${MAX_PASSAGE_SNAPSHOT_B64_LENGTH} caracteres)`,
    maxLength: MAX_PASSAGE_SNAPSHOT_B64_LENGTH,
  })
  @IsOptional()
  @IsJpegBase64()
  snapshot_jpeg_b64?: string | null;

  @ApiPropertyOptional({
    description: `Recorte del rostro (JPEG en base64 sin prefijo data:, lado mayor <= 320 px, máx. ${MAX_PASSAGE_FACE_B64_LENGTH} caracteres). Solo con el nivel bestshot.`,
    maxLength: MAX_PASSAGE_FACE_B64_LENGTH,
  })
  @IsOptional()
  @IsFaceJpegBase64()
  face_jpeg_b64?: string | null;

  @ApiPropertyOptional({
    description: 'Calidad 0..1 del rostro adjunto',
    minimum: 0,
    maximum: 1,
  })
  @IsOptional()
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0)
  @Max(1)
  face_quality?: number | null;
}
