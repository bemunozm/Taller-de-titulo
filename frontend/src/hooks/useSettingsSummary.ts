import { useQueries } from '@tanstack/react-query'
import { z } from 'zod'
import { getAuditStats } from '@/api/AuditAPI'
import { getCamerasStatus, listCameras } from '@/api/CameraAPI'
import { listAnomalies } from '@/api/DetectionsAPI'
import { listFamilies } from '@/api/FamilyAPI'
import { listHouseholdInvitations } from '@/api/HouseholdInvitationAPI'
import { getSystemLogStats } from '@/api/LogsAPI'
import { listRoles } from '@/api/RoleAPI'
import { listUnits } from '@/api/UnitAPI'
import { getUsers } from '@/api/UserAPI'
import type { SettingsModule, SettingsModuleId } from '@/components/settings/settingsModules'
import { usePermissions } from './usePermissions'

/** Dato de una fila: `warning` se muestra aparte, en color de advertencia. */
export interface SettingsDatum {
  text: string
  warning?: string
}

export type SettingsRowData =
  | { status: 'loading' }
  | { status: 'none' }
  | { status: 'ready'; datum: SettingsDatum }

const STALE_TIME_MS = 60_000
const NONE: SettingsRowData = { status: 'none' }

const auditTotalSchema = z.object({ totalLogs: z.number() })
const logErrorsSchema = z.object({ errorCount: z.number() })

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`
}

function todayRange(): { from: string; to: string; key: string } {
  const start = new Date()
  start.setHours(0, 0, 0, 0)
  const end = new Date(start)
  end.setDate(end.getDate() + 1)
  end.setMilliseconds(-1)
  return { from: start.toISOString(), to: end.toISOString(), key: start.toDateString() }
}

async function camerasDatum(): Promise<SettingsDatum> {
  const cameras = await listCameras()
  const datum: SettingsDatum = { text: String(cameras.length) }
  try {
    const { cameras: statuses } = await getCamerasStatus()
    const failing = statuses.filter((camera) => camera.state === 'degraded' || camera.state === 'unregistered').length
    if (failing > 0) datum.warning = `${failing} con fallas`
  } catch {
    // Sin el estado, la fila muestra solo el total.
  }
  return datum
}

/**
 * Un dato real por fila de la portada. Cada consulta solo corre si el actor tiene
 * el permiso de su endpoint; si falla o no hay permiso, la fila queda sin dato
 * (nunca un error visible).
 */
export function useSettingsSummary(modules: ReadonlyArray<SettingsModule>): Partial<Record<SettingsModuleId, SettingsRowData>> {
  const { hasPermission } = usePermissions()
  const visible = new Set(modules.map((module) => module.id))
  const today = todayRange()
  const canReviewInvitations = hasPermission('users.create')

  const definitions: Array<{
    id: SettingsModuleId
    enabled: boolean
    queryKey: ReadonlyArray<string>
    queryFn: () => Promise<SettingsDatum>
  }> = [
    {
      id: 'cameras',
      enabled: visible.has('cameras'),
      queryKey: ['settings-summary', 'cameras'],
      queryFn: camerasDatum,
    },
    {
      id: 'units',
      enabled: visible.has('units') && hasPermission('units.read'),
      queryKey: ['settings-summary', 'units'],
      queryFn: async () => {
        // Los conteos del listado no dependen de la página: basta una unidad.
        const { counts } = await listUnits({ limit: 1 })
        return { text: `${counts.all} · ${counts.occupied} ocupadas` }
      },
    },
    {
      id: 'families',
      enabled: visible.has('families') && hasPermission('families.read'),
      queryKey: ['settings-summary', 'families', String(canReviewInvitations)],
      queryFn: async () => {
        const { counts } = await listFamilies({ limit: 1 })
        const datum: SettingsDatum = { text: String(counts.all) }
        // Quien aprueba invitaciones (`users.create`) ve cuántas esperan su decisión.
        if (canReviewInvitations) {
          try {
            const { total } = await listHouseholdInvitations({ status: 'pending', limit: 1 })
            if (total > 0) datum.warning = plural(total, 'solicitud por aprobar', 'solicitudes por aprobar')
          } catch {
            // Sin el conteo, la fila muestra solo el total.
          }
        }
        return datum
      },
    },
    {
      id: 'users',
      enabled: visible.has('users'),
      queryKey: ['settings-summary', 'users'],
      queryFn: async () => {
        const page = await getUsers({ limit: 1 })
        return { text: String(page.counts?.all ?? page.total) }
      },
    },
    {
      id: 'roles',
      enabled: visible.has('roles'),
      queryKey: ['settings-summary', 'roles'],
      queryFn: async () => ({ text: plural((await listRoles()).length, 'rol', 'roles') }),
    },
    {
      id: 'traceability',
      enabled: visible.has('traceability'),
      queryKey: ['settings-summary', 'open-alerts'],
      queryFn: async () => {
        const { total } = await listAnomalies({ status: 'open', limit: 1 })
        return { text: total === 0 ? 'Sin alertas abiertas' : plural(total, 'alerta abierta', 'alertas abiertas') }
      },
    },
    {
      id: 'audit',
      enabled: visible.has('audit'),
      queryKey: ['settings-summary', 'audit', today.key],
      queryFn: async () => {
        const stats = auditTotalSchema.parse(await getAuditStats({ startDate: today.from, endDate: today.to }))
        return { text: `${stats.totalLogs} hoy` }
      },
    },
    {
      id: 'logs',
      enabled: visible.has('logs'),
      queryKey: ['settings-summary', 'logs', today.key],
      queryFn: async () => {
        const stats = logErrorsSchema.parse(await getSystemLogStats({ startDate: today.from, endDate: today.to }))
        return { text: stats.errorCount === 0 ? 'Sin errores hoy' : `${plural(stats.errorCount, 'error', 'errores')} hoy` }
      },
    },
  ]

  const results = useQueries({
    queries: definitions.map(({ enabled, queryKey, queryFn }) => ({
      queryKey,
      queryFn,
      enabled,
      staleTime: STALE_TIME_MS,
      retry: false,
      refetchOnWindowFocus: false,
    })),
  })

  const summary: Partial<Record<SettingsModuleId, SettingsRowData>> = {}
  definitions.forEach(({ id }, index) => {
    const result = results[index]
    if (result.isLoading) summary[id] = { status: 'loading' }
    else if (result.data) summary[id] = { status: 'ready', datum: result.data }
    else summary[id] = NONE
  })
  return summary
}
