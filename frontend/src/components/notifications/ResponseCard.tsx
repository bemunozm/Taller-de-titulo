import clsx from 'clsx'
import { useEffect, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import {
  CheckCircleIcon,
  ClockIcon,
  ExclamationTriangleIcon,
  LockOpenIcon,
  PhoneIcon,
  ShieldExclamationIcon,
  TruckIcon,
} from '@heroicons/react/24/outline'
import { QR_CALL_TITLE, QR_CALL_WARNING } from '@/api/ConciergeAPI'
import { INSIST_REQUEST_TITLE, IntercomInsistNotice } from './IntercomInsistNotice'
import { getAnomaly } from '@/api/DetectionsAPI'
import { AuthenticatedImage } from '@/components/media/AuthenticatedImage'
import { GateOutcomeNotice } from '@/components/GateOutcomeNotice'
import { GateSafetyStatusNotice } from '@/components/GateSafetyNotice'
import { APPROVE_ONLY_HELP } from '@/components/PendingResponseButtons'
import { PRIMARY_BUTTON } from '@/components/traceability/traceButtons'
import { ResolveAlertDialog } from '@/components/traceability/ResolveAlertDialog'
import { LicensePlate } from '@/components/visits/LicensePlate'
import { ON_PASS_BUTTON } from '@/components/visits/visitButtonStyles'
import {
  describeRemaining,
  describeSettled,
  describeWaitReason,
  destinationLabel,
  displayPlate,
  effectiveStatus,
  formatAgo,
  formatCountdown,
  notificationDestination,
  readUnit,
  readVehiclePendingData,
  remainingMs,
  responseKind,
  totalWaitMs,
  URGENT_REMAINING_MS,
} from '@/helpers/notifications'
import { anomalyStatusActions, type AnomalyStatusAction } from '@/helpers/anomaly'
import { anomalySnapshotPath, plateFramePath } from '@/helpers/mediaPaths'
import { toPendingArrival, useArrivalRequest, type PendingArrival } from '@/hooks/useArrivalRequest'
import { useServerNow } from '@/hooks/useServerNow'
import { usePermissions } from '@/hooks/usePermissions'
import { useSessionRequest } from '@/hooks/useSessionRequest'
import { useVehicleAttempt } from '@/hooks/useVehicleAttempt'
import { useVehicleResponse } from '@/hooks/useVehicleResponse'
import { formatChileClock } from '@/helpers/chileTime'
import type { NotificationItem } from '@/types/notifications'
import { residentDirectCall, useIsAnyDirectCallLive, useResidentDirectCall } from '@/services/residentDirectCall'
import { CALL_ADMIT_BUTTON, CALL_REJECT_BUTTON } from '@/components/direct-call/callButtonStyles'
import { ResidentCallPanel, TalkButton, TalkRequestNote } from '@/components/direct-call/ResidentCallPanel'
import { responseDialog, useIsResponseHeld, usePresentedSessionId } from './responseDialogStore'

export type ResponseCardLayout = 'card' | 'dialog'

/** Superficie de la sección y del diálogo: el azul marino del pase, igual en ambos temas. */
export const RESPONSE_SURFACE = 'rounded-[22px] border border-pass-border bg-pass text-white shadow-card'
const CARD = 'flex flex-col gap-3 rounded-2xl bg-white/7 p-3.5 text-white'
const MUTED = 'text-pass-tone-muted'
// A 320 px las tarjetas reparten dos botones en ~230 px: el texto puede pasar a dos líneas en vez de desbordar.
const fit = (classes: string) => classes.replace('whitespace-nowrap', 'whitespace-normal').replace('px-4', 'px-3')
const FULL_PRIMARY = `${fit(PRIMARY_BUTTON)} w-full text-center leading-tight focus-visible:outline-white!`
const SECONDARY_ON_PASS = `${fit(ON_PASS_BUTTON)} text-center leading-tight`
const FOCUS_ON_PASS = 'focus-visible:outline-white'

interface ResponseCardProps {
  item: NotificationItem
  layout?: ResponseCardLayout
}

/**
 * La tarjeta de un aviso que pide respuesta: un solo componente con varias variantes según el evento
 * (vehículo en el portón, citófono, alerta del Guardián, genérica). Mientras espera tiene botones y
 * una cuenta regresiva; al resolverse o vencer, los botones se van y queda escrito qué pasó.
 */
export function ResponseCard({ item, layout = 'card' }: ResponseCardProps) {
  switch (responseKind(item)) {
    case 'vehicle':
      return <VehicleCard item={item} layout={layout} />
    case 'intercom': {
      const arrival = toPendingArrival(item)
      return arrival ? <IntercomCard item={item} arrival={arrival} layout={layout} /> : <GenericCard item={item} layout={layout} />
    }
    case 'guardian':
      return <GuardianCard item={item} />
    default:
      return <GenericCard item={item} layout={layout} />
  }
}

// ----------------------------------------------------------------- piezas

function Countdown({ item, nowMs }: { item: NotificationItem; nowMs: number }) {
  const remaining = remainingMs(item, nowMs)
  const total = totalWaitMs(item, nowMs)
  const urgent = remaining <= URGENT_REMAINING_MS
  const percent = Math.min(100, Math.max(0, (remaining / total) * 100))

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <span className={clsx('text-sm', MUTED)}>Vence en</span>
      <span className="text-lg leading-none font-bold tabular-nums">{formatCountdown(remaining)}</span>
      <div
        role="progressbar"
        aria-label="Tiempo para responder"
        aria-valuemin={0}
        aria-valuemax={Math.ceil(total / 1000)}
        aria-valuenow={Math.ceil(remaining / 1000)}
        aria-valuetext={`Quedan ${describeRemaining(remaining)}`}
        className="h-1.5 min-w-20 flex-1 basis-24 overflow-hidden rounded-full bg-white/15"
      >
        <div
          className={clsx(
            'h-full rounded-full transition-[width] duration-1000 ease-linear motion-reduce:transition-none',
            urgent ? 'bg-pass-tone-warning' : 'bg-pass-tone-accent',
          )}
          style={{ width: `${percent}%` }}
        />
      </div>
      {urgent ? (
        <span className="flex items-center gap-1 text-sm font-semibold text-pass-tone-warning">
          <ClockIcon aria-hidden="true" className="size-4" />
          Queda poco
        </span>
      ) : null}
    </div>
  )
}

