import type { GuardianZonePoint } from './entities/camera.entity';

/**
 * Tipos de zona del Guardián Visual:
 *  - `intrusion`: alerta cuando una persona entra a la zona.
 *  - `loitering`: alerta cuando permanece `loiterSeconds` dentro de la zona.
 *  - `gate-safety`: marca la puerta peatonal junto al portón vehicular. NUNCA
 *    genera anomalías: el Guardián solo informa si hay una persona en ella y,
 *    mientras la haya, la apertura automática del portón por patente espera
 *    (ver `gate-safety/`). Con `enableGuardian`, su sola presencia activa el
 *    interlock para el condominio de la cámara.
 */
export const GUARDIAN_ZONE_TYPES = [
  'intrusion',
  'loitering',
  'gate-safety',
] as const;
export type GuardianZoneType = (typeof GUARDIAN_ZONE_TYPES)[number];

export const MIN_LOITER_SECONDS = 5;
export const MAX_LOITER_SECONDS = 600;

/**
 * Zona del Guardián en formato NUEVO (lo que se guarda y devuelve la API).
 * El formato LEGACY era solo el arreglo de puntos (`GuardianZone`, que además
 * reutiliza la zona de detección del LPR y NO cambia).
 */
export interface GuardianZoneConfig {
  points: GuardianZonePoint[];
  type: GuardianZoneType;
  /** Segundos de permanencia para `loitering` (el worker usa 20 si falta). */
  loiterSeconds?: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Normaliza una lista de zonas (legacy `[[{x,y}]]`, nuevo o mezcla) al formato
 * nuevo. Los elementos legacy pasan a `type: 'intrusion'`. Es tolerante: lo
 * que no es una zona reconocible se descarta (filas jsonb corruptas) en vez
 * de romper la lectura. NO valida rangos; eso lo hace el DTO.
 */
export function normalizeGuardianZones(raw: unknown): GuardianZoneConfig[] {
  if (!Array.isArray(raw)) return [];
  const zones: GuardianZoneConfig[] = [];
  for (const item of raw as unknown[]) {
    if (Array.isArray(item)) {
      zones.push({ points: toPoints(item), type: 'intrusion' });
      continue;
    }
    if (isRecord(item) && Array.isArray(item.points)) {
      const zone: GuardianZoneConfig = {
        points: toPoints(item.points as unknown[]),
        type: toZoneType(item.type),
      };
      if (typeof item.loiterSeconds === 'number') {
        zone.loiterSeconds = item.loiterSeconds;
      }
      zones.push(zone);
    }
  }
  return zones;
}

/** Tipo desconocido -> `intrusion` (ante la duda, se vigila de más). */
function toZoneType(raw: unknown): GuardianZoneType {
  return GUARDIAN_ZONE_TYPES.find((type) => type === raw) ?? 'intrusion';
}

/**
 * ¿La lista trae al menos una zona `gate-safety` válida? MISMA regla que el
 * worker (`lpr/processor/guardian_rules.py::_clean_points`): al menos 3 puntos
 * y TODOS `{x, y}` numéricos finitos; un polígono con un punto malformado se
 * descarta entero (no se "repara" quitando el punto). Así el backend nunca
 * espera a una cámara cuya zona el worker descartó. Casos compartidos en
 * `contracts/guardian-zones.cases.json`.
 */
export function hasGateSafetyZone(zones: unknown): boolean {
  if (!Array.isArray(zones)) return false;
  return (zones as unknown[]).some(
    (item) =>
      isRecord(item) &&
      item.type === 'gate-safety' &&
      Array.isArray(item.points) &&
      isStrictPolygon(item.points as unknown[]),
  );
}

function isStrictPolygon(points: unknown[]): boolean {
  return (
    points.length >= 3 &&
    points.every(
      (p) => isRecord(p) && Number.isFinite(p.x) && Number.isFinite(p.y),
    )
  );
}

function toPoints(raw: unknown[]): GuardianZonePoint[] {
  const points: GuardianZonePoint[] = [];
  for (const p of raw) {
    if (
      isRecord(p) &&
      typeof p.x === 'number' &&
      typeof p.y === 'number' &&
      Number.isFinite(p.x) &&
      Number.isFinite(p.y)
    ) {
      points.push({ x: p.x, y: p.y });
    }
  }
  return points;
}

/**
 * Transformer de columna jsonb: toda lectura de `Camera.guardianZones`
 * (listados, detalle, relaciones) devuelve el formato nuevo aunque la fila
 * sea legacy. La escritura no transforma (el servicio ya normaliza).
 */
export const guardianZonesTransformer = {
  to: (value: GuardianZoneConfig[] | null | undefined) => value,
  from: (value: unknown): GuardianZoneConfig[] | null =>
    value === null || value === undefined
      ? null
      : normalizeGuardianZones(value),
};
