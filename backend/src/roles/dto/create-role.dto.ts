import {
  IsArray,
  IsNotEmpty,
  IsString,
  IsUUID,
  MaxLength,
  IsOptional,
} from 'class-validator';
import { Transform } from 'class-transformer';
import { ApiProperty } from '@nestjs/swagger';

/** Recorta los espacios de los extremos (no toca valores que no son texto: los valida el decorador). */
export const trimString = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

export class CreateRoleDto {
  @ApiProperty({
    description:
      'Nombre del rol. Único sin distinguir mayúsculas ni espacios de los extremos',
    example: 'Jardinero',
    maxLength: 100,
  })
  @Transform(trimString)
  @IsNotEmpty({ message: 'El nombre del rol es obligatorio' })
  @IsString({ message: 'El nombre del rol debe ser una cadena de texto' })
  @MaxLength(100, {
    message: 'El nombre del rol no puede exceder los 100 caracteres',
  })
  name: string;

  @ApiProperty({
    description: 'Descripción detallada del rol y sus responsabilidades',
    example: 'Mantiene las áreas verdes del condominio',
    required: false,
    maxLength: 255,
  })
  @IsOptional()
  @Transform(trimString)
  @IsString({ message: 'La descripción debe ser una cadena de texto' })
  @MaxLength(255, {
    message: 'La descripción no puede exceder los 255 caracteres',
  })
  description?: string;

  @ApiProperty({
    description:
      'IDs de los permisos del rol (sin permisos de plataforma). Si se omite, el rol nace sin permisos',
    example: ['6f1c1c1e-0b53-4b8e-9d66-0d1d0f6a8a11'],
    required: false,
    type: [String],
  })
  @IsOptional()
  @IsArray({ message: 'Los permisos deben ser un array de IDs' })
  @IsUUID('all', { each: true, message: 'Cada permiso debe ser un ID válido' })
  permissionIds?: string[];
}
