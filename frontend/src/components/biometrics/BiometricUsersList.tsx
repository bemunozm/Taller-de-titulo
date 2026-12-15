import { ViewfinderCircleIcon } from '@heroicons/react/24/outline'
import clsx from 'clsx'
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { EmptyState, ListSkeleton, LoadError } from '@/components/onboarding/OnboardingParts'
import { StatusChip } from '@/components/onboarding/StatusChip'
import { BottomSheet, BottomSheetBody, BottomSheetHeader } from '@/components/ui/BottomSheet'
import { ListDetailLayout } from '@/components/household/ListDetailLayout'
import { SECONDARY_BUTTON } from '@/components/visits/visitButtonStyles'
import { fieldClasses } from '@/components/visits/visitFieldUtils'
import {
  describeHousehold,
  describeRevokedNotice,
  describeRevokeEffect,
  describeRevokeQuestion,
  describeTakes,
  describeTakesShort,
  FACE_PAGE_PARAM,
  FACE_PERSON_PARAM,
  formatDayMonth,
  formatShortDate,
  organizationNameOf,
  REVOKE_REASON_HELP,
  REVOKE_REASON_MAX_LENGTH,
  readFacePage,
  rowKey,
  showsOrganization,
} from '@/helpers/biometricAdmin'
import { formatFullDate } from '@/helpers/faceProfile'
import { friendlyErrorMessage } from '@/helpers/friendlyError'
import { getInitials } from '@/helpers/visitsView'
import { useBiometricUserLookup } from '@/hooks/useBiometricUserLookup'
import { useBiometricUsers, useRevokeBiometricForUser } from '@/hooks/useBiometrics'
import { useIsDesktop } from '@/hooks/useMediaQuery'
import { usePermissions } from '@/hooks/usePermissions'
import { useUpdateSearchParams } from '@/hooks/useUpdateSearchParams'
import type { BiometricUserRow } from '@/types/biometrics'

const DANGER_SOLID = clsx(SECONDARY_BUTTON, 'border-transparent! bg-danger! text-bg! pointer-fine:hover:bg-danger/90!')
const DANGER_OUTLINE = clsx(SECONDARY_BUTTON, 'border-danger/50! text-danger!')

/** Columnas en PC (la primera es el avatar, también en el encabezado para que alineen); con el condominio visible se agrega una entre la persona y la fecha. */
const COLUMNS = '@[640px]:grid-cols-[40px_minmax(0,1.6fr)_104px_70px_112px]'
const COLUMNS_WITH_ORGANIZATION = '@[640px]:grid-cols-[40px_minmax(0,1.6fr)_minmax(0,1fr)_104px_70px_112px]'

function statusOf(row: BiometricUserRow) {
  return row.enrolled ? ({ tone: 'success', label: 'Completo' } as const) : ({ tone: 'warning', label: 'Incompleto' } as const)
}

function PersonAvatar({ name, size }: { name: string; size: 'md' | 'lg' }) {
  return (
    <span
      aria-hidden="true"
      className={clsx(
        'flex shrink-0 items-center justify-center rounded-full bg-selected font-semibold text-accent',
        size === 'lg' ? 'size-12 text-sm' : 'size-10 text-xs',
      )}
    >
      {getInitials(name)}
    </span>
  )
}

/**
 * "Registro de rostro" de Usuarios: las personas que autorizaron el registro de su rostro, con cuántas tomas
 * tienen y si está completo. Sin imágenes. Seleccionar una fila abre su detalle (panel a la derecha; en celular,
 * una hoja) con "Revocar el registro" y su confirmación. El estado vive en la URL: `?page=` y `?person=`.
 */
