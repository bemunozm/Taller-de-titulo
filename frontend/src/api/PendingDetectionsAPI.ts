import api from '@/lib/axios'
import { isAxiosError } from 'axios'
import { z } from 'zod'
import { ApiError, getApiErrorStatus, toApiError } from '@/helpers/httpErrors'

export type PendingAttempt = {
  id: string
  decision: string
  reason: string | null
  method: string | null
  expiresAt: string | null
  respondedBy: unknown
  respondedAt: string | null
  notificationId: string | null
  createdAt: string
  updatedAt: string
  detection: {
    id: string
    cameraId: string
    plate: string
    plate_raw?: string | null
    det_confidence?: number | null
    ocr_confidence?: number | null
    hasCrop?: boolean
    hasFrame?: boolean
    createdAt: string
  }
}

export async function listPendingDetections(): Promise<PendingAttempt[]> {
  try {
    const { data } = await api.get<PendingAttempt[]>('/detections/pending')
    return data || []
  } catch (error) {
    if (isAxiosError(error) && error.response) {
      throw new Error(error.response.data.message)
    }
    throw error
  }
}

export async function checkPendingDetectionStatus(attemptId: string): Promise<{ active: boolean; reason?: string }> {
  try {
    const { data } = await api.get<{ active: boolean; reason?: string }>(`/detections/pending/${attemptId}/status`)
    return data
  } catch (error) {
    if (isAxiosError(error) && error.response) {
      throw new Error(error.response.data.message)
    }
    throw error
  }
}

/** 409 de `PATCH /detections/pending/:id/respond`: ya fue respondida (otra sesión o un doble clic). */
export const PENDING_ALREADY_RESPONDED_MESSAGE =
  'Esta detección ya fue respondida. Se actualizó la lista con la decisión registrada.'

/** 400: la espera venció antes de responder. */
export const PENDING_EXPIRED_MESSAGE = 'La detección venció: ya no se puede aprobar ni rechazar.'

/** 403 al aprobar: la cuenta revisa pendientes pero no tiene permiso para abrir el portón. */
export const PENDING_GATE_FORBIDDEN_MESSAGE =
  'Tu cuenta no puede abrir el portón. Puedes aprobar sin abrir o rechazar el ingreso.'

/** `true` si el error es el 409 de una detección ya respondida. */
export function isPendingAlreadyRespondedError(error: unknown): boolean {
  return getApiErrorStatus(error) === 409
}

/**
 * Resultado de abrir el portón al aprobar: `opened` es `true` si al menos un módulo
 * recibió la orden. Solo viene al aprobar; al rechazar (o con un servidor anterior) falta.
 */
export interface PendingGateResult {
  opened: boolean
  modules: number
}

export interface PendingResponseResult {
  /** `null` si el servidor no informó la apertura (rechazo o versión anterior). */
  gate: PendingGateResult | null
}

const gateSchema = z.object({
  opened: z.boolean(),
  modules: z.number().finite().nonnegative().optional(),
})

const respondResponseSchema = z.object({ gate: z.unknown().optional() })

/** Lee `gate` de la respuesta sin fallar si falta, es `null` o viene con otra forma. */
export function parsePendingResponse(data: unknown): PendingResponseResult {
  const body = respondResponseSchema.safeParse(data)
  if (!body.success) return { gate: null }
  const gate = gateSchema.safeParse(body.data.gate)
  if (!gate.success) return { gate: null }
  return { gate: { opened: gate.data.opened, modules: gate.data.modules ?? (gate.data.opened ? 1 : 0) } }
}

/**
 * Responde una detección pendiente. Errores con su código (`ApiError`):
 * 409 si ya fue respondida (mensaje fijo y claro: la respuesta de la otra
 * persona ya cuenta) y 400 si venció. Al aprobar, `gate` dice si el portón
 * recibió la orden de abrir; con `openGate: false` se aprueba sin tocar el portón.
 */
export async function respondToPendingDetection(
  attemptId: string,
  decision: 'approved' | 'denied',
  response?: string,
  options: { openGate?: boolean } = {}
): Promise<PendingResponseResult> {
  try {
    // `openGate` solo viaja cuando es `false` (aprobar sin abrir): así un servidor anterior no ve un campo desconocido.
    const { data } = await api.patch<unknown>(`/detections/pending/${attemptId}/respond`, {
      decision,
      response,
      ...(decision === 'approved' && options.openGate === false ? { openGate: false } : {}),
    })
    return parsePendingResponse(data)
  } catch (error) {
    const apiError = toApiError(error, 'No se pudo responder la detección', {
      400: PENDING_EXPIRED_MESSAGE,
      403: PENDING_GATE_FORBIDDEN_MESSAGE,
    })
    if (apiError.status === 409) {
      throw new ApiError(PENDING_ALREADY_RESPONDED_MESSAGE, 409)
    }
    throw apiError
  }
}
