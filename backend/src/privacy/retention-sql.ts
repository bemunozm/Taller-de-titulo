import { PendingActionStatus } from '../agent/entities/pending-action.entity';
import { SessionStatus } from '../digital-concierge/entities/concierge-session.entity';
import { VehicleAccessLevel } from '../vehicles/vehicle-access';
import { VisitStatus } from '../visits/entities/visit.entity';
import type { RetentionPeriodName } from '../config/env.validation';
import { ANONYMIZED_MARKER, MASKED_PLATE } from './privacy-identifiers';
import type { SqlStatement } from './sql-rows';

/**
 * Fase 4 · P7.R (docs/modulos/privacidad-ley-21719.md §3): SQL de las
 * categorías de retención que se resuelven en la BD sin pasos externos (las
 * que borran objetos en Cloudflare R2 viven en `RetentionRepository`; las
 * categorías con `mediaKeyColumn` también pasan por el borrado remoto, ver
 * `mediaBatchStatement`).
 *
 * Reglas comunes:
 *  - El corte se calcula en Postgres (`now() - make_interval(days => $1)`),
 *    igual que los defaults `now()` con los que se escribieron las filas
 *    (algunas columnas son `timestamp` sin zona).
 *  - Cada lote toma sus candidatos con `FOR UPDATE SKIP LOCKED`: una fila
 *    que otra transacción está escribiendo se salta y queda para la próxima
 *    corrida; el `WHERE` se reevalúa sobre la versión bloqueada.
 *  - Idempotentes: el `WHERE` excluye lo ya procesado (`anonymizedAt`,
 *    imagen ya vacía o fila ya borrada).
 *  - El UPDATE/DELETE va en un CTE y la sentencia termina en `SELECT
 *    count(*)`: así `DataSource.query` devuelve filas (ver sql-rows.ts).
 */

/** Visitas que ya no cambian: las únicas que se anonimizan. */
export const TERMINAL_VISIT_STATUSES: readonly VisitStatus[] = Object.freeze([
  VisitStatus.COMPLETED,
  VisitStatus.CANCELLED,
  VisitStatus.EXPIRED,
  VisitStatus.DENIED,
]);

/** Sesiones del conserje cerradas: nunca se toca una `ACTIVE`. */
export const TERMINAL_SESSION_STATUSES: readonly SessionStatus[] =
  Object.freeze([
    SessionStatus.COMPLETED,
    SessionStatus.CANCELLED,
    SessionStatus.TIMEOUT,
  ]);

/**
 * Acciones del agente que se borran al cumplir el plazo: TODAS, también
 * `PENDING` (corrección P7, QA M2). Una acción solo se ejecuta dentro de
 * `PENDING_ACTION_MAX_AGE_MS` (15 min) desde su creación, así que con el
 * plazo de retención (días) ninguna puede aprobarse ni reanudarse.
 */
export const DELETABLE_PENDING_ACTION_STATUSES: readonly PendingActionStatus[] =
  Object.freeze(Object.values(PendingActionStatus));

/** Antigüedad (ms) desde la que se borra una fila de `rateLimit` (1 día). */
export const RATE_LIMIT_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/**
 * Fecha de cierre de una visita (misma expresión que el índice parcial
 * `IDX_visits_retention_candidates`): la salida, o lo que ocurra primero
 * entre el fin de la validez y la última escritura (corrección P7, QA M5:
 * una visita cancelada o rechazada se cierra cuando se cancela, no al final
 * de una validez que puede estar lejos en el futuro).
 */
export const VISIT_CLOSED_AT_SQL = `COALESCE("exitTime", LEAST("validUntil", "updatedAt"))`;

/** Fecha de cierre de una sesión del conserje (misma expresión que el índice parcial). */
export const SESSION_CLOSED_AT_SQL = `COALESCE("endTime", "updatedAt")`;

