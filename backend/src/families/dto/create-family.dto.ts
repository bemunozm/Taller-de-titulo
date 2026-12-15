import {
  IsString,
  IsOptional,
  IsBoolean,
  IsUUID,
  IsNotEmpty,
  MaxLength,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { TrimString } from '../../common/validation/trim-string.transform';
import {
  FAMILY_DESCRIPTION_MAX_LENGTH,
  FAMILY_NAME_MAX_LENGTH,
} from '../entities/family.entity';

export class CreateFamilyDto {
  @ApiProperty({
    description: 'Nombre de la familia (obligatorio, sin espacios sobrantes)',
    example: 'Familia Pérez',
    maxLength: FAMILY_NAME_MAX_LENGTH,
  })
  @TrimString()
  @IsString({ message: 'El nombre debe ser un texto' })
  @IsNotEmpty({ message: 'El nombre es obligatorio' })
  @MaxLength(FAMILY_NAME_MAX_LENGTH, {
    message: `El nombre no puede superar los ${FAMILY_NAME_MAX_LENGTH} caracteres`,
  })
  name: string;

  @ApiPropertyOptional({
    description: 'Descripción de la familia',
    example: 'Familia que vive en el departamento 101',
    maxLength: FAMILY_DESCRIPTION_MAX_LENGTH,
  })
  @IsOptional()
  @TrimString()
  @IsString()
  @MaxLength(FAMILY_DESCRIPTION_MAX_LENGTH, {
    message: `La descripción no puede superar los ${FAMILY_DESCRIPTION_MAX_LENGTH} caracteres`,
  })
  description?: string;

  @ApiPropertyOptional({
    description: 'ID de la unidad asignada a esta familia',
    example: 'uuid-de-unidad',
  })
  @IsOptional()
  @IsUUID()
  unitId?: string;

  @ApiPropertyOptional({
    description: 'Estado de la familia (activa/inactiva)',
    example: true,
  })
  @IsOptional()
  @IsBoolean()
  active?: boolean;

  // Fase 4 · P5.C (creación estricta): solo el super-admin lo envía (y es
  // obligatorio para él); cualquier otro actor que lo envíe → 403. La edición
  // lo ignora (una familia no cambia de condominio).
  @ApiPropertyOptional({
    description:
      'Condominio de la familia. Solo super-admin (obligatorio para él); otro actor → 403',
    format: 'uuid',
  })
  @IsOptional()
  @IsUUID()
  organizationId?: string;
}
