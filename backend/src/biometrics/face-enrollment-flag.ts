import type { ConfigService } from '@nestjs/config';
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
