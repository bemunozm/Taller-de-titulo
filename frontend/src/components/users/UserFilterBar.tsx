import { ChevronDownIcon, ShieldCheckIcon } from '@heroicons/react/24/outline'
import clsx from 'clsx'
import { SegmentedControl, type SegmentedControlOption } from '@/components/ui/SegmentedControl'
import type { UserFilters } from '@/helpers/userFilters'
import type { UserCounts, UserStatusFilter } from '@/types/userAdmin'

interface RoleChoice {
  id: string
  name: string
}

interface UserFilterBarProps {
  filters: UserFilters
  /** Totales del servidor; `undefined` mientras llegan (los segmentos se ven sin número). */
  counts: UserCounts | undefined
  /** Roles reales de `GET /roles`; sin ellos (el actor no puede leerlos) no se ofrece el selector. */
  roles: ReadonlyArray<RoleChoice>
  onChange: (filters: UserFilters) => void
}

function statusOptions(counts: UserCounts | undefined): SegmentedControlOption<UserStatusFilter>[] {
  return [
    { value: 'all', label: 'Todos', count: counts?.all },
    { value: 'active', label: 'Activos', count: counts?.active },
    { value: 'pending', label: 'Por activar', count: counts?.pending },
    { value: 'disabled', label: 'Deshabilitados', count: counts?.disabled },
  ]
}

/** Selector nativo de rol: teclado, lector de pantalla y selector del celular sin trabajo extra. */
function RoleSelect({ value, roles, onChange }: { value: string | null; roles: ReadonlyArray<RoleChoice>; onChange: (role: string | null) => void }) {
  return (
    <label
      className={clsx(
        'relative inline-flex h-11 items-center gap-2 rounded-xl border border-border bg-surface pr-9 pl-3.5 text-sm font-medium text-fg',
        'transition-[border-color,box-shadow] duration-150 ease-(--ease-out) focus-within:border-accent focus-within:ring-[3px] focus-within:ring-selected motion-reduce:transition-none',
        'max-lg:w-full',
      )}
    >
      <ShieldCheckIcon aria-hidden="true" className="size-4 shrink-0 text-fg-muted" />
      <select
        aria-label="Filtrar por rol"
        value={value ?? ''}
        onChange={(event) => onChange(event.target.value === '' ? null : event.target.value)}
        className="min-w-0 flex-1 cursor-pointer appearance-none bg-transparent pr-1 text-base outline-none lg:text-sm"
      >
        <option value="">Todos los roles</option>
        {roles.map((role) => (
          <option key={role.id} value={role.id}>
            {role.name}
          </option>
        ))}
      </select>
      <ChevronDownIcon aria-hidden="true" className="pointer-events-none absolute right-3 size-4 text-fg-muted" />
    </label>
  )
}

/** Segmentos por estado con sus totales, el chip de anonimizadas y el selector de rol. En celular los segmentos se desplazan de lado. */
export function UserFilterBar({ filters, counts, roles, onChange }: UserFilterBarProps) {
  const anonymizedCount = counts?.anonymized ?? 0
  const anonymizedActive = filters.status === 'anonymized'
  const showAnonymized = anonymizedCount > 0 || anonymizedActive

  return (
    <div className="flex flex-col gap-2.5 lg:flex-row lg:flex-wrap lg:items-center lg:gap-3">
      <div className="-mx-4 flex items-center gap-2 overflow-x-auto px-4 pb-0.5 lg:mx-0 lg:overflow-visible lg:px-0 lg:pb-0 [&>*]:shrink-0">
        <SegmentedControl
          aria-label="Qué cuentas ver"
          options={statusOptions(counts)}
          value={filters.status}
          onChange={(status) => onChange({ ...filters, status })}
        />
        {showAnonymized ? (
          <button
            type="button"
            aria-pressed={anonymizedActive}
            onClick={() => onChange({ ...filters, status: anonymizedActive ? 'all' : 'anonymized' })}
            className={clsx(
              'inline-flex h-11 items-center gap-2 rounded-full border px-4 text-sm whitespace-nowrap',
              'transition-[background-color,border-color,color,scale] duration-150 ease-(--ease-out) active:scale-[0.97] motion-reduce:transition-none motion-reduce:active:scale-100',
              'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
              anonymizedActive
                ? 'border-accent bg-selected font-semibold text-accent'
                : 'border-border bg-surface font-medium text-fg pointer-fine:hover:bg-surface-2',
            )}
          >
            Anonimizados
            <span className="text-xs font-semibold tabular-nums opacity-75">{anonymizedCount}</span>
          </button>
        ) : null}
      </div>
      {roles.length > 0 ? (
        <RoleSelect value={filters.role} roles={roles} onChange={(role) => onChange({ ...filters, role })} />
      ) : null}
    </div>
  )
}
