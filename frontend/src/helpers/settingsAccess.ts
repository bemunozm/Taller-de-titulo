export const SETTINGS_PATH = '/settings'

/**
 * Quién abre la portada de Configuración: basta uno de estos permisos. Son los
 * que solo tienen los roles de administración (Super Administrador,
 * Administrador, Desarrollador); Conserje, Seguridad y Residente no tienen
 * ninguno, así que no ven una portada vacía. Es el mismo requisito que usan la
 * ruta, la navegación y la cabecera de módulo.
 */
export const SETTINGS_ENTRY_PERMISSIONS: ReadonlyArray<string> = [
  'cameras.update',
  'users.update',
  'roles.read',
  'audit.read',
  'logs.read',
  'admin.dashboard',
]
