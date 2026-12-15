/**
 * Nivel del modulo de rostro del Guardian por camara (`Camera.guardianFaceMode`).
 * Contrato compartido con el worker y el frontend: `contracts/pedestrian-passage.json`.
 *
 *  - `off`: sin rostro (el paso se registra como siempre).
 *  - `bestshot`: el worker busca el mejor rostro de cada persona seguida y lo
 *    adjunta al paso como imagen aparte. NO identifica ni calcula vectores.
 *  - `shadow`: ademas del recorte, el worker compara a quien cruza contra los
 *    rostros registrados y manda el resultado con el paso; el backend lo guarda
 *    aparte y SOLO lo ve la revision de la administracion (`biometrics.review`).
 *    No abre ni decide nada. Ponerlo exige ademas `biometrics.manage`.
 *
 * El nivel `identify` (identificacion con efecto) NO existe: llegara, si llega,
 * en una fase posterior y con sus propias condiciones (docs/05, D11).
 */
export const GUARDIAN_FACE_MODES = ['off', 'bestshot', 'shadow'] as const;
export type GuardianFaceMode = (typeof GUARDIAN_FACE_MODES)[number];

export const DEFAULT_GUARDIAN_FACE_MODE: GuardianFaceMode = 'off';

/**
 * Niveles en los que el worker adjunta el recorte del rostro al paso. El
 * backend lo consulta al recibir cada paso para que el apagado valga en el
 * servidor y no solo en el worker.
 */
const FACE_CAPTURING_MODES: readonly GuardianFaceMode[] = [
  'bestshot',
  'shadow',
];

/**
 * Niveles en los que el backend guarda la identidad que el worker manda con el
 * paso (`identity`). Hoy solo `shadow`; en cualquier otro nivel se descarta en
 * silencio.
 */
const FACE_IDENTIFYING_MODES: readonly GuardianFaceMode[] = ['shadow'];

/** `true` solo para `shadow`; un nivel ausente o desconocido cuenta como `off`. */
export function guardianFaceModeIdentifies(mode: unknown): boolean {
  return (
    isGuardianFaceMode(mode) &&
    (FACE_IDENTIFYING_MODES as readonly string[]).includes(mode)
  );
}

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
