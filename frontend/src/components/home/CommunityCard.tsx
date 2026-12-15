import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { ChevronRightIcon } from '@heroicons/react/16/solid'
import type { AccessUser } from '@/helpers/accessRequirement'
import { meetsAccessRequirement } from '@/helpers/accessRequirement'
import { buildCommunityRows, type CommunityRow } from '@/helpers/homeCommunity'
import { formatCount } from '@/helpers/metricsFormat'
import type { Community, HomeSection } from '@/types/home'
import { HomeCard } from './HomeCard'
import { HomeSkeleton, SectionState } from './HomeStates'

function RowBody({ row, linked }: { row: CommunityRow; linked: boolean }): ReactNode {
  return (
    <>
      <span className="min-w-0 flex-1">
        <span className="block text-base leading-snug font-semibold text-fg">{row.label}</span>
        <span className="block text-sm text-fg-muted">{row.detail}</span>
      </span>
      <span className="text-[26px] leading-none font-semibold tracking-[-0.01em] text-fg tabular-nums">
        {formatCount(row.total)}
      </span>
      {linked ? <ChevronRightIcon aria-hidden="true" className="size-4 shrink-0 text-fg-muted" /> : null}
    </>
  )
}

const ROW_CLASS = 'flex min-h-11 items-center gap-3 py-3'

interface CommunityCardProps {
  section: HomeSection<Community> | undefined
  loading: boolean
  onRetry: () => void
  user: AccessUser | null | undefined
}

/** "Tu condominio": cuántas casas, familias, personas y vehículos hay, y lo que falta por completar. */
export function CommunityCard({ section, loading, onRetry, user }: CommunityCardProps) {
  return (
    <HomeCard id="community" title="Tu condominio">
      <SectionState
        section={section}
        loading={loading}
        onRetry={onRetry}
        skeleton={<HomeSkeleton rows={4} label="Cargando el condominio" />}
      >
        {(community) => (
          <ul className="flex flex-col divide-y divide-hairline">
            {buildCommunityRows(community).map((row) => {
              const linked = meetsAccessRequirement(user, row.requires)
              return (
                <li key={row.key} className="first:*:pt-1 last:*:pb-0">
                  {linked ? (
                    <Link
                      to={row.to}
                      className={`${ROW_CLASS} rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent`}
                    >
                      <RowBody row={row} linked />
                    </Link>
                  ) : (
                    <div className={ROW_CLASS}>
                      <RowBody row={row} linked={false} />
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        )}
      </SectionState>
    </HomeCard>
  )
}
