import type { Permission } from '@/types/index'

/**
 * Catálogo de permisos en lenguaje llano. El backend entrega permisos con nombre técnico (`visits.check-in`);
 * aquí cada uno tiene su frase y su área. Un permiso que el catálogo no conoce (nuevo en el backend) no
 * desaparece: cae en "Técnico" con la descripción que trae el servidor.
 */

export type PermissionAreaId = 'gate' | 'visits' | 'vehicles' | 'cameras' | 'people' | 'records' | 'admin' | 'technical'

export interface PermissionArea {
  id: PermissionAreaId
  label: string
}

/** Orden de las áreas en la lista, la barra del panel y el selector del formulario. */
export const PERMISSION_AREAS: ReadonlyArray<PermissionArea> = [
  { id: 'gate', label: 'Portón y accesos' },
  { id: 'visits', label: 'Visitas' },
  { id: 'vehicles', label: 'Vehículos' },
  { id: 'cameras', label: 'Cámaras' },
  { id: 'people', label: 'Personas y hogares' },
  { id: 'records', label: 'Registros' },
  { id: 'admin', label: 'Administración' },
  { id: 'technical', label: 'Técnico' },
]

export const TECHNICAL_AREA_ID: PermissionAreaId = 'technical'

export const TECHNICAL_AREA_NOTICE = 'Estos permisos dan acceso a la infraestructura. Entrégalos solo a personal técnico.'

interface CatalogEntry {
  area: PermissionAreaId
  label: string
}

/** Los permisos exclusivos de la plataforma: el servidor no deja asignarlos a un rol personalizado. */
const PLATFORM_MODULE = 'platform'
const PLATFORM_PREFIX = 'platform.'