export function BiometricUsersList() {
  const { params, update } = useUpdateSearchParams()
  const isDesktop = useIsDesktop()
  const { isSuperAdmin } = usePermissions()
  const page = readFacePage(params)
  const selectedId = params.get(FACE_PERSON_PARAM)
  const query = useBiometricUsers(page)
  const revoke = useRevokeBiometricForUser()
  const [confirmingId, setConfirmingId] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const noticeRef = useRef<HTMLParagraphElement>(null)

  const data = query.data
  const items = data?.items ?? []
  const limit = data?.limit ?? 25
  const total = data?.total ?? 0
  const pageCount = Math.max(1, Math.ceil(total / limit))
  const settled = data !== undefined && !query.isPlaceholderData
  // `?person=` acepta la clave completa (persona y condominio) o solo el id de la persona (enlaces desde otras vistas).
  const matchesSelection = (row: BiometricUserRow) => rowKey(row) === selectedId || row.userId === selectedId
  const onPage = items.find((row) => rowKey(row) === selectedId) ?? items.find((row) => row.userId === selectedId) ?? null
  // Una persona que no está en esta página (p. ej. el enlace desde Duplicados) se consulta por su id, esté en la página que esté.
  const lookupUserId = selectedId === null ? null : (selectedId.split('.')[0] ?? null)
  const lookup = useBiometricUserLookup(lookupUserId, settled && onPage === null)
  const found = lookup.data?.items.find((row) => rowKey(row) === selectedId) ?? lookup.data?.items.find(matchesSelection) ?? null
  const selected = onPage ?? found
  const selectedKey = selected ? rowKey(selected) : null
  const withOrganization = showsOrganization(items, isSuperAdmin)

  // Si tampoco la trae la consulta por id (persona ya revocada o un enlace viejo), no queda un panel vacío: se avisa y el
  // parámetro se conserva hasta que se cierre el aviso.
  const missingPerson = settled && selectedId !== null && selected === null && !lookup.isPending

  // Si al revocar se vació la última página, se vuelve a la que sí tiene filas.
  useEffect(() => {
    if (settled && items.length === 0 && total > 0 && page > 1) update({ [FACE_PAGE_PARAM]: page > pageCount ? String(pageCount) : String(page - 1) })
  }, [settled, items.length, total, page, pageCount, update])

  useEffect(() => {
    if (notice !== null) noticeRef.current?.focus()
  }, [notice])

  const select = (row: BiometricUserRow) => {
    revoke.reset()
    setNotice(null)
    setConfirmingId(null)
    update({ [FACE_PERSON_PARAM]: rowKey(row) })
  }
  const dismissMissing = () => update({ [FACE_PERSON_PARAM]: null })
  const closeDetail = () => {
    revoke.reset()
    setConfirmingId(null)
    update({ [FACE_PERSON_PARAM]: null })
  }
  const goToPage = (next: number) => {
    revoke.reset()
    setConfirmingId(null)
    setNotice(null)
    update({ [FACE_PAGE_PARAM]: next > 1 ? String(next) : null, [FACE_PERSON_PARAM]: null })
  }
  const confirmRevoke = (row: BiometricUserRow, reason: string) => {
    revoke.mutate(
      { userId: row.userId, reason: reason.trim() === '' ? undefined : reason, organizationId: row.organization?.id },
      {
        onSuccess: (result) => {
          setConfirmingId(null)
          setNotice(describeRevokedNotice(row.name, result.purgedEnrollments))
          update({ [FACE_PERSON_PARAM]: null })
        },
      },
    )
  }

  let content: ReactNode
  if (query.isLoading) {
    content = <ListSkeleton label="Cargando el registro de rostro" rows={4} />
  } else if (query.isError || data === undefined) {
    content = <LoadError message={friendlyErrorMessage(query.error, 'No pudimos cargar la lista.')} onRetry={() => void query.refetch()} />
  } else if (items.length === 0 && total === 0) {
    content = (
      <EmptyState icon={ViewfinderCircleIcon} title="Nadie ha autorizado el registro de su rostro todavía.">
        Cuando alguien lo autorice desde su perfil, aparecerá aquí.
      </EmptyState>
    )
  } else {
    content = (
      <div className="@container rounded-[22px] border border-hairline bg-surface p-1.5 shadow-card @[640px]:p-2">
        <div aria-hidden="true" className={clsx('hidden gap-x-3 px-4 pt-3 pb-2 text-[11px] font-semibold tracking-wider text-fg-muted uppercase @[640px]:grid', withOrganization ? COLUMNS_WITH_ORGANIZATION : COLUMNS)}>
          <span />
          <span>Persona</span>
          {withOrganization ? <span>Condominio</span> : null}
          <span>Autorizó el</span>
          <span>Tomas</span>
          <span>Estado</span>
        </div>
        <ul aria-label="Personas con registro de rostro" aria-busy={query.isPlaceholderData || undefined} className={clsx('transition-opacity duration-150 motion-reduce:transition-none', query.isPlaceholderData && 'opacity-55')} inert={query.isPlaceholderData || undefined}>
          {items.map((row) => (
            <PersonRow key={rowKey(row)} row={row} selected={rowKey(row) === selectedKey} withOrganization={withOrganization} onSelect={() => select(row)} />
          ))}
        </ul>
        <div className="flex min-h-11 flex-wrap items-center justify-between gap-3 px-3.5 pt-3 pb-2">
          <p className="text-xs text-fg-muted" aria-live="polite">
            Mostrando {items.length} de {total} {total === 1 ? 'persona' : 'personas'}
          </p>
          {pageCount > 1 ? (
            <div className="flex items-center gap-2">
              <button type="button" className={SECONDARY_BUTTON} disabled={page <= 1 || query.isPlaceholderData} onClick={() => goToPage(page - 1)}>
                Anterior
              </button>
              <button type="button" className={SECONDARY_BUTTON} disabled={page >= pageCount || query.isPlaceholderData} onClick={() => goToPage(page + 1)}>
                Siguiente
              </button>
            </div>
          ) : null}
        </div>
      </div>
    )
  }

  const renderDetail = (row: BiometricUserRow, inSheet: boolean) => (
    <PersonDetail
      key={rowKey(row)}
      row={row}
      withOrganization={withOrganization}
      confirming={confirmingId === rowKey(row)}
      pending={revoke.isPending}
      error={revoke.isError ? friendlyErrorMessage(revoke.error, 'No pudimos revocar el registro. Inténtalo de nuevo.') : null}
      inSheet={inSheet}
      onAskRevoke={() => {
        revoke.reset()
        setConfirmingId(rowKey(row))
      }}
      onCancelRevoke={() => {
        revoke.reset()
        setConfirmingId(null)
      }}
      onConfirm={(reason) => confirmRevoke(row, reason)}
    />
  )

  return (
    <section aria-label="Registro de rostro" className="flex flex-col gap-5">
      <div className="flex flex-col gap-1">
        <h2 className="text-xl font-semibold tracking-[-0.01em] text-fg">Registro de rostro</h2>
        <p className="text-[15px] text-fg-muted">Personas que autorizaron el registro. No se muestran imágenes.</p>
      </div>

      <p ref={noticeRef} role="status" tabIndex={-1} className="rounded-xl bg-success/12 px-4 py-3 text-sm font-semibold text-success outline-none empty:hidden">
        {notice}
      </p>

      {missingPerson ? (
        <div role="status" className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-xl bg-warning/12 py-1 pr-1.5 pl-4 text-sm text-fg">
          <span className="py-1.5">No encontramos a esa persona en esta página de la lista.</span>
          <button type="button" className={SECONDARY_BUTTON} onClick={dismissMissing}>
            Cerrar aviso
          </button>
        </div>
      ) : null}

      <ListDetailLayout list={content} detail={isDesktop && selected !== null ? renderDetail(selected, false) : null} placeholder="Elige una persona para ver su detalle." isDesktop={isDesktop} />

      {!isDesktop && selected !== null ? (
        <BottomSheet open onClose={closeDetail} dismissible={!revoke.isPending}>
          <BottomSheetHeader title={selected.name} hideTitle closeLabel="Cerrar el detalle" />
          <BottomSheetBody safeArea>
            {renderDetail(selected, true)}
          </BottomSheetBody>
        </BottomSheet>
      ) : null}
    </section>
  )
}

