import { useCallback, useEffect, useState } from 'react'
import { ConciergeAPI } from '@/api/ConciergeAPI'
import { useNotifications } from '@/hooks/useNotifications'
import {
  parseVisitorArrivalData,
  readVisitId,
  submitVisitorResponse,
  type VisitorArrivalData,
  type VisitorResponseResult,
} from '@/services/visitorResponse'
import type { AppNotification } from '@/types/index'

/** Solicitud de acceso del citófono pendiente de respuesta (una notificación `VISITOR_ARRIVAL`). */
export interface PendingArrival extends VisitorArrivalData {
  notificationId: string
  timestamp: Date
}

function listPendingArrivals(
  notifications: ReadonlyArray<AppNotification>,
  dismissedIds: ReadonlySet<string>,
  now: number,
): PendingArrival[] {
  const pending: PendingArrival[] = []

  for (const notification of notifications) {
    if (
      notification.payload.type !== 'VISITOR_ARRIVAL' ||
      !notification.payload.requiresAction ||
      notification.read ||
      dismissedIds.has(notification.id)
    ) {
      continue
    }

    const data = parseVisitorArrivalData(notification.payload.data)
    // Solo solicitudes no expiradas
    if (!data?.expiresAt || data.expiresAt.getTime() <= now) {
      continue
    }

    pending.push({
      ...data,
      notificationId: notification.id,
      timestamp: notification.payload.timestamp ?? new Date(),
    })
  }

  return pending
}

/**
 * Primera solicitud de llegada sin leer, que exige acción, no expiró y no está
 * entre las `dismissedIds`. Es la fuente única del diálogo global y de la
 * tarjeta de la vista de visitas.
 */
export function findPendingArrival(
  notifications: ReadonlyArray<AppNotification>,
  dismissedIds: ReadonlySet<string> = new Set(),
  now: number = Date.now(),
): PendingArrival | null {
  return listPendingArrivals(notifications, dismissedIds, now)[0] ?? null
}

/** Cuántas solicitudes pendientes hay (mismo criterio que `findPendingArrival`). */
export function countPendingArrivals(
  notifications: ReadonlyArray<AppNotification>,
  dismissedIds: ReadonlySet<string> = new Set(),
  now: number = Date.now(),
): number {
  return listPendingArrivals(notifications, dismissedIds, now).length
}

export interface ArrivalSessionStatus {
  active: boolean
  reason?: string
}

export interface ArrivalRequestState {
  /** `null` mientras se valida la sesión; después, si la solicitud sigue activa. */
  sessionStatus: ArrivalSessionStatus | null
  error: string | null
  /** Aprobada, pero el acceso no se abrió solo: conserjería fue alertada. */
  notOpenedNotice: string | null
  /** Ya no admite respuesta (409/404/403 o aviso mostrado). */
  isResolved: boolean
  isProcessing: boolean
  /** Qué botón se pulsó mientras se envía: `true` aprobar, `false` rechazar. */
  pendingAnswer: boolean | null
  /** Resultado de la respuesta, o `null` si no se envió (sesión inactiva o ya en curso). */
  respond: (approved: boolean) => Promise<VisitorResponseResult | null>
}

/**
 * Valida la sesión de una solicitud y envía la respuesta del residente. El
 * estado empieza de cero con cada instancia: el consumidor la monta con
 * `key={arrival.notificationId}` para que cada solicitud tenga el suyo.
 */
export function useArrivalRequest(arrival: PendingArrival): ArrivalRequestState {
  const { markAsRead } = useNotifications()
  const { sessionId, notificationId } = arrival
  const notificationVisitId = arrival.visitId

  const [sessionStatus, setSessionStatus] = useState<ArrivalSessionStatus | null>(null)
  // Las notificaciones anteriores a la P4 no traen `visitId`: se obtiene de `/status`.
  const [statusVisitId, setStatusVisitId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notOpenedNotice, setNotOpenedNotice] = useState<string | null>(null)
  const [isResolved, setIsResolved] = useState(false)
  const [pendingAnswer, setPendingAnswer] = useState<boolean | null>(null)

  useEffect(() => {
    let cancelled = false

    const validateSession = async () => {
      try {
        const status = await ConciergeAPI.checkSessionStatus(sessionId)
        if (cancelled) return
        const active = status.active === true
        setSessionStatus({ active, reason: status.reason })
        setStatusVisitId(readVisitId(status.visitId))
        if (!active) {
          setError(status.reason || 'La sesión ya no está activa')
        }
      } catch {
        if (cancelled) return
        setError('No se pudo validar el estado de la sesión')
        setSessionStatus({ active: false, reason: 'Error de conexión' })
      }
    }
    void validateSession()

    return () => {
      cancelled = true
    }
  }, [sessionId])

  const respond = useCallback(
    async (approved: boolean): Promise<VisitorResponseResult | null> => {
      if (pendingAnswer !== null) return null

      if (!sessionStatus?.active) {
        setError(sessionStatus?.reason || 'La sesión no está activa')
        return null
      }

      setPendingAnswer(approved)
      setError(null)

      const result = await submitVisitorResponse({
        sessionId,
        visitId: notificationVisitId ?? statusVisitId,
        approved,
      })

      setPendingAnswer(null)

      switch (result.status) {
        case 'approved':
        case 'denied':
          markAsRead(notificationId)
          break
        case 'approved-not-opened':
          markAsRead(notificationId)
          setNotOpenedNotice(result.message)
          setIsResolved(true)
          break
        case 'error':
          // 409/404: otra respuesta la resolvió, expiró o ya no existe; no requiere acción.
          if (result.reason === 'conflict' || result.reason === 'not-found') {
            markAsRead(notificationId)
          }
          setError(result.message)
          if (result.terminal) {
            setIsResolved(true)
          }
          break
      }

      return result
    },
    [markAsRead, notificationId, notificationVisitId, pendingAnswer, sessionId, sessionStatus, statusVisitId],
  )

  return {
    sessionStatus,
    error,
    notOpenedNotice,
    isResolved,
    isProcessing: pendingAnswer !== null,
    pendingAnswer,
    respond,
  }
}
