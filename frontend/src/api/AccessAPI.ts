import api from '@/lib/axios'

export type ManualOpenType = 'vehicular' | 'pedestrian'

export interface ManualOpenResult {
  /** `true` si al menos un módulo de la puerta recibió la orden. */
  delivered: boolean
  /** Cantidad de módulos a los que se intentó entregar la orden. */
  modules: number
}

/**
 * `POST /access/manual-open`. Los errores HTTP (400, 403, 429, ...) se propagan
 * tal cual como AxiosError; la UI los distingue por status.
 *
 * `organizationId` solo lo respeta el backend para el super-admin (que no
 * pertenece a ningún condominio); para cualquier otro actor no debe enviarse.
 */
export async function manualOpen(type: ManualOpenType, organizationId?: string): Promise<ManualOpenResult> {
  const body = organizationId ? { type, organizationId } : { type }
  const { data } = await api.post<ManualOpenResult>('/access/manual-open', body)
  return data
}
