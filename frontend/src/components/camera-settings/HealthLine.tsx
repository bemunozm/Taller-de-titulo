import clsx from 'clsx'
import type { SystemStatus } from '@/api/CameraAPI'
import { describeHealth } from '@/helpers/cameraHealth'
import { StatusDot } from './list/StatusTone'
import { TONE_TEXT } from './list/toneClasses'

interface HealthLineProps {
  count: number
  system: SystemStatus | undefined
}

/** "6 cámaras" y los tres indicadores de salud. Sin datos del sistema solo queda el total. */
export function HealthLine({ count, system }: HealthLineProps) {
  const indicators = system ? describeHealth(system) : []
  return (
    <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-fg-muted">
      <b className="font-semibold text-fg">{count === 1 ? '1 cámara' : `${count} cámaras`}</b>
      {indicators.map((indicator) => (
        <span key={indicator.key} className={clsx('inline-flex items-center gap-2', indicator.failing && clsx('font-semibold', TONE_TEXT[indicator.tone]))}>
          <StatusDot tone={indicator.tone} />
          {indicator.text}
        </span>
      ))}
    </p>
  )
}
