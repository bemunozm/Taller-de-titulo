import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { toast } from 'react-toastify'
import { getAccessAttempt, type AccessAttempt } from '@/api/DetectionsAPI'
import {
  isPendingAlreadyRespondedError,
  PENDING_GATE_FORBIDDEN_MESSAGE,
  respondToPendingDetection,
  type PendingGateResult,
} from '@/api/PendingDetectionsAPI'
import { getVehicleByPlate } from '@/api/VehicleAPI'
import { GateOutcomeNotice, GATE_OPENING_MESSAGE } from '@/components/GateOutcomeNotice'
import { GateSafetyStatusNotice } from '@/components/GateSafetyNotice'
import { PendingResponseButtons, type PendingResponseAction } from '@/components/PendingResponseButtons'
import { LicensePlate } from '@/components/visits/LicensePlate'
import { getAttemptDirection, getDirectionLabel, getEffectiveDecision } from '@/helpers/accessDecision'
import { getApiErrorStatus } from '@/helpers/httpErrors'
import { plateCropPath, plateFramePath } from '@/helpers/mediaPaths'
import { getDirectionSourceLabel } from '@/helpers/passage'
import { getVehicleTechnicalData } from '@/helpers/technicalData'
import { formatMoment } from '@/helpers/traceFormat'
import { formatCountdown, getVehicleSummary, secondsUntil } from '@/helpers/vehicleSummary'
import { useNow } from '@/hooks/useNow'
import { usePermissions } from '@/hooks/usePermissions'
import { vehicleByPlateKey } from '@/hooks/useVehicleList'
import { DetailShell } from './DetailShell'
import { DetailFailure, DetailLoading } from './DetailStates'
import { EvidenceStage } from './EvidenceStage'
import { Facts, type Fact } from './Facts'
import { PassageRoute } from './PassageRoute'
import { PlateReading } from './PlateReading'
import { TechnicalData } from './TechnicalData'
import { DecisionTag } from './TraceTag'

const DETAIL_LABEL = 'Detalle del paso de vehículo'
/** Mientras espera respuesta, se revisa por si otra persona ya respondió. */
const PENDING_POLL_MS = 10_000
/** Cuánto se ve la confirmación "Orden enviada al portón" antes de ocultarse sola. */
const SUCCESS_NOTICE_MS = 8000

const VEHICLE_DETAIL_KEY = (id: string) => ['detections', 'attempt', id] as const

interface VehicleDetailProps {
  id: string
  /** Fila ya cargada en la lista: se muestra al instante mientras llega el registro completo. */
  initial?: AccessAttempt
  onClose: () => void
}

/** Tiempo que queda para responder el aviso. */
function PendingCountdown({ seconds }: { seconds: number }) {
  return <p className="text-sm font-semibold text-warning">Quedan {formatCountdown(seconds)} para responder</p>
}

interface PendingActionsProps {
  attempt: AccessAttempt
  canRespond: boolean
  /** Se llama al responder con éxito; al aprobar trae lo que el servidor informó del portón (`null` si nada). */
  onResponded: (action: PendingResponseAction, gate: PendingGateResult | null) => void
}

function PendingActions({ attempt, canRespond, onResponded }: PendingActionsProps) {
  const queryClient = useQueryClient()
  const mutation = useMutation({
    mutationFn: (action: PendingResponseAction) =>
      respondToPendingDetection(
        attempt.id,
        action === 'deny' ? 'denied' : 'approved',
        action === 'deny' ? 'Rechazado desde trazabilidad' : 'Aprobado desde trazabilidad',
        { openGate: action !== 'approve-only' },
      ),
    onSuccess: (result, action) => {
      if (action === 'deny') {
        toast.success('Paso rechazado')
        onResponded('deny', null)
        return
      }
      if (action === 'approve-only') {
        // Sin abrir: no hay nada que decir del portón.
        toast.success('Paso aprobado, sin abrir el portón')
        onResponded('approve-only', null)
        return
      }
      // El aviso de "el portón no respondió" vive en el panel (no en un toast) para que no se pierda.
      onResponded('open', result.gate)
      if (result.gate === null) toast.success('Paso aprobado')
      else if (result.gate.opened) toast.success(GATE_OPENING_MESSAGE)
    },
    onError: (error: unknown) => {
      if (isPendingAlreadyRespondedError(error)) {
        toast.info('Otra persona ya respondió este aviso. Mostramos lo que decidió.')
      } else if (getApiErrorStatus(error) === 403) {
        // Sin permiso para abrir el portón: el mensaje del servidor (o el de por defecto); "Aprobar sin abrir" y "Rechazar" siguen disponibles.
        toast.error(error instanceof Error ? error.message : PENDING_GATE_FORBIDDEN_MESSAGE)
      } else if (getApiErrorStatus(error) === 400) {
        toast.error('El aviso venció: ya no se puede aprobar ni rechazar.')
      } else {
        toast.error(error instanceof Error ? error.message : 'No se pudo responder el aviso.')
      }
    },
    // Con éxito o con 409/400 el estado real cambió: se vuelve a pedir.
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['detections'] }),
  })

  if (!canRespond) {
    return <p className="text-sm text-fg-muted">Solo portería o la administración pueden responder este aviso.</p>
  }

  return (
    <div className="flex flex-col gap-2">
      <GateSafetyStatusNotice enabled={!mutation.isSuccess} />
      <PendingResponseButtons
        pending={mutation.isPending ? (mutation.variables ?? null) : null}
        disabled={mutation.isSuccess}
        onOpen={() => mutation.mutate('open')}
        onApproveOnly={() => mutation.mutate('approve-only')}
        onDeny={() => mutation.mutate('deny')}
      />
      <p className="text-xs text-fg-muted">Si nadie responde a tiempo, queda como "Sin respuesta".</p>
    </div>
  )
}

