import { ApiProperty, ApiPropertyOptional, OmitType } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { PagedQueryDto } from '../../common/validation/paged-query.dto';
import { IsIsoInstant } from '../../pedestrian-passages/dto/iso-instant';
import {
  REVIEW_OUTCOMES,
  MIN_DUPLICATE_SIMILARITY_FLOOR,
  REVIEW_PEOPLE_DEFAULT_LIMIT,
  REVIEW_PEOPLE_MAX_LIMIT,
  REVIEW_PEOPLE_SEARCH_MAX,
  STORED_IDENTIFICATION_REASONS,
  type ReviewOutcome,
  type StoredIdentificationReason,
} from '../face-identification.constants';

/**
 * `organizationId`: obligatorio para el super-administrador (no tiene
 * condominio en la sesión); el administrador de condominio usa el de su sesión
 * y lo ignora.
 */
class ReviewScopeQueryDto {
  @ApiPropertyOptional({
    description:
      'Condominio que se revisa. Obligatorio para el super-administrador; se ignora para el administrador de condominio',
    format: 'uuid',
  })
  @IsOptional()
  @IsUUID('all', { message: 'organizationId debe ser un UUID' })
  organizationId?: string;
}

function toBooleanString({ value }: { value: unknown }): unknown {
  if (value === 'true') return true;
  if (value === 'false') return false;
  return value;
}

/** Query de `GET /biometrics/review/passages`. */
export class ListReviewPassagesQueryDto extends OmitType(PagedQueryDto, [
  'search',
] as const) {
  @ApiPropertyOptional({
    description:
      'true = solo revisados; false = solo pendientes; sin valor = todos',
  })
  @IsOptional()
  @Transform(toBooleanString)
  @IsIn([true, false], { message: 'reviewed debe ser true o false' })
  reviewed?: boolean;

  @ApiPropertyOptional({ enum: STORED_IDENTIFICATION_REASONS })
  @IsOptional()
  @IsIn(STORED_IDENTIFICATION_REASONS, {
    message: `reason debe ser uno de: ${STORED_IDENTIFICATION_REASONS.join(', ')}`,
  })
  reason?: StoredIdentificationReason;

  @ApiPropertyOptional({
    description:
      'Desde (inclusive), ISO 8601 con hora y zona; sobre la hora del cruce',
  })
  @IsOptional()
  @IsIsoInstant()
  from?: string;

  @ApiPropertyOptional({
    description:
      'Hasta (inclusive), ISO 8601 con hora y zona; sobre la hora del cruce',
  })
  @IsOptional()
  @IsIsoInstant()
  to?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('all', { message: 'organizationId debe ser un UUID' })
  organizationId?: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Solo los pasos de esta cámara',
  })
  @IsOptional()
  @IsUUID('all', { message: 'cameraId debe ser un UUID' })
  cameraId?: string;
}

/** Query de `GET /biometrics/review/people`. */
export class ReviewPeopleQueryDto extends ReviewScopeQueryDto {
  @ApiPropertyOptional({
    description:
      'Nombre de la persona o identificador de su unidad (sin distinguir mayúsculas ni tildes). Se recorta; con menos de 2 caracteres responde items: [] (no se lista a todos); máximo 80',
    minLength: 2,
    maxLength: 80,
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString({ message: 'search debe ser texto' })
  @MaxLength(REVIEW_PEOPLE_SEARCH_MAX, {
    message: `search admite como máximo ${REVIEW_PEOPLE_SEARCH_MAX} caracteres`,
  })
  search?: string;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: REVIEW_PEOPLE_MAX_LIMIT,
    default: REVIEW_PEOPLE_DEFAULT_LIMIT,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'limit debe ser un entero' })
  @Min(1)
  @Max(REVIEW_PEOPLE_MAX_LIMIT)
  limit?: number;
}

/** Query de `PUT /biometrics/review/passages/:passageId` (solo el alcance del super-administrador). */
export class ReviewScopeDto extends ReviewScopeQueryDto {}

/** Body de `PUT /biometrics/review/passages/:passageId`. */
export class ReviewPassageDto {
  @ApiProperty({ enum: REVIEW_OUTCOMES })
  @IsIn(REVIEW_OUTCOMES, {
    message: `outcome debe ser uno de: ${REVIEW_OUTCOMES.join(', ')}`,
  })
  outcome: ReviewOutcome;

  @ApiPropertyOptional({
    description:
      'Persona que era (UUID de una persona del mismo condominio). OBLIGATORIO con outcome "confirmed"; prohibido con los otros',
    format: 'uuid',
  })
  @ValidateIf((_object, value) => value !== undefined)
  @IsUUID('all', { message: 'userId debe ser un UUID' })
  userId?: string;
}

/** Query de `GET /biometrics/review/metrics`. */
export class ReviewMetricsQueryDto extends ReviewScopeQueryDto {
  @ApiPropertyOptional({
    description: 'Desde (inclusive), ISO 8601; sobre la hora del cruce',
  })
  @IsOptional()
  @IsIsoInstant()
  from?: string;

  @ApiPropertyOptional({
    description: 'Hasta (inclusive), ISO 8601; sobre la hora del cruce',
  })
  @IsOptional()
  @IsIsoInstant()
  to?: string;

  @ApiPropertyOptional({
    description:
      'true = solo cuenta las revisiones hechas a ciegas (proposalSeen = false); sin valor o false = todas',
  })
  @IsOptional()
  @Transform(toBooleanString)
  @IsIn([true, false], { message: 'blind debe ser true o false' })
  blind?: boolean;
}

/** Query de `GET /biometrics/review/duplicates`. */
export class ReviewDuplicatesQueryDto extends ReviewScopeQueryDto {
  @ApiPropertyOptional({
    description:
      'Similitud coseno mínima (0,45..1) para listar un par; por debajo de 0,45 responde 400. Default 0,55 (sin calibrar)',
    minimum: MIN_DUPLICATE_SIMILARITY_FLOOR,
    maximum: 1,
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(MIN_DUPLICATE_SIMILARITY_FLOOR, {
    message: `minSimilarity debe ser al menos ${MIN_DUPLICATE_SIMILARITY_FLOOR}`,
  })
  @Max(1)
  minSimilarity?: number;
}