function SettledLine({ item, nowMs, extra }: { item: NotificationItem; nowMs: number; extra?: ReactNode }) {
  const settled = describeSettled(item, nowMs)
  if (!settled) return null
  const Glyph = settled.tone === 'warning' ? ExclamationTriangleIcon : CheckCircleIcon
  return (
    <div role="status" className="flex flex-col gap-2">
      <p
        className={clsx(
          'flex items-start gap-2 text-sm font-semibold',
          settled.tone === 'success' && 'text-pass-tone-success',
          settled.tone === 'warning' && 'text-pass-tone-warning',
          settled.tone === 'muted' && MUTED,
        )}
      >
        <Glyph aria-hidden="true" className="mt-0.5 size-5 shrink-0" />
        <span>{settled.text}</span>
      </p>
      {extra}
    </div>
  )
}

function PlateChip({ plate }: { plate: string }) {
  return (
    <span className="inline-block rounded-md bg-white px-2.5 py-0.5 font-mono text-sm font-bold tracking-wider text-pass">
      {displayPlate(plate)}
    </span>
  )
}

/** Botón "Ver": abre la hoja de respuesta si todavía espera; si no, lleva al destino del aviso. */
function useViewAction(item: NotificationItem, pending: boolean): { label: string; run: () => void } | null {
  const navigate = useNavigate()
  const destination = notificationDestination(item)
  if (pending) return { label: 'Ver', run: () => responseDialog.open(item.id) }
  if (destination) return { label: 'Ver', run: () => navigate(destination) }
  return null
}

function ViewButton({ action, className }: { action: { label: string; run: () => void } | null; className?: string }) {
  if (!action) return null
  return (
    <button type="button" className={clsx(SECONDARY_ON_PASS, className)} onClick={action.run}>
      {action.label}
    </button>
  )
}

