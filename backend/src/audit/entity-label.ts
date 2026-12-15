import { maskPlate } from '../common/privacy/pii-mask';

/** Largo máximo de `audit_logs.entityLabel` (la columna es `varchar(200)`). */
export const ENTITY_LABEL_MAX_LENGTH = 200;

/**
 * Datos de la request que ayudan a rotular una entidad cuando ni la respuesta
 * ni el estado anterior traen un nombre (p. ej. el `hubId` de la ruta).
 */
export interface EntityLabelHints {
  /** `:hubId` de la ruta de los endpoints de hubs. */
  readonly hubId?: string;
  /** `type` del body de la apertura manual (`vehicular` | `pedestrian`). */
  readonly accessType?: string;
}

/** `entityType` de catálogo: su `name` es el de un rol, permiso, cámara o API key. */
const NAME_LABEL_TYPES: ReadonlySet<string> = new Set([
  'Camera',
  'Role',
  'Permission',
  'ApiKey',
]);

/** `entityType` de los endpoints de hubs (la ubicación o el `hubId` rotulan). */
const HUB_LABEL_TYPES: ReadonlySet<string> = new Set([
  'Hub',
  'HubOta',
  'HubConfig',
  'HubReboot',
  'HubSecretRotation',
  'HubLinkRecovered',
  'HubDisplacement',
]);

/** Entidades que se rotulan por la unidad: nunca por el nombre de una persona. */
const UNIT_LABEL_TYPES: ReadonlySet<string> = new Set(['Family', 'Visit']);

/** Texto de la puerta o portón según el tipo de acceso. */
export function doorLabelFor(accessType: string | undefined): string | null {
  if (accessType === 'vehicular') {
    return 'Portón vehicular';
  }
  if (accessType === 'pedestrian') {
    return 'Puerta peatonal';
  }
  return null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function text(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** Recorta y normaliza espacios; un texto vacío no es un rótulo. */
export function clampEntityLabel(label: string): string | null {
  // Se acota ANTES de procesar el texto (CPU): lo que sobra se descarta.
  const normalized = label
    .slice(0, ENTITY_LABEL_MAX_LENGTH * 5)
    .replace(/\s+/g, ' ')
    .trim();
  if (normalized.length === 0) {
    return null;
  }
  return normalized.length > ENTITY_LABEL_MAX_LENGTH
    ? normalized.slice(0, ENTITY_LABEL_MAX_LENGTH)
    : normalized;
}

/** Identificador de la unidad que trae la fuente (directo o por `unit`/`family.unit`). */
function unitIdentifierOf(source: Record<string, unknown>): string | null {
  const direct = text(source.unitIdentifier);
  if (direct) {
    return direct;
  }
  const unit = asRecord(source.unit) ?? asRecord(asRecord(source.family)?.unit);
  return unit ? text(unit.identifier) : null;
}

function labelFromSource(
  entityType: string,
  source: Record<string, unknown>,
  hints: EntityLabelHints,
): string | null {
  if (NAME_LABEL_TYPES.has(entityType)) {
    return text(source.name);
  }
  if (entityType === 'Stream') {
    return text(source.cameraName) ?? text(source.name);
  }
  if (entityType === 'Unit') {
    return text(source.identifier);
  }
  if (entityType === 'Vehicle') {
    const plate = text(source.plate);
    return plate ? maskPlate(plate) : null;
  }
  if (UNIT_LABEL_TYPES.has(entityType)) {
    const identifier = unitIdentifierOf(source);
    return identifier ? `Unidad ${identifier}` : null;
  }
  if (HUB_LABEL_TYPES.has(entityType)) {
    return text(source.location) ?? text(source.hubId) ?? text(hints.hubId);
  }
  return null;
}

/**
 * Rótulo legible de la entidad afectada, a partir de los datos SIN redactar
 * que ya tiene quien escribe (respuesta, instantánea anterior): se busca en
 * cada fuente, por orden, y se usa el primer resultado.
 *
 * Política de datos personales: User, Visit, Family y PersonalData nunca
 * llevan el nombre de una persona; Visit y Family usan la unidad cuando está
 * a la vista (sin consultas extra) y si no, quedan nulos. La patente va
 * siempre enmascarada (`maskPlate`).
 */
export function deriveEntityLabel(
  entityType: string | undefined,
  sources: readonly unknown[],
  hints: EntityLabelHints = {},
): string | null {
  if (!entityType) {
    return null;
  }
  if (entityType === 'ManualAccessOpen') {
    return doorLabelFor(hints.accessType);
  }
  for (const candidate of sources) {
    const source = asRecord(candidate);
    if (!source) {
      continue;
    }
    const label = labelFromSource(entityType, source, hints);
    if (label) {
      return clampEntityLabel(label);
    }
  }
  if (HUB_LABEL_TYPES.has(entityType) && hints.hubId) {
    return clampEntityLabel(hints.hubId);
  }
  return null;
}