// El orden de esta tabla es el orden en que se muestran los permisos dentro de cada área.
const CATALOG: Readonly<Record<string, CatalogEntry>> = {
  // Portón y accesos
  'access.manual-open': { area: 'gate', label: 'Abrir el portón o la puerta a mano' },
  'detections.read': { area: 'gate', label: 'Ver las patentes que lee el portón' },
  'detections.list-pending': { area: 'gate', label: 'Ver las lecturas pendientes de revisar' },
  'detections.approve': { area: 'gate', label: 'Aprobar una lectura pendiente' },
  'detections.check-status': { area: 'gate', label: 'Ver el estado de una lectura' },
  'detections.create': { area: 'gate', label: 'Registrar una lectura de patente' },
  'detections.update': { area: 'gate', label: 'Corregir una lectura de patente' },
  'detections.delete': { area: 'gate', label: 'Borrar una lectura de patente' },
  'anomalies.resolve': { area: 'gate', label: 'Revisar las alertas del Guardián' },
  'digital-concierge.access': { area: 'gate', label: 'Usar el conserje digital' },
  'digital-concierge.manage': { area: 'gate', label: 'Configurar el conserje digital' },
  'digital-concierge.virtual-access': { area: 'gate', label: 'Gestionar el acceso por QR para visitas' },

  // Visitas
  'visits.read': { area: 'visits', label: 'Ver las visitas' },
  'visits.create': { area: 'visits', label: 'Crear una visita' },
  'visits.update': { area: 'visits', label: 'Editar una visita' },
  'visits.delete': { area: 'visits', label: 'Eliminar una visita' },
  'visits.approve': { area: 'visits', label: 'Aprobar una visita' },
  'visits.reject': { area: 'visits', label: 'Rechazar una visita' },
  'visits.check-in': { area: 'visits', label: 'Registrar la entrada de una visita' },
  'visits.check-out': { area: 'visits', label: 'Registrar la salida de una visita' },
  'visits.validate-qr': { area: 'visits', label: 'Validar el código QR de una visita' },

  // Vehículos
  'vehicles.read': { area: 'vehicles', label: 'Ver los vehículos' },
  'vehicles.create': { area: 'vehicles', label: 'Registrar un vehículo' },
  'vehicles.update': { area: 'vehicles', label: 'Editar un vehículo' },
  'vehicles.delete': { area: 'vehicles', label: 'Eliminar un vehículo' },

  // Cámaras
  'cameras.view-stream': { area: 'cameras', label: 'Ver las cámaras en vivo' },
  'cameras.read': { area: 'cameras', label: 'Ver la lista de cámaras' },
  'cameras.create': { area: 'cameras', label: 'Agregar una cámara' },
  'cameras.update': { area: 'cameras', label: 'Editar una cámara' },
  'cameras.delete': { area: 'cameras', label: 'Quitar una cámara' },
  'cameras.enable-ia': { area: 'cameras', label: 'Activar o desactivar la IA de una cámara' },
  'streams.read': { area: 'cameras', label: 'Ver las transmisiones' },
  'streams.create': { area: 'cameras', label: 'Crear una transmisión' },
  'streams.delete': { area: 'cameras', label: 'Detener una transmisión' },

  // Personas y hogares
  'condominium.view-all': { area: 'people', label: 'Ver los datos de todo el condominio' },
  'users.read': { area: 'people', label: 'Ver las personas del condominio' },
  'users.create': { area: 'people', label: 'Crear una persona' },
  'users.update': { area: 'people', label: 'Editar una persona' },
  'users.delete': { area: 'people', label: 'Eliminar una persona' },
  'users.profile': { area: 'people', label: 'Ver su propio perfil' },
  'users.update-profile': { area: 'people', label: 'Editar su propio perfil' },
  'users.change-password': { area: 'people', label: 'Cambiar su propia contraseña' },
  'families.read': { area: 'people', label: 'Ver las familias' },
  'families.create': { area: 'people', label: 'Crear una familia' },
  'families.update': { area: 'people', label: 'Editar una familia' },
  'families.delete': { area: 'people', label: 'Eliminar una familia' },
  'families.add-member': { area: 'people', label: 'Agregar personas a una familia' },
  'families.remove-member': { area: 'people', label: 'Sacar personas de una familia' },
  'units.read': { area: 'people', label: 'Ver las unidades' },
  'units.create': { area: 'people', label: 'Crear una unidad' },
  'units.update': { area: 'people', label: 'Editar una unidad' },
  'units.delete': { area: 'people', label: 'Eliminar una unidad' },
  'units.view-stats': { area: 'people', label: 'Ver las cifras de las unidades' },
  'units.view-available': { area: 'people', label: 'Ver las unidades disponibles' },
  'units.search': { area: 'people', label: 'Buscar unidades' },

  // Registros
  'audit.read': { area: 'records', label: 'Ver el registro de auditoría' },
  'admin.reports': { area: 'records', label: 'Ver los reportes' },
  'admin.logs': { area: 'records', label: 'Ver los registros del sistema' },
  'notifications.read': { area: 'records', label: 'Ver los avisos' },
  'notifications.create': { area: 'records', label: 'Enviar avisos' },
  'notifications.mark-read': { area: 'records', label: 'Marcar un aviso como leído' },
  'notifications.delete': { area: 'records', label: 'Borrar un aviso' },

  // Administración
  'admin.dashboard': { area: 'admin', label: 'Entrar al panel de administración' },
  'admin.settings': { area: 'admin', label: 'Cambiar la configuración del sistema' },
  'roles.read': { area: 'admin', label: 'Ver los roles y sus permisos' },
  'roles.create': { area: 'admin', label: 'Crear un rol' },
  'roles.update': { area: 'admin', label: 'Editar un rol' },
  'roles.delete': { area: 'admin', label: 'Eliminar un rol' },
  'roles.assign-permissions': { area: 'admin', label: 'Cambiar los permisos de un rol' },
  'privacy.manage': { area: 'admin', label: 'Atender solicitudes de datos personales' },

  // Técnico
  'logs.read': { area: 'technical', label: 'Ver los registros de comunicación entre servicios' },
  'workers.read': { area: 'technical', label: 'Ver el estado de los servicios de visión' },
  'workers.manage': { area: 'technical', label: 'Administrar los servicios de visión' },
  'mediamtx.read': { area: 'technical', label: 'Ver la configuración del video' },
  'mediamtx.update': { area: 'technical', label: 'Cambiar la configuración del video' },
  'tokens.read': { area: 'technical', label: 'Ver los códigos de verificación' },
  'tokens.create': { area: 'technical', label: 'Crear un código de verificación' },
  'tokens.update': { area: 'technical', label: 'Editar un código de verificación' },
  'tokens.delete': { area: 'technical', label: 'Eliminar un código de verificación' },
  'tokens.cleanup': { area: 'technical', label: 'Limpiar los códigos vencidos' },
  'permissions.read': { area: 'technical', label: 'Ver el listado de permisos' },
  'permissions.create': { area: 'technical', label: 'Crear un permiso' },
  'permissions.update': { area: 'technical', label: 'Editar un permiso' },
  'permissions.delete': { area: 'technical', label: 'Eliminar un permiso' },
  'auth.manage-service-tokens': { area: 'technical', label: 'Crear llaves de acceso para equipos' },
  'platform.manage-organizations': { area: 'technical', label: 'Crear condominios y su administrador' },
  'platform.manage-hubs': { area: 'technical', label: 'Instalar y gestionar citófonos' },
}

/** Nombres de los permisos que el catálogo conoce, en el orden de la tabla. */
export const KNOWN_PERMISSION_NAMES: ReadonlyArray<string> = Object.keys(CATALOG)

const ORDER: ReadonlyMap<string, number> = new Map(KNOWN_PERMISSION_NAMES.map((name, index) => [name, index]))
const AREA_INDEX: ReadonlyMap<PermissionAreaId, number> = new Map(PERMISSION_AREAS.map((area, index) => [area.id, index]))

export interface PermissionItem {
  id: string
  name: string
  areaId: PermissionAreaId
  /** Frase llana: "Registrar la entrada de una visita". */
  label: string
  /** Descripción del servidor cuando aporta algo más que la frase; si no, `null`. */
  hint: string | null
  /** El catálogo no lo conoce: se muestra con la descripción del servidor. */
  known: boolean
}

