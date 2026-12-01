/**
 * Qué acceso físico acciona un hub (módulos ESP32 del portón y de la puerta).
 * Vive dentro de `Hub.config` (jsonb, sin migración). Un hub SIN `accessType`
 * (p. ej. la Raspberry Pi, que cablea ambos relés) recibe cualquier orden de
 * apertura: es la retrocompatibilidad del enrutamiento de `hub:door_open`.
 */
export const HUB_ACCESS_TYPES = ['vehicular', 'pedestrian'] as const;

export type HubAccessType = (typeof HUB_ACCESS_TYPES)[number];

export const HUB_ACCESS_TYPE_CONFIG_KEY = 'accessType';

export function isHubAccessType(value: unknown): value is HubAccessType {
  return (
    typeof value === 'string' &&
    (HUB_ACCESS_TYPES as readonly string[]).includes(value)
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