/** `residentsNotified` sin nombres: `[{ id, name: null }]` (las entradas que no son objeto se descartan). */
export const ANONYMIZED_RESIDENTS_NOTIFIED_SQL = `CASE WHEN jsonb_typeof(t."residentsNotified") = 'array' THEN (
    SELECT COALESCE(jsonb_agg(jsonb_build_object('id', e.value -> 'id', 'name', NULL) ORDER BY e.ordinality), '[]'::jsonb)
    FROM jsonb_array_elements(t."residentsNotified") WITH ORDINALITY AS e(value, ordinality)
    WHERE jsonb_typeof(e.value) = 'object'
  ) ELSE NULL END`;

/**
 * SET que anonimiza una visita (alias de la tabla: `t`). También suelta el
 * vehículo (`vehicleId` = NULL; corrección P7, QA B1): la patente del
 * visitante vive en `vehicles` y la UI la mostraba por esa relación. El
 * vehículo de visita que queda huérfano lo borra `visitorVehicles`.
 */
export function anonymizeVisitSetSql(markerParam: string): string {
  return `"visitorName" = ${markerParam}, "visitorRut" = NULL, "visitorPhone" = NULL, "requestedPlate" = NULL, "reason" = NULL, "qrCode" = NULL, "shortCode" = NULL, "vehicleId" = NULL, "anonymizedAt" = COALESCE(t."anonymizedAt", now())`;
}

/**
 * Vehículo de VISITA huérfano (alias opcional `alias`): nivel visitante,
 * sin dueño y sin ninguna visita que lo use. Los de residentes (con dueño) no
 * entran: se van con la cuenta (`UsersService.anonymizeDisabledUser`).
 */
export function orphanVisitorVehicleSql(alias: string): string {
  return `${alias}."accessLevel" = '${VehicleAccessLevel.VISITOR}' AND ${alias}."ownerId" IS NULL AND NOT EXISTS (SELECT 1 FROM "visits" vv WHERE vv."vehicleId" = ${alias}."id")`;
}

/** SET que anonimiza una sesión del conserje (alias de la tabla: `t`). */
export const ANONYMIZE_SESSION_SET_SQL = `"visitorName" = NULL, "visitorRut" = NULL, "visitorPhone" = NULL, "vehiclePlate" = NULL, "visitReason" = NULL, "visitorId" = NULL, "residentsNotified" = ${ANONYMIZED_RESIDENTS_NOTIFIED_SQL}, "transcript" = '[]'::jsonb, "functionCalls" = '[]'::jsonb, "anonymizedAt" = COALESCE(t."anonymizedAt", now())`;

/**
 * Datos del invitado de una solicitud de invitación del hogar (alias de la
 * tabla: `t`). La fila se CONSERVA (quién, cuándo y qué se decidió es
 * auditoría); solo pierden el valor los datos personales de un tercero.
 */
export const ANONYMIZE_HOUSEHOLD_INVITATION_SET_SQL = `"rut" = NULL, "name" = NULL, "email" = NULL, "phone" = NULL, "age" = NULL, "rejectionReason" = NULL, "updatedAt" = now()`;

/** La solicitud aún conserva algún dato personal del invitado (idempotencia del barrido). */
const INVITATION_HAS_PERSONAL_DATA_SQL = `("rut" IS NOT NULL OR "name" IS NOT NULL OR "email" IS NOT NULL OR "phone" IS NOT NULL OR "age" IS NOT NULL OR "rejectionReason" IS NOT NULL)`;

/** Fecha en que se resolvió una solicitud (`decidedAt`; `updatedAt` si faltara). */
const INVITATION_DECIDED_AT_SQL = `COALESCE("decidedAt", "updatedAt")`;

/** Corte de un plazo en días; `param` es el placeholder de los días. */
function cutoff(param: string): string {
  return `now() - make_interval(days => ${param}::int)`;
}

export type SetBasedCategory =
  | 'anomalyImages'
  | 'vehicleCrossingImages'
  | 'pedestrianPassageImages'
  | 'pedestrianPassageFaceShots'
  | 'faceIdentifications'
  | 'visits'
  | 'conciergeSessions'
  | 'visitorVehicles'
  | 'vehicleCrossingsAnonymize'
  | 'anomalies'
  | 'pedestrianPassages'
  | 'householdInvitationsClosed'
  | 'householdInvitationsApproved'
  | 'notifications'
  | 'pushDevices'
  | 'faceCameraLearnedExpired'
  | 'faceEnrollmentsPurge'
  | 'pedestrianPassageFaceShotsPurge'
  | 'biometricConsentEvidence'
  | 'pendingActions'
  | 'auditLogs'
  | 'systemLogs'
  | 'authSessions'
  | 'authVerifications'
  | 'pendingEmailChanges'
  | 'authRateLimits';