function DestinationLink({ item }: { item: NotificationItem }) {
  const navigate = useNavigate()
  const destination = notificationDestination(item)
  if (!destination) return null
  return (
    <button
      type="button"
      onClick={() => {
        responseDialog.close()
        navigate(destination)
      }}
      className={clsx('min-h-11 self-center rounded-lg px-3 text-sm font-semibold text-pass-tone-accent', FOCUS_ON_PASS)}
    >
      {destinationLabel(destination)}
    </button>
  )
}

function FrameImage({
  detectionId,
  hasFrame,
  layout,
}: {
  detectionId: string | null
  hasFrame: boolean
  layout: ResponseCardLayout
}) {
  const path = detectionId ? plateFramePath({ id: detectionId, hasFrame }) : null
  const big = layout === 'dialog'
  const placeholder = (
    <div
      className={clsx(
        'flex items-center justify-center bg-white/10',
        big ? 'aspect-video w-full rounded-xl' : 'h-16 w-[84px] shrink-0 rounded-xl',
      )}
    >
      <TruckIcon aria-hidden="true" className={clsx('text-pass-tone-muted', big ? 'size-10' : 'size-7')} />
    </div>
  )
  if (!path) return placeholder
  return (
    <div className={clsx(big ? 'w-full' : 'w-[84px] shrink-0')}>
      <AuthenticatedImage
        path={path}
        alt="Imagen del vehículo en el portón"
        className={clsx('object-cover', big ? 'aspect-video w-full rounded-xl' : 'h-16 w-full rounded-xl')}
        renderPlaceholder={() => placeholder}
        expandable
        downloadName={`vehiculo-${detectionId}`}
      />
    </div>
  )
}

/** Cuando no se pudo traer el detalle del vehículo: queda la patente del aviso y un camino a Trazabilidad. */
function AttemptFailure({ item }: { item: NotificationItem }) {
  const navigate = useNavigate()
  const destination = notificationDestination(item)
  return (
    <p role="status" className={clsx('flex flex-wrap items-center gap-x-2 text-sm', MUTED)}>
      <span>No pudimos cargar la patente completa.</span>
      {destination ? (
        <button
          type="button"
          onClick={() => {
            responseDialog.close()
            navigate(destination)
          }}
          className={clsx('min-h-11 rounded-lg px-2 text-sm font-semibold text-pass-tone-accent', FOCUS_ON_PASS)}
        >
          Ver en Trazabilidad
        </button>
      ) : null}
    </p>
  )
}

// --------------------------------------------------------------- vehículo

