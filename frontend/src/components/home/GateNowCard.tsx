import { formatChileClock } from '@/helpers/chileTime'
import { formatCount } from '@/helpers/metricsFormat'
import type { GateNow, HomeSection } from '@/types/home'
import { HomeCard, type HomeCardLink } from './HomeCard'
import { HomeSkeleton, SectionState } from './HomeStates'

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-1.5">
      <dt className="text-sm text-fg">{label}</dt>
      <dd className="text-right text-sm font-semibold text-fg tabular-nums">{value}</dd>
    </div>
  )
}

function joinParts(parts: ReadonlyArray<string | null>): string {
  return parts.filter((part): part is string => !!part).join(' · ')
}

interface GateNowCardProps {
  section: HomeSection<GateNow> | undefined
  loading: boolean
  onRetry: () => void
  link: HomeCardLink | null
}

/** "Ahora en portería": quién está dentro, qué espera respuesta y lo que viene. */
export function GateNowCard({ section, loading, onRetry, link }: GateNowCardProps) {
  return (
    <HomeCard id="gate" title="Ahora en portería" link={link}>
      <SectionState
        section={section}
        loading={loading}
        onRetry={onRetry}
        skeleton={<HomeSkeleton rows={2} label="Cargando lo que pasa en portería" />}
      >
        {(gate) => {
          const next = gate.nextArrival
          const last = gate.lastManualOpening
          return (
            <dl className="flex flex-col">
              <Row label="Visitas dentro ahora" value={formatCount(gate.insideNow)} />
              <Row label="Esperan respuesta de la casa" value={formatCount(gate.awaitingResponse)} />
              <Row label="Faltan por llegar hoy" value={formatCount(gate.expectedLaterToday)} />
              <Row
                label="Próxima llegada"
                value={next ? joinParts([formatChileClock(next.at), next.unit]) : 'Ninguna'}
              />
              <Row
                label="Última apertura a mano"
                value={last ? joinParts([formatChileClock(last.at), last.by ?? last.accessPoint]) : 'Ninguna hoy'}
              />
            </dl>
          )
        }}
      </SectionState>
    </HomeCard>
  )
}
