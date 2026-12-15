import { getDirectionSourceLabel, getPassageDirectionLabel, sortedSightings } from '@/helpers/passage'
import { formatClockSeconds } from '@/helpers/traceFormat'
import type { AttemptPassage } from '@/types/passage'

interface PassageRouteProps {
  passage: AttemptPassage | null | undefined
}

/**
 * Recorrido de un paso entre cámaras ("18:04:05 · Acceso calle"). Con una sola
 * cámara no hay recorrido que contar, así que no se muestra.
 */
export function PassageRoute({ passage }: PassageRouteProps) {
  if (!passage) return null
  const sightings = sortedSightings(passage)
  if (sightings.length < 2) return null

  return (
    <section aria-labelledby="passage-route-title" className="flex flex-col gap-2.5">
      <h3 id="passage-route-title" className="text-xs font-semibold tracking-[0.06em] text-fg-muted">
        RECORRIDO
      </h3>
      <ol className="flex flex-col gap-3">
        {sightings.map((sighting) => (
          <li key={sighting.detectionId} className="flex gap-3 text-sm text-fg">
            <span aria-hidden="true" className="mt-1.5 size-2.5 shrink-0 rounded-full bg-accent" />
            <span>
              <span className="font-semibold">
                {formatClockSeconds(sighting.at)} · {sighting.cameraName ?? 'Cámara sin identificar'}
              </span>
              {sighting.direction !== 'unknown' ? (
                <small className="block text-xs text-fg-muted">
                  {getPassageDirectionLabel(sighting.direction)}, {getDirectionSourceLabel(sighting.directionSource)}
                </small>
              ) : null}
              {sighting.accessSkippedReason ? (
                <small className="block text-xs text-fg-muted">{sighting.accessSkippedReason}</small>
              ) : null}
            </span>
          </li>
        ))}
      </ol>
    </section>
  )
}
