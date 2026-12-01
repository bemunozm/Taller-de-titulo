import api from '@/lib/axios'

export type ManualOpenType = 'vehicular' | 'pedestrian'

export interface ManualOpenResult {
  /** `true` si al menos un módulo de la puerta recibió la orden. */
  delivered: boolean
  /** Cantidad de módulos a los que se intentó entregar la orden. */
  modules: number
}

/**
 * `POST /access/manual-open`. Los errores HTTP (403, 429, ...) se propagan tal
 * cual como AxiosError; la UI los distingue por status.
 */
export async function manualOpen(type: ManualOpenType): Promise<ManualOpenResult> {
  const { data } = await api.post<ManualOpenResult>('/access/manual-open', { type })
  return data
}