export type RetentionAction = 'delete' | 'anonymize' | 'purge-images';

/**
 * `personal`: datos personales, los gobierna `RETENTION_ENABLED`.
 * `technical`: limpieza técnica (logs del sistema y tablas de better-auth),
 * corre siempre (decisión de Nova, QA M4).
 */
export type RetentionKind = 'personal' | 'technical';

/** Categoría que se barre con una sola sentencia por lote. */
export interface SetBasedSweep {
  readonly category: SetBasedCategory;
  readonly action: RetentionAction;
  readonly kind: RetentionKind;
  /** Plazo que la gobierna; `null` = vencimiento propio (better-auth). */
  readonly period: RetentionPeriodName | null;
  readonly table: string;
  /** `WHERE` de los candidatos (columnas sin alias). */
  readonly where: string;
  /** Parámetros del `WHERE` (`$1`...), a partir de los días del plazo. */
  readonly params: (days: number) => unknown[];
  readonly orderBy: string;
  /** SET del UPDATE (solo `anonymize`/`purge-images`; alias `t`). */
  readonly set?: string;
  /** Parámetros extra del SET, a continuación de los del `WHERE`. */
  readonly setParams?: readonly unknown[];
  /**
   * Columna con la CLAVE del objeto en R2 de las filas de la categoría. Si
   * existe, el servicio borra primero los objetos y solo limpia/borra las
   * filas cuyo borrado remoto tuvo éxito (ver `RetentionService`).
   */
  readonly mediaKeyColumn?: string;
  /**
   * Otras columnas con la clave de un objeto de R2 de la MISMA fila (p. ej. el
   * recorte del rostro de un paso peatonal, `faceKey`). Se borran junto con la
   * principal; si el borrado de cualquiera falla, la fila se conserva entera.
   */
  readonly extraMediaKeyColumns?: readonly string[];
}

const DAYS_PARAM = (days: number): unknown[] => [days];

/**
 * Categorías set-based, en el orden en que corren: primero imágenes (el
 * plazo más corto), después anonimizaciones y al final los borrados (los
 * técnicos al final).
 */
