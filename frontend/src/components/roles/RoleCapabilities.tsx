import { CheckIcon, ChevronDownIcon, ChevronRightIcon } from '@heroicons/react/24/outline'
import clsx from 'clsx'
import { useId, useState } from 'react'
import { SECTION_TITLE } from '@/components/household/panelParts'
import type { PermissionAreaGroup, PermissionAreaId } from '@/helpers/permissionCatalog'
import { RoleMeter } from './RoleMeter'

interface RoleCapabilitiesProps {
  groups: ReadonlyArray<PermissionAreaGroup>
  /** Ids de los permisos que tiene el rol. */
  held: ReadonlySet<string>
}

function countHeld(group: PermissionAreaGroup, held: ReadonlySet<string>): number {
  return group.items.reduce((count, item) => count + (held.has(item.id) ? 1 : 0), 0)
}

/** Parte con abierta la primera área en la que el rol puede algo: así se ve de inmediato qué hace. */
function initialOpenArea(groups: ReadonlyArray<PermissionAreaGroup>, held: ReadonlySet<string>): PermissionAreaId | null {
  return groups.find((group) => countHeld(group, held) > 0)?.area.id ?? null
}

/**
 * "Lo que puede hacer": una sección por área, desplegable, con cuántas cosas del área puede el rol y la lista
 * de capacidades (con marca las que tiene, atenuadas las que no). Se remonta con `key` al cambiar de rol.
 */
export function RoleCapabilities({ groups, held }: RoleCapabilitiesProps) {
  const [open, setOpen] = useState<ReadonlySet<PermissionAreaId>>(() => {
    const first = initialOpenArea(groups, held)
    return new Set(first ? [first] : [])
  })
  const idPrefix = useId()

  const toggle = (areaId: PermissionAreaId) =>
    setOpen((current) => {
      const next = new Set(current)
      if (next.has(areaId)) next.delete(areaId)
      else next.add(areaId)
      return next
    })

  const visible = groups.filter((group) => group.items.length > 0)

  return (
    <section aria-labelledby={`${idPrefix}-title`} className="flex flex-col gap-1">
      <h3 id={`${idPrefix}-title`} className={SECTION_TITLE}>
        Lo que puede hacer
      </h3>
      <ul>
        {visible.map((group) => {
          const count = countHeld(group, held)
          const isOpen = open.has(group.area.id)
          const panelId = `${idPrefix}-${group.area.id}`
          const Chevron = isOpen ? ChevronDownIcon : ChevronRightIcon
          return (
            <li key={group.area.id} className="border-b border-hairline last:border-b-0">
              <button
                type="button"
                aria-expanded={isOpen}
                aria-controls={panelId}
                onClick={() => toggle(group.area.id)}
                className={clsx(
                  'grid min-h-12 w-full grid-cols-[18px_minmax(0,1fr)_72px_auto] items-center gap-3 rounded-lg py-2 text-left',
                  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
                  count === 0 && 'opacity-70',
                )}
              >
                <Chevron aria-hidden="true" className="size-4 text-fg-muted" />
                <span className="truncate text-[15px] font-semibold text-fg">{group.area.label}</span>
                <RoleMeter held={count} total={group.items.length} />
                <span className="text-sm whitespace-nowrap text-fg-muted tabular-nums">
                  <b className="font-semibold text-fg">{count}</b> de {group.items.length}
                </span>
              </button>
              {isOpen ? (
                <ul id={panelId} aria-label={group.area.label} className="flex flex-col gap-0.5 pt-0.5 pb-3 pl-[30px]">
                  {group.items.map((item) => {
                    const has = held.has(item.id)
                    return (
                      <li key={item.id} className={clsx('grid grid-cols-[20px_minmax(0,1fr)] items-start gap-2.5 py-[5px] text-[13.5px] leading-snug', !has && 'text-fg-muted')}>
                        {has ? (
                          <span aria-hidden="true" className="mt-px flex size-[18px] items-center justify-center rounded-full bg-success/16 text-success">
                            <CheckIcon className="size-3" strokeWidth={3} />
                          </span>
                        ) : (
                          <span aria-hidden="true" className="mt-px flex size-[18px] items-center justify-center text-fg-muted/70">
                            –
                          </span>
                        )}
                        <span className={clsx(!has && 'opacity-75')}>
                          <span className="sr-only">{has ? 'Puede: ' : 'No puede: '}</span>
                          {item.label}
                        </span>
                      </li>
                    )
                  })}
                </ul>
              ) : null}
            </li>
          )
        })}
      </ul>
    </section>
  )
}