function VehicleCard({ item, layout }: { item: NotificationItem; layout: ResponseCardLayout }) {
  const nowMs = useServerNow(1000).getTime()
  const data = readVehiclePendingData(item)
  const status = effectiveStatus(item, nowMs)
  const isPending = status === 'pending'
  const response = useVehicleResponse(item, { validate: isPending })
  const attemptQuery = useVehicleAttempt(data?.attemptId ?? null, isPending)
  const attempt = attemptQuery.data ?? null
  const view = useViewAction(item, isPending)
  const held = useIsResponseHeld(item.id)
  const locked = response.pending !== null || !response.canRespond || response.checking || response.inactiveReason !== null
  const isDialog = layout === 'dialog'
  const reason = describeWaitReason(attempt?.reason)
  const plate = attempt?.plate ?? null
  const cameraName = attempt?.cameraName ?? data?.cameraName ?? null
  const clock = formatChileClock(attempt?.detectedAt ?? item.createdAt)

  const where = [
    cameraName,
    clock || null,
    isPending || status === null ? formatAgo(item.createdAt, nowMs) : null,
  ]
    .filter((part): part is string => !!part)
    .join(' · ')

  return (
    <article aria-label="Vehículo esperando en el portón" className={CARD}>
      <div className={clsx('flex gap-3', isDialog && 'flex-col')}>
        <FrameImage
          detectionId={attempt?.detectionId ?? data?.detectionId ?? null}
          hasFrame={attempt?.hasFrame ?? data?.hasFrame ?? false}
          layout={layout}
        />
        <div className="flex min-w-0 flex-1 flex-col items-start gap-1.5">
          <h3 className="text-base leading-snug font-semibold">Vehículo esperando en el portón</h3>
          {plate ? <LicensePlate plate={plate} className={isDialog ? 'text-lg' : undefined} /> : data?.plate ? <PlateChip plate={data.plate} /> : null}
          {reason ? <p className="text-sm leading-snug">{reason}</p> : null}
          {where ? <p className={clsx('text-sm', MUTED)}>{where}</p> : null}
        </div>
      </div>

      {isPending && attemptQuery.isError ? <AttemptFailure item={item} /> : null}

      {isPending ? (
        <>
          <Countdown item={item} nowMs={nowMs} />
          {response.inactiveReason ? (
            <p role="alert" className="flex items-start gap-2 text-sm font-semibold text-pass-tone-warning">
              <ExclamationTriangleIcon aria-hidden="true" className="mt-0.5 size-5 shrink-0" />
              {response.inactiveReason}
            </p>
          ) : null}
          {response.error ? (
            <p role="alert" className="flex items-start gap-2 text-sm font-semibold text-pass-tone-warning">
              <ExclamationTriangleIcon aria-hidden="true" className="mt-0.5 size-5 shrink-0" />
              {response.error.retryable ? 'No pudimos enviar la orden. Reintenta.' : response.error.message}
            </p>
          ) : null}
          <GateSafetyStatusNotice enabled={!locked} />
          <div className={clsx('grid gap-2', isDialog ? 'grid-cols-1' : 'grid-cols-2 sm:grid-cols-[1fr_1fr_auto]')}>
            {response.error?.retryable ? (
              <button type="button" className={clsx(FULL_PRIMARY, !isDialog && 'col-span-2 sm:col-span-2')} disabled={response.pending !== null} onClick={() => void response.retry()}>
                Reintentar
              </button>
            ) : (
              <button
                type="button"
                className={clsx(FULL_PRIMARY, isDialog && 'min-h-14 text-base')}
                disabled={locked}
                onClick={() => void response.respond('open')}
              >
                {isDialog ? <LockOpenIcon aria-hidden="true" className="size-5 shrink-0" /> : null}
                {response.pending === 'open' ? 'Abriendo…' : 'Dejar entrar'}
              </button>
            )}
            {isDialog ? (
              <div className="grid grid-cols-2 gap-2">
                <button type="button" className={SECONDARY_ON_PASS} disabled={locked} onClick={() => void response.respond('approve-only')}>
                  {response.pending === 'approve-only' ? 'Aprobando…' : 'Aprobar sin abrir'}
                </button>
                <button type="button" className={SECONDARY_ON_PASS} disabled={locked} onClick={() => void response.respond('deny')}>
                  {response.pending === 'deny' ? 'Rechazando…' : 'Rechazar'}
                </button>
              </div>
            ) : (
              <>
                {response.error?.retryable ? null : (
                  <button type="button" className={SECONDARY_ON_PASS} disabled={locked} onClick={() => void response.respond('deny')}>
                    {response.pending === 'deny' ? 'Rechazando…' : 'Rechazar'}
                  </button>
                )}
                <ViewButton action={view} className="col-span-2 sm:col-span-1" />
              </>
            )}
          </div>
          {isDialog ? (
            <>
              <p className={clsx('text-xs', MUTED)}>{APPROVE_ONLY_HELP}</p>
              <DestinationLink item={item} />
            </>
          ) : (
            <button
              type="button"
              disabled={locked}
              aria-describedby={`approve-only-help-${item.id}`}
              onClick={() => void response.respond('approve-only')}
              className={clsx(
                'min-h-11 self-start rounded-lg px-1 text-sm font-semibold text-pass-tone-accent disabled:opacity-50',
                FOCUS_ON_PASS,
              )}
            >
              {response.pending === 'approve-only' ? 'Aprobando…' : 'Aprobar sin abrir el portón'}
              <span id={`approve-only-help-${item.id}`} className="sr-only">
                {APPROVE_ONLY_HELP}
              </span>
            </button>
          )}
        </>
      ) : (
        <SettledLine
          item={item}
          nowMs={nowMs}
          extra={
            <>
              {response.gateNotDelivered ? <GateOutcomeNotice opened={false} /> : null}
              {isDialog && held ? (
                <button type="button" className={FULL_PRIMARY} onClick={() => responseDialog.close()}>
                  Entendido
                </button>
              ) : null}
            </>
          }
        />
      )}
      {!isPending && !isDialog ? <ViewButton action={view} className="w-full" /> : null}
    </article>
  )
}

