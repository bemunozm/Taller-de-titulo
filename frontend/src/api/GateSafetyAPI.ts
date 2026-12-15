import api from '@/lib/axios'
import { z } from 'zod'

/**
 * Estado del área de la puerta peatonal que barre la hoja del portón:
 * `not-configured` (sin zona de seguridad), `clear`, `occupied` (hay una persona)
 * o `no-signal` (la cámara de seguridad no responde).
 */
export const GATE_SAFETY_STATUSES = ['not-configured', 'clear', 'occupied', 'no-signal'] as const
export type GateSafetyStatus = (typeof GATE_SAFETY_STATUSES)[number]

const gateSafetyStatusSchema = z.object({ status: z.enum(GATE_SAFETY_STATUSES) })

/**
 * `GET /gate-safety/status`. Un error de la solicitud (429, red, timeout...) se propaga:
 * quien consulta decide qué mostrar sin perder el último estado conocido. Una respuesta
 * bien formada pero con otra forma se lee como `not-configured`.
 */
export async function getGateSafetyStatus(): Promise<GateSafetyStatus> {
  const { data } = await api.get<unknown>('/gate-safety/status')
  const parsed = gateSafetyStatusSchema.safeParse(data)
  return parsed.success ? parsed.data.status : 'not-configured'
}
