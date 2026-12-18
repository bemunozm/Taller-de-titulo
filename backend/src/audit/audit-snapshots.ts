/**
 * Instantáneas acotadas de las entidades para la auditoría (`oldValue` /
 * `newValue`). Cada función elige SOLO los campos que sirven para entender un
 * cambio (estado, banderas, relaciones por id, nombres de catálogo) y deja
 * fuera relaciones completas, credenciales y datos personales libres
 * (nombres, descripciones, motivo de visita, código QR...).
 *
 * Son funciones puras sobre `unknown`: aceptan la entidad de TypeORM, la
 * respuesta ya presentada al cliente o una instantánea anterior, y omiten el
 * campo que no encuentran. Así el `oldValue` (entidad cargada antes del
 * cambio) y el `newValue` (respuesta del endpoint) tienen LA MISMA forma y el
 * frontend los puede comparar campo a campo.
 *
 * La instantánea no reemplaza la redacción: el interceptor la pasa igual por
 * `redactPersonalData` (patente, RUT, teléfono y email enmascarados, nombres
 * de personas omitidos).
 */

type Source = Readonly<Record<string, unknown>>;

/** Convierte una entidad, respuesta o instantánea en una instantánea. */
export type AuditSnapshotter = (
  source: unknown,
) => Record<string, unknown> | null;

function asRecord(value: unknown): Source | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Source)
    : null;
}

/** Valor simple que se guarda tal cual; fechas en ISO; el resto se omite. */
function scalar(value: unknown): string | number | boolean | null | undefined {
  if (value === null) {
    return null;
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? undefined : value.toISOString();
  }
  if (
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  ) {
    return value;
  }
  return undefined;
}

function pick(
  source: Source,
  keys: readonly string[],
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const key of keys) {
    const value = scalar(source[key]);
    if (value !== undefined) {
      result[key] = value;
    }
  }
  return result;
}

/** `{ id, <keys> }` de un objeto relacionado; `null` si la relación es nula. */
function refOf(
  value: unknown,
  keys: readonly string[],
): Record<string, unknown> | null | undefined {
  if (value === null) {
    return null;
  }
  const record = asRecord(value);
  return record ? pick(record, ['id', ...keys]) : undefined;
}

/** `[{ id, <keys> }]` de una relación a varios (tope 50: una instantánea es acotada). */
function refsOf(
  value: unknown,
  keys: readonly string[],
): Record<string, unknown>[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  return value
    .slice(0, 50)
    .map((item: unknown) => refOf(item, keys))
    .filter(
      (item): item is Record<string, unknown> =>
        item !== null && item !== undefined,
    );
}

/** `id` de una relación, venga como `<name>Id` o como objeto `<name>`. */
function relationId(source: Source, name: string): string | null | undefined {
  const direct = scalar(source[`${name}Id`]);
  if (typeof direct === 'string' || direct === null) {
    return direct;
  }
  const relation = source[name];
  if (relation === null) {
    return null;
  }
  const id = asRecord(relation)?.id;
  return typeof id === 'string' ? id : undefined;
}

/** Agrega `key` solo si hay valor (`null` cuenta: la relación se vació). */
function assign(
  target: Record<string, unknown>,
  key: string,
  value: unknown,
): void {
  if (value !== undefined) {
    target[key] = value;
  }
}

function unitIdentifierOf(source: Source): string | undefined {
  const direct = source.unitIdentifier;
  if (typeof direct === 'string') {
    return direct;
  }
  const unit = asRecord(source.unit) ?? asRecord(asRecord(source.family)?.unit);
  return typeof unit?.identifier === 'string' ? unit.identifier : undefined;
}

/** Cámara: configuración y roles. Nunca la URL de origen (credencial RTSP). */
export const cameraAuditSnapshot: AuditSnapshotter = (value) => {
  const source = asRecord(value);
  if (!source) {
    return null;
  }
  const snapshot = pick(source, [
    'id',
    'organizationId',
    'name',
    'location',
    'mountPath',
    'active',
    'enableLpr',
    'enableGuardian',
    'registeredInMediamtx',
  ]);
  assign(snapshot, 'roles', refsOf(source.roles, ['name']));
  return snapshot;
};

/** Permiso: todos sus campos son de catálogo (no personales). */
export const permissionAuditSnapshot: AuditSnapshotter = (value) => {
  const source = asRecord(value);
  return source
    ? pick(source, ['id', 'name', 'description', 'module', 'action'])
    : null;
};

/** Nombre de cada permiso de una lista que trae objetos o ya nombres. */
function permissionNamesOf(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .map((item: unknown) =>
      typeof item === 'string' ? item : asRecord(item)?.name,
    )
    .filter((name): name is string => typeof name === 'string')
    .sort();
}