export const SET_BASED_SWEEPS: readonly SetBasedSweep[] = Object.freeze([
  {
    category: 'anomalyImages',
    kind: 'personal',
    action: 'purge-images',
    period: 'RETENTION_IMAGES_DAYS',
    table: 'anomaly_events',
    // Con clave de R2 o con la columna legacy (mientras el traspaso no la vacíe).
    where: `("snapshotKey" IS NOT NULL OR "snapshotJpegB64" IS NOT NULL) AND "timestamp" < ${cutoff('$1')}`,
    params: DAYS_PARAM,
    orderBy: '"timestamp"',
    set: '"snapshotKey" = NULL, "snapshotJpegB64" = NULL',
    mediaKeyColumn: 'snapshotKey',
  },
  {
    // Cruces de vehículo (con o sin patente leída): la foto del vehículo y el cuadro vencen
    // junto con las de las detecciones (RETENTION_IMAGES_DAYS); la fila sigue (las métricas
    // cuentan los cruces) y se anonimiza con RETENTION_ACCESS_LOG_DAYS. También se barren las
    // imágenes de una fila ya anonimizada cuyo objeto en R2 no se pudo borrar.
    category: 'vehicleCrossingImages',
    kind: 'personal',
    action: 'purge-images',
    period: 'RETENTION_IMAGES_DAYS',
    table: 'vehicle_crossings',
    where: `("snapshotKey" IS NOT NULL OR "frameKey" IS NOT NULL) AND ("crossedAt" < ${cutoff('$1')} OR "anonymizedAt" IS NOT NULL)`,
    params: DAYS_PARAM,
    orderBy: '"crossedAt"',
    set: '"snapshotKey" = NULL, "frameKey" = NULL',
    mediaKeyColumn: 'snapshotKey',
    extraMediaKeyColumns: ['frameKey'],
  },
  {
    // Bitácora peatonal: la foto del cuadro vence junto con las demás
    // imágenes (la fila sigue hasta RETENTION_ANOMALIES_DAYS).
    category: 'pedestrianPassageImages',
    kind: 'personal',
    action: 'purge-images',
    period: 'RETENTION_IMAGES_DAYS',
    table: 'pedestrian_passages',
    where: `("snapshotKey" IS NOT NULL OR "snapshotJpegB64" IS NOT NULL OR "faceKey" IS NOT NULL) AND "crossedAt" < ${cutoff('$1')}`,
    params: DAYS_PARAM,
    orderBy: '"crossedAt"',
    // El recorte del rostro (modulo de rostro) vence con la misma ventana.
    set: '"snapshotKey" = NULL, "snapshotJpegB64" = NULL, "faceKey" = NULL, "faceQuality" = NULL',
    mediaKeyColumn: 'snapshotKey',
    extraMediaKeyColumns: ['faceKey'],
  },
  {
    // Recortes alineados que el worker adjunta a un paso para auditarlo
    // (`face_shots`): el objeto de R2 y la FILA se borran con el mismo plazo que
    // la foto del paso (sin foto no hay nada que auditar). La clave se borra en
    // R2 ANTES de la fila; si falla, la fila se conserva y se reintenta.
    category: 'pedestrianPassageFaceShots',
    kind: 'personal',
    action: 'delete',
    period: 'RETENTION_IMAGES_DAYS',
    table: 'pedestrian_passage_face_shots',
    where: `"createdAt" < ${cutoff('$1')}`,
    params: DAYS_PARAM,
    orderBy: '"createdAt"',
    mediaKeyColumn: 'key',
  },
  {
    // Identificación facial en sombra: el resultado se BORRA con el mismo plazo
    // que la foto del paso (sin foto no se puede revisar). `createdAt` es la
    // hora de ingesta del paso (diferencia de segundos con `crossedAt`).
    category: 'faceIdentifications',
    kind: 'personal',
    action: 'delete',
    period: 'RETENTION_IMAGES_DAYS',
    table: 'face_identifications',
    where: `"createdAt" < ${cutoff('$1')}`,
    params: DAYS_PARAM,
    orderBy: '"createdAt"',
  },
  {
    category: 'visits',
    kind: 'personal',
    action: 'anonymize',
    period: 'RETENTION_VISITS_DAYS',
    table: 'visits',
    where: `"anonymizedAt" IS NULL AND "status"::text = ANY($2::text[]) AND ${VISIT_CLOSED_AT_SQL} < ${cutoff('$1')}`,
    params: (days) => [days, [...TERMINAL_VISIT_STATUSES]],
    orderBy: VISIT_CLOSED_AT_SQL,
    // El marcador va como parámetro ($4: días, estados y límite antes).
    set: anonymizeVisitSetSql('$4'),
    setParams: [ANONYMIZED_MARKER],
  },
  {
    category: 'conciergeSessions',
    kind: 'personal',
    action: 'anonymize',
    period: 'RETENTION_VISITS_DAYS',
    table: 'concierge_sessions',
    where: `"anonymizedAt" IS NULL AND "status"::text = ANY($2::text[]) AND ${SESSION_CLOSED_AT_SQL} < ${cutoff('$1')}`,
    params: (days) => [days, [...TERMINAL_SESSION_STATUSES]],
    orderBy: SESSION_CLOSED_AT_SQL,
    set: ANONYMIZE_SESSION_SET_SQL,
  },
  {
    // Corrección P7 (QA B1): vehículos de visita huérfanos (después de
    // anonimizar las visitas, que sueltan su `vehicleId`). `updatedAt`: un
    // vehículo que una visita nueva reutiliza sigue referenciado y no entra.
    category: 'visitorVehicles',
    kind: 'personal',
    action: 'delete',
    period: 'RETENTION_VISITS_DAYS',
    table: 'vehicles',
    where: `"updatedAt" < ${cutoff('$1')} AND ${orphanVisitorVehicleSql('"vehicles"')}`,
    params: DAYS_PARAM,
    orderBy: '"updatedAt"',
  },
  {
    // Cruces de vehículo: la patente que el worker ya había emitido se enmascara con el plazo del
    // registro de accesos, igual que la detección (la fila sigue: las métricas la cuentan).
    category: 'vehicleCrossingsAnonymize',
    kind: 'personal',
    action: 'anonymize',
    period: 'RETENTION_ACCESS_LOG_DAYS',
    table: 'vehicle_crossings',
    where: `"anonymizedAt" IS NULL AND "plate" IS NOT NULL AND "crossedAt" < ${cutoff('$1')}`,
    params: DAYS_PARAM,
    orderBy: '"crossedAt"',
    // La patente enmascarada va como parámetro ($3: días y límite antes).
    set: '"plate" = $3, "anonymizedAt" = now()',
    setParams: [MASKED_PLATE],
  },
  {
    category: 'anomalies',
    kind: 'personal',
    action: 'delete',
    period: 'RETENTION_ANOMALIES_DAYS',
    table: 'anomaly_events',
    where: `"timestamp" < ${cutoff('$1')}`,
    params: DAYS_PARAM,
    orderBy: '"timestamp"',
    // Borra el objeto de R2 ANTES de la fila; si el borrado remoto falla, la
    // fila (y su clave) se conservan y se reintentan en la próxima corrida.
    mediaKeyColumn: 'snapshotKey',
  },
  {
    // Bitácora peatonal: la fila (sin foto desde RETENTION_IMAGES_DAYS) se
    // borra con el mismo plazo que las anomalías.
    category: 'pedestrianPassages',
    kind: 'personal',
    action: 'delete',
    period: 'RETENTION_ANOMALIES_DAYS',
    table: 'pedestrian_passages',
    where: `"crossedAt" < ${cutoff('$1')}`,
    params: DAYS_PARAM,
    orderBy: '"crossedAt"',
    mediaKeyColumn: 'snapshotKey',
    extraMediaKeyColumns: ['faceKey'],
  },
  {
    // Solicitudes de invitación que nadie aprobó (rechazadas, canceladas o
    // vencidas): no hay cuenta, el dato del tercero no tiene para qué quedarse.
    category: 'householdInvitationsClosed',
    kind: 'personal',
    action: 'anonymize',
    period: 'RETENTION_INVITATIONS_CLOSED_DAYS',
    table: 'household_invitations',
    where: `"status"::text IN ('rejected', 'cancelled', 'expired') AND ${INVITATION_HAS_PERSONAL_DATA_SQL} AND ${INVITATION_DECIDED_AT_SQL} < ${cutoff('$1')}`,
    params: DAYS_PARAM,
    orderBy: INVITATION_DECIDED_AT_SQL,
    set: ANONYMIZE_HOUSEHOLD_INVITATION_SET_SQL,
  },
  {
    // Aprobadas: los datos ya viven en la cuenta creada (`user`).
    category: 'householdInvitationsApproved',
    kind: 'personal',
    action: 'anonymize',
    period: 'RETENTION_INVITATIONS_APPROVED_DAYS',
    table: 'household_invitations',
    where: `"status"::text = 'approved' AND ${INVITATION_HAS_PERSONAL_DATA_SQL} AND ${INVITATION_DECIDED_AT_SQL} < ${cutoff('$1')}`,
    params: DAYS_PARAM,
    orderBy: INVITATION_DECIDED_AT_SQL,
    set: ANONYMIZE_HOUSEHOLD_INVITATION_SET_SQL,
  },
  {
    category: 'notifications',
    kind: 'personal',
    action: 'delete',
    period: 'RETENTION_NOTIFICATIONS_DAYS',
    table: 'notifications',
    where: `"createdAt" < ${cutoff('$1')}`,
    params: DAYS_PARAM,
    orderBy: '"createdAt"',
  },
  {
    // Equipos de avisos con la app cerrada YA dados de baja (borrado lógico):
    // guardan el endpoint y las claves de la suscripción, que no sirven de
    // nada y no deben quedarse. La baja por inactividad (60 días sin actividad)
    // la hace `PushDevicesService`; acá se borra lo dado de baja hace > 30 días.
    category: 'pushDevices',
    kind: 'technical',
    action: 'delete',
    period: null,
    table: 'push_devices',
    where: `"deletedAt" IS NOT NULL AND "deletedAt" < now() - interval '30 days'`,
    params: () => [],
    orderBy: '"deletedAt"',
  },
  {
    // Biometría: vectores aprendidos de la cámara (`camera_confirmed`) que
    // superaron su TTL (FACE_CAMERA_LEARNED_TTL_DAYS, 180 días por defecto) se
    // dan de baja AUNQUE la persona siga registrada: baja lógica con el vector
    // anulado (no se puede volver a usar) y, si tienen recorte, el barrido
    // `faceEnrollmentsPurge` (más abajo) borra el objeto de R2 y fija
    // `purgedAt`. Las selfies y los derivados NO se tocan.
    category: 'faceCameraLearnedExpired',
    kind: 'personal',
    action: 'anonymize',
    period: 'FACE_CAMERA_LEARNED_TTL_DAYS',
    table: 'face_enrollments',
    where: `"source" = 'camera_confirmed' AND "deletedAt" IS NULL AND "createdAt" < ${cutoff('$1')}`,
    params: DAYS_PARAM,
    orderBy: '"createdAt"',
    set: `"embedding" = NULL, "deletedAt" = now(), "purgedAt" = CASE WHEN t."photoKey" IS NULL THEN now() ELSE NULL END`,
  },
  {
    // Biometría: recortes del rostro de poses YA dadas de baja (reemplazadas,
    // borradas o purgadas al revocar el consentimiento) cuyo objeto no se pudo
    // borrar en R2 en el momento. El vector ya está anulado en la base; acá se
    // reintenta el borrado del objeto y recién entonces se vacía `photoKey` y se
    // fija `purgedAt`. Es limpieza TÉCNICA (corre aunque RETENTION_ENABLED sea
    // false): una revocación no puede quedar a medias por un apagado de la
    // retención. Margen de 10 minutos: la propia operación borra el objeto en el
    // acto y no debe competir con este barrido.
    category: 'faceEnrollmentsPurge',
    kind: 'technical',
    action: 'purge-images',
    period: null,
    table: 'face_enrollments',
    where: `"deletedAt" IS NOT NULL AND "photoKey" IS NOT NULL AND "deletedAt" < now() - interval '10 minutes'`,
    params: () => [],
    orderBy: '"deletedAt"',
    set: '"photoKey" = NULL, "purgedAt" = now()',
    mediaKeyColumn: 'photoKey',
  },
  {
    // Recortes de auditoría marcados para borrar al REVOCAR a la persona de su
    // paso (`biometric-purge`): la operación borra el objeto en el acto y este
    // barrido reintenta los que fallaron. Limpieza TÉCNICA (corre aunque
    // RETENTION_ENABLED sea false) y sin plazo: una revocación no puede quedar
    // a medias. Margen de 10 minutos para no competir con la propia operación.
    category: 'pedestrianPassageFaceShotsPurge',
    kind: 'technical',
    action: 'delete',
    period: null,
    table: 'pedestrian_passage_face_shots',
    where: `"purgeAt" IS NOT NULL AND "purgeAt" < now() - interval '10 minutes'`,
    params: () => [],
    orderBy: '"purgeAt"',
    mediaKeyColumn: 'key',
  },
  {
    // Biometría: evidencia (IP y user-agent) de un consentimiento YA REVOCADO.
    // Se conserva RETENTION_BIOMETRIC_EVIDENCE_DAYS desde `revokedAt` y luego se
    // anula; la fila, `textVersion`, `textSha256`, `ageAtGrant`, las fechas y el
    // motivo se quedan (no identifican por sí solos). NUNCA toca un
    // consentimiento vigente (`revokedAt IS NOT NULL`). La revocación por
    // supresión o con plazo 0 ya la anula en el acto (`revokeAndPurgeBiometrics`).
    category: 'biometricConsentEvidence',
    kind: 'personal',
    action: 'anonymize',
    period: 'RETENTION_BIOMETRIC_EVIDENCE_DAYS',
    table: 'biometric_consents',
    where: `"revokedAt" IS NOT NULL AND ("ip" IS NOT NULL OR "userAgent" IS NOT NULL) AND "revokedAt" < ${cutoff('$1')}`,
    params: DAYS_PARAM,
    orderBy: '"revokedAt"',
    set: '"ip" = NULL, "userAgent" = NULL, "updatedAt" = now()',
  },
  {
    category: 'pendingActions',
    kind: 'personal',
    action: 'delete',
    period: 'RETENTION_PENDING_ACTIONS_DAYS',
    table: 'pending_actions',
    // Todas, también PENDING (ver DELETABLE_PENDING_ACTION_STATUSES).
    where: `"createdAt" < ${cutoff('$1')}`,
    params: DAYS_PARAM,
    orderBy: '"createdAt"',
  },
  {
    category: 'auditLogs',
    kind: 'personal',
    action: 'delete',
    period: 'RETENTION_AUDIT_DAYS',
    table: 'audit_logs',
    where: `"createdAt" < ${cutoff('$1')}`,
    params: DAYS_PARAM,
    orderBy: '"createdAt"',
  },
  {
    category: 'systemLogs',
    kind: 'technical',
    action: 'delete',
    period: 'RETENTION_SYSTEM_LOGS_DAYS',
    table: 'system_logs',
    where: `"created_at" < ${cutoff('$1')}`,
    params: DAYS_PARAM,
    orderBy: '"created_at"',
  },
  {
    category: 'authSessions',
    kind: 'technical',
    action: 'delete',
    period: null,
    table: 'session',
    where: `"expiresAt" < now()`,
    params: () => [],
    orderBy: '"expiresAt"',
  },
  {
    category: 'authVerifications',
    kind: 'technical',
    action: 'delete',
    period: null,
    table: 'verification',
    where: `"expiresAt" < now()`,
    params: () => [],
    orderBy: '"expiresAt"',
  },
  {
    // Cambios de correo propio sin confirmar: guardan una dirección personal y
    // ya no sirven vencidos (el enlace dura 1 hora). Técnica: corre siempre.
    category: 'pendingEmailChanges',
    kind: 'technical',
    action: 'delete',
    period: null,
    table: 'pending_email_changes',
    where: `"expiresAt" < now()`,
    params: () => [],
    orderBy: '"expiresAt"',
  },
  {
    category: 'authRateLimits',
    kind: 'technical',
    action: 'delete',
    period: null,
    table: 'rateLimit',
    // `lastRequest` es epoch en ms (bigint).
    where: `"lastRequest" < (extract(epoch from now()) * 1000)::bigint - $1::bigint`,
    params: () => [RATE_LIMIT_MAX_AGE_MS],
    orderBy: '"lastRequest"',
  },
]);

