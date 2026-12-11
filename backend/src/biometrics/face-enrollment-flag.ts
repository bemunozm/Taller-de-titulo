import type { ConfigService } from '@nestjs/config';
import { BIOMETRICS_PILOT_PERMISSION } from '../common/constants/default-permissions.constant';
import { parseBooleanFlag } from '../config/env.validation';

/**
 * Interruptor global `FACE_ENROLLMENT_ENABLED` (default apagado). Una sola
 * lectura para el registro del rostro y para la galería que se entrega al
 * worker: con la función apagada no sale ningún vector.
 */
export function isFaceEnrollmentEnabled(config: ConfigService): boolean {
  return parseBooleanFlag(
    'FACE_ENROLLMENT_ENABLED',
    config.get<string>('FACE_ENROLLMENT_ENABLED'),
    false,
  );
}

/**
 * `FACE_ENROLLMENT_PILOT_ONLY` (default apagado): con el interruptor global
 * encendido, limita el registro del rostro a las cuentas con el permiso
 * `biometrics.pilot`.
 */
export function isFaceEnrollmentPilotOnly(config: ConfigService): boolean {
  return parseBooleanFlag(
    'FACE_ENROLLMENT_PILOT_ONLY',
    config.get<string>('FACE_ENROLLMENT_PILOT_ONLY'),
    false,
  );
}

/**
 * Regla ÚNICA del piloto: una cuenta puede dar consentimiento y subir poses si
 * el piloto no está restringido O tiene `biometrics.pilot`. No mira el
 * interruptor global (eso lo decide `isFaceEnrollmentEnabled`, que además
 * gobierna la galería, la ingesta de identidad, la revisión y el nivel de la
 * cámara y NO depende de la cuenta).
 */
export function isInFaceEnrollmentPilot(
  config: ConfigService,
  permissionNames: ReadonlySet<string>,
): boolean {
  return (
    !isFaceEnrollmentPilotOnly(config) ||
    permissionNames.has(BIOMETRICS_PILOT_PERMISSION)
  );
}