/**
 * Rol: `{ id, name, description, permissions }` con `permissions` = NOMBRES de
 * los permisos, ordenados (los ids no dicen nada al leer el registro y, con
 * objetos de un lado y nombres del otro, la comparación vería todo cambiado).
 * Acepta el rol cargado (`oldValue`), la respuesta de `PATCH`/restaurar (rol)
 * y la de `PUT /roles/:id/permissions` (`{ message, role }`): en todos queda la
 * misma forma. Sin conteos ni fechas.
 */
export const roleAuditSnapshot: AuditSnapshotter = (value) => {
  const outer = asRecord(value);
  if (!outer) {
    return null;
  }
  const source = asRecord(outer.role) ?? outer;
  return {
    ...pick(source, ['id', 'name']),
    description: scalar(source.description) ?? null,
    permissions: permissionNamesOf(source.permissions),
  };
};

/**
 * Familia: banderas, unidad y cantidad de miembros. Sin nombre ni descripción
 * (pueden nombrar personas: "Familia de Juan Pérez") ni lista de miembros.
 */
export const familyAuditSnapshot: AuditSnapshotter = (value) => {
  const source = asRecord(value);
  if (!source) {
    return null;
  }
  const snapshot = pick(source, [
    'id',
    'organizationId',
    'active',
    'digitalConciergeEnabled',
    'headUserId',
    'deletedAt',
  ]);
  assign(snapshot, 'unit', refOf(source.unit, ['identifier']));
  if (Array.isArray(source.members)) {
    snapshot.memberCount = source.members.length;
  }
  return snapshot;
};

/**
 * Solicitud de invitación del titular: quién la pidió, para qué hogar, estado y
 * quién la decidió. El correo sale enmascarado por la redacción (el RUT, el
 * teléfono, la edad y el NOMBRE del invitado no se guardan: la fila
 * `household_invitations` los conserva mientras exista).
 */
export const householdInvitationAuditSnapshot: AuditSnapshotter = (value) => {
  const source = asRecord(value);
  if (!source) {
    return null;
  }
  return pick(source, [
    'id',
    'organizationId',
    'familyId',
    'requestedById',
    'email',
    'status',
    'decidedById',
    'decidedAt',
    'createdUserId',
  ]);
};

/** Estado de la cuenta, igual que `userStatusOf` (usuarios/entities). */
function userStatusOf(source: Source): string | undefined {
  if (typeof source.status === 'string') {
    return source.status;
  }
  if (source.anonymizedAt) {
    return 'anonymized';
  }
  if (source.deletedAt) {
    return 'disabled';
  }
  if (typeof source.emailVerified === 'boolean') {
    return source.emailVerified ? 'active' : 'pending';
  }
  return undefined;
}

/**
 * Usuario: estado de la cuenta, roles y familia. RUT, teléfono y email salen
 * enmascarados por la redacción; el nombre no se guarda.
 */
export const userAuditSnapshot: AuditSnapshotter = (value) => {
  const source = asRecord(value);
  if (!source) {
    return null;
  }
  const snapshot = pick(source, [
    'id',
    'email',
    'rut',
    'phone',
    'emailVerified',
    'activatedAt',
    'deletedAt',
  ]);
  assign(snapshot, 'status', userStatusOf(source));
  assign(snapshot, 'roles', refsOf(source.roles, ['name']));
  assign(snapshot, 'familyId', relationId(source, 'family'));
  if (typeof source.hasProfilePicture === 'boolean') {
    snapshot.hasProfilePicture = source.hasProfilePicture;
  } else if (source.profilePictureKey !== undefined) {
    snapshot.hasProfilePicture =
      typeof source.profilePictureKey === 'string' &&
      source.profilePictureKey.length > 0;
  }
  return snapshot;
};

/** Vehículo: ficha y acceso. La patente sale enmascarada por la redacción. */
export const vehicleAuditSnapshot: AuditSnapshotter = (value) => {
  const source = asRecord(value);
  if (!source) {
    return null;
  }
  const snapshot = pick(source, [
    'id',
    'organizationId',
    'plate',
    'brand',
    'model',
    'color',
    'year',
    'vehicleType',
    'accessLevel',
    'active',
  ]);
  assign(snapshot, 'ownerId', relationId(source, 'owner'));
  return snapshot;
};

/**
 * Visita: tipo, estado, ventana, usos y relaciones por id. Sin nombre, RUT,
 * teléfono, motivo ni credenciales (QR, código corto).
 */