interface PersonRowProps {
  row: BiometricUserRow
  selected: boolean
  withOrganization: boolean
  onSelect: () => void
}

function PersonRow({ row, selected, withOrganization, onSelect }: PersonRowProps) {
  const status = statusOf(row)
  const takes = describeTakes(row.activePoses)
  const date = formatShortDate(row.consentGrantedAt)
  const dayMonth = formatDayMonth(row.consentGrantedAt)
  const household = describeHousehold(row)
  const organization = withOrganization ? organizationNameOf(row) : null

  return (
    <li className={clsx('flex items-center gap-1 rounded-[14px] [&:not(:last-child)]:border-b [&:not(:last-child)]:border-hairline', selected ? 'bg-selected ring-1 ring-accent ring-inset' : 'pointer-fine:hover:bg-surface-2/60')}>
      <button
        type="button"
        data-row-id={row.userId}
        aria-pressed={selected}
        aria-label={`${row.name}, ${household}${organization ? `, ${organization}` : ''}, autorizó el ${date}, ${takes} tomas, ${status.label}`}
        onClick={onSelect}
        className={clsx(
          'grid min-h-[68px] min-w-0 flex-1 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 rounded-[14px] px-3 py-2.5 text-left',
          withOrganization ? COLUMNS_WITH_ORGANIZATION : COLUMNS,
          '@[640px]:px-4',
          'transition-[scale] duration-150 ease-(--ease-out) active:scale-[0.99] motion-reduce:transition-none motion-reduce:active:scale-100',
          'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent',
        )}
      >
        <PersonAvatar name={row.name} size="md" />
        <span className="flex min-w-0 flex-col gap-0.5">
          <b className="truncate text-[15px] font-semibold text-fg" title={row.name}>
            {row.name}
          </b>
          <small className="line-clamp-2 text-[13px] break-words text-fg-muted" title={household}>
            {household}
          </small>
          {organization ? (
            <small className="line-clamp-2 text-[13px] break-words text-fg-muted @[640px]:hidden" title={organization}>
              {organization}
            </small>
          ) : null}
          <small className="truncate text-[13px] text-fg-muted @[640px]:hidden">
            {describeTakesShort(row.activePoses)} tomas · {dayMonth}
          </small>
        </span>
        {withOrganization ? (
          <span className="hidden text-sm break-words text-fg @[640px]:line-clamp-2" title={organization ?? undefined}>
            {organization ?? 'Sin dato'}
          </span>
        ) : null}
        <span className="hidden text-sm text-fg @[640px]:block">{date}</span>
        <span className="hidden text-sm text-fg tabular-nums @[640px]:block">{takes}</span>
        <span className="justify-self-end @[640px]:justify-self-start">
          <StatusChip tone={status.tone}>{status.label}</StatusChip>
        </span>
      </button>
    </li>
  )
}

