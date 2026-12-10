import type { ComponentType, SVGProps } from 'react'
import {
  ArrowRightStartOnRectangleIcon,
  ArrowsRightLeftIcon,
  BellIcon,
  ShieldCheckIcon,
  VideoCameraIcon,
  ViewfinderCircleIcon,
} from '@heroicons/react/24/outline'
import { TraceTag } from '@/components/traceability/TraceTag'
import { buildSystemRows, type SystemIcon, type SystemRow } from '@/helpers/homeSystem'
import type { HomeSection, SystemStatus } from '@/types/home'
import { HomeCard, type HomeCardLink } from './HomeCard'
import { HomeSkeleton, SectionState } from './HomeStates'

type Icon = ComponentType<SVGProps<SVGSVGElement>>

const ICONS: Record<SystemIcon, Icon> = {
  video: VideoCameraIcon,
  plates: ViewfinderCircleIcon,
  guardian: ShieldCheckIcon,
  gate: ArrowsRightLeftIcon,
  door: ArrowRightStartOnRectangleIcon,
  intercom: BellIcon,
}

function StatusRow({ row }: { row: SystemRow }) {
  const Icon = ICONS[row.icon]
  return (
    <li className="flex items-center gap-3 py-3 first:pt-1 last:pb-0">
      <span aria-hidden="true" className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-surface-2 text-fg-muted">
        <Icon className="size-5" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-base leading-snug font-semibold text-fg">{row.name}</p>
        <p className="text-sm text-fg-muted">{row.detail}</p>
      </div>
      <TraceTag label={row.status.label} tone={row.status.tone} />
    </li>
  )
}

interface SystemStatusCardProps {
  section: HomeSection<SystemStatus> | undefined
  loading: boolean
  onRetry: () => void
  now: Date
  link: HomeCardLink | null
}

/** "Estado del sistema": video, patentes, Guardián, portón, puerta y citófono en frases simples. */
export function SystemStatusCard({ section, loading, onRetry, now, link }: SystemStatusCardProps) {
  return (
    <HomeCard id="system" title="Estado del sistema" link={link}>
      <SectionState
        section={section}
        loading={loading}
        onRetry={onRetry}
        skeleton={<HomeSkeleton rows={5} label="Cargando el estado del sistema" />}
      >
        {(system) => (
          <ul className="flex flex-col divide-y divide-hairline">
            {buildSystemRows(system, now).map((row) => (
              <StatusRow key={row.key} row={row} />
            ))}
          </ul>
        )}
      </SectionState>
    </HomeCard>
  )
}
