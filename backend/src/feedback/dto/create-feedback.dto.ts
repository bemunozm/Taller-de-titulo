import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type, type TransformFnParams } from 'class-transformer';
import {
  IsIn,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { freeTextForMail } from '../../mail/templates/format';
import {
  FEEDBACK_CATEGORIES,
  type FeedbackCategory,
} from '../../mail/templates/feedback-email';

/** Largo del mensaje (después de recortar y sanear). Contrato: contracts/feedback.json. */
export const FEEDBACK_MESSAGE_MIN_LENGTH = 1;
export const FEEDBACK_MESSAGE_MAX_LENGTH = 2000;
export const FEEDBACK_PATH_MAX_LENGTH = 200;
export const FEEDBACK_VIEWPORT_MAX_LENGTH = 20;
export const FEEDBACK_USER_AGENT_MAX_LENGTH = 300;
export const FEEDBACK_APP_VERSION_MAX_LENGTH = 40;

/**
 * Sanea el mensaje ANTES de validar su largo: recorta, normaliza los saltos de
 * línea y quita caracteres de control y de formato (bidi, ancho cero). Un valor
 * que no es texto pasa tal cual para que `@IsString` lo rechace.
 */
function sanitizeMessage({ value }: TransformFnParams): unknown {
  return typeof value === 'string'
    ? freeTextForMail(value, { multiline: true })
    : value;
}

/** Igual para un dato del contexto (una línea); vacío tras sanear = ausente. */
function sanitizeContextField({ value }: TransformFnParams): unknown {
  if (typeof value !== 'string') {
    return value;
  }
  const clean = freeTextForMail(value);
  return clean === '' ? undefined : clean;
}

/** Contexto técnico opcional del navegador (todo opcional, nada sensible). */
export class FeedbackContextDto {
  @ApiPropertyOptional({
    description: 'Ruta de la pantalla donde estaba la persona.',
    example: '/cameras',
    maxLength: FEEDBACK_PATH_MAX_LENGTH,
  })
  @IsOptional()
  @Transform(sanitizeContextField)
  @IsString({ message: 'La pantalla debe ser un texto' })
  @MaxLength(FEEDBACK_PATH_MAX_LENGTH, {
    message: `La pantalla no puede superar los ${FEEDBACK_PATH_MAX_LENGTH} caracteres`,
  })
  @Matches(/^\//, { message: 'La pantalla debe empezar con "/"' })
  path?: string;

  @ApiPropertyOptional({
    description: 'Tamaño de la ventana.',
    example: '390x844',
    maxLength: FEEDBACK_VIEWPORT_MAX_LENGTH,
  })
  @IsOptional()
  @Transform(sanitizeContextField)
  @IsString({ message: 'El tamaño de ventana debe ser un texto' })
  @MaxLength(FEEDBACK_VIEWPORT_MAX_LENGTH, {
    message: `El tamaño de ventana no puede superar los ${FEEDBACK_VIEWPORT_MAX_LENGTH} caracteres`,
  })
  viewport?: string;

  @ApiPropertyOptional({
    description: 'Identificación del navegador (user agent).',
    maxLength: FEEDBACK_USER_AGENT_MAX_LENGTH,
  })
  @IsOptional()
  @Transform(sanitizeContextField)
  @IsString({ message: 'El navegador debe ser un texto' })
  @MaxLength(FEEDBACK_USER_AGENT_MAX_LENGTH, {
    message: `El navegador no puede superar los ${FEEDBACK_USER_AGENT_MAX_LENGTH} caracteres`,
  })
  userAgent?: string;

  @ApiPropertyOptional({
    description: 'Versión de la app.',
    example: '1.4.0',
    maxLength: FEEDBACK_APP_VERSION_MAX_LENGTH,
  })
  @IsOptional()
  @Transform(sanitizeContextField)
  @IsString({ message: 'La versión de la app debe ser un texto' })
  @MaxLength(FEEDBACK_APP_VERSION_MAX_LENGTH, {
    message: `La versión de la app no puede superar los ${FEEDBACK_APP_VERSION_MAX_LENGTH} caracteres`,
  })
  appVersion?: string;
}

/** Cuerpo de `POST /feedback`. Contrato: contracts/feedback.json. */
export class CreateFeedbackDto {
  @ApiProperty({
    description: 'Tipo de comentario.',
    enum: FEEDBACK_CATEGORIES,
    example: 'idea',
  })
  @IsIn(FEEDBACK_CATEGORIES, {
    message: 'El tipo de comentario debe ser "problem", "idea" u "other"',
  })
  category: FeedbackCategory;

  @ApiProperty({
    description:
      'El comentario (1 a 2000 caracteres, sin contar espacios de los bordes).',
    minLength: FEEDBACK_MESSAGE_MIN_LENGTH,
    maxLength: FEEDBACK_MESSAGE_MAX_LENGTH,
  })
  @Transform(sanitizeMessage)
  @IsString({ message: 'El comentario debe ser un texto' })
  @MinLength(FEEDBACK_MESSAGE_MIN_LENGTH, {
    message: 'Escribe tu comentario',
  })
  @MaxLength(FEEDBACK_MESSAGE_MAX_LENGTH, {
    message: `El comentario no puede superar los ${FEEDBACK_MESSAGE_MAX_LENGTH} caracteres`,
  })
  message: string;

  @ApiPropertyOptional({ type: FeedbackContextDto })
  @IsOptional()
  @IsObject({ message: 'El contexto debe ser un objeto' })
  @ValidateNested()
  @Type(() => FeedbackContextDto)
  context?: FeedbackContextDto;
}
