import { ChevronRightIcon, MagnifyingGlassIcon, XMarkIcon } from '@heroicons/react/24/outline'
import { useQuery } from '@tanstack/react-query'
import clsx from 'clsx'
import { useEffect, useId, useState, type ReactNode } from 'react'
import { getAvailableUsers } from '@/api/FamilyAPI'
import { ACCENT_LINK, SECTION_TITLE } from '@/components/household/panelParts'
import { SECONDARY_BUTTON } from '@/components/visits/visitButtonStyles'
import { PRIMARY_BUTTON } from '@/components/traceability/traceButtons'
import { memberSubtitle } from '@/helpers/familyDisplay'
import { getInitials } from '@/helpers/visitsView'
import { availableUsersKey } from '@/hooks/householdKeys'
import { useDebouncedValue } from '@/hooks/useDebouncedValue'
import type { useFamilyActions } from '@/hooks/useFamilyActions'
import type { FamilyPermissions } from '@/hooks/useFamilyPermissions'
import type { AvailableUser, FamilyMember } from '@/types/index'

const SEARCH_DEBOUNCE_MS = 250
const CANDIDATES_LIMIT = 20
const CONFIRM_RESET_MS = 4000

type Actions = ReturnType<typeof useFamilyActions>

function Avatar({ name }: { name: string }) {
  return (
    <span
      aria-hidden="true"
      className="flex size-9 shrink-0 items-center justify-center rounded-full bg-selected text-xs font-semibold text-accent"
    >
      {getInitials(name) || '·'}
    </span>
  )
}

// ---------------------------------------------------------------------------------------------
// Un miembro, con "quitar" confirmado en el mismo lugar
// ---------------------------------------------------------------------------------------------

function MemberRow({
  member,
  isHead,
  canRemove,
  removing,
  canSetHead,
  settingHead,
  onRemove,
  onToggleHead,
}: {
  member: FamilyMember
  isHead: boolean
  canRemove: boolean
  removing: boolean
  /** `families.update`: puede cambiar quién es el titular. */
  canSetHead: boolean
  settingHead: boolean
  onRemove: (member: FamilyMember) => void
  onToggleHead: (member: FamilyMember, makeHead: boolean) => void
}) {
  const [armed, setArmed] = useState(false)

  useEffect(() => {
    if (!armed) return
    const timer = window.setTimeout(() => setArmed(false), CONFIRM_RESET_MS)
    return () => window.clearTimeout(timer)
  }, [armed])

  const subtitle = armed ? 'Conserva su cuenta. Se le avisa que ya no está en la familia.' : memberSubtitle(member)

  return (
    <li className="flex items-center gap-3 py-2 [&:not(:last-child)]:border-b [&:not(:last-child)]:border-hairline">
      <Avatar name={member.name} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-center gap-2">
          <b title={member.name} className="truncate text-sm font-semibold text-fg">
            {member.name}
          </b>
          {isHead ? (
            <span className="shrink-0 rounded-full bg-selected px-2 py-0.5 text-[11px] leading-4 font-semibold text-accent">Titular</span>
          ) : null}
        </span>
        {subtitle ? (
          <small title={subtitle} className={clsx('text-xs', armed ? 'leading-snug text-warning' : 'truncate text-fg-muted')}>
            {subtitle}
          </small>
        ) : null}
        {canSetHead && !armed ? (
          <button
            type="button"
            disabled={settingHead}
            onClick={() => onToggleHead(member, !isHead)}
            aria-label={isHead ? `Quitar a ${member.name} como titular` : `Hacer titular a ${member.name}`}
            className="mt-0.5 min-h-8 self-start text-xs font-semibold text-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-50"
          >
            {settingHead ? 'Guardando…' : isHead ? 'Quitar como titular' : 'Hacer titular'}
          </button>
        ) : null}
      </span>
      {canRemove ? (
        <button
          type="button"
          disabled={removing}
          aria-label={armed ? `Confirmar: quitar a ${member.name}` : `Quitar a ${member.name}`}
          onClick={() => {
            if (!armed) {
              setArmed(true)
              return
            }
            setArmed(false)
            onRemove(member)
          }}
          onBlur={() => setArmed(false)}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && armed) {
              event.stopPropagation()
              setArmed(false)
            }
          }}
          className={clsx(
            'flex shrink-0 items-center justify-center rounded-xl text-sm font-semibold transition-[background-color,color,scale] duration-150 ease-(--ease-out) active:scale-[0.97] motion-reduce:transition-none motion-reduce:active:scale-100',
            'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-50',
            armed
              ? 'min-h-11 bg-warning px-4 text-surface pointer-fine:hover:opacity-90'
              : 'size-11 text-fg-muted pointer-fine:hover:bg-surface-2 pointer-fine:hover:text-fg',
          )}
        >
          {armed ? (removing ? 'Quitando…' : 'Quitar') : <XMarkIcon aria-hidden="true" className="size-[18px]" />}
        </button>
      ) : null}
    </li>
  )
}

