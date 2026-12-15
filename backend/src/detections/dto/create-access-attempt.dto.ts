import { IsString, IsOptional, IsUUID, IsIn } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/** Decisions the legacy `POST /detections/plates/attempts` route may record. */
export const LEGACY_ATTEMPT_DECISIONS = [
  'Permitido',
  'Denegado',
  'Duplicado',
] as const;

export class CreateAccessAttemptDto {
  @IsUUID()
  @ApiProperty({
    description: 'ID de la detección asociada',
    example: 'detection-uuid-123',
  })
  detectionId: string;

  // Only final decisions: this legacy route must never create a "Pendiente"
  // (an attempt that approving would turn into a gate opening) nor a
  // "Registrado" (only the ingest writes those).
  @IsIn(LEGACY_ATTEMPT_DECISIONS)
  @ApiProperty({
    description: 'Decisión final tomada',
    enum: LEGACY_ATTEMPT_DECISIONS,
    example: 'Permitido',
  })
  decision: (typeof LEGACY_ATTEMPT_DECISIONS)[number];

  @IsOptional()
  @IsString()
  @ApiPropertyOptional({
    description: 'Motivo o comentario asociado a la decisión',
    example: 'Visitante autorizado',
  })
  reason?: string;

  @IsOptional()
  @IsString()
  @ApiPropertyOptional({
    description: 'Método del intento (patente, facial, visitante, app)',
    example: 'patente',
  })
  method?: string;

  @IsOptional()
  @IsString()
  @ApiPropertyOptional({
    description: 'ID del residente/usuario asociado (si aplica)',
    example: 'user-uuid-123',
  })
  residenteId?: string;
}