export const visitAuditSnapshot: AuditSnapshotter = (value) => {
  const source = asRecord(value);
  if (!source) {
    return null;
  }
  const snapshot = pick(source, [
    'id',
    'organizationId',
    'type',
    'status',
    'validFrom',
    'validUntil',
    'maxUses',
    'usedCount',
    'entryTime',
    'exitTime',
    'requestedFromConcierge',
    'requestedPlate',
    'deletedAt',
  ]);
  assign(snapshot, 'hostId', relationId(source, 'host'));
  assign(snapshot, 'familyId', relationId(source, 'family'));
  assign(snapshot, 'vehicleId', relationId(source, 'vehicle'));
  assign(snapshot, 'unitIdentifier', unitIdentifierOf(source));
  return snapshot;
};

/** `id` y `name` de la cámara: la identidad que acompaña a cada instantánea acotada. */
function cameraIdentity(source: Source): Record<string, unknown> {
  return pick(source, ['id', 'name']);
}

/**
 * Cámara, solo la lectura de patentes (`PATCH /cameras/:id/enable-lpr`).
 * Sirve para la entidad cargada y para la respuesta `{ id, name, enableLpr }`.
 */
export const cameraLprToggleAuditSnapshot: AuditSnapshotter = (value) => {
  const source = asRecord(value);
  return source
    ? { ...cameraIdentity(source), ...pick(source, ['enableLpr']) }
    : null;
};

/** Cámara, solo el Guardián (`PATCH /cameras/:id/enable-guardian`). */
export const cameraGuardianToggleAuditSnapshot: AuditSnapshotter = (value) => {
  const source = asRecord(value);
  return source
    ? { ...cameraIdentity(source), ...pick(source, ['enableGuardian']) }
    : null;
};

/** Cámara, nivel del módulo de rostro (`PATCH /cameras/:id/guardian-face`): solo el nivel. */
export const cameraGuardianFaceAuditSnapshot: AuditSnapshotter = (value) => {
  const source = asRecord(value);
  return source
    ? { ...cameraIdentity(source), ...pick(source, ['guardianFaceMode']) }
    : null;
};

/** Tope de tipos de zona que se listan (una instantánea es acotada). */
const MAX_ZONE_TYPES = 50;

/** Tipo de una zona del Guardián; el formato legacy (solo puntos) es `intrusion`. */
function zoneTypeOf(zone: unknown): string {
  const type = asRecord(zone)?.type;
  return typeof type === 'string' ? type : 'intrusion';
}

/**
 * Cámara, zonas del Guardián (`PATCH /cameras/:id/zones`): cantidad de zonas y
 * el tipo de cada una (ordenados). Nunca los puntos: un cambio solo de
 * geometría no se ve en esta instantánea.
 */
export const cameraGuardianZonesAuditSnapshot: AuditSnapshotter = (value) => {
  const source = asRecord(value);
  if (!source) {
    return null;
  }
  const snapshot = cameraIdentity(source);
  const zones = source.guardianZones;
  if (zones === null || Array.isArray(zones)) {
    const list: unknown[] = zones ?? [];
    snapshot.zoneCount = list.length;
    snapshot.zoneTypes = list.slice(0, MAX_ZONE_TYPES).map(zoneTypeOf).sort();
  }
  return snapshot;
};

/**
 * Cámara, línea de paso de la bitácora peatonal
 * (`PATCH /cameras/:id/guardian-passage-line`): si hay línea y de qué lado
 * queda la salida; sin coordenadas.
 */
export const cameraPassageLineAuditSnapshot: AuditSnapshotter = (value) => {
  const source = asRecord(value);
  if (!source) {
    return null;
  }
  const snapshot = cameraIdentity(source);
  const line = source.guardianPassageLine;
  if (line === null) {
    snapshot.hasPassageLine = false;
    snapshot.passageLineExitSide = null;
  } else if (asRecord(line)) {
    snapshot.hasPassageLine = true;
    snapshot.passageLineExitSide = scalar(asRecord(line)?.exitSide) ?? null;
  }
  return snapshot;
};

/**
 * Ajustes de lectura de patentes sin las estructuras grandes: los escalares
 * tal cual y, de la zona y de la línea de dirección, solo cuántas zonas hay y
 * si hay línea (con su lado de salida). `null` = defaults del worker.
 */