// --------------------------------------------------------------- citófono

function IntercomCard({ item, arrival, layout }: { item: NotificationItem; arrival: PendingArrival; layout: ResponseCardLayout }) {
  const nowMs = useServerNow(1000).getTime()
  const request = useArrivalRequest(arrival)
  const status = effectiveStatus(item, nowMs)
  const isPending = status === 'pending'
  const detail = useSessionRequest(arrival.sessionId, isPending)
  const info = detail.data ?? null
  const view = useViewAction(item, isPending)
  const isDialog = layout === 'dialog'
  const stoppedWaiting = info !== null && !info.awaitingResponse
  const disabled = request.isProcessing || !request.sessionStatus?.active || request.isResolved || stoppedWaiting
  const name = info?.visitorName ?? arrival.visitor.name
  const unit = info?.unitIdentifier ?? readUnit(item)
  const maskedPlate = arrival.visitor.plate
  // Llamada desde el QR impreso (el celular de un visitante): puede hacerse desde cualquier lugar.
  const fromQr = (info?.channel ?? arrival.channel ?? null) === 'virtual-kiosk'
  // Segunda y última solicitud de la llamada: la visita insiste (con su mensaje, si dejó uno).
  const insists = (info?.attempt ?? arrival.attempt ?? 1) === 2
  const insistMessage = info?.visitorMessage ?? arrival.visitorMessage ?? null
  // Llamada directa con la visita ("Hablar"): vive en un store de la app; la tarjeta y el pop-up la muestran igual.
  const call = useResidentDirectCall(arrival.sessionId)
  const anyCallLive = useIsAnyDirectCallLive()
  const callLive = call !== null && (call.phase === 'starting' || call.phase === 'ringing' || call.phase === 'connected')
  // El aviso o el detalle: la marca no se borra una vez puesta.
  const wantsToTalk = info?.visitorWantsToTalk === true || arrival.visitorWantsToTalk === true
  const canTalk = info?.canTalk === true && !anyCallLive && !disabled
  // During the call the card shrinks to who is calling: the call (video + buttons) needs the room on small phones.
  const compactHeader = isPending && callLive
  // The pop-up draws the call as a big console (video, who calls, actions) for as long as the call lives, even if the
  // request expired meanwhile ("Colgar" must stay reachable). It publishes which session it presents, and the cards
  // behind it (this notice or another one of the SAME session) must not open a second camera session.
  const consoleMode = isDialog && callLive
  const presentedSessionId = usePresentedSessionId()
  const calledInDialog = !isDialog && callLive && presentedSessionId === arrival.sessionId
  const held = useIsResponseHeld(item.id)
  const { sessionId } = arrival
  useEffect(() => {
    if (!consoleMode) return
    responseDialog.present(sessionId)
    return () => responseDialog.present(null)
  }, [consoleMode, sessionId])

  const respond = async (approved: boolean) => {
    const result = await request.respond(approved)
    // Decidido dentro de la llamada: el backend la cierra solo; aquí se deja de sonar de inmediato.
    if (result && result.status !== 'error') residentDirectCall.afterDecision(arrival.sessionId)
    // "Aprobada, pero el portón no abrió": el aviso se queda hasta que la persona lo lea.
    if (result?.status === 'approved-not-opened') responseDialog.hold(item.id)
  }
  const admitButton = (
    <button type="button" className={clsx(FULL_PRIMARY, isDialog && !callLive && 'min-h-14 text-base')} disabled={disabled} onClick={() => void respond(true)}>
      {request.pendingAnswer === true ? 'Abriendo…' : callLive ? 'Dejar entrar' : 'Sí, que pase'}
    </button>
  )
  const rejectButton = (
    <button type="button" className={SECONDARY_ON_PASS} disabled={disabled} onClick={() => void respond(false)}>
      {request.pendingAnswer === false ? 'Rechazando…' : callLive ? 'Rechazar' : 'No la conozco'}
    </button>
  )

  if (consoleMode) {
    const consoleDisabled = disabled || !isPending
    const hasConsoleNotice = insists || fromQr || (stoppedWaiting && !request.isResolved) || (request.error && !request.isResolved)
    const consoleNotice = hasConsoleNotice ? (
      <>
        {insists ? <IntercomInsistNotice message={insistMessage} className="flex flex-col gap-1 rounded-xl bg-surface-2 p-3 text-fg" /> : null}
        {fromQr ? (
          <p role="note" className="flex items-start gap-2 text-sm font-semibold text-warning">
            <ExclamationTriangleIcon aria-hidden="true" className="mt-0.5 size-5 shrink-0" />
            <span>{QR_CALL_WARNING}.</span>
          </p>
        ) : null}
        {stoppedWaiting && !request.isResolved ? (
          <p role="status" className="text-sm font-semibold text-warning">
            Esta visita ya no espera respuesta.
          </p>
        ) : null}
        {request.error && !request.isResolved ? (
          <p role="alert" className="text-sm font-semibold text-danger">
            {request.error}
          </p>
        ) : null}
      </>
    ) : null
    return (
      <article aria-label={insists ? INSIST_REQUEST_TITLE : fromQr ? QR_CALL_TITLE : 'Tu visita está en portería'} className="flex min-h-0 flex-1 flex-col">
        <ResidentCallPanel
          call={call}
          tone="surface"
          layout="dialog"
          visitor={{
            name,
            unit: unit ?? null,
            plate: info?.plate ? (
              <LicensePlate plate={info.plate} />
            ) : maskedPlate ? (
              <span className="inline-block rounded-md bg-surface-2 px-2.5 py-0.5 font-mono text-sm font-bold tracking-wider text-fg">{displayPlate(maskedPlate)}</span>
            ) : null,
          }}
          notice={consoleNotice}
          reject={
            <button type="button" className={CALL_REJECT_BUTTON} disabled={consoleDisabled} onClick={() => void respond(false)}>
              {request.pendingAnswer === false ? 'Rechazando…' : 'Rechazar'}
            </button>
          }
          admit={
            <button type="button" className={CALL_ADMIT_BUTTON} disabled={consoleDisabled} onClick={() => void respond(true)}>
              {request.pendingAnswer === true ? 'Abriendo…' : 'Dejar entrar'}
            </button>
          }
        />
      </article>
    )
  }

  return (
    <article aria-label={insists ? INSIST_REQUEST_TITLE : fromQr ? QR_CALL_TITLE : 'Tu visita está en portería'} className={CARD}>
      <div className="flex items-start gap-3">
        {compactHeader ? null : (
          <span aria-hidden="true" className="flex size-12 shrink-0 items-center justify-center rounded-xl bg-white/10">
            <PhoneIcon className="size-6" />
          </span>
        )}
        <div className={clsx('flex min-w-0 flex-1 items-start', compactHeader ? 'flex-wrap items-center gap-x-3 gap-y-1' : 'flex-col gap-1.5')}>
          <h3 className={clsx('text-base leading-snug font-semibold', compactHeader && 'sr-only')}>
            {insists ? `${INSIST_REQUEST_TITLE}: ¿la dejas pasar?` : fromQr ? QR_CALL_TITLE : 'Tu visita está en portería: ¿la dejas pasar?'}
          </h3>
          <p className="text-sm leading-snug">
            <span className="font-semibold">{name}</span>
            {unit ? <span className={MUTED}> · Unidad {unit}</span> : null}
          </p>
          {info?.plate ? <LicensePlate plate={info.plate} /> : maskedPlate ? <PlateChip plate={maskedPlate} /> : null}
          <p className={clsx('text-sm', MUTED, compactHeader && 'sr-only')}>
            {fromQr
              ? `Llamó ${formatAgo(item.createdAt, nowMs)} desde su celular, con el QR impreso del acceso.`
              : `Llegó ${formatAgo(item.createdAt, nowMs)} y llama desde el citófono.`}
          </p>
        </div>
      </div>

      {isPending ? (
        <>
          {insists ? <IntercomInsistNotice message={insistMessage} className="flex flex-col gap-1" /> : null}
          {wantsToTalk && !callLive ? (
            <TalkRequestNote sessionId={arrival.sessionId} className="flex items-start gap-2 text-sm font-semibold text-pass-tone-accent" />
          ) : null}
          {fromQr ? (
            <p role="note" className="flex items-start gap-2 text-sm font-semibold text-pass-tone-warning">
              <ExclamationTriangleIcon aria-hidden="true" className="mt-0.5 size-5 shrink-0" />
              {QR_CALL_WARNING}.
            </p>
          ) : null}
          <Countdown item={item} nowMs={nowMs} />
          {stoppedWaiting && !request.isResolved ? (
            <p role="status" className="text-sm font-semibold text-pass-tone-warning">
              Esta visita ya no espera respuesta.
            </p>
          ) : null}
          {request.error && !request.isResolved ? (
            <p role="alert" className="text-sm font-semibold text-pass-tone-warning">
              {request.error}
            </p>
          ) : null}
          {calledInDialog ? (
            <p role="status" className="flex items-center gap-2 text-sm font-semibold text-pass-tone-success">
              <PhoneIcon aria-hidden="true" className="size-5 shrink-0" />
              Llamada en curso, abierta en el aviso.
            </p>
          ) : callLive ? (
            <ResidentCallPanel call={call} tone="pass" reject={rejectButton} admit={admitButton} />
          ) : (
            <>
              {call !== null ? <ResidentCallPanel call={call} tone="pass" reject={null} admit={null} /> : null}
              <div className={clsx('grid gap-2', isDialog ? 'grid-cols-1' : 'grid-cols-2')}>
                {admitButton}
                {rejectButton}
                {canTalk ? (
                  <TalkButton
                    sessionId={arrival.sessionId}
                    requested={wantsToTalk}
                    // Desde la lista, la llamada se ve en el pop-up (más grande, con todo a mano).
                    onStart={isDialog ? undefined : () => responseDialog.open(item.id)}
                    className={clsx(SECONDARY_ON_PASS, !isDialog && 'col-span-2', wantsToTalk && 'ring-2 ring-pass-tone-accent')}
                  />
                ) : null}
              </div>
            </>
          )}
        </>
      ) : (
        <SettledLine
          item={item}
          nowMs={nowMs}
          extra={
            <>
              {request.notOpenedNotice ? (
                <p role="alert" className="flex items-start gap-2 text-sm font-semibold text-pass-tone-warning">
                  <ExclamationTriangleIcon aria-hidden="true" className="mt-0.5 size-5 shrink-0" />
                  {request.notOpenedNotice}
                </p>
              ) : null}
              {isDialog && held ? (
                <button type="button" className={FULL_PRIMARY} onClick={() => responseDialog.close()}>
                  Entendido
                </button>
              ) : null}
            </>
          }
        />
      )}
      {!isPending && !isDialog ? <ViewButton action={view} className="w-full" /> : null}
    </article>
  )
}

