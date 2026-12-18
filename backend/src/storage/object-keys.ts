import { randomUUID } from 'node:crypto';

/**
 * ÚNICO lugar donde se construyen las claves de objeto (contrato:
 * `contracts/media-storage.json` -> `objectKeys`). Son opacas: llevan el id
 * del condominio/usuario, la fecha UTC del evento y un UUID aleatorio; nunca
 * una patente, un nombre ni ningún dato personal. La clave NUNCA sale en una
 * respuesta HTTP ni en un log.
 *
 * Todo lo que cuelga de `org/` lo barre el lifecycle del bucket a los 120
 * días (red de seguridad para huérfanos; la retención real la aplica el
 * backend).
 */

const UUID =
  '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

/** `yyyy/mm/dd` de la fecha UTC. */
function datePath(at: Date): string {
  return `${at.getUTCFullYear()}/${pad(at.getUTCMonth() + 1)}/${pad(at.getUTCDate())}`;
}

function assertId(name: string, value: string): void {
  if (!new RegExp(`^${UUID}$`).test(value)) {
    throw new Error(`${name} debe ser un UUID para construir una clave`);
  }
}

/** Fuente de UUID inyectable (tests). */
export type UuidSource = () => string;

export function anomalySnapshotKey(
  organizationId: string,
  at: Date,
  uuid: UuidSource = randomUUID,
): string {
  assertId('organizationId', organizationId);
  return `org/${organizationId}/anomalies/${datePath(at)}/${uuid()}.jpg`;
}

export function pedestrianPassageSnapshotKey(
  organizationId: string,
  at: Date,
  uuid: UuidSource = randomUUID,
): string {
  assertId('organizationId', organizationId);
  return `org/${organizationId}/pedestrian-passages/${datePath(at)}/${uuid()}.jpg`;
}

/**
 * Recorte del rostro adjunto a un paso peatonal (modulo de rostro, nivel
 * `bestshot`). Cuelga del mismo prefijo que la foto del paso; el sufijo
 * `-face` la distingue.
 */
export function pedestrianPassageFaceKey(
  organizationId: string,
  at: Date,
  uuid: UuidSource = randomUUID,
): string {
  assertId('organizationId', organizationId);
  return `org/${organizationId}/pedestrian-passages/${datePath(at)}/${uuid()}-face.jpg`;
}

/**
 * Recorte alineado 112x112 que el worker adjunta a un paso para auditarlo
 * (`face_shots`). Mismo prefijo y misma retención que la foto del paso; el
 * sufijo `-shot` lo distingue.
 */
export function pedestrianPassageFaceShotKey(
  organizationId: string,
  at: Date,
  uuid: UuidSource = randomUUID,
): string {
  assertId('organizationId', organizationId);
  return `org/${organizationId}/pedestrian-passages/${datePath(at)}/${uuid()}-shot.jpg`;
}

export function plateCropKey(
  organizationId: string,
  at: Date,
  uuid: UuidSource = randomUUID,
): string {
  assertId('organizationId', organizationId);
  return `org/${organizationId}/plates/${datePath(at)}/${uuid()}-crop.jpg`;
}

export function plateFrameKey(
  organizationId: string,
  at: Date,
  uuid: UuidSource = randomUUID,
): string {
  assertId('organizationId', organizationId);
  return `org/${organizationId}/plates/${datePath(at)}/${uuid()}-frame.jpg`;
}

/**
 * Foto del VEHÍCULO de un cruce (con o sin patente leída). Mismo prefijo `org/`
 * y misma retención de imágenes que las de las detecciones; el sufijo
 * `-vehicle` la distingue del cuadro (`-frame`).
 */
export function vehicleCrossingSnapshotKey(
  organizationId: string,
  at: Date,
  uuid: UuidSource = randomUUID,
): string {
  assertId('organizationId', organizationId);
  return `org/${organizationId}/crossings/${datePath(at)}/${uuid()}-vehicle.jpg`;
}

/** Cuadro completo (con la caja del vehículo) de un cruce. */
export function vehicleCrossingFrameKey(
  organizationId: string,
  at: Date,
  uuid: UuidSource = randomUUID,
): string {
  assertId('organizationId', organizationId);
  return `org/${organizationId}/crossings/${datePath(at)}/${uuid()}-frame.jpg`;
}

/** Extensiones de foto de perfil aceptadas. */
export type ProfilePictureExtension = 'jpg' | 'png' | 'webp';

export function profilePictureKey(
  userId: string,
  extension: ProfilePictureExtension,
  uuid: UuidSource = randomUUID,
): string {
  assertId('userId', userId);
  return `users/${userId}/profile/${uuid()}.${extension}`;
}

/**
 * Recorte alineado (112x112) de una pose del rostro del residente. Va bajo
 * `users/` a propósito: el prefijo `org/` tiene borrado automático a los 120
 * días en el bucket y la biometría se conserva mientras dure el consentimiento.
 */
export function faceEnrollmentKey(
  userId: string,
  uuid: UuidSource = randomUUID,
): string {
  assertId('userId', userId);
  return `users/${userId}/face/${uuid()}.jpg`;
}

/**
 * Prefijo de TODOS los recortes de rostro de una persona. Sirve para barrer
 * objetos huérfanos (subidos a R2 sin fila) al purgar a la persona.
 */
export function faceEnrollmentPrefix(userId: string): string {
  assertId('userId', userId);
  return `users/${userId}/face/`;
}

/** Patrones de una clave válida (para validar lo que llega de la BD). */
const KEY_PATTERNS: readonly RegExp[] = [
  new RegExp(
    `^org/${UUID}/(anomalies|pedestrian-passages)/\\d{4}/\\d{2}/\\d{2}/${UUID}\\.jpg$`,
  ),
  new RegExp(
    `^org/${UUID}/pedestrian-passages/\\d{4}/\\d{2}/\\d{2}/${UUID}-(face|shot)\\.jpg$`,
  ),
  new RegExp(
    `^org/${UUID}/plates/\\d{4}/\\d{2}/\\d{2}/${UUID}-(crop|frame)\\.jpg$`,
  ),
  new RegExp(
    `^org/${UUID}/crossings/\\d{4}/\\d{2}/\\d{2}/${UUID}-(vehicle|frame)\\.jpg$`,
  ),
  new RegExp(`^users/${UUID}/profile/${UUID}\\.(jpg|png|webp)$`),
  new RegExp(`^users/${UUID}/face/${UUID}\\.jpg$`),
];

/** ¿`key` tiene la forma de una clave de este sistema? */
export function isObjectKey(key: unknown): key is string {
  return (
    typeof key === 'string' &&
    key.length <= 512 &&
    KEY_PATTERNS.some((pattern) => pattern.test(key))
  );
}
