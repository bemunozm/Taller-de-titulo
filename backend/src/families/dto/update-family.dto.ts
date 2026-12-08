import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import { TrimString } from '../../common/validation/trim-string.transform';
import {
  FAMILY_DESCRIPTION_MAX_LENGTH,
  FAMILY_NAME_MAX_LENGTH,
} from '../entities/family.entity';

/**
 * Body de `PATCH /families/:id` (todo opcional). Sin `organizationId` (una
 * familia no cambia de condominio; con `forbidNonWhitelisted`, enviarlo -> 400).
 *
 * `unitId: null` QUITA la unidad (y cierra la ocupación en el historial);
 * `description: null` o "" la vacía. `name` y `active` no admiten `null`
 * (por eso no se deriva de `PartialType(CreateFamilyDto)`, que marca todo con
 * `IsOptional` y dejaría pasar `name: null`).
 *
 * `digitalConciergeEnabled: true` exige que la familia tenga unidad (en esta
 * misma petición o ya asignada): si no, 409.
 */
export class UpdateFamilyDto {
  @ApiPropertyOptional({
    description: 'Nombre de la familia (no vacío; no admite null)',
    maxLength: FAMILY_NAME_MAX_LENGTH,
  })
  @ValidateIf((_dto: unknown, value: unknown) => value !== undefined)
  @TrimString()
  @IsString({ message: 'El nombre debe ser un texto' })
  @IsNotEmpty({ message: 'El nombre es obligatorio' })
  @MaxLength(FAMILY_NAME_MAX_LENGTH, {
    message: `El nombre no puede superar los ${FAMILY_NAME_MAX_LENGTH} caracteres`,
  })
  name?: string;

  @ApiPropertyOptional({
    description: 'Descripción. `null` o "" la quita.',
    maxLength: FAMILY_DESCRIPTION_MAX_LENGTH,
    nullable: true,
  })
  @IsOptional()
  @TrimString()
  @IsString()
  @MaxLength(FAMILY_DESCRIPTION_MAX_LENGTH, {
    message: `La descripción no puede superar los ${FAMILY_DESCRIPTION_MAX_LENGTH} caracteres`,
  })
  description?: string | null;

  @ApiPropertyOptional({
    description: 'Unidad donde vive. `null` la quita.',
    format: 'uuid',
    nullable: true,
  })
  @IsOptional()
  @IsUUID()
  unitId?: string | null;

  @ApiPropertyOptional({
    description:
      'Desactivar (false) o reactivar (true). Reactivar exige una unidad disponible, activa y no eliminada (409).',
  })
  @ValidateIf((_dto: unknown, value: unknown) => value !== undefined)
  @IsBoolean({ message: 'El estado activo debe ser verdadero o falso' })
  active?: boolean;

  @ApiPropertyOptional({
    description:
      'Conserje Digital (IA del citófono). Activarlo exige que la familia tenga unidad (409). Requiere families.update.',
    example: true,
  })
  @ValidateIf((_dto: unknown, value: unknown) => value !== undefined)
  @IsBoolean({ message: 'El conserje digital debe ser verdadero o falso' })
  digitalConciergeEnabled?: boolean;
}
