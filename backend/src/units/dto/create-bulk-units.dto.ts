import {
  IsString,
  IsOptional,
  IsInt,
  IsBoolean,
  Min,
  Max,
  MaxLength,
  IsUUID,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { TrimString } from '../../common/validation/trim-string.transform';
import {
  UNIT_BLOCK_MAX_LENGTH,
  UNIT_FLOOR_MAX,
  UNIT_FLOOR_MIN,
  UNIT_TYPE_MAX_LENGTH,
} from '../entities/unit.entity';

/** Tope del rango del masivo (1000 unidades) y del número (cabe en la columna de 16 caracteres). */
export const BULK_UNITS_MAX_RANGE = 1000;
export const BULK_UNITS_MAX_NUMBER = 999999;

export class CreateBulkUnitsDto {
  @ApiPropertyOptional({
    description: 'Bloque común para todas las unidades (ej: A, B, Torre 1)',
    example: 'A',
    maxLength: UNIT_BLOCK_MAX_LENGTH,
  })
  @IsOptional()
  @TrimString()
  @IsString()
  @MaxLength(UNIT_BLOCK_MAX_LENGTH, {
    message: `El bloque no puede superar los ${UNIT_BLOCK_MAX_LENGTH} caracteres`,
  })
  block?: string;

  @ApiProperty({
    description: 'Número inicial del rango',
    example: 101,
    minimum: 1,
    maximum: BULK_UNITS_MAX_NUMBER,
  })
  @IsInt()
  @Min(1)
  @Max(BULK_UNITS_MAX_NUMBER)
  numberFrom: number;

  @ApiProperty({
    description: 'Número final del rango',
    example: 110,
    minimum: 1,
    maximum: BULK_UNITS_MAX_NUMBER,
  })
  @IsInt()
  @Min(1)
  @Max(BULK_UNITS_MAX_NUMBER)
  numberTo: number;

  @ApiPropertyOptional({
    description: 'Piso común para todas las unidades (negativo = subterráneo)',
    example: 3,
    minimum: UNIT_FLOOR_MIN,
    maximum: UNIT_FLOOR_MAX,
  })
  @IsOptional()
  @IsInt({ message: 'El piso debe ser un número entero' })
  @Min(UNIT_FLOOR_MIN, {
    message: `El piso no puede ser menor que ${UNIT_FLOOR_MIN}`,
  })
  @Max(UNIT_FLOOR_MAX, {
    message: `El piso no puede ser mayor que ${UNIT_FLOOR_MAX}`,
  })
  floor?: number;

  @ApiPropertyOptional({
    description: 'Tipo común para todas las unidades (ej: Departamento, Casa)',
    example: 'Departamento',
    maxLength: UNIT_TYPE_MAX_LENGTH,
  })
  @IsOptional()
  @TrimString()
  @IsString()
  @MaxLength(UNIT_TYPE_MAX_LENGTH, {
    message: `El tipo no puede superar los ${UNIT_TYPE_MAX_LENGTH} caracteres`,
  })
  type?: string;

  @ApiPropertyOptional({
    description: 'Estado activo/inactivo para todas las unidades',
    example: true,
    default: true,
  })
  @IsOptional()
  @IsBoolean()
  active?: boolean;

  // Fase 4 · P5.C (creación estricta): solo el super-admin lo envía (y es
  // obligatorio para él); cualquier otro actor que lo envíe → 403.
  @ApiPropertyOptional({
    description:
      'Condominio de las unidades. Solo super-admin (obligatorio para él); otro actor → 403',
    format: 'uuid',
  })
  @IsOptional()
  @IsUUID()
  organizationId?: string;
}
