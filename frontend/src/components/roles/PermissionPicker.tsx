import { CheckIcon, ChevronDownIcon, ChevronRightIcon, ExclamationTriangleIcon, MagnifyingGlassIcon } from '@heroicons/react/24/outline'
import clsx from 'clsx'
import { useId, useMemo, useState } from 'react'
import {
  matchesPermissionSearch,
  TECHNICAL_AREA_ID,
  TECHNICAL_AREA_NOTICE,
  type PermissionAreaGroup,
  type PermissionAreaId,
  type PermissionItem,
} from '@/helpers/permissionCatalog'

interface PermissionPickerProps {
  /** Solo lo que se puede dar a un rol personalizado (sin permisos de plataforma). */
  groups: ReadonlyArray<PermissionAreaGroup>
  selected: ReadonlySet<string>
  onToggle: (id: string, checked: boolean) => void
  onToggleArea: (areaId: PermissionAreaId, checked: boolean) => void
  isDesktop: boolean
}

const SEARCH_LABEL = 'Buscar un permiso'

function countSelected(group: PermissionAreaGroup, selected: ReadonlySet<string>): number {
  return group.items.reduce((count, item) => count + (selected.has(item.id) ? 1 : 0), 0)
}

// ---------------------------------------------------------------------------------------------
// Piezas
// ---------------------------------------------------------------------------------------------

function PermissionCheck({ item, checked, onChange }: { item: PermissionItem; checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <label className="flex min-h-11 cursor-pointer items-start gap-3 rounded-xl px-2 py-2.5 transition-colors duration-150 motion-reduce:transition-none pointer-fine:hover:bg-surface-2/70">
      <input type="checkbox" className="peer sr-only" checked={checked} onChange={(event) => onChange(event.target.checked)} />
      <span
        aria-hidden="true"
        className={clsx(
          'mt-px flex size-[22px] shrink-0 items-center justify-center rounded-[7px] border-[1.5px] border-border bg-surface text-brand-fg',
          'transition-colors duration-150 motion-reduce:transition-none',
          'peer-checked:border-brand peer-checked:bg-brand peer-checked:[&>svg]:opacity-100',
          'peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent',
        )}
      >
        <CheckIcon className="size-3.5 opacity-0" strokeWidth={3} />
      </span>
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="text-sm leading-snug font-medium text-fg">{item.label}</span>
        {item.hint ? <span className="text-xs leading-snug text-fg-muted">{item.hint}</span> : null}
      </span>
    </label>
  )
}

function AreaSwitch({ label, checked, onChange }: { label: string; checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className="inline-flex min-h-11 shrink-0 items-center gap-2.5 rounded-xl px-1 text-sm font-medium text-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
    >
      <span aria-hidden="true">Todo el área</span>
      <span
        aria-hidden="true"
        className={clsx(
          'relative h-[26px] w-11 shrink-0 rounded-full transition-colors duration-150 motion-reduce:transition-none',
          checked ? 'bg-brand' : 'bg-border',
        )}
      >
        <span
          className={clsx(
            'absolute top-[3px] left-[3px] size-5 rounded-full bg-white shadow-sm transition-transform duration-150 ease-(--ease-out) motion-reduce:transition-none',
            checked && 'translate-x-[18px]',
          )}
        />
      </span>
    </button>
  )
}

function TechnicalNotice() {
  return (
    <p className="flex items-start gap-2.5 rounded-xl bg-warning/14 px-3 py-2.5 text-[13px] leading-snug text-fg">
      <ExclamationTriangleIcon aria-hidden="true" className="mt-px size-[18px] shrink-0 text-warning" />
      {TECHNICAL_AREA_NOTICE}
    </p>
  )
}

function SearchField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <label className="flex h-11 min-w-0 items-center gap-2 rounded-xl border border-border bg-surface px-3.5 text-fg-muted transition-[border-color,box-shadow] duration-150 focus-within:border-accent focus-within:ring-[3px] focus-within:ring-selected motion-reduce:transition-none">
      <MagnifyingGlassIcon aria-hidden="true" className="size-[18px] shrink-0" />
      <input
        type="search"
        aria-label={SEARCH_LABEL}
        placeholder={SEARCH_LABEL}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        autoComplete="off"
        className="min-w-0 flex-1 bg-transparent text-base text-fg outline-none placeholder:text-fg-muted lg:text-sm [&::-webkit-search-cancel-button]:hidden"
      />
    </label>
  )
}

