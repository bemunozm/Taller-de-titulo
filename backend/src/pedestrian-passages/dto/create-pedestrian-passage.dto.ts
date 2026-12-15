import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  IsUUID,
  MaxLength,
  Min,
  ValidateNested,
  registerDecorator,
} from 'class-validator';
import {
  GALLERY_VERSION_MAX_LENGTH,
  IDENTIFICATION_MODEL_MAX_LENGTH,
  IDENTITY_MARGIN_RANGE,
  IDENTITY_MAX_COUNT,
  IDENTITY_SCORE_RANGE,
  WORKER_IDENTIFICATION_REASONS,
  type WorkerIdentificationReason,
} from '../../biometrics/face-identification.constants';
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

/**
 * Resultado de la identificación facial en sombra que el worker manda con el
 * paso (`contracts/pedestrian-passage.json` -> `ingest.rules.identity`). Las
 * claves desconocidas se rechazan. Solo se guarda si la cámara está en
 * `shadow`; en otro nivel se descarta en silencio.
 */
export class PassageIdentityDto {
  @ApiPropertyOptional({
    format: 'uuid',
    nullable: true,
    description:
      'Persona identificada (aceptada con el umbral del worker). Solo con reason "identified" e igual a candidateUserId',
  })
  @IsOptional()
  @IsUUID('all')
  userId?: string | null;

  @ApiPropertyOptional({
    format: 'uuid',
    nullable: true,
    description:
      'Solo se acepta con reason "identified" (e igual a userId). Con otro motivo se DESCARTA: de quien no se identifica no se guarda a qué residente se parecía',
  })
  @IsOptional()
  @IsUUID('all')
  candidateUserId?: string | null;

  @ApiPropertyOptional({ minimum: -1, maximum: 1, nullable: true })
  @IsOptional()
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(IDENTITY_SCORE_RANGE.min)
  @Max(IDENTITY_SCORE_RANGE.max)
  score?: number | null;

  @ApiPropertyOptional({ minimum: -1, maximum: 2, nullable: true })
  @IsOptional()
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(IDENTITY_MARGIN_RANGE.min)
  @Max(IDENTITY_MARGIN_RANGE.max)
  margin?: number | null;

  @ApiProperty({ minimum: 0, maximum: IDENTITY_MAX_COUNT })
  @IsInt()
  @Min(0)
  @Max(IDENTITY_MAX_COUNT)
  votes: number;

  @ApiProperty({ minimum: 0, maximum: IDENTITY_MAX_COUNT })
  @IsInt()
  @Min(0)
  @Max(IDENTITY_MAX_COUNT)
  frames: number;

  @ApiProperty({ enum: WORKER_IDENTIFICATION_REASONS })
  @IsIn(WORKER_IDENTIFICATION_REASONS, {
    message: `identity.reason debe ser uno de: ${WORKER_IDENTIFICATION_REASONS.join(', ')}`,
  })
  reason: WorkerIdentificationReason;

  @ApiProperty({ maxLength: IDENTIFICATION_MODEL_MAX_LENGTH })
  @IsString()
  @IsNotEmpty()
  @MaxLength(IDENTIFICATION_MODEL_MAX_LENGTH)
  model: string;

  @ApiProperty({
    maxLength: GALLERY_VERSION_MAX_LENGTH,
    description:
      'Versión de la galería (GET /workers/face-gallery) con la que se comparó',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(GALLERY_VERSION_MAX_LENGTH)
  galleryVersion: string;

  @ApiProperty({
    minimum: 0,
    maximum: 1,
    description: 'Umbral de similitud con el que decidió el worker',
  })
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0)
  @Max(1)
  threshold: number;

  @ApiProperty({
    minimum: 0,
    maximum: 1,
    description: 'Margen mínimo con el que decidió el worker',
  })
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0)
  @Max(1)
  minMargin: number;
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

  @ApiPropertyOptional({
    type: PassageIdentityDto,
    description:
      'Identificación facial en sombra del worker. Solo se guarda con el nivel shadow; en otro nivel se descarta en silencio. NUNCA sale por las lecturas del paso.',
  })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => PassageIdentityDto)
  identity?: PassageIdentityDto | null;
}
