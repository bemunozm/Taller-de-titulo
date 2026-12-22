import { CheckCircleIcon, ExclamationTriangleIcon, PhoneIcon } from '@heroicons/react/24/outline'
import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'react-toastify'
import { Button } from '@/components/ui/Button'
import { useRegisterArrivalCard } from '@/hooks/arrivalCardPresence'
import {
  countPendingArrivals,
  findPendingArrival,
  toPendingArrival,
  useArrivalRequest,
  type PendingArrival,
} from '@/hooks/useArrivalRequest'
import { usePendingResponses } from '@/hooks/useNotifications'
import { useServerNow } from '@/hooks/useServerNow'
import { QR_CALL_TITLE, QR_CALL_WARNING } from '@/api/ConciergeAPI'
import { INSIST_REQUEST_TITLE, IntercomInsistNotice } from '@/components/notifications/IntercomInsistNotice'
import { LicensePlate } from '@/components/visits/LicensePlate'
import { describeSettled, displayPlate } from '@/helpers/notifications'
import type { NotificationItem } from '@/types/notifications'
import { useSessionRequest } from '@/hooks/useSessionRequest'
import { residentDirectCall, useIsAnyDirectCallLive, useResidentDirectCall } from '@/services/residentDirectCall'
import { ResidentCallPanel, TalkButton, TalkRequestNote } from '@/components/direct-call/ResidentCallPanel'
import { responseDialog, usePresentedSessionId } from '@/components/notifications/responseDialogStore'
import { BRAND_BUTTON_FIT, SECONDARY_BUTTON } from './visitButtonStyles'

/** Cuánto se queda visible el resultado antes de que la tarjeta se retire. */
const OUTCOME_VISIBLE_MS = 6000
const RING_RADIUS = 22
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS
const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)'

type Outcome = 'approved' | 'denied'

/**
 * "Hay alguien en la entrada": la solicitud de llegada del citófono, con el
 * tiempo que queda para responder y los botones Rechazar / Dejar entrar (y
 * Hablar, mientras la visita sigue en la llamada con Sofía). Se
 * alimenta de las mismas notificaciones `VISITOR_ARRIVAL` que el diálogo global
 * (que se aparta mientras esta tarjeta esté en pantalla).
 */
export function ArrivalRequestCard() {
  useRegisterArrivalCard()

  const { items: notifications } = usePendingResponses()
  const [arrival, setArrival] = useState<PendingArrival | null>(null)
  // Solicitudes ya resueltas o retiradas de esta pantalla: no vuelven a abrirse solas.
  const [dismissedIds, setDismissedIds] = useState<ReadonlySet<string>>(() => new Set())

  useEffect(() => {
    if (arrival) return
    const pending = findPendingArrival(notifications, dismissedIds)
    if (pending) {
      setArrival(pending)
    }
  }, [notifications, arrival, dismissedIds])

  // Avisos de la MISMA visita (el original, "insiste", "pide hablar contigo"): son una sola solicitud.
  const sameVisitIds = useCallback(
    (sessionId: string) => notifications.filter((item) => toPendingArrival(item)?.sessionId === sessionId).map((item) => item.id),
    [notifications],
  )

  const handleDismiss = useCallback(() => {
    if (arrival) {
      setDismissedIds((current) => new Set([...current, arrival.notificationId, ...sameVisitIds(arrival.sessionId)]))
    }
    setArrival(null)
  }, [arrival, sameVisitIds])

  if (!arrival) return null

  // Las demás solicitudes que esperan su turno (la de la tarjeta y otros avisos de la misma visita no cuentan).
  const moreWaiting = countPendingArrivals(
    notifications,
    new Set([...dismissedIds, arrival.notificationId, ...sameVisitIds(arrival.sessionId)]),
  )

  return (
    <ArrivalCard
      key={arrival.notificationId}
      arrival={arrival}
      moreWaiting={moreWaiting}
      onDismiss={handleDismiss}
    />
  )
}

interface ArrivalCardProps {
  arrival: PendingArrival
  /** Otras solicitudes pendientes además de esta. */
  moreWaiting: number
  onDismiss: () => void
}