/** Cuántas filas procesaría la categoría (dry-run). */
export function countStatement(
  sweep: SetBasedSweep,
  days: number,
): SqlStatement {
  return {
    sql: `SELECT count(*)::int AS "count" FROM "${sweep.table}" WHERE ${sweep.where}`,
    params: sweep.params(days),
  };
}

/** Un lote de la categoría: procesa hasta `limit` filas y devuelve `affected`. */
export function batchStatement(
  sweep: SetBasedSweep,
  days: number,
  limit: number,
): SqlStatement {
  const params = sweep.params(days);
  const limitParam = `$${params.length + 1}`;
  const candidates = `SELECT "id" FROM "${sweep.table}" WHERE ${sweep.where} ORDER BY ${sweep.orderBy} LIMIT ${limitParam} FOR UPDATE SKIP LOCKED`;
  const mutation =
    sweep.action === 'delete'
      ? `DELETE FROM "${sweep.table}" t USING candidates c WHERE t."id" = c."id" RETURNING 1`
      : `UPDATE "${sweep.table}" t SET ${requireSet(sweep)} FROM candidates c WHERE t."id" = c."id" RETURNING 1`;
  return {
    sql: `WITH candidates AS (${candidates}), affected AS (${mutation}) SELECT count(*)::int AS "affected" FROM affected`,
    params: [...params, limit, ...(sweep.setParams ?? [])],
  };
}

