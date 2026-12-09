import { areaFilterLabel } from '@/helpers/auditSentence'
import { countActions } from '@/helpers/auditFormat'
import type { AuditStats } from '@/types/audit'

interface AuditMostActiveProps {
  stats: Pick<AuditStats, 'moduleStats' | 'topUsers'>
  /** Ya hay un área elegida: la línea no repite lo que el filtro dice. */
  areaFiltered: boolean
  personFiltered: boolean
  onPickArea: (module: string) => void
  onPickPerson: (userId: string) => void
}

const CHIP =
  'inline-flex min-h-11 items-center gap-1.5 rounded-lg px-1.5 text-sm max-sm:-ml-1.5 font-medium text-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent pointer-fine:hover:text-accent pointer-fine:hover:underline'

/**
 * "Lo más activo": el área y la persona con más acciones del período. Cada una es un botón que
 * deja la bitácora filtrada por ella. Si el servidor no trae datos (o ya se filtró por eso), no se muestra.
 */
export function AuditMostActive({ stats, areaFiltered, personFiltered, onPickArea, onPickPerson }: AuditMostActiveProps) {
  const area = areaFiltered ? null : stats.moduleStats.reduce<AuditStats['moduleStats'][number] | null>((best, item) => (best === null || item.count > best.count ? item : best), null)
  const person = personFiltered
    ? null
    : stats.topUsers.reduce<AuditStats['topUsers'][number] | null>((best, item) => (item.name !== null && (best === null || item.count > best.count) ? item : best), null)
  const topArea = area !== null && area.count > 0 ? area : null
  const topPerson = person !== null && person.count > 0 ? person : null
  if (topArea === null && topPerson === null) return null

  return (
    <p className="flex flex-wrap items-center gap-x-1 text-sm text-fg-muted max-sm:flex-col max-sm:items-start max-sm:gap-0">
      <span>Lo más activo:</span>
      {topArea ? (
        <button
          type="button"
          className={CHIP}
          aria-label={`Ver solo el área ${areaFilterLabel(topArea.module)}, ${countActions(topArea.count)}`}
          onClick={() => onPickArea(topArea.module)}
        >
          {areaFilterLabel(topArea.module)}
          <span className="font-normal text-fg-muted">{countActions(topArea.count)}</span>
        </button>
      ) : null}
      {topArea && topPerson ? <span aria-hidden="true" className="max-sm:hidden">·</span> : null}
      {topPerson ? (
        <button
          type="button"
          className={CHIP}
          aria-label={`Ver solo lo que hizo ${topPerson.name ?? ''}, ${countActions(topPerson.count)}`}
          onClick={() => onPickPerson(topPerson.userId)}
        >
          {topPerson.name}
          <span className="font-normal text-fg-muted">{countActions(topPerson.count)}</span>
        </button>
      ) : null}
    </p>
  )
}
