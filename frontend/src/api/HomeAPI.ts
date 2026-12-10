import api from '@/lib/axios'
import { syncServerClock } from '@/helpers/serverClock'
import { toAuditRow } from '@/api/AuditAPI'
import type { AuditLogRow } from '@/types/audit'
import { adminHomeWireSchema, residentHomeSchema, type AdminHome, type ResidentHome } from '@/types/home'

/**
 * `GET /home/admin`: el resumen de Inicio de Administración (permiso `admin.dashboard`).
 * Una respuesta con otra forma es un error de la solicitud entera; una sección con otra forma
 * llega como fallida y no tumba el resto.
 */
export async function getAdminHome(): Promise<AdminHome> {
  const { data } = await api.get<unknown>('/home/admin')
  const parsed = adminHomeWireSchema.safeParse(data)
  // Sin el detalle de zod: sus mensajes pueden citar valores recibidos.
  if (!parsed.success) throw new Error('El resumen de Inicio llegó con un formato inesperado.')
  syncServerClock(parsed.data.generatedAt)
  const { changes, ...rest } = parsed.data
  if (changes === undefined) return rest
  if (!changes.ok) return { ...rest, changes }
  const rows = changes.data.flatMap((raw) => {
    const row = toAuditRow(raw)
    return row ? [row] : []
  })
  return { ...rest, changes: { ok: true, data: rows satisfies AuditLogRow[] } }
}

/** `GET /home/resident`: el resumen de la casa de quien inicia sesión. */
export async function getResidentHome(): Promise<ResidentHome> {
  const { data } = await api.get<unknown>('/home/resident')
  const parsed = residentHomeSchema.safeParse(data)
  if (!parsed.success) throw new Error('El resumen de Inicio llegó con un formato inesperado.')
  syncServerClock(parsed.data.generatedAt)
  return parsed.data
}