const REGISTRY_LINK =
  'inline-flex min-h-11 items-center self-start rounded-lg text-[13px] font-semibold text-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent pointer-fine:hover:underline'

/**
 * Enlace discreto al registro de vehículos: "Ver el vehículo" si la patente está registrada o "Registrar
 * esta patente" (con el formulario ya escrito) si no. Sin permiso para consultarlo no aparece, y un 404 o
 * cualquier otro error de la consulta nunca rompe el detalle del paso.
 */
function RegisteredVehicleLink({ plate }: { plate: string }) {
  const { hasPermission } = usePermissions()
  const canRead = hasPermission('vehicles.read')
  const canCreate = hasPermission('vehicles.create')
  const normalized = plate.toUpperCase().replace(/[^A-Z0-9]/g, '')

  const lookup = useQuery({
    queryKey: vehicleByPlateKey(normalized),
    queryFn: () => getVehicleByPlate(normalized),
    enabled: canRead && normalized !== '',
    retry: false,
    staleTime: 60_000,
  })

  if (!canRead || normalized === '') return null
  if (lookup.data) {
    return (
      <Link to={`/vehicles?vehicle=${encodeURIComponent(lookup.data.id)}`} className={REGISTRY_LINK}>
        Ver el vehículo
      </Link>
    )
  }
  if (lookup.isError && getApiErrorStatus(lookup.error) === 404 && canCreate) {
    return (
      <Link to={`/vehicles?new=1&plate=${encodeURIComponent(normalized)}`} className={REGISTRY_LINK}>
        Registrar esta patente
      </Link>
    )
  }
  return null
}