function ArrivalCard({ arrival, moreWaiting, onDismiss }: ArrivalCardProps) {
  const request = useArrivalRequest(arrival)
  // Quién llama (nombre, patente completa y casa): el aviso solo trae el nombre y la patente enmascarada.
  const detail = useSessionRequest(arrival.sessionId).data ?? null
  const visitorName = detail?.visitorName ?? arrival.visitor.name
  const unit = detail?.unitIdentifier ?? null
  // Llamada desde el QR impreso (el celular de un visitante): puede hacerse desde cualquier lugar.
  const fromQr = (detail?.channel ?? arrival.channel ?? null) === 'virtual-kiosk'
  // Segunda y última solicitud de la llamada: la visita insiste (con su mensaje, si dejó uno).
  const insists = (detail?.attempt ?? arrival.attempt ?? 1) === 2
  const insistMessage = detail?.visitorMessage ?? arrival.visitorMessage ?? null
  const { sessionStatus, error, notOpenedNotice, isResolved, isProcessing, pendingAnswer } = request
  const queryClient = useQueryClient()
  const now = useServerNow(15_000)
  const [outcome, setOutcome] = useState<Outcome | null>(null)
  const cardRef = useRef<HTMLElement>(null)
  // Llamada directa con la visita ("Hablar"): vive en un store de la app, no en esta tarjeta.
  const call = useResidentDirectCall(arrival.sessionId)
  const anyCallLive = useIsAnyDirectCallLive()
  const callLive = call !== null && (call.phase === 'starting' || call.phase === 'ringing' || call.phase === 'connected')
  // "Hablar" abre el pop-up: la llamada se ve ahí, en la consola grande, y la tarjeta no abre una segunda sesión de cámara.
  // Se compara por sesión, no por aviso: la misma visita puede tener otro aviso (p. ej. "pide hablar contigo").
  const presentedSessionId = usePresentedSessionId()
  const calledInDialog = callLive && presentedSessionId === arrival.sessionId
  // Si se decide desde el pop-up (o en otro dispositivo) el aviso de esta visita deja de estar pendiente: la tarjeta
  // muestra el resultado y se retira, sin esperar a su propia respuesta.
  const { items: notifications } = usePendingResponses()
  const liveAnsweredItem = notifications.find(
    (item) =>
      item.status === 'resolved' &&
      toPendingArrival(item)?.sessionId === arrival.sessionId &&
      new Date(item.createdAt).getTime() >= arrival.timestamp.getTime(),
  )
  // Se fija la primera vez que aparece: si otra pantalla retira el aviso resuelto de la lista (`dropSettledResponses`)
  // mientras el resultado sigue a la vista, la tarjeta no vuelve a ofrecer los botones.
  const [pinnedAnswer, setPinnedAnswer] = useState<NotificationItem | null>(null)
  useEffect(() => {
    if (liveAnsweredItem && pinnedAnswer === null) setPinnedAnswer(liveAnsweredItem)
  }, [liveAnsweredItem, pinnedAnswer])
  const answeredItem = pinnedAnswer ?? liveAnsweredItem ?? null
  const answeredElsewhere = answeredItem !== null
  // La visita ya cambió de estado fuera de esta tarjeta (otro aviso o el pop-up): la lista de visitas se actualiza.
  useEffect(() => {
    if (answeredElsewhere) void queryClient.invalidateQueries({ queryKey: ['visits'] })
  }, [answeredElsewhere, queryClient])
  // El aviso o el detalle: la marca no se borra una vez puesta.
  const visitorWantsToTalk = detail?.visitorWantsToTalk === true || arrival.visitorWantsToTalk === true

  // La tarjeta reemplaza al diálogo global: una solicitud nueva no puede pasar
  // inadvertida aunque el residente esté mirando más abajo en la lista. Se monta
  // una vez por solicitud (la `key` es la notificación). Sin animación si el
  // usuario pidió reducir el movimiento. No se agrega un toast: el título es un
  // aviso `aria-live` y la propia tarjeta ya es la señal visible.
  useEffect(() => {
    const card = cardRef.current
    if (!card || typeof card.scrollIntoView !== 'function') return
    const reduceMotion = typeof window.matchMedia === 'function' && window.matchMedia(REDUCED_MOTION_QUERY).matches
    card.scrollIntoView({ block: 'start', behavior: reduceMotion ? 'auto' : 'smooth' })
  }, [])

  const expiresAt = arrival.expiresAt?.getTime() ?? 0
  const remainingMs = expiresAt - now.getTime()
  const isExpired = remainingMs <= 0
  // El resultado de OTRA vía (pop-up, otro residente) se dice con la autoría y el alcance del aviso (`describeSettled`,
  // como la lista): la tarjeta no sabe si el portón abrió ni quién decidió, así que no lo promete ni se lo atribuye.
  const answeredText = answeredItem ? describeSettled(answeredItem, now.getTime()) : null
  const isClosed = outcome !== null || answeredElsewhere || isResolved || (isExpired && !isProcessing)
  // La advertencia de "no se abrió solo" pide un gesto: no se retira sola.
  const retiresItself = isClosed && !notOpenedNotice

  useEffect(() => {
    if (!retiresItself) return
    const timer = window.setTimeout(onDismiss, OUTCOME_VISIBLE_MS)
    return () => window.clearTimeout(timer)
  }, [retiresItself, onDismiss])

  const handleRespond = async (approved: boolean) => {
    const result = await request.respond(approved)
    if (!result) return

    if (result.status === 'approved' || result.status === 'approved-not-opened' || result.status === 'denied') {
      // Decidido dentro de la llamada: el backend la cierra solo; aquí se deja de sonar de inmediato.
      residentDirectCall.afterDecision(arrival.sessionId)
    }
    if (result.status === 'approved') {
      setOutcome('approved')
      toast.success(result.message)
    } else if (result.status === 'denied') {
      setOutcome('denied')
      toast.info(result.message)
    }
    // La visita de la solicitud cambia de estado al responder: la lista se actualiza.
    void queryClient.invalidateQueries({ queryKey: ['visits'] })
  }

  const totalMs = Math.max(expiresAt - arrival.timestamp.getTime(), remainingMs, 1)
  const fraction = Math.min(1, Math.max(0, remainingMs / totalMs))
  const remainingMinutes = Math.max(0, Math.ceil(remainingMs / 60_000))
  const minutesAgo = Math.max(0, Math.floor((now.getTime() - arrival.timestamp.getTime()) / 60_000))
  const arrivedVerb = fromQr ? 'Llamó' : 'Llegó'
  const arrivedText =
    minutesAgo < 1 ? `${arrivedVerb} hace un momento` : `${arrivedVerb} hace ${minutesAgo} ${minutesAgo === 1 ? 'minuto' : 'minutos'}`

  const actionsDisabled = isProcessing || !sessionStatus?.active || isExpired
  const canTalk = detail?.canTalk === true && !anyCallLive && !actionsDisabled

  const rejectButton = (
    <button
      type="button"
      className={`${SECONDARY_BUTTON} flex-1 lg:flex-none`}
      disabled={actionsDisabled}
      onClick={() => void handleRespond(false)}
    >
      {pendingAnswer === false ? 'Rechazando…' : 'Rechazar'}
    </button>
  )
  const admitButton = (
    <Button
      color="brand"
      className={`${BRAND_BUTTON_FIT} flex-1 lg:flex-none`}
      disabled={actionsDisabled}
      onClick={() => void handleRespond(true)}
    >
      {pendingAnswer === true ? 'Abriendo…' : 'Dejar entrar'}
    </Button>
  )

  return (
    <section
      ref={cardRef}
      aria-labelledby="arrival-request-title"
      className="flex flex-col gap-3.5 rounded-[18px] border border-hairline bg-surface p-3.5 shadow-card lg:flex-row lg:flex-wrap lg:items-center lg:p-[18px]"
    >
      <div className="flex min-w-0 flex-1 items-center gap-3.5">
        <TimeRing fraction={isClosed ? 0 : fraction} minutes={remainingMinutes} />
        <div className="flex min-w-0 flex-col gap-0.5">
          <h2 id="arrival-request-title" aria-live="assertive" className="text-base font-semibold text-fg">
            {insists ? INSIST_REQUEST_TITLE : fromQr ? QR_CALL_TITLE : 'Hay alguien en la entrada'}
          </h2>
          <p className="text-sm text-fg-muted">
            <b className="font-semibold text-fg">{visitorName}</b> dice que viene a tu casa
            {unit ? <> (unidad {unit})</> : null}.
          </p>
          {detail?.plate ? (
            <p className="flex flex-wrap items-center gap-2 text-sm text-fg-muted">
              En el vehículo <LicensePlate plate={detail.plate} />
            </p>
          ) : arrival.visitor.plate ? (
            <p className="text-sm text-fg-muted">
              En un vehículo de patente <b className="font-semibold text-fg">{displayPlate(arrival.visitor.plate)}</b>
            </p>
          ) : null}
          {!isClosed ? (
            <p className="text-xs text-fg-muted">
              {arrivedText} · quedan {remainingMinutes} min para responder
            </p>
          ) : null}
          {moreWaiting > 0 ? <p className="text-xs font-semibold text-warning">y {moreWaiting} más esperando</p> : null}
        </div>
      </div>

      {insists && !isClosed ? (
        <IntercomInsistNotice
          message={insistMessage}
          className="flex flex-col gap-1 rounded-xl bg-surface-2 p-3 text-fg lg:w-full"
        />
      ) : null}

      {visitorWantsToTalk && !isClosed && !callLive ? (
        <TalkRequestNote
          sessionId={arrival.sessionId}
          className="flex items-start gap-2.5 rounded-xl bg-accent/12 p-3 text-sm font-semibold text-accent lg:w-full"
        />
      ) : null}

      {fromQr && !isClosed ? (
        <p role="note" className="flex items-start gap-2.5 rounded-xl bg-warning/16 p-3 text-sm font-semibold text-warning lg:w-full">
          <ExclamationTriangleIcon aria-hidden="true" className="mt-0.5 size-5 shrink-0" />
          <span>{QR_CALL_WARNING}.</span>
        </p>
      ) : null}

      {notOpenedNotice ? (
        <div className="flex flex-col gap-2.5 lg:w-full">
          <div role="alert" className="flex items-start gap-2.5 rounded-xl bg-warning/16 p-3 text-sm text-warning">
            <ExclamationTriangleIcon aria-hidden="true" className="mt-0.5 size-5 shrink-0" />
            <span>{notOpenedNotice}</span>
          </div>
          <Button color="brand" className={BRAND_BUTTON_FIT} onClick={onDismiss}>
            Entendido
          </Button>
        </div>
      ) : outcome ? (
        <p role="status" className="flex items-center gap-2 text-sm font-semibold text-fg">
          <CheckCircleIcon
            aria-hidden="true"
            className={outcome === 'approved' ? 'size-5 text-success' : 'size-5 text-fg-muted'}
          />
          {outcome === 'approved' ? 'Listo, la visita puede entrar.' : 'Rechazaste la solicitud.'}
        </p>
      ) : answeredText ? (
        <p role="status" className="flex items-center gap-2 text-sm font-semibold text-fg">
          <CheckCircleIcon aria-hidden="true" className={answeredText.tone === 'success' ? 'size-5 text-success' : 'size-5 text-fg-muted'} />
          {answeredText.text}
        </p>
      ) : isResolved || answeredElsewhere ? (
        <p role="alert" className="text-sm text-fg-muted">
          {error ?? 'La solicitud ya fue respondida o venció.'}
        </p>
      ) : isExpired && !isProcessing ? (
        <p role="status" className="text-sm text-fg-muted">
          La solicitud venció. El visitante ya no está esperando respuesta.
        </p>
      ) : calledInDialog ? (
        <p role="status" className="flex items-center gap-2 text-sm font-semibold text-success">
          <PhoneIcon aria-hidden="true" className="size-5 shrink-0" />
          Llamada en curso, abierta en el aviso.
        </p>
      ) : callLive ? (
        <div className="flex flex-col gap-2 lg:w-full">
          <ResidentCallPanel call={call} tone="surface" reject={rejectButton} admit={admitButton} />
          {error ? (
            <p role="alert" className="text-sm text-danger">
              {error}
            </p>
          ) : null}
        </div>
      ) : (
        <div className="flex flex-col gap-2 lg:items-end">
          {call !== null ? <ResidentCallPanel call={call} tone="surface" reject={null} admit={null} /> : null}
          {canTalk ? (
            <TalkButton
              sessionId={arrival.sessionId}
              requested={visitorWantsToTalk}
              onStart={() => responseDialog.open(arrival.notificationId)}
              className={`${SECONDARY_BUTTON} w-full ${visitorWantsToTalk ? 'border-accent text-accent' : ''}`}
            />
          ) : null}
          <div className="flex gap-2.5">
            {rejectButton}
            {admitButton}
          </div>
          {error ? (
            <p role="alert" className="text-sm text-danger">
              {error}
            </p>
          ) : null}
        </div>
      )}
    </section>
  )
}

interface TimeRingProps {
  fraction: number
  minutes: number
}

function TimeRing({ fraction, minutes }: TimeRingProps) {
  return (
    <svg aria-hidden="true" width="52" height="52" viewBox="0 0 52 52" className="shrink-0">
      <circle cx="26" cy="26" r={RING_RADIUS} fill="none" strokeWidth="4" className="stroke-surface-2" />
      <circle
        cx="26"
        cy="26"
        r={RING_RADIUS}
        fill="none"
        strokeWidth="4"
        strokeLinecap="round"
        strokeDasharray={`${fraction * RING_CIRCUMFERENCE} ${RING_CIRCUMFERENCE}`}
        transform="rotate(-90 26 26)"
        className="stroke-warning"
      />
      <text x="26" y="30" textAnchor="middle" fontSize="13" fontWeight="700" className="fill-fg">
        {minutes}
      </text>
    </svg>
  )
}
