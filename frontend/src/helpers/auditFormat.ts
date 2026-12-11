import { formatClock, formatLongDate } from './visitsView'

/** "Hoy, martes 8 de diciembre", "Ayer, lunes 7 de diciembre" o la fecha completa ("Viernes 4 de diciembre"). */
export function auditDayHeading(key: string, heading: string): string {
  const [year, month, day] = key.split('-').map(Number)
  const long = formatLongDate(new Date(year, month - 1, day))
  return heading === 'Hoy' || heading === 'Ayer' ? `${heading}, ${long.charAt(0).toLowerCase()}${long.slice(1)}` : long
}

/** "Martes 8 de diciembre de 2026, 15:28" en hora local; `null` si la fecha no es válida. */
export function formatFullMoment(value: string): string | null {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return null
  return `${formatLongDate(date)} de ${date.getFullYear()}, ${formatClock(date)}`
}

/** "8 acciones" / "1 acción". */
export function countActions(count: number): string {
  return `${count.toLocaleString('es-CL')} ${count === 1 ? 'acción' : 'acciones'}`
}

const ENTITY_NOUNS: Record<string, string> = {
  Camera: 'esta cámara',
  Role: 'este rol',
  Permission: 'este permiso',
  Unit: 'esta unidad',
  Vehicle: 'este vehículo',
  Family: 'esta familia',
  Visit: 'esta visita',
  User: 'esta cuenta',
  Hub: 'este módulo',
  HubOta: 'este módulo',
  HubConfig: 'este módulo',
  HubReboot: 'este módulo',
  HubSecretRotation: 'este módulo',
  ApiKey: 'esta clave de servicio',
}

/** Tipo de lo afectado en español llano ("Cámara", "Rol"); para un tipo nuevo, el nombre que llega. */
const ENTITY_TYPE_LABELS: Record<string, string> = {
  User: 'Cuenta',
  ApiKey: 'Clave de servicio',
  PersonalData: 'Datos personales',
  Camera: 'Cámara',
  Stream: 'Video en vivo',
  AnomalyEvent: 'Anomalía del Guardián',
  Family: 'Familia',
  Role: 'Rol',
  Permission: 'Permiso',
  Vehicle: 'Vehículo',
  Visit: 'Visita',
  Unit: 'Unidad',
  Hub: 'Módulo de acceso',
  HubOta: 'Actualización de módulo',
  HubConfig: 'Configuración de módulo',
  HubReboot: 'Reinicio de módulo',
  HubSecretRotation: 'Renovación de clave de módulo',
  HubLinkRecovered: 'Recuperación de conexión',
  HubDisplacement: 'Desconexión por reconexiones',
  ManualAccessOpen: 'Apertura a mano',
  DoorOpenCommand: 'Orden de apertura',
  DoorOpenHold: 'Espera de apertura',
  DoorOpenRejected: 'Orden no ejecutada',
  RetentionRun: 'Limpieza por plazo de conservación',
  BiometricConsent: 'Autorización de reconocimiento facial',
  FaceEnrollment: 'Toma del rostro',
  FaceIdentification: 'Identificación facial en revisión',
}

export function entityTypeLabel(entityType: string | null): string {
  if (!entityType) return ''
  return ENTITY_TYPE_LABELS[entityType] ?? entityType
}

/** "esta cámara", "este rol"…; "este registro" si no se reconoce el tipo. */
export function entityNoun(entityType: string | null): string {
  return (entityType && ENTITY_NOUNS[entityType]) || 'este registro'
}

/** ¿Se puede filtrar la bitácora por esta cosa? (hace falta tipo e id, y una cosa que las personas reconozcan) */
export function canFilterByEntity(entityType: string | null, entityId: string | null): boolean {
  return entityType !== null && entityId !== null && entityType in ENTITY_NOUNS
}