// ---------------------------------------------------------------------------------------------
// Agregar personas
// ---------------------------------------------------------------------------------------------

function AddMembers({ permissions, actions, onDone }: { permissions: FamilyPermissions; actions: Actions; onDone: () => void }) {
  const inputId = useId()
  const [search, setSearch] = useState('')
  const [selected, setSelected] = useState<ReadonlyArray<AvailableUser>>([])
  const query = useDebouncedValue(search.trim(), SEARCH_DEBOUNCE_MS)

  const candidates = useQuery({
    queryKey: availableUsersKey(query),
    queryFn: () => getAvailableUsers({ search: query || undefined, limit: CANDIDATES_LIMIT }),
  })
  const people = candidates.data ?? []
  const adding = actions.addMembers.isPending

  const add = (members: ReadonlyArray<AvailableUser>) => {
    if (members.length === 0 || adding) return
    actions.addMembers.mutate(
      members.map((member) => ({ id: member.id, name: member.name })),
      {
        onSuccess: () => {
          setSelected([])
          setSearch('')
        },
      },
    )
  }

  const toggle = (person: AvailableUser) =>
    setSelected((current) => (current.some((item) => item.id === person.id) ? current.filter((item) => item.id !== person.id) : [...current, person]))

  const placeholder = permissions.canSeeContacts ? 'Buscar por nombre, correo o RUT' : 'Buscar una persona sin familia'

  return (
    <div className="flex flex-col gap-2.5 rounded-2xl bg-surface-2/60 p-3">
      <label htmlFor={inputId} className="sr-only">
        Buscar una persona sin familia
      </label>
      <div className="relative">
        <MagnifyingGlassIcon aria-hidden="true" className="pointer-events-none absolute top-1/2 left-3 size-[18px] -translate-y-1/2 text-fg-muted" />
        <input
          id={inputId}
          type="search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder={placeholder}
          autoComplete="off"
          className="block h-11 w-full min-w-0 rounded-xl border border-border bg-surface pr-3 pl-10 text-base text-fg placeholder:text-fg-muted/70 focus-visible:border-accent focus-visible:ring-[3px] focus-visible:ring-selected focus-visible:outline-none lg:text-sm"
        />
      </div>

      {candidates.isLoading ? (
        <p role="status" className="py-3 text-center text-sm text-fg-muted">
          Buscando personas…
        </p>
      ) : candidates.isError ? (
        <p role="alert" className="py-2 text-center text-sm text-fg-muted">
          No pudimos buscar personas.{' '}
          <button type="button" onClick={() => void candidates.refetch()} className="min-h-11 font-semibold text-accent">
            Reintentar
          </button>
        </p>
      ) : people.length === 0 ? (
        <p className="py-3 text-center text-sm text-fg-muted">
          {query ? `Nadie sin familia coincide con "${query}".` : 'No hay personas sin familia en el condominio.'}
        </p>
      ) : (
        <ul aria-label="Personas sin familia">
          {people.map((person) => {
            const checked = selected.some((item) => item.id === person.id)
            const detail = person.email?.trim() || null
            return (
              <li key={person.id} className="flex items-center gap-2 [&:not(:last-child)]:border-b [&:not(:last-child)]:border-hairline">
                <label className="flex size-11 shrink-0 cursor-pointer items-center justify-center">
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={adding}
                    onChange={() => toggle(person)}
                    aria-label={`Elegir a ${person.name}`}
                    className="size-[18px] accent-(--color-brand)"
                  />
                </label>
                <Avatar name={person.name} />
                <span className="flex min-w-0 flex-1 flex-col py-1.5">
                  <b title={person.name} className="truncate text-sm font-semibold text-fg">
                    {person.name}
                  </b>
                  {detail ? (
                    <small title={detail} className="truncate text-xs text-fg-muted">
                      {detail}
                    </small>
                  ) : null}
                </span>
                <button
                  type="button"
                  disabled={adding}
                  aria-label={`Agregar a ${person.name}`}
                  onClick={() => add([person])}
                  className={clsx(SECONDARY_BUTTON, 'shrink-0 px-3 text-[13px]')}
                >
                  Agregar
                </button>
              </li>
            )
          })}
        </ul>
      )}

      {selected.length > 1 ? (
        <button type="button" disabled={adding} onClick={() => add(selected)} className={clsx(PRIMARY_BUTTON, 'w-full')}>
          {adding ? 'Agregando…' : `Agregar ${selected.length} personas`}
        </button>
      ) : null}

      <div className="flex items-start justify-between gap-3">
        <small className="text-xs leading-snug text-fg-muted">Solo aparecen personas del condominio que no están en otra familia.</small>
        <button type="button" onClick={onDone} className={clsx(ACCENT_LINK, 'shrink-0')}>
          Listo
        </button>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------------------------
// Sección
// ---------------------------------------------------------------------------------------------

interface FamilyMembersSectionProps {
  /** Los miembros cuando llegó el detalle; `undefined` mientras carga. */
  members: ReadonlyArray<FamilyMember> | undefined
  /** Cuántos hay según la lista, para dibujar el esqueleto del tamaño justo. */
  expectedCount: number
  permissions: FamilyPermissions
  actions: Actions
  /** No se agregan ni quitan miembros de una familia eliminada. */
  readOnly: boolean
  /** Titular del hogar según el detalle de la familia; `null` o ausente: sin titular. */
  headUserId?: string | null
}

export function FamilyMembersSection({ members, expectedCount, permissions, actions, readOnly, headUserId }: FamilyMembersSectionProps) {
  const canAdd = permissions.canAddMember && !readOnly
  const canRemove = permissions.canRemoveMember && !readOnly
  const [adding, setAdding] = useState(false)
  const isEmpty = members !== undefined && members.length === 0
  const showAdd = canAdd && (adding || isEmpty)
  const removingId = actions.removeMember.isPending ? actions.removeMember.variables?.id : undefined
  const canSetHead = permissions.canUpdate && !readOnly
  const settingHeadId = actions.setHead.isPending ? (actions.setHead.variables?.userId ?? headUserId ?? undefined) : undefined

  let body: ReactNode
  if (members === undefined) {
    body = (
      <div role="status" aria-busy="true" className="flex flex-col gap-2 motion-safe:animate-pulse">
        <span className="sr-only">Cargando los miembros</span>
        {Array.from({ length: Math.min(Math.max(expectedCount, 1), 4) }, (_unused, slot) => (
          <span key={slot} aria-hidden="true" className="h-12 rounded-lg bg-surface-2" />
        ))}
      </div>
    )
  } else if (members.length === 0) {
    body = <p className="text-sm text-fg-muted">Esta familia aún no tiene personas.</p>
  } else {
    body = (
      <ul aria-label="Miembros de la familia">
        {members.map((member) => (
          <MemberRow
            key={member.id}
            member={member}
            isHead={member.isHead === true || member.id === headUserId}
            canRemove={canRemove}
            removing={removingId === member.id}
            canSetHead={canSetHead}
            settingHead={settingHeadId === member.id}
            onRemove={(person) => actions.removeMember.mutate({ id: person.id, name: person.name })}
            onToggleHead={(person, makeHead) => actions.setHead.mutate({ userId: makeHead ? person.id : null, name: person.name })}
          />
        ))}
      </ul>
    )
  }

  return (
    <section aria-labelledby="family-members-title" className="flex flex-col gap-2">
      <div className="flex min-h-8 items-center justify-between gap-3">
        <h3 id="family-members-title" className={SECTION_TITLE}>
          Miembros
        </h3>
        {canAdd && !showAdd ? (
          <button type="button" className={ACCENT_LINK} onClick={() => setAdding(true)}>
            Agregar
            <ChevronRightIcon aria-hidden="true" className="size-3.5" />
          </button>
        ) : null}
      </div>
      {body}
      {showAdd ? <AddMembers permissions={permissions} actions={actions} onDone={() => setAdding(false)} /> : null}
    </section>
  )
}