function lprSettingsSummary(
  settings: unknown,
): Record<string, unknown> | null | undefined {
  if (settings === null) {
    return null;
  }
  const source = asRecord(settings);
  if (!source) {
    return undefined;
  }
  const summary = pick(source, [
    'action',
    'direction',
    'detectorImgsz',
    'sampleFps',
    'confirmReads',
    'emitOn',
    'plateRotationDeg',
    'countsTraffic',
  ]);
  summary.zoneCount = Array.isArray(source.zone) ? source.zone.length : 0;
  const line = asRecord(source.directionLine);
  summary.hasDirectionLine = line !== null;
  summary.directionLineExitSide = scalar(line?.exitSide) ?? null;
  const crop = asRecord(source.crop);
  if (crop) {
    summary.crop = pick(crop, ['minWidth', 'maxWidth', 'minRatio', 'maxRatio']);
  }
  return summary;
}

/** Cámara, ajustes de visión LPR (`PATCH /cameras/:id/lpr-settings`). */
export const cameraLprSettingsAuditSnapshot: AuditSnapshotter = (value) => {
  const source = asRecord(value);
  if (!source) {
    return null;
  }
  const snapshot = {
    ...cameraIdentity(source),
    ...pick(source, ['enableLpr']),
  };
  assign(snapshot, 'lprSettings', lprSettingsSummary(source.lprSettings));
  return snapshot;
};

/** Campos de un hub que `PATCH /hubs/:hubId` puede cambiar (nunca el secret). */
const HUB_CHANGEABLE_KEYS: readonly string[] = [
  'type',
  'organizationId',
  'location',
  'description',
  'accessType',
  'active',
];

/**
 * Hub: `{ hubId, changes }` con el valor actual de SOLO los campos que el
 * cambio envió, para compararlo con el `newValue` (`{ hubId, changes: dto }`).
 */
export function hubChangesAuditSnapshot(
  keys: readonly string[],
): AuditSnapshotter {
  const tracked = keys.filter((key) => HUB_CHANGEABLE_KEYS.includes(key));
  return (value) => {
    const source = asRecord(value);
    if (!source) {
      return null;
    }
    return { ...pick(source, ['hubId']), changes: pick(source, tracked) };
  };
}

/**
 * Equipo suscrito a los avisos con la app cerrada: solo `id` y la etiqueta
 * legible. NUNCA el endpoint ni las claves de la suscripción (son la
 * capacidad de enviarle avisos a ese equipo).
 */
export const pushDeviceAuditSnapshot: AuditSnapshotter = (value) => {
  const source = asRecord(value);
  return source ? pick(source, ['id', 'label']) : null;
};

/**
 * Preferencias de avisos de un usuario: por aviso, lo que cambió en cada canal
 * (`null` = valor de fábrica) y el horario de "No molestar". Son claves del
 * catálogo y banderas: sin datos personales.
 */
export const notificationPreferencesAuditSnapshot: AuditSnapshotter = (
  value,
) => {
  const source = asRecord(value);
  if (!source) {
    return null;
  }
  const snapshot: Record<string, unknown> = {};
  const overrides = asRecord(source.overrides);
  if (overrides) {
    const channels: Record<string, unknown> = {};
    for (const [eventKey, entry] of Object.entries(overrides).slice(0, 60)) {
      const channel = asRecord(entry);
      if (channel) {
        channels[eventKey] = pick(channel, ['inApp', 'push']);
      }
    }
    snapshot.overrides = channels;
  }
  const dnd = asRecord(source.doNotDisturb);
  if (dnd) {
    snapshot.doNotDisturb = pick(dnd, ['enabled', 'from', 'to', 'allowUrgent']);
  }
  return snapshot;
};

/**
 * Consentimiento biométrico de una persona: quién, qué versión del texto, si
 * declaró ser mayor de edad, cuándo se dio y, si se revocó, cuándo, quién y
 * por qué (valor corto de un conjunto cerrado). Sin datos del rostro.
 */
export const biometricConsentAuditSnapshot: AuditSnapshotter = (value) => {
  const source = asRecord(value);
  if (!source) {
    return null;
  }
  return pick(source, [
    'id',
    'organizationId',
    'userId',
    'textVersion',
    'adultDeclared',
    'grantedAt',
    'revokedAt',
    'revokedById',
    'revokeReason',
  ]);
};

/**
 * Una pose registrada del rostro: id, persona, pose, modelo y calidad. NUNCA
 * el vector (`embedding`), la clave del recorte en el almacenamiento
 * (`photoKey`) ni ninguna imagen: la lista es cerrada, no un "todo menos".
 */
export const faceEnrollmentAuditSnapshot: AuditSnapshotter = (value) => {
  const source = asRecord(value);
  if (!source) {
    return null;
  }
  return pick(source, [
    'id',
    'organizationId',
    'userId',
    'consentId',
    'pose',
    'model',
    'quality',
    'source',
    'createdAt',
  ]);
};
