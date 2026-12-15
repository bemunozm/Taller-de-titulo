import clsx from 'clsx'
import { formatCount } from '@/helpers/metricsFormat'
import type { CameraMetrics, MetricsSection } from '@/types/metrics'
import { SectionEmpty, SectionError, SectionFrame } from './SectionFrame'

interface CamerasSectionProps {
  section: MetricsSection<CameraMetrics>
  onRetry: () => void
}

const TITLE = 'Por cámara'
const SUBTITLE = 'Pasadas que vio cada una'

/** Barras horizontales por cámara; una cámara apagada se atenúa y lleva la etiqueta "Apagada". */
export function CamerasSection({ section, onRetry }: CamerasSectionProps) {
  if (!section.ok) {
    return (
      <SectionFrame id="cameras" title={TITLE}>
        <SectionError onRetry={onRetry} />
      </SectionFrame>
    )
  }

  const cameras = section.data
  if (cameras.length === 0) {
    return (
      <SectionFrame id="cameras" title={TITLE} subtitle={SUBTITLE}>
        <SectionEmpty>No hay cámaras para mostrar.</SectionEmpty>
      </SectionFrame>
    )
  }

  const max = Math.max(0, ...cameras.map((camera) => camera.count))

  return (
    <SectionFrame id="cameras" title={TITLE} subtitle={SUBTITLE}>
      <ul aria-label="Pasadas por cámara" className="flex flex-col gap-3">
        {cameras.map((camera) => (
          <li key={camera.id} className="flex min-h-7 items-center gap-3">
            <span title={camera.name} className={clsx('w-28 shrink-0 truncate text-sm font-medium sm:w-40', camera.active ? 'text-fg' : 'text-fg-muted')}>
              {camera.name}
            </span>
            <span aria-hidden="true" className="h-2.5 min-w-0 flex-1 overflow-hidden rounded-full bg-surface-2">
              <span
                className={clsx('block h-full rounded-full bg-chart-1', !camera.active && 'opacity-40')}
                style={{ width: max > 0 ? `${(camera.count / max) * 100}%` : '0%' }}
              />
            </span>
            <span className="flex shrink-0 items-center justify-end gap-2 text-sm">
              {camera.active || camera.count > 0 ? (
                <span className={clsx('font-semibold tabular-nums', camera.active ? 'text-fg' : 'text-fg-muted')}>
                  {formatCount(camera.count)}
                </span>
              ) : null}
              {camera.active ? null : (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-surface-2 px-2.5 py-0.5 text-xs font-medium text-fg-muted">
                  <span aria-hidden="true" className="size-1.5 rounded-full bg-fg-muted" />
                  Apagada
                </span>
              )}
            </span>
          </li>
        ))}
      </ul>
    </SectionFrame>
  )
}
