import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsString,
  IsOptional,
  IsInt,
  Min,
  Max,
  MaxLength,
  IsNotEmpty,
  IsBoolean,
  IsUUID,
} from 'class-validator';
import { TrimString } from '../../common/validation/trim-string.transform';
import {
  UNIT_BLOCK_MAX_LENGTH,
  UNIT_FLOOR_MAX,
  UNIT_FLOOR_MIN,
  UNIT_NUMBER_MAX_LENGTH,
  UNIT_TYPE_MAX_LENGTH,
} from '../entities/unit.entity';

export class CreateUnitDto {
  @ApiPropertyOptional({
    description:
      'Bloque o torre (A, B, C, etc.). Dejar vacío para casas o condominios sin bloques',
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
    description: 'Número de la unidad (303, 101, Casa 5, etc.). Obligatorio.',
    example: '303',
    maxLength: UNIT_NUMBER_MAX_LENGTH,
  })
  @TrimString()
  @IsString({ message: 'El número debe ser un texto' })
  @IsNotEmpty({ message: 'El número es obligatorio' })
  @MaxLength(UNIT_NUMBER_MAX_LENGTH, {
    message: `El número no puede superar los ${UNIT_NUMBER_MAX_LENGTH} caracteres`,
  })
  number: string;

  @ApiPropertyOptional({
    description: 'Piso de la unidad (negativo = subterráneo)',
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
    description:
      'Tipo de unidad (texto libre; los valores que ya se guardan son Departamento, Casa, Local Comercial, Bodega, Estacionamiento y Oficina)',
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
    description: 'Estado activo de la unidad',
    default: true,
  })
  @IsOptional()
  @IsBoolean()
  active?: boolean;

  // Fase 4 · P5.C (creación estricta): solo el super-admin lo envía (y es
  // obligatorio para él); cualquier otro actor que lo envíe → 403.
  @ApiPropertyOptional({
    description:
      'Condominio de la unidad. Solo super-admin (obligatorio para él); otro actor → 403',
    format: 'uuid',
  })
  @IsOptional()
  @IsUUID()
  organizationId?: string;
}
