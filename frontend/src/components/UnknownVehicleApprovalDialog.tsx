import { useState, useEffect, useRef } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'react-toastify'
import { Dialog, DialogActions, DialogBody, DialogDescription, DialogTitle } from '@/components/ui/Dialog'
import { AuthenticatedImage } from '@/components/media/AuthenticatedImage'
import { GateOutcomeNotice, GATE_OPENING_MESSAGE } from '@/components/GateOutcomeNotice'
import { GateSafetyStatusNotice } from '@/components/GateSafetyNotice'
import { PendingResponseButtons, type PendingResponseAction } from '@/components/PendingResponseButtons'
import { PRIMARY_BUTTON } from '@/components/traceability/traceButtons'
import { plateFramePath } from '@/helpers/mediaPaths'
import { useNotifications } from '@/hooks/useNotifications'
import { useNow } from '@/hooks/useNow'
import type { AppNotification } from '@/types/index'
import * as PendingDetectionsAPI from '@/api/PendingDetectionsAPI'
import { isPendingAlreadyRespondedError } from '@/api/PendingDetectionsAPI'
import {
  TruckIcon,
  ClockIcon,
  CameraIcon,
  ExclamationTriangleIcon,
  ShieldExclamationIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline'

/** Texto cuando el aviso no trae el motivo. */
export const DEFAULT_PENDING_REASON = 'Esta patente necesita que alguien decida si entra.'

/** Desde este punto (segundos restantes) se avisa que queda poco tiempo. */
const EXPIRING_SOON_SECONDS = 60

interface PendingDetectionData {
  attemptId: string
  detectionId: string
  plate: string
  reason: string
  /** Hay cuadro completo: `GET /detections/plates/:detectionId/frame`. */
  hasFrame: boolean
  /** Cámara que pidió la aprobación; los avisos antiguos no la traen. */
  cameraName: string | null
  timestamp: Date
  notificationId: string
  expiresAt: Date
}

interface NotificationData {
  attemptId: string
  detectionId: string
  plate: string
  reason?: string | null
  hasFrame?: boolean
  cameraId?: string
  cameraName?: string | null
  expiresAt: string
}

/** "Hace N segundos". Solo existe mientras hay un aviso, así el reloj no corre el resto de la sesión. */
function TimeAgo({ since }: { since: Date }) {
  const now = useNow(1000)
  const seconds = Math.max(0, Math.floor((now.getTime() - since.getTime()) / 1000))
  const minutes = Math.floor(seconds / 60)
  const text = seconds < 60 ? `Hace ${seconds} segundos` : `Hace ${minutes} minuto${minutes !== 1 ? 's' : ''}`
  return <span className="text-xs text-fg-muted">{text}</span>
}

/** Advertencia del último minuto antes de que venza el aviso. */
function ExpiringSoonNotice({ expiresAt }: { expiresAt: Date }) {
  const now = useNow(1000)
  const secondsLeft = Math.floor((expiresAt.getTime() - now.getTime()) / 1000)
  if (secondsLeft <= 0 || secondsLeft > EXPIRING_SOON_SECONDS) return null
  return (
    <div className="flex items-start gap-3 rounded-xl bg-warning/16 p-3">
      <ClockIcon aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-warning" />
      <div className="flex-1">
        <h4 className="text-sm font-semibold text-warning">Tiempo limitado</h4>
        <p className="mt-1 text-sm text-fg">
          Este aviso vence en {secondsLeft} segundo{secondsLeft !== 1 ? 's' : ''}. Toma una decisión pronto.
        </p>
      </div>
    </div>
  )
}

const TILE = 'flex items-start gap-3 rounded-xl bg-surface-2 p-3'
const TILE_ICON = 'mt-0.5 size-5 shrink-0 text-fg-muted'
const TILE_LABEL = 'mb-1 text-xs text-fg-muted'

export function UnknownVehicleApprovalDialog() {
  const [isOpen, setIsOpen] = useState(false)
  const [detectionData, setDetectionData] = useState<PendingDetectionData | null>(null)
  const [isProcessing, setIsProcessing] = useState(false)
  const [processingDecision, setProcessingDecision] = useState<PendingResponseAction | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [sessionStatus, setSessionStatus] = useState<{ active: boolean; reason?: string } | null>(null)
  // Se llena solo cuando se aprobó y el portón no respondió: el diálogo se queda abierto con el aviso.
  const [gateNotDelivered, setGateNotDelivered] = useState(false)

  // Usar useRef para trackear notificaciones procesadas sin causar re-renders
  const processedNotificationsRef = useRef<Set<string>>(new Set())

  const { notifications, markAsRead } = useNotifications()
  const queryClient = useQueryClient()
  const cleanupTimerRef = useRef<number | null>(null)
  const understoodButtonRef = useRef<HTMLButtonElement | null>(null)

  // Al aparecer "Entendido" el foco pasa a ese botón (los otros desaparecen).
  useEffect(() => {
    if (gateNotDelivered) understoodButtonRef.current?.focus()
  }, [gateNotDelivered])

  // Al desmontar no queda un temporizador de limpieza pendiente.
  useEffect(
    () => () => {
      if (cleanupTimerRef.current !== null) window.clearTimeout(cleanupTimerRef.current)
    },
    [],
  )

  useEffect(() => {
    // No procesar si el modal ya está abierto o está procesando
    if (isOpen || isProcessing) {
      return
    }

    // Filtrar notificaciones de vehículos no reconocidos que requieren acción
    const unknownVehicleNotifications = notifications.filter(
      (n: AppNotification) =>
        n.payload.type === 'UNKNOWN_VEHICLE' &&
        n.payload.data?.requiresAction &&
        !n.read &&
        n.payload.data?.expiresAt &&
        new Date(n.payload.data.expiresAt as string) > new Date() && // Solo notificaciones no expiradas
        !processedNotificationsRef.current.has(n.id) // No mostrar notificaciones ya procesadas
    )

    // Mostrar la primera notificación pendiente que no haya sido procesada
    if (unknownVehicleNotifications.length > 0) {
      const notification = unknownVehicleNotifications[0]

      // Marcar como procesada inmediatamente usando ref
      processedNotificationsRef.current.add(notification.id)

      const data = notification.payload.data as unknown as NotificationData
      const reason = typeof data.reason === 'string' ? data.reason.trim() : ''
      const cameraName = typeof data.cameraName === 'string' ? data.cameraName.trim() : ''

      setDetectionData({
        attemptId: data.attemptId,
        detectionId: data.detectionId,
        plate: data.plate,
        reason: reason || DEFAULT_PENDING_REASON,
        hasFrame: data.hasFrame === true,
        cameraName: cameraName || null,
        timestamp: notification.payload.timestamp || new Date(),
        notificationId: notification.id,
        expiresAt: new Date(data.expiresAt),
      })

      // Validar que la detección esté activa antes de mostrar
      validateDetection(data.attemptId)

      // Si el aviso anterior dejó un temporizador de limpieza, se cancela: borraría este aviso.
      if (cleanupTimerRef.current !== null) {
        window.clearTimeout(cleanupTimerRef.current)
        cleanupTimerRef.current = null
      }
      setIsOpen(true)
      setError(null)
      setSessionStatus(null)
      setGateNotDelivered(false)
    }
  }, [notifications, isOpen, isProcessing])

  const validateDetection = async (attemptId: string) => {
    try {
      const status = await PendingDetectionsAPI.checkPendingDetectionStatus(attemptId)
      setSessionStatus(status)

      if (!status.active) {
        setError(status.reason || 'La detección ya no está activa')
      }
    } catch {
      setError('No se pudo validar el estado de la detección')
      setSessionStatus({ active: false, reason: 'Error de conexión' })
    }
  }

  const respond = async (action: PendingResponseAction) => {
    if (!detectionData) return
    const decision = action === 'deny' ? 'denied' : 'approved'

    // Verificar que la detección esté activa
    if (!sessionStatus?.active) {
      setError(sessionStatus?.reason || 'La detección no está activa')
      return
    }

    setIsProcessing(true)
    setProcessingDecision(action)
    setError(null)

    // Marcar leída es secundario: si falla, no cambia el resultado que ya devolvió el servidor.
    const markNotificationRead = async () => {
      try {
        await markAsRead(detectionData.notificationId)
      } catch {
        // La decisión ya quedó registrada en el servidor; la notificación se limpia sola al vencer.
      }
    }

    try {
      const result = await PendingDetectionsAPI.respondToPendingDetection(
        detectionData.attemptId,
        decision,
        decision === 'approved' ? 'Aprobado manualmente por conserje' : 'Rechazado manualmente por conserje',
        { openGate: action !== 'approve-only' }
      )

      // Primero el resultado de la apertura: es lo que la persona necesita ver.
      if (action === 'open' && result.gate !== null && !result.gate.opened) {
        // El portón no respondió: el diálogo NO se cierra. El aviso queda a la vista hasta que
        // la persona lo vea y pulse "Entendido", así no se pierde como un toast que desaparece.
        setGateNotDelivered(true)
        // La decisión ya quedó registrada: se bloquean los botones de decidir.
        setSessionStatus({ active: false, reason: 'Ya respondiste este aviso.' })
        await markNotificationRead()
      } else {
        if (action === 'open' && result.gate?.opened) toast.success(GATE_OPENING_MESSAGE)
        else if (action === 'approve-only') toast.success('Paso aprobado, sin abrir el portón')
        else if (action === 'open') toast.success('Paso aprobado')
        // Cerrar y limpiar
        closeModal()
        await markNotificationRead()
      }
    } catch (err) {
      const message = err instanceof Error && err.message
        ? err.message
        : decision === 'approved' ? 'Error al aprobar el acceso' : 'Error al rechazar el acceso'

      if (isPendingAlreadyRespondedError(err)) {
        // Ya la respondió otra sesión: la notificación ya no pide acción y
        // los botones quedan deshabilitados con el motivo a la vista.
        setSessionStatus({ active: false, reason: message })
        await markNotificationRead()
      }
      // Un 403 (sin permiso para abrir el portón) no marca la notificación: "Aprobar sin abrir" y "Rechazar" siguen disponibles.
      setError(message)
    } finally {
      setIsProcessing(false)
      setProcessingDecision(null)
      // Con éxito o con 409, la lista de detecciones cambió.
      queryClient.invalidateQueries({ queryKey: ['detections'] })
    }
  }


  const closeModal = () => {
    setIsOpen(false)
    // Dar un pequeño delay antes de limpiar los datos para la animación. Si mientras tanto se abre
    // otro aviso, el efecto cancela este temporizador para no borrárselo.
    if (cleanupTimerRef.current !== null) window.clearTimeout(cleanupTimerRef.current)
    cleanupTimerRef.current = window.setTimeout(() => {
      cleanupTimerRef.current = null
      setDetectionData(null)
      setSessionStatus(null)
      setError(null)
      setGateNotDelivered(false)
    }, 300)
  }

  const handleClose = () => {
    // Con el aviso del portón a la vista solo "Entendido" cierra (no Escape ni el fondo).
    if (gateNotDelivered) return
    if (!isProcessing) {
      // Si se cierra sin procesar, sigue en la lista de procesadas para evitar spam
      closeModal()
    }
  }

  if (!detectionData) return null

  // El cuadro se pide solo si la notificación dice que existe (`hasFrame`).
  const framePath = plateFramePath({ id: detectionData.detectionId, hasFrame: detectionData.hasFrame })
  const decisionLocked = isProcessing || (sessionStatus !== null && !sessionStatus.active)

  return (
    <Dialog open={isOpen} onClose={handleClose}>
      <div className="flex items-start gap-3">
      <DialogTitle className="flex min-w-0 flex-1 items-center gap-3">
        <div className="flex size-12 items-center justify-center rounded-full bg-danger/13">
          <ShieldExclamationIcon aria-hidden="true" className="size-6 text-danger" />
        </div>
        <div className="flex-1">
          <div className="text-lg font-semibold text-fg">
            Vehículo por aprobar
          </div>
          <div className="mt-1 flex items-center gap-2">
            <ClockIcon aria-hidden="true" className="size-4 text-fg-muted" />
            <TimeAgo since={detectionData.timestamp} />
          </div>
        </div>
      </DialogTitle>
      {/* Salir sin decidir: la X (o Escape y el fondo). Con el aviso del portón solo cierra "Entendido". */}
      {!gateNotDelivered && (
        <button
          type="button"
          onClick={handleClose}
          disabled={isProcessing}
          aria-label="Cerrar sin responder"
          className="-mt-1 -mr-2 inline-flex size-11 shrink-0 items-center justify-center rounded-xl text-fg-muted transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-50 motion-reduce:transition-none pointer-fine:hover:bg-surface-2"
        >
          <XMarkIcon aria-hidden="true" className="size-5" />
        </button>
      )}
      </div>

      <DialogDescription>
        {detectionData.reason}
      </DialogDescription>

      <DialogBody>
        <div className="space-y-4">
          {/* Resultado de aprobar cuando el portón no respondió: se queda a la vista */}
          {gateNotDelivered && <GateOutcomeNotice opened={false} />}

          {/* Advertencia de detección inactiva */}
          {!gateNotDelivered && sessionStatus && !sessionStatus.active && (
            <div className="flex items-start gap-3 rounded-xl bg-danger/13 p-3">
              <ExclamationTriangleIcon aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-danger" />
              <div className="min-w-0 flex-1">
                <h4 className="text-sm font-semibold text-danger">
                  Detección inactiva
                </h4>
                <p className="mt-1 text-sm text-fg">
                  {sessionStatus.reason}
                </p>
              </div>
            </div>
          )}

          {/* Advertencia de expiración cercana */}
          {sessionStatus?.active && <ExpiringSoonNotice expiresAt={detectionData.expiresAt} />}

          {/* Patente detectada */}
          <div className={TILE}>
            <TruckIcon aria-hidden="true" className={TILE_ICON} />
            <div className="min-w-0 flex-1">
              <p className={TILE_LABEL}>
                Patente detectada
              </p>
              <p className="inline-block rounded border border-border bg-surface px-3 py-1.5 font-mono text-lg font-bold text-fg">
                {detectionData.plate}
              </p>
            </div>
          </div>

          {/* Cámara que pidió la aprobación */}
          {detectionData.cameraName && (
            <div className={TILE}>
              <CameraIcon aria-hidden="true" className={TILE_ICON} />
              <div className="min-w-0 flex-1">
                <p className={TILE_LABEL}>
                  Pidió aprobación
                </p>
                <p className="text-sm text-fg">
                  {detectionData.cameraName}
                </p>
              </div>
            </div>
          )}

          {/* Imagen capturada */}
          {framePath && (
            <div className={TILE}>
              <CameraIcon aria-hidden="true" className={TILE_ICON} />
              <div className="min-w-0 flex-1">
                <p className="mb-2 text-xs text-fg-muted">
                  Imagen capturada (click para ampliar)
                </p>
                <div className="relative overflow-hidden rounded-lg border-2 border-border bg-surface">
                  <AuthenticatedImage
                    path={framePath}
                    alt="Vehículo detectado"
                    className="h-auto w-full"
                    placeholderClassName="min-h-[200px] rounded-none border-0"
                    expandable
                    downloadName={`patente-${detectionData.detectionId}-cuadro`}
                  />
                </div>
              </div>
            </div>
          )}

          {/* Error message */}
          {error && (
            <div role="alert" className="rounded-xl bg-danger/13 p-3">
              <p className="text-sm text-danger">
                {error}
              </p>
            </div>
          )}
        </div>
      </DialogBody>

      {gateNotDelivered ? (
        <DialogActions>
          <button ref={understoodButtonRef} type="button" className={PRIMARY_BUTTON} onClick={closeModal}>
            Entendido
          </button>
        </DialogActions>
      ) : (
        <div className="mt-6 flex flex-col gap-3">
          <GateSafetyStatusNotice enabled={isOpen && sessionStatus?.active === true} />
          <PendingResponseButtons
            pending={processingDecision}
            disabled={decisionLocked}
            onOpen={() => respond('open')}
            onApproveOnly={() => respond('approve-only')}
            onDeny={() => respond('deny')}
          />
        </div>
      )}
    </Dialog>
  )
}
