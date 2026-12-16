import { ExclamationCircleIcon, PhotoIcon, StarIcon } from '@heroicons/react/24/solid'
import clsx from 'clsx'
import {
  bestShotPosition,
  faceReviewAggregationLabel,
  faceReviewShotPath,
  formatShotOffset,
  formatShotQuality,
  formatSimilarity,
  formatThreshold,
} from '@/helpers/faceReview'
import { DETAIL } from '@/helpers/faceReviewViewText'
import { useAuthenticatedImage } from '@/hooks/useAuthenticatedImage'
import type { FaceReviewAggregation, FaceReviewCrop, FaceReviewShot } from '@/types/faceReview'

/** Estado de los puntajes por recorte: `hidden` = aún no se mira la propuesta (revisión a ciegas), no se muestran. */
export type ShotScoresState = 'hidden' | 'loading' | 'error' | 'ready'

interface ShotScores {
  state: ShotScoresState
  crops: FaceReviewCrop[] | null
  aggregation: FaceReviewAggregation | null
  /** Persona que propuso el sistema (para marcar el recorte que más pesó). */
  matchedId: string | null
}

interface FaceReviewShotsProps {
  passageId: string
  organizationId?: string
  shots: readonly FaceReviewShot[]
  scores: ShotScores
}

function neighborLine(crop: FaceReviewCrop | undefined): { text: string; margin: string | null } | null {
  if (!crop) return null
  if (crop.top1 === null) return { text: DETAIL.shotNoNeighbor, margin: null }
  const similarity = formatSimilarity(crop.top1)
  const text = crop.top1User ? DETAIL.shotNeighbor(crop.top1User.name || '—', similarity) : DETAIL.shotNeighborGone(similarity)
  const margin = crop.top2 === null ? null : DETAIL.shotMargin(formatThreshold(crop.top1 - crop.top2))
  return { text, margin }
}

interface ShotTileProps {
  passageId: string
  organizationId?: string
  shot: FaceReviewShot
  index: number
  best: 'similarity' | 'quality' | null
  crop: FaceReviewCrop | undefined
  showScores: boolean
}

/** Un recorte. Cada uno pide su imagen con el cliente autenticado (caché en memoria, object URL propio revocado al desmontar). */
function ShotTile({ passageId, organizationId, shot, index, best, crop, showScores }: ShotTileProps) {
  const image = useAuthenticatedImage(faceReviewShotPath(passageId, shot.position, organizationId))
  const neighbor = showScores ? neighborLine(crop) : null

  let picture
  if (image.status === 'ready' && image.src !== null) {
    picture = <img src={image.src} alt={DETAIL.shotAlt(index)} width={112} height={112} className="size-full object-cover" />
  } else if (image.status === 'not-found') {
    picture = (
      <div role="status" data-state="missing" className="flex size-full flex-col items-center justify-center gap-1 px-1.5 text-center text-xs text-fg-muted">
        <PhotoIcon aria-hidden="true" className="size-5" />
        {DETAIL.shotsMissing}
      </div>
    )
  } else if (image.status === 'error') {
    picture = (
      <div role="alert" data-state="error" className="flex size-full flex-col items-center justify-center gap-1 px-1.5 text-center text-xs text-fg-muted">
        <ExclamationCircleIcon aria-hidden="true" className="size-5" />
        <button type="button" onClick={image.retry} className="min-h-6 font-semibold text-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
          {DETAIL.retry}
        </button>
      </div>
    )
  } else {
    picture = (
      <div role="status" aria-busy="true" data-state="loading" className="size-full bg-surface-2 motion-safe:animate-pulse">
        <span className="sr-only">{DETAIL.shotsLoading}</span>
      </div>
    )
  }

  return (
    <li data-best={best ?? undefined} className="flex w-[104px] shrink-0 flex-col gap-1.5">
      <div className={clsx('relative aspect-square w-full overflow-hidden rounded-xl bg-video', best ? 'ring-2 ring-accent ring-offset-2 ring-offset-bg' : 'ring-1 ring-border')}>
        {picture}
        {best ? (
          <span className="absolute top-1 left-1 inline-flex items-center gap-1 rounded-full bg-accent px-1.5 py-0.5 text-[11px] font-semibold text-white">
            <StarIcon aria-hidden="true" className="size-3" />
            {best === 'similarity' ? DETAIL.shotBestSimilarity : DETAIL.shotBestQuality}
          </span>
        ) : null}
      </div>
      <div className="flex min-w-0 flex-col text-xs leading-snug text-fg-muted">
        <b className="text-[13px] font-semibold text-fg">{DETAIL.shotLabel(index)}</b>
        <span>{DETAIL.shotQuality(formatShotQuality(shot.quality))}</span>
        {shot.dt !== null ? <span>{DETAIL.shotOffset(formatShotOffset(shot.dt))}</span> : null}
        {neighbor ? (
          <>
            <span className="font-medium break-words text-fg">{neighbor.text}</span>
            {neighbor.margin ? <span>{neighbor.margin}</span> : null}
          </>
        ) : null}
      </div>
    </li>
  )
}

/**
 * Tira con los recortes alineados con que se auditó el paso, en el orden en que vienen. Calidad y momento salen del listado
 * (no revelan nada); a quién se parece cada recorte y con qué similitud solo se muestra cuando la propuesta ya se está viendo.
 * Sin recortes (pasos antiguos) no dibuja nada.
 */
export function FaceReviewShots({ passageId, organizationId, shots, scores }: FaceReviewShotsProps) {
  if (shots.length === 0) return null
  const showScores = scores.state === 'ready'
  const best = bestShotPosition(shots, showScores ? scores.crops : null, showScores ? scores.matchedId : null)
  const aggregation = showScores ? faceReviewAggregationLabel(scores.aggregation) : null
  const cropByPosition = new Map((scores.crops ?? []).map((crop) => [crop.position, crop]))

  return (
    <section aria-label={DETAIL.shotsTitle} className="flex flex-col gap-2">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
        <h3 className="text-[15px] font-semibold text-fg">{DETAIL.shotsTitle}</h3>
        {aggregation ? <p className="text-xs text-fg-muted">{aggregation}</p> : null}
      </div>
      <p className="text-[13px] text-fg-muted">{DETAIL.shotsHelp}</p>
      <ul className="-mx-1 flex gap-2.5 overflow-x-auto px-1 pt-1 pb-2">
        {shots.map((shot, index) => (
          <ShotTile
            key={shot.position}
            passageId={passageId}
            organizationId={organizationId}
            shot={shot}
            index={index + 1}
            best={best?.position === shot.position ? best.basis : null}
            crop={cropByPosition.get(shot.position)}
            showScores={showScores}
          />
        ))}
      </ul>
      {scores.state === 'loading' ? (
        <p role="status" className="text-xs text-fg-muted">
          {DETAIL.shotsScoresLoading}
        </p>
      ) : null}
      {scores.state === 'error' ? (
        <p role="alert" className="text-xs text-danger">
          {DETAIL.shotsScoresError}
        </p>
      ) : null}
    </section>
  )
}