function requireSet(sweep: SetBasedSweep): string {
  if (!sweep.set) {
    throw new Error(`La categoría ${sweep.category} no define su SET`);
  }
  return sweep.set;
}

/**
 * Lote de una categoría con `mediaKeyColumn`: hasta `limit` filas que
 * cumplen el `WHERE` con su clave de R2 (`mediaKey`, null si solo tenían la
 * columna legacy o ninguna imagen), sin las `excludeIds` (las que en esta
 * corrida no se pudieron borrar en R2). No bloquea: la escritura posterior
 * revalida por id.
 */
export function mediaBatchStatement(
  sweep: SetBasedSweep,
  days: number,
  limit: number,
  excludeIds: readonly string[],
): SqlStatement {
  const column = requireMediaKeyColumn(sweep);
  const params = sweep.params(days);
  const excludeParam = `$${params.length + 1}`;
  const limitParam = `$${params.length + 2}`;
  const extras = (sweep.extraMediaKeyColumns ?? [])
    .map((extra, index) => `, "${extra}" AS "extraKey${index}"`)
    .join('');
  return {
    sql: `SELECT "id", "${column}" AS "mediaKey"${extras} FROM "${sweep.table}" WHERE ${sweep.where} AND NOT ("id" = ANY(${excludeParam}::uuid[])) ORDER BY ${sweep.orderBy} LIMIT ${limitParam}`,
    params: [...params, [...excludeIds], limit],
  };
}

