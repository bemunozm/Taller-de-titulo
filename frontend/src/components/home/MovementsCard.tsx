import type { ComponentType, SVGProps } from 'react'
import { ArrowsRightLeftIcon, TruckIcon, UserIcon } from '@heroicons/react/24/outline'
import { formatSinceMoment } from '@/helpers/homeFormat'
import { describeMovement, type MovementView } from '@/helpers/residentHome'
import type { HomeSection, Movement } from '@/types/home'
import { HomeCard, type HomeCardLink } from './HomeCard'
import { HomeSkeleton, SectionState } from './HomeStates'

const ICONS: Record<MovementView['icon'], ComponentType<SVGProps<SVGSVGElement>>> = {
  person: UserIcon,
  vehicle: TruckIcon,
  gate: ArrowsRightLeftIcon,
}

interface MovementsCardProps {
  section: HomeSection<Movement[]> | undefined
  loading: boolean
  onRetry: () => void
  now: Date
}

const LINK: HomeCardLink = { to: '/notifications', label: 'Ver avisos' }

/** "Últimos movimientos": entradas y salidas de tu casa y las aperturas que hiciste. */
export function MovementsCard({ section, loading, onRetry, now }: MovementsCardProps) {
  return (
    <HomeCard id="movements" title="Últimos movimientos" link={LINK}>
      <SectionState
        section={section}
        loading={loading}
        onRetry={onRetry}
        skeleton={<HomeSkeleton rows={4} label="Cargando los últimos movimientos" />}
      >
        {(movements) =>
          movements.length === 0 ? (
            <p className="rounded-[14px] bg-surface-2 px-4 py-5 text-center text-sm text-fg-muted">
              Todavía no hay movimientos de tu casa.
            </p>
          ) : (
            <ol className="flex flex-col divide-y divide-hairline">
              {movements.map((movement) => {
                const view = describeMovement(movement)
                const Icon = ICONS[view.icon]
                return (
                  <li key={movement.id} className="flex items-center gap-3.5 py-3 first:pt-1 last:pb-0">
                    <time dateTime={movement.at} className="min-w-14 shrink-0 text-sm whitespace-nowrap text-fg-muted tabular-nums">
                      {formatSinceMoment(movement.at, now)}
                    </time>
                    <span aria-hidden="true" className="flex size-9 shrink-0 items-center justify-center rounded-full bg-selected text-accent">
                      <Icon className="size-[18px]" />
                    </span>
                    <div className="min-w-0">
                      <p className="text-base leading-snug font-medium text-fg">{view.title}</p>
                      {view.detail ? <p className="text-sm text-fg-muted">{view.detail}</p> : null}
                    </div>
                  </li>
                )
              })}
            </ol>
          )
        }
      </SectionState>
    </HomeCard>
  )
}