/** Resultado de la búsqueda: los permisos que coinciden de todas las áreas, cada grupo con el nombre de su área. */
function SearchResults({
  groups,
  query,
  selected,
  onToggle,
}: {
  groups: ReadonlyArray<PermissionAreaGroup>
  query: string
  selected: ReadonlySet<string>
  onToggle: (id: string, checked: boolean) => void
}) {
  const results = groups
    .map((group) => ({ group, items: group.items.filter((item) => matchesPermissionSearch(item, query)) }))
    .filter((entry) => entry.items.length > 0)

  if (results.length === 0) {
    return (
      <p role="status" className="px-2 py-6 text-center text-sm text-fg-muted">
        Ningún permiso coincide con "{query.trim()}".
      </p>
    )
  }

  return (
    <div className="flex flex-col gap-1">
      {results.map(({ group, items }) => (
        <section key={group.area.id} aria-label={group.area.label} className="flex flex-col">
          <h4 className="px-2 pt-2 text-xs font-semibold tracking-[0.06em] text-fg-muted uppercase">{group.area.label}</h4>
          {items.map((item) => (
            <PermissionCheck key={item.id} item={item} checked={selected.has(item.id)} onChange={(checked) => onToggle(item.id, checked)} />
          ))}
        </section>
      ))}
    </div>
  )
}

// ---------------------------------------------------------------------------------------------
// PC: columna de áreas y capacidades del área elegida
// ---------------------------------------------------------------------------------------------

