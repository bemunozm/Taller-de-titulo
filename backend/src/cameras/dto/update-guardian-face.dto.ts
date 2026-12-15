import { ApiProperty } from '@nestjs/swagger';
import { IsIn } from 'class-validator';
import {
  GUARDIAN_FACE_MODES,
  type GuardianFaceMode,
} from '../guardian-face-mode';

/**
 * Body de `PATCH /cameras/:id/guardian-face`. `faceMode` es OBLIGATORIO: un
 * body `{}` se rechaza (no se confunde 'olvide el campo' con 'apagalo').
 * Las propiedades desconocidas se rechazan (whitelist + forbidNonWhitelisted
 * del ValidationPipe global).
 */
export class UpdateGuardianFaceDto {
  @ApiProperty({
    enum: GUARDIAN_FACE_MODES,
    description:
      'Nivel del modulo de rostro: off (sin rostro), bestshot (mejor foto del rostro adjunta al paso peatonal; no identifica a nadie) o shadow (ademas compara contra los rostros registrados, en sombra; exige biometrics.manage)',
    example: 'bestshot',
  })
  @IsIn(GUARDIAN_FACE_MODES, {
    message: `faceMode debe ser uno de: ${GUARDIAN_FACE_MODES.join(', ')}`,
  })
  faceMode: GuardianFaceMode;
}
