import { useCallback, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'react-toastify'
import { checkPendingDetectionStatus, respondToPendingDetection } from '@/api/PendingDetectionsAPI'
import { GATE_OPENING_MESSAGE } from '@/components/GateOutcomeNotice'
import type { PendingResponseAction } from '@/components/PendingResponseButtons'
import { responseDialog } from '@/components/notifications/responseDialogStore'
import { getApiErrorStatus } from '@/helpers/httpErrors'
import { readVehiclePendingData } from '@/helpers/notifications'
import { applyNotificationPatch, notificationKeys } from '@/helpers/notificationsCache'
import { serverNowIso } from '@/helpers/serverClock'
import { useAuth } from '@/hooks/useAuth'
import type { NotificationItem, NotificationPatch, NotificationResolution } from '@/types/notifications'

export interface VehicleResponseError {
  message: string
  /** Falló el envío (sin red o servidor caído): tiene sentido "Reintentar". */
  retryable: boolean
}

export interface VehicleResponse {
  /** Falta el intento en el aviso: no se puede responder desde aquí. */
  canRespond: boolean
  /** Se está revisando con el servidor que el aviso siga vigente (los botones esperan). */
  checking: boolean
  /** El servidor dice que el aviso ya no se puede responder (y por qué); `null` si sigue vigente o no se pudo saber. */
  inactiveReason: string | null
  /** Qué respuesta se está enviando ahora. */
  pending: PendingResponseAction | null
  error: VehicleResponseError | null
  /** Se aprobó, pero el portón no recibió la orden: se queda a la vista. */
  gateNotDelivered: boolean
  respond: (action: PendingResponseAction) => Promise<void>
  /** Vuelve a mandar la última respuesta que falló. */
  retry: () => Promise<void>
}

/**
 * Responde un vehículo esperando en el portón con el mismo flujo de siempre
 * (`PATCH /detections/pending/:id/respond`): "Dejar entrar" abre el portón, "Aprobar sin abrir" solo
 * lo permite y "Rechazar" lo niega. Si otra persona ya respondió (409) o la espera venció (400), la
 * tarjeta pasa a ese estado sin esperar al evento del servidor. Con `validate`, antes de habilitar los
 * botones se revisa con el servidor que el intento siga activo (como hacía el diálogo anterior); si esa
 * revisión no se puede hacer (sin red), no bloquea: el envío mismo informa si no corresponde.
 */
export function useVehicleResponse(item: NotificationItem, options: { validate?: boolean } = {}): VehicleResponse {
  const { data: user } = useAuth()
  const queryClient = useQueryClient()
  const data = readVehiclePendingData(item)
  const attemptId = data?.attemptId ?? null
  const [pending, setPending] = useState<PendingResponseAction | null>(null)
  const [error, setError] = useState<VehicleResponseError | null>(null)
  const [gateNotDelivered, setGateNotDelivered] = useState(false)
  const lastAction = useRef<PendingResponseAction | null>(null)
  const inFlight = useRef(false)
  const userId = user?.id
  const userName = user?.name ?? ''
  const itemId = item.id

  const validation = useQuery({
    queryKey: ['detections', 'pending-status', userId, attemptId],
    queryFn: () => checkPendingDetectionStatus(attemptId ?? ''),
    enabled: options.validate === true && attemptId !== null && !!userId,
    staleTime: 10_000,
    retry: false,
  })
  const inactiveReason =
    validation.data && !validation.data.active ? (validation.data.reason?.trim() || 'Ya no se puede responder.') : null
  const checking = options.validate === true && attemptId !== null && validation.isPending

  const settle = useCallback(
    (patch: NotificationPatch) => {
      applyNotificationPatch(queryClient, userId, [itemId], patch)
      void queryClient.invalidateQueries({ queryKey: notificationKeys.summary(userId) })
    },
    [queryClient, userId, itemId],
  )

  const respond = useCallback(
    async (action: PendingResponseAction) => {
      if (!attemptId || inFlight.current || inactiveReason !== null) return
      inFlight.current = true
      lastAction.current = action
      setPending(action)
      setError(null)
      const approved = action !== 'deny'
      const resolution: NotificationResolution = approved ? 'approved' : 'rejected'

      try {
        const result = await respondToPendingDetection(
          attemptId,
          approved ? 'approved' : 'denied',
          approved ? 'Aprobado manualmente por conserje' : 'Rechazado manualmente por conserje',
          { openGate: action !== 'approve-only' },
        )
        settle({
          status: 'resolved',
          resolution,
          resolvedAt: serverNowIso(),
          resolvedBy: userId ? { id: userId, name: userName } : null,
          read: true,
          readAt: serverNowIso(),
        })
        if (action === 'open' && result.gate !== null && !result.gate.opened) {
          setGateNotDelivered(true)
          responseDialog.hold(itemId)
        } else if (action === 'open' && result.gate?.opened) {
          toast.success(GATE_OPENING_MESSAGE)
        } else if (action === 'approve-only') {
          toast.success('Paso aprobado, sin abrir el portón')
        } else if (action === 'open') {
          toast.success('Paso aprobado')
        } else {
          toast.info('Ingreso rechazado')
        }
      } catch (caught) {
        const status = getApiErrorStatus(caught)
        const message =
          caught instanceof Error && caught.message.trim() !== ''
            ? caught.message
            : 'No pudimos enviar tu respuesta. Inténtalo de nuevo.'
        if (status === 409) {
          settle({ status: 'resolved', read: true })
        } else if (status === 400) {
          settle({ status: 'expired', resolution: 'expired' })
        } else {
          setError({ message, retryable: status === null || status >= 500 })
        }
      } finally {
        inFlight.current = false
        setPending(null)
        void queryClient.invalidateQueries({ queryKey: ['detections'] })
      }
    },
    [attemptId, inactiveReason, itemId, queryClient, settle, userId, userName],
  )

  const retry = useCallback(async () => {
    if (lastAction.current) await respond(lastAction.current)
  }, [respond])

  return { canRespond: attemptId !== null, checking, inactiveReason, pending, error, gateNotDelivered, respond, retry }
}