/** Fila de un lote con la clave de R2 que se LEYÓ (null: sin clave). */
export interface MediaRowKey {
  readonly id: string;
  readonly mediaKey: string | null;
  /** Claves leídas de `extraMediaKeyColumns`, en el mismo orden. */
  readonly extraKeys?: readonly (string | null)[];
}

/**
 * Aplica el resultado del borrado remoto a `rows` (las filas cuyos objetos ya
 * no existen): `purge-images` vacía clave y columna legacy (`set`); `delete`
 * borra la fila. Devuelve `affected`.
 *
 * CONDICIONADO a la clave leída, por fila (`IS NOT DISTINCT FROM`): si entre la
 * lectura y esta sentencia el traspaso (o cualquiera) cambió la clave, la fila
 * NO se toca —vaciarla o borrarla dejaría huérfano el objeto nuevo— y la
 * próxima corrida la vuelve a procesar con su clave actual.
 */
export function mediaApplyStatement(
  sweep: SetBasedSweep,
  rows: readonly MediaRowKey[],
): SqlStatement {
  const column = requireMediaKeyColumn(sweep);
  const extraColumns = sweep.extraMediaKeyColumns ?? [];
  const extraAliases = extraColumns
    .map((_extra, index) => `, "rowExtra${index}"`)
    .join('');
  const extraArrays = extraColumns
    .map((_extra, index) => `, $${index + 3}::text[]`)
    .join('');
  const extraConditions = extraColumns
    .map(
      (extra, index) =>
        ` AND t."${extra}" IS NOT DISTINCT FROM k."rowExtra${index}"`,
    )
    .join('');
  const target = `unnest($1::uuid[], $2::text[]${extraArrays}) AS k("rowId", "rowKey"${extraAliases}) WHERE t."id" = k."rowId" AND t."${column}" IS NOT DISTINCT FROM k."rowKey"${extraConditions} RETURNING 1`;
  const mutation =
    sweep.action === 'delete'
      ? `DELETE FROM "${sweep.table}" t USING ${target}`
      : `UPDATE "${sweep.table}" t SET ${requireSet(sweep)} FROM ${target}`;
  return {
    sql: `WITH affected AS (${mutation}) SELECT count(*)::int AS "affected" FROM affected`,
    params: [
      rows.map((row) => row.id),
      rows.map((row) => row.mediaKey),
      ...extraColumns.map((_extra, index) =>
        rows.map((row) => row.extraKeys?.[index] ?? null),
      ),
    ],
  };
}

function requireMediaKeyColumn(sweep: SetBasedSweep): string {
  if (!sweep.mediaKeyColumn) {
    throw new Error(`La categoría ${sweep.category} no define mediaKeyColumn`);
  }
  return sweep.mediaKeyColumn;
}
