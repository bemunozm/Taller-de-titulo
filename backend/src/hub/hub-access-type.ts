/**
 * Acceso físico que una ORDEN de apertura (`hub:door_open`) pide abrir: portón
 * vehicular o puerta peatonal.
 */
export const DOOR_ACCESS_TYPES = ['vehicular', 'pedestrian'] as const;

export type DoorAccessType = (typeof DOOR_ACCESS_TYPES)[number];

/**
 * Qué acceso físico acciona un hub. Vive dentro de `Hub.config` (jsonb, sin
 * migración).
 *  - `vehicular` / `pedestrian`: módulos ESP32 (portón / puerta).
 *  - `all`: modo legacy EXPLÍCITO de un hub que maneja ambos accesos (la
 *    Raspberry Pi que cablea los dos relés). El firmware ESP32 no lo admite.
 *
 * Enrutamiento fail-closed: un hub SIN `accessType` (o con `config` ilegible)
 * NO recibe órdenes de apertura. Antes recibía todas, y un hub mal
 * configurado abría cualquier acceso.
 */
export const HUB_ACCESS_TYPES = [...DOOR_ACCESS_TYPES, 'all'] as const;

export type HubAccessType = (typeof HUB_ACCESS_TYPES)[number];

export const HUB_ACCESS_TYPE_CONFIG_KEY = 'accessType';

export function isHubAccessType(value: unknown): value is HubAccessType {
  return (
    typeof value === 'string' &&
    (HUB_ACCESS_TYPES as readonly string[]).includes(value)
  );
}

/** ¿Es un acceso que un módulo ESP32 puede accionar (no `all`)? */
export function isDoorAccessType(value: unknown): value is DoorAccessType {
  return (
    typeof value === 'string' &&
    (DOOR_ACCESS_TYPES as readonly string[]).includes(value)
  );
}

/** `accessType` de un `Hub.config` de forma desconocida; cualquier otra cosa -> `undefined`. */
export function readHubAccessType(config: unknown): HubAccessType | undefined {
  if (typeof config !== 'object' || config === null || Array.isArray(config)) {
    return undefined;
  }
  const value = (config as Record<string, unknown>)[HUB_ACCESS_TYPE_CONFIG_KEY];
  return isHubAccessType(value) ? value : undefined;
}

/** ¿Un hub con este `accessType` recibe la orden de abrir `requested`? Sin `accessType`: nunca. */
export function acceptsDoorAccess(
  accessType: HubAccessType | undefined,
  requested: DoorAccessType,
): boolean {
  return accessType === 'all' || accessType === requested;
}

/** Copia de `config` con `accessType` fijado, preservando el resto de claves. */
export function withHubAccessType(
  config: unknown,
  accessType: HubAccessType,
): Record<string, unknown> {
  const base =
    typeof config === 'object' && config !== null && !Array.isArray(config)
      ? (config as Record<string, unknown>)
      : {};
  return { ...base, [HUB_ACCESS_TYPE_CONFIG_KEY]: accessType };
}