export interface PermissionAreaGroup {
  area: PermissionArea
  items: PermissionItem[]
}

export interface AreaCoverage {
  areaId: PermissionAreaId
  held: number
  total: number
}

function normalizeText(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

const MIN_HINT_WORDS = 4

/**
 * La descripción del servidor va bajo la frase solo si dice algo más: no es la misma frase y tiene el
 * largo suficiente para explicar ("Ver usuarios" no aporta nada junto a "Ver las personas del condominio").
 */
export function pickHint(label: string, description: string): string | null {
  const text = description.trim()
  if (!text) return null
  if (normalizeText(text) === normalizeText(label)) return null
  return text.split(/\s+/).length >= MIN_HINT_WORDS ? text : null
}

/**
 * Mismo criterio que el servidor: es de plataforma si su módulo es `platform` o su nombre empieza por
 * `platform.`, sin distinguir mayúsculas ni espacios en los bordes.
 */
export function isPlatformPermission(permission: Pick<Permission, 'name'> & { module?: string | null }): boolean {
  const module = (permission.module ?? '').trim().toLowerCase()
  return module === PLATFORM_MODULE || permission.name.trim().toLowerCase().startsWith(PLATFORM_PREFIX)
}

/** La frase llana de un permiso por su nombre técnico (`visits.check-in`); si no se conoce, el nombre tal cual. */
export function permissionLabelByName(name: string): string {
  return CATALOG[name]?.label ?? name
}

export function toPermissionItem(permission: Permission): PermissionItem {
  const entry = CATALOG[permission.name]
  if (entry) {
    return {
      id: permission.id,
      name: permission.name,
      areaId: entry.area,
      label: entry.label,
      hint: pickHint(entry.label, permission.description),
      known: true,
    }
  }
  const description = permission.description.trim()
  return {
    id: permission.id,
    name: permission.name,
    areaId: TECHNICAL_AREA_ID,
    label: description || permission.name,
    hint: null,
    known: false,
  }
}

function compareItems(a: PermissionItem, b: PermissionItem): number {
  const orderA = ORDER.get(a.name)
  const orderB = ORDER.get(b.name)
  if (orderA !== undefined && orderB !== undefined) return orderA - orderB
  if (orderA !== undefined) return -1
  if (orderB !== undefined) return 1
  return a.label.localeCompare(b.label, 'es')
}

interface GroupOptions {
  /** Deja fuera los permisos de plataforma (lo que se ofrece al armar un rol personalizado). */
  offerableOnly?: boolean
}

/**
 * Agrupa los permisos por área, siempre con las ocho áreas en orden (una sin permisos queda vacía). Dentro de
 * cada área, primero los que el catálogo conoce, en su orden, y después los desconocidos por nombre.
 */
export function groupPermissions(permissions: ReadonlyArray<Permission>, options: GroupOptions = {}): PermissionAreaGroup[] {
  const groups: PermissionAreaGroup[] = PERMISSION_AREAS.map((area) => ({ area, items: [] }))
  for (const permission of permissions) {
    if (options.offerableOnly && isPlatformPermission(permission)) continue
    const item = toPermissionItem(permission)
    const index = AREA_INDEX.get(item.areaId)
    if (index !== undefined) groups[index].items.push(item)
  }
  for (const group of groups) group.items.sort(compareItems)
  return groups
}

/** Permisos distintos (por id) de una colección de roles: el total contra el que se mide "Puede X de Y". */
export function collectPermissions(roles: ReadonlyArray<{ permissions?: ReadonlyArray<Permission> | null }>): Permission[] {
  const byId = new Map<string, Permission>()
  for (const role of roles) {
    for (const permission of role.permissions ?? []) {
      if (!byId.has(permission.id)) byId.set(permission.id, permission)
    }
  }
  return Array.from(byId.values())
}

/** Cuántos permisos de cada área tiene un rol, con el total del área. */
export function areaCoverage(groups: ReadonlyArray<PermissionAreaGroup>, held: ReadonlySet<string>): AreaCoverage[] {
  return groups.map((group) => ({
    areaId: group.area.id,
    held: group.items.reduce((count, item) => count + (held.has(item.id) ? 1 : 0), 0),
    total: group.items.length,
  }))
}

/** Permisos que se ofrecen al armar un rol: sin los de plataforma. */
export function offerablePermissionIds(permissions: ReadonlyArray<Pick<Permission, 'id' | 'name'> & { module?: string | null }>): string[] {
  return permissions.filter((permission) => !isPlatformPermission(permission)).map((permission) => permission.id)
}

/** Permisos cuya frase o descripción coincide con el texto buscado (sin tildes ni mayúsculas). */
export function matchesPermissionSearch(item: PermissionItem, query: string): boolean {
  const needle = normalizeText(query)
  if (!needle) return true
  return normalizeText(`${item.label} ${item.hint ?? ''}`).includes(needle)
}
