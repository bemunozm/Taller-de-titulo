import { useQuery } from '@tanstack/react-query'
import { getAccessAttempt } from '@/api/DetectionsAPI'
import { listPendingDetections } from '@/api/PendingDetectionsAPI'
import { getApiErrorStatus } from '@/helpers/httpErrors'
import { useAuth } from '@/hooks/useAuth'

/** Lo que necesita quien decide para identificar el vehículo que espera en el portón. */
export interface VehicleAttemptView {
  attemptId: string
  /** Patente completa. */
  plate: string
  /** Motivo de la espera, tal como lo dice el servidor. */
  reason: string | null
  cameraName: string | null
  /** Cuándo se detectó (ISO). */
  detectedAt: string
  detectionId: string
  hasFrame: boolean
  /** `Pendiente`, `Permitido`, `Denegado` o `Expirado`. */
  decision: string
}

export const vehicleAttemptKey = (userId: string | undefined, attemptId: string) =>
  ['detections', 'attempt-card', userId, attemptId] as const

/**
 * El intento por id (`GET /detections/plates/attempts/:id`, permiso `detections.read`). Sin ese permiso
 * (403) se recurre a la lista de pendientes, que trae los mismos campos a quien puede aprobar.
 */
async function loadVehicleAttempt(attemptId: string): Promise<VehicleAttemptView> {
  try {
    const attempt = await getAccessAttempt(attemptId)
    return {
      attemptId: attempt.id,
      plate: attempt.detection.plate,
      reason: attempt.reason ?? null,
      cameraName: attempt.requestedByCamera?.name ?? attempt.detection.cameraName ?? null,
      detectedAt: attempt.detection.createdAt ?? attempt.createdAt,
      detectionId: attempt.detection.id,
      hasFrame: attempt.detection.hasFrame === true,
      decision: attempt.decision,
    }
  } catch (error) {
    if (getApiErrorStatus(error) !== 403) throw error
    const pending = (await listPendingDetections()).find((candidate) => candidate.id === attemptId)
    if (!pending) throw error
    return {
      attemptId: pending.id,
      plate: pending.detection.plate,
      reason: pending.reason,
      cameraName: null,
      detectedAt: pending.detection.createdAt,
      detectionId: pending.detection.id,
      hasFrame: pending.detection.hasFrame === true,
      decision: pending.decision,
    }
  }
}

/** Datos completos del vehículo que espera respuesta; mientras cargan (o si fallan) manda el aviso. */
export function useVehicleAttempt(attemptId: string | null, enabled: boolean) {
  const { data: user } = useAuth()
  return useQuery<VehicleAttemptView>({
    queryKey: vehicleAttemptKey(user?.id, attemptId ?? ''),
    queryFn: () => loadVehicleAttempt(attemptId ?? ''),
    enabled: enabled && !!user?.id && attemptId !== null,
    staleTime: 15_000,
    retry: false,
  })
}
