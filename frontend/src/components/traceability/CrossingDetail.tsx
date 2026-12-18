import { ArrowLeftStartOnRectangleIcon, ArrowRightEndOnRectangleIcon, InformationCircleIcon } from '@heroicons/react/24/outline'
import { ApiError } from '@/helpers/httpErrors'
import { vehicleCrossingFramePath, vehicleCrossingSnapshotPath } from '@/helpers/mediaPaths'
import { formatDuration } from '@/helpers/metricsFormat'
import { RETENTION_DAYS } from '@/helpers/privacyPolicy'
import { formatMoment } from '@/helpers/traceFormat'
import type { VehicleCrossingItem } from '@/types/vehicleCrossing'
import { DetailShell } from './DetailShell'
import { DetailFailure } from './DetailStates'
import { EvidenceStage } from './EvidenceStage'
import { Facts, type Fact } from './Facts'

const DETAIL_LABEL = 'Detalle de un vehículo sin patente leída'

interface CrossingDetailProps {
  /** El cruce ya cargado en la lista; `null` si el enlace apunta a uno que no está en ella. */
  crossing: VehicleCrossingItem | null
  onClose: () => void
}

/** Detalle de un vehículo que cruzó sin que se leyera su patente: la foto, la cámara, el sentido y la hora. */
export function CrossingDetail({ crossing, onClose }: CrossingDetailProps) {
  if (!crossing) {
    return <DetailFailure label={DETAIL_LABEL} error={new ApiError('No encontramos este registro', 404)} onRetry={onClose} onClose={onClose} />
  }

  const entered = crossing.direction === 'entry'
  const Icon = entered ? ArrowRightEndOnRectangleIcon : ArrowLeftStartOnRectangleIcon
  const cameraName = crossing.cameraName
  const seenMs = new Date(crossing.crossedAt).getTime() - new Date(crossing.firstSeenAt).getTime()
  const facts: Fact[] = [['Cámara', cameraName ?? 'Cámara sin identificar']]
  const moment = formatMoment(crossing.crossedAt)
  if (moment) facts.push(['Fecha', moment])
  facts.push(['Sentido', entered ? 'Entró' : 'Salió'])
  if (Number.isFinite(seenMs) && seenMs >= 0) facts.push(['A la vista', formatDuration(seenMs)])

  return (
    <DetailShell
      label={DETAIL_LABEL}
      onClose={onClose}
      evidence={
        <EvidenceStage
          path={vehicleCrossingFramePath(crossing) ?? vehicleCrossingSnapshotPath(crossing)}
          cameraName={cameraName}
          alt={`Foto de un vehículo que ${entered ? 'entró' : 'salió'}${cameraName ? ` por ${cameraName}` : ''} sin que se leyera su patente`}
          recordedAt={crossing.crossedAt}
          downloadName={`vehiculo-sin-patente-${crossing.id.slice(0, 8)}`}
        />
      }
      lead={
        <h2 className="flex items-center gap-2 text-[22px] leading-tight font-semibold tracking-[-0.01em] text-fg">
          <Icon aria-hidden="true" className={entered ? 'size-6 text-success' : 'size-6 text-accent'} />
          Vehículo sin patente leída
        </h2>
      }
    >
      <Facts facts={facts} />
      <p role="note" className="flex gap-2.5 rounded-xl bg-surface-2 p-3.5 text-sm text-fg-muted">
        <InformationCircleIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
        <span>
          La cámara vio pasar el vehículo, pero no logró leer su patente ni otra cámara la leyó en esos momentos. Cuenta en el total de
          vehículos de Métricas. La foto se borra a los {RETENTION_DAYS.images} días.
        </span>
      </p>
    </DetailShell>
  )
}