interface PersonDetailProps {
  row: BiometricUserRow
  withOrganization: boolean
  confirming: boolean
  pending: boolean
  error: string | null
  inSheet: boolean
  onAskRevoke: () => void
  onCancelRevoke: () => void
  onConfirm: (reason: string) => void
}

function PersonDetail({ row, withOrganization, confirming, pending, error, inSheet, onAskRevoke, onCancelRevoke, onConfirm }: PersonDetailProps) {
  const status = statusOf(row)
  const organization = withOrganization ? organizationNameOf(row) : null
  const reasonId = useId()
  const helpId = useId()
  const [reason, setReason] = useState('')
  const questionRef = useRef<HTMLHeadingElement>(null)
  const askRef = useRef<HTMLButtonElement>(null)
  const wasConfirming = useRef(false)

  useEffect(() => {
    if (confirming) questionRef.current?.focus()
    else if (wasConfirming.current) askRef.current?.focus()
    wasConfirming.current = confirming
  }, [confirming])

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (!pending) onConfirm(reason)
  }

  return (
    <aside aria-label={`Detalle de ${row.name}`} className={clsx('flex flex-col overflow-hidden', !inSheet && 'rounded-[22px] border border-hairline bg-surface shadow-card')}>
      <div className={clsx('flex flex-col gap-5', inSheet ? 'pb-4' : 'p-5.5')}>
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3.5">
            <PersonAvatar name={row.name} size="lg" />
            <h3 className="min-w-0 text-lg leading-snug font-semibold break-words text-fg [display:-webkit-box] [-webkit-box-orient:vertical] [-webkit-line-clamp:2] overflow-hidden" title={row.name}>
              {row.name}
            </h3>
          </div>
          <StatusChip tone={status.tone}>{status.label}</StatusChip>
        </div>
        <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2.5 text-[15px]">
          <dt className="text-fg-muted">Hogar</dt>
          <dd className="font-medium break-words text-fg">{describeHousehold(row)}</dd>
          {organization ? (
            <>
              <dt className="text-fg-muted">Condominio</dt>
              <dd className="font-medium break-words text-fg">{organization}</dd>
            </>
          ) : null}
          <dt className="text-fg-muted">Autorizó el</dt>
          <dd className="font-medium text-fg">{formatFullDate(row.consentGrantedAt) ?? 'Sin fecha'}</dd>
          <dt className="text-fg-muted">Tomas activas</dt>
          <dd className="font-medium text-fg">{describeTakes(row.activePoses)}</dd>
          <dt className="text-fg-muted">Estado</dt>
          <dd className="font-medium text-fg">{status.label}</dd>
        </dl>
        {confirming ? null : (
          <div>
            <button ref={askRef} type="button" onClick={onAskRevoke} className={DANGER_OUTLINE}>
              Revocar el registro
            </button>
          </div>
        )}
      </div>

      {confirming ? (
        <form onSubmit={submit} className={clsx('flex flex-col gap-3.5 bg-selected', inSheet ? 'rounded-2xl p-4' : 'border-t border-hairline px-5.5 py-4')}>
          <div className="flex flex-col gap-1">
            <h4 ref={questionRef} tabIndex={-1} className="text-[15px] font-semibold text-fg outline-none">
              {describeRevokeQuestion(row.name, organization)}
            </h4>
            <p className="text-sm leading-relaxed text-fg-muted">
              {describeRevokeEffect(row.activePoses)} La persona puede volver a registrarse. Queda anotado en la auditoría.
            </p>
          </div>
          <div className="flex flex-col gap-1.5">
            <label htmlFor={reasonId} className="text-xs font-semibold tracking-wider text-fg-muted uppercase">
              Motivo (opcional)
            </label>
            <input
              id={reasonId}
              type="text"
              value={reason}
              maxLength={REVOKE_REASON_MAX_LENGTH}
              autoComplete="off"
              disabled={pending}
              onChange={(event) => setReason(event.target.value)}
              aria-describedby={helpId}
              className={fieldClasses(false)}
            />
            <p id={helpId} className="text-[13px] text-fg-muted">
              {REVOKE_REASON_HELP}
            </p>
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" onClick={onCancelRevoke} disabled={pending} className={SECONDARY_BUTTON}>
              Volver
            </button>
            <button type="submit" disabled={pending} className={DANGER_SOLID}>
              {pending ? 'Revocando…' : 'Sí, revocar'}
            </button>
          </div>
          <p role="status" className="text-sm font-medium text-danger empty:hidden">
            {error}
          </p>
        </form>
      ) : null}
    </aside>
  )
}