// --------------------------------------------------------------- Guardián

function GuardianCard({ item }: { item: NotificationItem }) {
  const navigate = useNavigate()
  const { hasPermission, isSuperAdmin } = usePermissions()
  const destination = notificationDestination(item) ?? '/traceability'
  const cameraName = typeof item.data.cameraName === 'string' ? item.data.cameraName : null
  const anomalyId = typeof item.data.anomalyId === 'string' && item.data.anomalyId !== '' ? item.data.anomalyId : null
  const snapshot = anomalyId ? anomalySnapshotPath({ id: anomalyId, hasSnapshot: item.data.hasSnapshot === true }) : null
  const canResolve = anomalyId !== null && (hasPermission('anomalies.resolve') || isSuperAdmin)
  const [resolving, setResolving] = useState<{ alertId: string; action: AnomalyStatusAction } | null>(null)
  // Mismo registro que usa el detalle de Trazabilidad: si ya se revisó (aquí o allá), se dice y no se ofrece de nuevo.
  const anomaly = useQuery({
    queryKey: ['anomalies', 'detail', anomalyId],
    queryFn: () => getAnomaly(anomalyId ?? ''),
    enabled: canResolve,
    retry: false,
    staleTime: 30_000,
  })
  const alreadyHandled = anomaly.data !== undefined && anomaly.data.status !== 'open'
  const [review, , falseAlarm] = anomalyStatusActions('open')

  return (
    <article aria-label="Alerta del Guardián" className={CARD}>
      {snapshot ? (
        <AuthenticatedImage
          path={snapshot}
          alt={`Foto de la alerta${cameraName ? ` en ${cameraName}` : ''}`}
          className="aspect-video w-full rounded-xl object-cover"
          renderPlaceholder={() => (
            <div className="flex aspect-video w-full items-center justify-center rounded-xl bg-white/10">
              <ShieldExclamationIcon aria-hidden="true" className="size-10 text-pass-tone-muted" />
            </div>
          )}
          expandable
          downloadName={`alerta-${(anomalyId ?? '').slice(0, 8)}`}
        />
      ) : null}
      <h3 className="text-base leading-snug font-semibold">{item.title || 'Alerta del Guardián'}</h3>
      {cameraName ? <p className={clsx('text-sm', MUTED)}>{cameraName}</p> : null}
      <p className="text-sm">{item.message}</p>
      {canResolve ? (
        alreadyHandled ? (
          <p role="status" className={clsx('flex items-center gap-2 text-sm font-semibold', MUTED)}>
            <CheckCircleIcon aria-hidden="true" className="size-5 shrink-0" />
            Esta alerta ya se revisó.
          </p>
        ) : (
          <div className="grid grid-cols-2 gap-2">
            <button type="button" className={FULL_PRIMARY} onClick={() => anomalyId && setResolving({ alertId: anomalyId, action: review })}>
              Revisar
            </button>
            <button type="button" className={SECONDARY_ON_PASS} onClick={() => anomalyId && setResolving({ alertId: anomalyId, action: falseAlarm })}>
              Falsa alarma
            </button>
          </div>
        )
      ) : null}
      <button
        type="button"
        className={canResolve ? clsx('min-h-11 self-start rounded-lg px-1 text-sm font-semibold text-pass-tone-accent', FOCUS_ON_PASS) : FULL_PRIMARY}
        onClick={() => navigate(destination)}
      >
        {canResolve ? 'Ver en Trazabilidad' : 'Revisar'}
      </button>
      {canResolve ? <ResolveAlertDialog target={resolving} onClose={() => setResolving(null)} /> : null}
    </article>
  )
}

// --------------------------------------------------------------- genérica

function GenericCard({ item, layout }: { item: NotificationItem; layout: ResponseCardLayout }) {
  const nowMs = useServerNow(1000).getTime()
  const status = effectiveStatus(item, nowMs)
  const isPending = status === 'pending'
  const view = useViewAction(item, false)

  return (
    <article aria-label={item.title} className={CARD}>
      <h3 className="text-base leading-snug font-semibold">{item.title}</h3>
      {item.message ? <p className={clsx('text-sm', MUTED)}>{item.message}</p> : null}
      {isPending ? item.expiresAt ? <Countdown item={item} nowMs={nowMs} /> : null : <SettledLine item={item} nowMs={nowMs} />}
      {layout === 'dialog' ? <DestinationLink item={item} /> : <ViewButton action={view} className="w-full" />}
    </article>
  )
}
