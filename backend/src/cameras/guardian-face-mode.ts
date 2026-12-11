/**
 * Nivel del modulo de rostro del Guardian por camara (`Camera.guardianFaceMode`).
 * Contrato compartido con el worker y el frontend: `contracts/pedestrian-passage.json`.
 *
 *  - `off`: sin rostro (el paso se registra como siempre).
 *  - `bestshot`: el worker busca el mejor rostro de cada persona seguida y lo
 *    adjunta al paso como imagen aparte. NO identifica ni calcula vectores.
 *
 * Los niveles `shadow` e `identify` llegan en una fase posterior: para
 * habilitarlos basta agregarlos a esta lista (el DTO, la entidad y los tests
 * leen de aqui).
 */
export const GUARDIAN_FACE_MODES = ['off', 'bestshot'] as const;
export type GuardianFaceMode = (typeof GUARDIAN_FACE_MODES)[number];

export const DEFAULT_GUARDIAN_FACE_MODE: GuardianFaceMode = 'off';

/**
 * Niveles en los que el worker adjunta el recorte del rostro al paso. El
 * backend lo consulta al recibir cada paso para que el apagado valga en el
 * servidor y no solo en el worker.
 */
const FACE_CAPTURING_MODES: readonly GuardianFaceMode[] = ['bestshot'];

/** `true` si el nivel guarda rostros; un nivel ausente o desconocido cuenta como `off`. */
export function guardianFaceModeCapturesFace(mode: unknown): boolean {
  return (
    isGuardianFaceMode(mode) &&
    (FACE_CAPTURING_MODES as readonly string[]).includes(mode)
  );
}

export function isGuardianFaceMode(value: unknown): value is GuardianFaceMode {
  return (
    typeof value === 'string' &&
    (GUARDIAN_FACE_MODES as readonly string[]).includes(value)
  );
}