export function VehicleDetail({ id, initial, onClose }: VehicleDetailProps) {
  const queryClient = useQueryClient()
  const { hasPermission, isSuperAdmin } = usePermissions()
  // Tras aprobar el panel deja de ser "pendiente", pero el resultado del portón debe seguir a la vista.
  const [gateOutcome, setGateOutcome] = useState<{ id: string; opened: boolean } | null>(null)
  const noticeRef = useRef<HTMLParagraphElement | null>(null)
  const headingRef = useRef<HTMLHeadingElement | null>(null)
  // Cada respuesta exitosa sube el contador: al desaparecer los botones el foco pasa al aviso o al titular.
  const [responseCount, setResponseCount] = useState(0)
  const query = useQuery({
    queryKey: VEHICLE_DETAIL_KEY(id),
    queryFn: () => getAccessAttempt(id),
    placeholderData: initial,
    refetchInterval: (current) => (current.state.data?.decision === 'Pendiente' ? PENDING_POLL_MS : false),
  })
  // Con la fila de la lista de relleno, un error no puede quedar oculto: un 404/403 se muestra al tiro
  // (sin esperar los reintentos) y cualquier otro error en cuanto la consulta se rinde.
  const clientStatus = getApiErrorStatus(query.failureReason)
  const failure: unknown =
    query.error ?? (query.isPlaceholderData && (clientStatus === 401 || clientStatus === 403 || clientStatus === 404) ? query.failureReason : null)
  const attempt = failure !== null ? undefined : query.data
  // Mientras espera respuesta el reloj corre cada segundo (cuenta regresiva); después, cada 30 s.
  const now = useNow(attempt?.decision === 'Pendiente' ? 1000 : 30_000)

  // Al vencer el plazo se ve "Sin respuesta" al instante y se pide el estado real al servidor.
  const expiredLocally = attempt !== undefined && attempt.decision === 'Pendiente' && getEffectiveDecision(attempt, now) === 'Expirado'
  useEffect(() => {
    if (!expiredLocally) return
    // Solo este intento y los totales: las listas ya muestran "Sin respuesta" calculado en el cliente.
    void queryClient.invalidateQueries({ queryKey: VEHICLE_DETAIL_KEY(id) })
    void queryClient.invalidateQueries({ queryKey: ['detections', 'stats'] })
  }, [expiredLocally, queryClient, id])

  useEffect(() => {
    if (responseCount === 0) return
    ;(noticeRef.current ?? headingRef.current)?.focus()
  }, [responseCount])

  // La confirmación de éxito se oculta sola; el aviso de falla se queda hasta que se cambie de paso.
  const successShown = gateOutcome?.opened === true
  useEffect(() => {
    if (!successShown) return
    const timer = window.setTimeout(() => setGateOutcome(null), SUCCESS_NOTICE_MS)
    return () => window.clearTimeout(timer)
  }, [successShown])

  if (!attempt) {
    if (failure !== null) {
      return <DetailFailure label={DETAIL_LABEL} error={failure} onRetry={() => void query.refetch()} onClose={onClose} />
    }
    return <DetailLoading label={DETAIL_LABEL} onClose={onClose} />
  }

  const { detection, passage } = attempt
  const decision = getEffectiveDecision(attempt, now)
  const summary = getVehicleSummary({ ...attempt, decision }, now)
  const direction = getAttemptDirection(attempt)
  const cameraName = detection.cameraName ?? null
  const requestedBy = attempt.requestedByCamera?.name ?? cameraName
  const frame = plateFramePath(detection)
  const crop = plateCropPath(detection)
  const isPending = decision === 'Pendiente'
  const secondsLeft = isPending ? secondsUntil(attempt.expiresAt, now) : null
  const canRespond = hasPermission('detections.approve') || isSuperAdmin
  const visibleOutcome = gateOutcome?.id === attempt.id ? gateOutcome : null

  const directionText =
    direction === 'unknown'
      ? getDirectionLabel(direction)
      : passage && passage.directionSource !== 'none'
        ? `${getDirectionLabel(direction)}, por ${getDirectionSourceLabel(passage.directionSource)}`
        : getDirectionLabel(direction)

  const facts: Fact[] = [
    ['Dirección', directionText],
    ['Cámara', cameraName ?? 'Cámara sin identificar'],
  ]
  const moment = formatMoment(attempt.createdAt)
  if (moment) facts.push(['Fecha', moment])
  if (attempt.residente?.name) facts.push(['Residente', attempt.residente.name])

  return (
    <DetailShell
      label={DETAIL_LABEL}
      onClose={onClose}
      evidence={
        <EvidenceStage
          path={frame ?? crop}
          cropPath={frame ? crop : null}
          cropLabel={detection.plate}
          cameraName={cameraName}
          alt={`Foto del vehículo con la patente ${detection.plate}`}
          recordedAt={detection.createdAt}
          downloadName={`vehiculo-${attempt.id.slice(0, 8)}`}
        />
      }
      lead={
        <div className="flex flex-col gap-2.5">
          <div className="flex items-center justify-between gap-3">
            <LicensePlate plate={detection.plate} className="px-3.5 pt-1 text-2xl" />
            <DecisionTag decision={decision} reason={attempt.reason} />
          </div>
          <h2 ref={headingRef} tabIndex={-1} className="text-[22px] leading-tight font-semibold tracking-[-0.01em] text-fg focus:outline-none">{summary.headline}</h2>
          <p className="text-sm text-fg-muted">{summary.explanation}</p>
          {secondsLeft ? <PendingCountdown seconds={secondsLeft} /> : null}
          {isPending && requestedBy ? <p className="text-sm text-fg-muted">Pidió aprobación: {requestedBy}</p> : null}
          <RegisteredVehicleLink plate={detection.plate} />
        </div>
      }
      actions={
        isPending || visibleOutcome ? (
          <>
            {visibleOutcome ? <GateOutcomeNotice opened={visibleOutcome.opened} noticeRef={noticeRef} /> : null}
            {isPending ? (
              <PendingActions
                attempt={attempt}
                canRespond={canRespond}
                onResponded={(action, gate) => {
                  setGateOutcome(action === 'open' && gate ? { id: attempt.id, opened: gate.opened } : null)
                  setResponseCount((count) => count + 1)
                }}
              />
            ) : null}
          </>
        ) : null
      }
    >
      <Facts facts={facts} />
      <PlateReading plate={detection.plate} meta={detection.meta} />
      <PassageRoute passage={passage} />
      <TechnicalData model={getVehicleTechnicalData(attempt)} />
    </DetailShell>
  )
}