function DesktopPicker({ groups, selected, onToggle, onToggleArea }: Omit<PermissionPickerProps, 'isDesktop'>) {
  const [activeId, setActiveId] = useState<PermissionAreaId>(groups[0]?.area.id ?? 'gate')
  const [query, setQuery] = useState('')
  const searching = query.trim() !== ''
  const active = groups.find((group) => group.area.id === activeId) ?? groups[0]

  if (!active) return null
  const activeCount = countSelected(active, selected)
  const allSelected = activeCount === active.items.length

  return (
    <div className="grid h-[440px] max-h-[56svh] min-h-[320px] grid-cols-[250px_minmax(0,1fr)] overflow-hidden rounded-2xl border border-hairline bg-bg">
      <nav aria-label="Áreas de permisos" className="flex min-h-0 flex-col gap-0.5 overflow-y-auto border-r border-hairline p-2">
        <p className="px-3 pt-2 pb-1.5 text-xs font-semibold tracking-[0.06em] text-fg-muted uppercase">
          Áreas
        </p>
        {groups.map((group) => {
          const isActive = !searching && group.area.id === active.area.id
          const technical = group.area.id === TECHNICAL_AREA_ID
          return (
            <button
              key={group.area.id}
              type="button"
              aria-current={isActive ? 'true' : undefined}
              onClick={() => {
                setQuery('')
                setActiveId(group.area.id)
              }}
              className={clsx(
                'flex min-h-11 items-center justify-between gap-3 rounded-xl px-3 text-left text-sm transition-colors duration-150 motion-reduce:transition-none',
                'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent',
                isActive ? 'bg-selected font-semibold text-accent' : 'font-medium text-fg pointer-fine:hover:bg-surface-2/70',
              )}
            >
              <span className="flex min-w-0 items-center gap-2">
                {technical ? <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-warning" /> : null}
                <span className="truncate">{group.area.label}</span>
              </span>
              <span className={clsx('text-xs whitespace-nowrap tabular-nums', isActive ? 'text-accent' : 'text-fg-muted')}>
                {countSelected(group, selected)} de {group.items.length}
              </span>
            </button>
          )
        })}
      </nav>

      <div className="flex min-h-0 flex-col gap-3 bg-surface p-4">
        {searching ? (
          <div className="flex min-h-11 items-center">
            <h3 className="text-base font-semibold text-fg">Resultados</h3>
          </div>
        ) : (
          <div className="flex min-h-11 items-center justify-between gap-3">
            <h3 className="flex items-baseline gap-2 text-base font-semibold text-fg">
              {active.area.label}
              <span className="text-sm font-normal text-fg-muted tabular-nums">
                {activeCount} de {active.items.length}
              </span>
            </h3>
            <AreaSwitch label={`Todo el área ${active.area.label}`} checked={allSelected} onChange={(checked) => onToggleArea(active.area.id, checked)} />
          </div>
        )}
        <SearchField value={query} onChange={setQuery} />
        <div className="-mx-2 min-h-0 flex-1 overflow-y-auto overscroll-contain px-2">
          {searching ? (
            <SearchResults groups={groups} query={query} selected={selected} onToggle={onToggle} />
          ) : (
            <div className="flex flex-col gap-1">
              {active.area.id === TECHNICAL_AREA_ID ? <TechnicalNotice /> : null}
              <div className="flex flex-col">
                {active.items.map((item) => (
                  <PermissionCheck key={item.id} item={item} checked={selected.has(item.id)} onChange={(checked) => onToggle(item.id, checked)} />
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------------------------
// Celular: las áreas como acordeón
// ---------------------------------------------------------------------------------------------

function MobilePicker({ groups, selected, onToggle, onToggleArea }: Omit<PermissionPickerProps, 'isDesktop'>) {
  const [open, setOpen] = useState<ReadonlySet<PermissionAreaId>>(() => new Set())
  const [query, setQuery] = useState('')
  const idPrefix = useId()
  const searching = query.trim() !== ''

  const toggleOpen = (areaId: PermissionAreaId) =>
    setOpen((current) => {
      const next = new Set(current)
      if (next.has(areaId)) next.delete(areaId)
      else next.add(areaId)
      return next
    })

  const total = useMemo(() => groups.reduce((sum, group) => sum + countSelected(group, selected), 0), [groups, selected])

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="text-lg font-semibold text-fg">Permisos</h3>
        <span className="text-sm font-semibold text-fg tabular-nums" aria-live="polite">
          {total} elegidos
        </span>
      </div>
      <SearchField value={query} onChange={setQuery} />

      {searching ? (
        <SearchResults groups={groups} query={query} selected={selected} onToggle={onToggle} />
      ) : (
        <ul className="border-t border-hairline">
          {groups.map((group) => {
            const isOpen = open.has(group.area.id)
            const count = countSelected(group, selected)
            const panelId = `${idPrefix}-${group.area.id}`
            const Chevron = isOpen ? ChevronDownIcon : ChevronRightIcon
            return (
              <li key={group.area.id} className="border-b border-hairline">
                <button
                  type="button"
                  aria-expanded={isOpen}
                  aria-controls={panelId}
                  onClick={() => toggleOpen(group.area.id)}
                  className="flex min-h-12 w-full items-center gap-3 rounded-lg py-2 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                >
                  <Chevron aria-hidden="true" className="size-4 shrink-0 text-fg-muted" />
                  <span className="min-w-0 flex-1 truncate text-[15px] font-semibold text-fg">{group.area.label}</span>
                  <span className="text-sm whitespace-nowrap text-fg-muted tabular-nums">
                    <b className="font-semibold text-fg">{count}</b> de {group.items.length}
                  </span>
                </button>
                {isOpen ? (
                  <div id={panelId} className="flex flex-col gap-1 pb-3">
                    {group.area.id === TECHNICAL_AREA_ID ? <TechnicalNotice /> : null}
                    <div className="flex justify-end">
                      <AreaSwitch
                        label={`Todo el área ${group.area.label}`}
                        checked={count === group.items.length}
                        onChange={(checked) => onToggleArea(group.area.id, checked)}
                      />
                    </div>
                    {group.items.map((item) => (
                      <PermissionCheck key={item.id} item={item} checked={selected.has(item.id)} onChange={(checked) => onToggle(item.id, checked)} />
                    ))}
                  </div>
                ) : null}
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

/**
 * Selector de permisos por área. PC: columna de áreas con su contador y las capacidades del área elegida, con
 * "Todo el área" y un buscador que mira todas las áreas. Celular: las áreas como acordeón.
 */
export function PermissionPicker({ isDesktop, ...props }: PermissionPickerProps) {
  const groups = props.groups.filter((group) => group.items.length > 0)
  return isDesktop ? <DesktopPicker {...props} groups={groups} /> : <MobilePicker {...props} groups={groups} />
}
