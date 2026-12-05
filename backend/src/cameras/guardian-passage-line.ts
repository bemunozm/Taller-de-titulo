import type { LprDirectionLine } from './lpr-settings';

/**
 * Línea de paso de la bitácora peatonal del Guardián (`Camera.guardianPassageLine`,
 * jsonb; `null` = la cámara no lleva bitácora). Contrato compartido con el
 * worker y el frontend: `contracts/pedestrian-passage.json`.
 *
 * Misma forma y mismas reglas que `lprSettings.directionLine` (coordenadas
 * normalizadas 0 a 1, largo mínimo 0,05; ver `LprDirectionLineDto` y
 * `contracts/direction-line.cases.json`): se reutiliza el tipo y la
 * validación, no se duplican. `exitSide` = lado de la línea (mirando de
 * `from` a `to`) que queda AFUERA del condominio.
 */
export type GuardianPassageLine = LprDirectionLine;
