import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { TrimString } from '../../common/validation/trim-string.transform';
import {
  UNIT_BLOCK_MAX_LENGTH,
  UNIT_FLOOR_MAX,
  UNIT_FLOOR_MIN,
  UNIT_NUMBER_MAX_LENGTH,
  UNIT_TYPE_MAX_LENGTH,
} from '../entities/unit.entity';

/**
 * Body de `PATCH /units/:id` (todo opcional). Sin `organizationId`: una
 * unidad no cambia de condominio (con `forbidNonWhitelisted`, enviarlo -> 400).
 *
 * `block`, `floor` y `type` aceptan `null` (o `""` en texto) para VACIAR el
 * dato; `number` y `active` no admiten `null`. Se declara aparte de
 * `PartialType(CreateUnitDto)` porque este último marca todo con
 * `IsOptional`, que deja pasar `number: null` y rompería el identificador.
 */
export class UpdateUnitDto {
  @ApiPropertyOptional({
    description: 'Bloque o torre. `null` o "" lo quita (unidad sin bloque).',
    maxLength: UNIT_BLOCK_MAX_LENGTH,
    nullable: true,
  })
  @IsOptional()
  @TrimString()
  @IsString()
  @MaxLength(UNIT_BLOCK_MAX_LENGTH, {
    message: `El bloque no puede superar los ${UNIT_BLOCK_MAX_LENGTH} caracteres`,
  })
  block?: string | null;

  @ApiPropertyOptional({
    description: 'Número de la unidad (no vacío; no admite null).',
    maxLength: UNIT_NUMBER_MAX_LENGTH,
  })
  @ValidateIf((_dto: unknown, value: unknown) => value !== undefined)
  @TrimString()
  @IsString({ message: 'El número debe ser un texto' })
  @IsNotEmpty({ message: 'El número es obligatorio' })
  @MaxLength(UNIT_NUMBER_MAX_LENGTH, {
    message: `El número no puede superar los ${UNIT_NUMBER_MAX_LENGTH} caracteres`,
  })
  number?: string;

  @ApiPropertyOptional({
    description: 'Piso (negativo = subterráneo). `null` lo quita.',
    minimum: UNIT_FLOOR_MIN,
    maximum: UNIT_FLOOR_MAX,
    nullable: true,
  })
  @IsOptional()
  @IsInt({ message: 'El piso debe ser un número entero' })
  @Min(UNIT_FLOOR_MIN, {
    message: `El piso no puede ser menor que ${UNIT_FLOOR_MIN}`,
  })
  @Max(UNIT_FLOOR_MAX, {
    message: `El piso no puede ser mayor que ${UNIT_FLOOR_MAX}`,
  })
  floor?: number | null;

  @ApiPropertyOptional({
    description: 'Tipo de unidad (texto libre). `null` o "" lo quita.',
    maxLength: UNIT_TYPE_MAX_LENGTH,
    nullable: true,
  })
  @IsOptional()
  @TrimString()
  @IsString()
  @MaxLength(UNIT_TYPE_MAX_LENGTH, {
    message: `El tipo no puede superar los ${UNIT_TYPE_MAX_LENGTH} caracteres`,
  })
  type?: string | null;

  @ApiPropertyOptional({
    description:
      'Desactivar (false) o reactivar (true). Desactivar exige que no viva una familia en la unidad (409).',
  })
  @ValidateIf((_dto: unknown, value: unknown) => value !== undefined)
  @IsBoolean({ message: 'El estado activo debe ser verdadero o falso' })
  active?: boolean;
}
