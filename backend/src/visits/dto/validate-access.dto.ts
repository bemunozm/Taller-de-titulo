import { IsString, IsEnum, Matches, MaxLength } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export class ValidateAccessDto {
  @ApiProperty({
    description:
      'Identificador de la visita (código QR, código corto o patente vehicular)',
    example: 'abc123def456',
    maxLength: 64,
  })
  @IsString()
  @MaxLength(64)
  // Mismo conjunto de caracteres que `LookupVisitDto` (el identificador puede
  // ser un código corto con guion): acota el formato antes de tocar la BD.
  @Matches(/^[A-Za-z0-9 -]+$/, {
    message:
      'El identificador debe ser alfanumérico (se permiten guiones y espacios)',
  })
  identifier: string;

  @ApiProperty({
    description: 'Tipo de identificador',
    enum: ['qr', 'plate'],
    example: 'qr',
  })
  @IsEnum(['qr', 'plate'])
  type: 'qr' | 'plate';
}
