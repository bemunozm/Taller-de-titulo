import { useCallback, useEffect, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { ConciergeAPI } from '@/api/ConciergeAPI'
import { useAuth } from '@/hooks/useAuth'
import {
  parseVisitorArrivalData,
  readVisitId,
  submitVisitorResponse,
  type VisitorArrivalData,
  type VisitorResponseResult,
} from '@/services/visitorResponse'
import { isActionable } from '@/helpers/notifications'
import { applyNotificationPatch, notificationKeys } from '@/helpers/notificationsCache'
import { serverNowIso, serverNowMs } from '@/helpers/serverClock'
import type { NotificationItem, NotificationPatch } from '@/types/notifications'

/** Solicitud de acceso del citófono pendiente de respuesta (un aviso `intercom.call`). */
export interface PendingArrival extends VisitorArrivalData {
  notificationId: string
  timestamp: Date
}

/** La solicitud del citófono que trae un aviso `intercom.call`; `null` si no lo es o le faltan datos. */
export function toPendingArrival(item: NotificationItem): PendingArrival | null {
  if (item.eventKey !== 'intercom.call') {
    return null
  }
  const data = parseVisitorArrivalData(item.data)
  if (!data) {
    return null
  }
  const expiresAt = item.expiresAt ? new Date(item.expiresAt) : data.expiresAt
  return {
    ...data,
    expiresAt: expiresAt && !Number.isNaN(expiresAt.getTime()) ? expiresAt : null,
    notificationId: item.id,
    timestamp: new Date(item.createdAt),
  }
}

function listPendingArrivals(
  items: ReadonlyArray<NotificationItem>,
  dismissedIds: ReadonlySet<string>,
  now: number,
): PendingArrival[] {
  const pending: PendingArrival[] = []

  for (const item of items) {
    if (dismissedIds.has(item.id) || !isActionable(item, now)) {
      continue
    }
    const arrival = toPendingArrival(item)
    if (arrival) {
      pending.push(arrival)
    }
  }

  return pending
}

/**
 * Primera solicitud de llegada sin leer, que exige acción, no expiró y no está
 * entre las `dismissedIds`. Es la fuente única del diálogo global y de la
 * tarjeta de la vista de visitas.
 */
export function findPendingArrival(
  items: ReadonlyArray<NotificationItem>,
  dismissedIds: ReadonlySet<string> = new Set(),
  now: number = serverNowMs(),
): PendingArrival | null {
  return listPendingArrivals(items, dismissedIds, now)[0] ?? null
}

/** Cuántas solicitudes pendientes hay (mismo criterio que `findPendingArrival`). */
export function countPendingArrivals(
  items: ReadonlyArray<NotificationItem>,
  dismissedIds: ReadonlySet<string> = new Set(),
  now: number = serverNowMs(),
): number {
  return listPendingArrivals(items, dismissedIds, now).length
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
  const { data: user } = useAuth()
  const queryClient = useQueryClient()
  const userId = user?.id
  const userName = user?.name ?? ''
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

      // La tarjeta pasa a su resultado sin esperar al evento del servidor.
      const settle = (patch: NotificationPatch) => {
        applyNotificationPatch(queryClient, userId, [notificationId], { read: true, ...patch })
        void queryClient.invalidateQueries({ queryKey: notificationKeys.summary(userId) })
      }
      const answeredByMe = (resolution: 'approved' | 'rejected'): NotificationPatch => ({
        status: 'resolved',
        resolution,
        resolvedAt: serverNowIso(),
        resolvedBy: userId ? { id: userId, name: userName } : null,
      })

      switch (result.status) {
        case 'approved':
          settle(answeredByMe('approved'))
          break
        case 'denied':
          settle(answeredByMe('rejected'))
          break
        case 'approved-not-opened':
          settle(answeredByMe('approved'))
          setNotOpenedNotice(result.message)
          setIsResolved(true)
          break
        case 'error':
          // 409/404: otra respuesta la resolvió, expiró o ya no existe; no requiere acción.
          if (result.reason === 'conflict' || result.reason === 'not-found') {
            settle({ status: 'resolved' })
          }
          setError(result.message)
          if (result.terminal) {
            setIsResolved(true)
          }
          break
      }

      return result
    },
    [notificationId, notificationVisitId, pendingAnswer, queryClient, sessionId, sessionStatus, statusVisitId, userId, userName],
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
