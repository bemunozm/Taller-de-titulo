/** Claves de TanStack Query de los avisos con Vigilia cerrada (sin dependencias, para importarlas desde cualquier lado). */
export const PUSH_CONFIG_KEY = ['push-config'] as const
export const PUSH_LOCAL_KEY = ['push-local'] as const
export const pushDevicesKey = (userId: string | undefined, endpoint: string | null) =>
  ['push-devices', userId, endpoint] as const
/** Prefijo de todas las listas de equipos (cualquier endpoint). */
export const PUSH_DEVICES_PREFIX = ['push-devices'] as const
