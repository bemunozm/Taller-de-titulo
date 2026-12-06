import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'
import { Link } from 'react-router-dom'
import { toast } from 'react-toastify'
import { getAccessAttempt, type AccessAttempt } from '@/api/DetectionsAPI'
import { isPendingAlreadyRespondedError, respondToPendingDetection } from '@/api/PendingDetectionsAPI'
import { getVehicleByPlate } from '@/api/VehicleAPI'
import { LicensePlate } from '@/components/visits/LicensePlate'
import { getAttemptDirection, getDirectionLabel, getEffectiveDecision } from '@/helpers/accessDecision'
import { getApiErrorStatus } from '@/helpers/httpErrors'
import { plateCropPath, plateFramePath } from '@/helpers/mediaPaths'
import { getDirectionSourceLabel } from '@/helpers/passage'
import { getVehicleTechnicalData } from '@/helpers/technicalData'
import { formatMoment } from '@/helpers/traceFormat'
import { formatCountdown, getVehicleSummary, PENDING_TTL_MINUTES, secondsUntil } from '@/helpers/vehicleSummary'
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
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from './traceButtons'

const DETAIL_LABEL = 'Detalle del paso de vehículo'
/** Mientras espera respuesta, se revisa por si otra persona ya respondió. */
const PENDING_POLL_MS = 10_000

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

function PendingActions({ attempt, canRespond }: { attempt: AccessAttempt; canRespond: boolean }) {
  const queryClient = useQueryClient()
  const mutation = useMutation({
    mutationFn: (decision: 'approved' | 'denied') =>
      respondToPendingDetection(attempt.id, decision, decision === 'approved' ? 'Aprobado desde trazabilidad' : 'Rechazado desde trazabilidad'),
    onSuccess: (_data, decision) => {
      toast.success(decision === 'approved' ? 'Paso aprobado' : 'Paso rechazado')
    },
    onError: (error: unknown) => {
      if (isPendingAlreadyRespondedError(error)) {
        toast.info('Otra persona ya respondió este aviso. Mostramos lo que decidió.')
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
      <div className="flex gap-2.5">
        <button
          type="button"
          className={`${SECONDARY_BUTTON} flex-1`}
          disabled={mutation.isPending}
          onClick={() => mutation.mutate('denied')}
        >
          {mutation.isPending && mutation.variables === 'denied' ? 'Rechazando…' : 'Rechazar'}
        </button>
        <button
          type="button"
          className={`${PRIMARY_BUTTON} flex-1`}
          disabled={mutation.isPending}
          onClick={() => mutation.mutate('approved')}
        >
          {mutation.isPending && mutation.variables === 'approved' ? 'Aprobando…' : 'Aprobar'}
        </button>
      </div>
      <p className="text-xs text-fg-muted">
        Aprobar deja el paso como permitido, pero no abre el portón. Para abrir, usa el botón Abrir.
      </p>
      <p className="text-xs text-fg-muted">Si nadie responde en {PENDING_TTL_MINUTES} minutos, queda como "Sin respuesta".</p>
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
  const frame = plateFramePath(detection)
  const crop = plateCropPath(detection)
  const isPending = decision === 'Pendiente'
  const secondsLeft = isPending ? secondsUntil(attempt.expiresAt, now) : null
  const canRespond = hasPermission('detections.approve') || isSuperAdmin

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
            <DecisionTag decision={decision} />
          </div>
          <h2 className="text-[22px] leading-tight font-semibold tracking-[-0.01em] text-fg">{summary.headline}</h2>
          <p className="text-sm text-fg-muted">{summary.explanation}</p>
          {secondsLeft ? <PendingCountdown seconds={secondsLeft} /> : null}
          <RegisteredVehicleLink plate={detection.plate} />
        </div>
      }
      actions={isPending ? <PendingActions attempt={attempt} canRespond={canRespond} /> : null}
    >
      <Facts facts={facts} />
      <PlateReading plate={detection.plate} meta={detection.meta} />
      <PassageRoute passage={passage} />
      <TechnicalData model={getVehicleTechnicalData(attempt)} />
    </DetailShell>
  )
}
