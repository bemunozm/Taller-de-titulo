import {
  IsBoolean,
  IsEnum,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export class RespondPendingDetectionDto {
  @ApiProperty({
    description: 'Decisión del conserje',
    enum: ['approved', 'denied'],
    example: 'approved',
  })
  @IsEnum(['approved', 'denied'])
  decision: 'approved' | 'denied';

  @ApiProperty({
    description: 'Comentario opcional del conserje',
    required: false,
    example: 'Visitante esperado por el departamento 101',
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  response?: string;

  @ApiProperty({
    description:
      'Solo al aprobar: `false` aprueba SIN ordenar la apertura del portón (el auto ya pasó o se fue). Por defecto `true`. Se ignora al rechazar.',
    required: false,
    default: true,
    example: false,
  })
  @IsOptional()
  @IsBoolean()
  openGate?: boolean;
}
