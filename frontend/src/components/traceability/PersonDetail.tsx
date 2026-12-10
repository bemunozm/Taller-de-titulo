import { ArrowLeftStartOnRectangleIcon, ArrowRightEndOnRectangleIcon, InformationCircleIcon } from '@heroicons/react/24/outline'
import { useQuery } from '@tanstack/react-query'
import { getPedestrianPassage } from '@/api/PedestrianPassagesAPI'
import { pedestrianPassageFacePath, pedestrianPassageSnapshotPath } from '@/helpers/mediaPaths'
import { pedestrianDirectionMeta } from '@/helpers/pedestrianPassage'
import { RETENTION_DAYS } from '@/helpers/privacyPolicy'
import { getPersonTechnicalData } from '@/helpers/technicalData'
import { formatMoment } from '@/helpers/traceFormat'
import type { PedestrianPassage } from '@/types/pedestrianPassage'
import { DetailShell } from './DetailShell'
import { DetailFailure, DetailLoading } from './DetailStates'
import { EvidenceStage } from './EvidenceStage'
import { FaceCapture } from './FaceCapture'
import { Facts, type Fact } from './Facts'
import { TechnicalData } from './TechnicalData'

const DETAIL_LABEL = 'Detalle del paso de una persona'

interface PersonDetailProps {
  id: string
  /** Fila ya cargada en la lista: se muestra al instante mientras llega el registro completo. */
  initial?: PedestrianPassage
  onClose: () => void
}

/** El detalle más corto: solo cuándo, por dónde y hacia dónde. No hay acciones ni identidad. */
export function PersonDetail({ id, initial, onClose }: PersonDetailProps) {
  const query = useQuery({
    queryKey: ['pedestrian-passages', 'detail', id],
    queryFn: () => getPedestrianPassage(id),
    placeholderData: initial,
    retry: false,
  })
  const passage = query.data

  if (!passage) {
    if (query.isError) {
      return <DetailFailure label={DETAIL_LABEL} error={query.error} onRetry={() => void query.refetch()} onClose={onClose} />
    }
    return <DetailLoading label={DETAIL_LABEL} onClose={onClose} />
  }

  const meta = pedestrianDirectionMeta(passage.direction)
  const Icon = passage.direction === 'entry' ? ArrowRightEndOnRectangleIcon : ArrowLeftStartOnRectangleIcon
  const cameraName = passage.cameraName ?? null
  const facePath = pedestrianPassageFacePath(passage)
  const facts: Fact[] = [['Cámara', cameraName ?? 'Cámara sin identificar']]
  const moment = formatMoment(passage.crossedAt)
  if (moment) facts.push(['Fecha', moment])
  facts.push(['Cómo se supo', passage.direction === 'entry' ? 'Cruzó la línea de paso hacia adentro' : 'Cruzó la línea de paso hacia afuera'])

  return (
    <DetailShell
      label={DETAIL_LABEL}
      onClose={onClose}
      evidence={
        <EvidenceStage
          path={pedestrianPassageSnapshotPath(passage)}
          cameraName={cameraName}
          alt={`Foto de una persona que ${passage.direction === 'entry' ? 'entró' : 'salió'}${cameraName ? ` por ${cameraName}` : ''}`}
          recordedAt={passage.crossedAt}
          downloadName={`persona-${passage.id.slice(0, 8)}`}
        />
      }
      lead={
        <h2 className="flex items-center gap-2 text-[22px] leading-tight font-semibold tracking-[-0.01em] text-fg">
          <Icon aria-hidden="true" className={passage.direction === 'entry' ? 'size-6 text-success' : 'size-6 text-accent'} />
          {meta.label}
        </h2>
      }
    >
      {facePath ? (
        <FaceCapture
          path={facePath}
          alt={`Mejor captura del rostro de una persona que ${passage.direction === 'entry' ? 'entró' : 'salió'}${cameraName ? ` por ${cameraName}` : ''}`}
          downloadName={`rostro-${passage.id.slice(0, 8)}`}
        />
      ) : null}
      <Facts facts={facts} />
      <p role="note" className="flex gap-2.5 rounded-xl bg-surface-2 p-3.5 text-sm text-fg-muted">
        <InformationCircleIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
        <span>
          El sistema no identifica a las personas: solo registra que alguien cruzó. La foto{facePath ? ' y el rostro se borran' : ' se borra'} a los {RETENTION_DAYS.images} días y el
          registro a los {RETENTION_DAYS.pedestrianLog}.
        </span>
      </p>
      <TechnicalData model={getPersonTechnicalData(passage)} />
    </DetailShell>
  )
}
