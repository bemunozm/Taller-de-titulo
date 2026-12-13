import { Popover, PopoverButton, PopoverPanel } from '@headlessui/react'
import { ChevronDownIcon, LinkIcon, MagnifyingGlassIcon, UsersIcon } from '@heroicons/react/24/outline'
import clsx from 'clsx'
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { RefreshNotice } from '@/components/face-review/RefreshNotice'
import { EmptyState, ListSkeleton, LoadError } from '@/components/onboarding/OnboardingParts'
import { StatusChip } from '@/components/onboarding/StatusChip'
import { Button } from '@/components/ui/Button'
import { BRAND_BUTTON_FIT, SECONDARY_BUTTON } from '@/components/visits/visitButtonStyles'
import { FACE_PERSON_PARAM, FACE_VIEW_VALUE, USERS_VIEW_PARAM } from '@/helpers/biometricAdmin'
import { describeReviewPerson, duplicatePairHouseholds, duplicatesNotices, formatSimilarity } from '@/helpers/faceReview'
import { SIMILARITY_OPTIONS, loadErrorMessage } from '@/helpers/faceReviewView'
import { DUPLICATES } from '@/helpers/faceReviewViewText'
import { getInitials } from '@/helpers/visitsView'
import { useFaceDuplicates } from '@/hooks/useFaceReview'
import { FACE_DUPLICATES_DEFAULT_SIMILARITY, type FaceDuplicateAccount, type FaceDuplicatePair } from '@/types/faceReview'

const CARD = 'rounded-[22px] border border-hairline bg-surface shadow-card'
const COLUMNS = 'lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_96px_auto]'

function percentLabel(value: number): string {
  return `${Math.round(value * 100)}\u00a0%`
}

function Account({ account }: { account: FaceDuplicateAccount }) {
  const household = describeReviewPerson(account) ?? DUPLICATES.noHousehold
  return (
    <div className="flex min-w-0 items-center gap-3">
      <span aria-hidden="true" className="flex size-10 shrink-0 items-center justify-center rounded-full bg-selected text-xs font-semibold text-accent">
        {getInitials(account.name)}
      </span>
      <span className="flex min-w-0 flex-col">
        <b className="truncate text-[15px] font-semibold text-fg" title={account.name}>
          {account.name}
        </b>
        <small className="truncate text-[13px] text-fg-muted" title={household}>
          {household}
        </small>
      </span>
    </div>
  )
}

function facePath(account: FaceDuplicateAccount, organizationId: string | undefined): string {
  const person = organizationId ? `${account.id}.${organizationId}` : account.id
  const search = new URLSearchParams({ [USERS_VIEW_PARAM]: FACE_VIEW_VALUE, [FACE_PERSON_PARAM]: person })
  return `/settings/users?${search.toString()}`
}

const LINK_CLASS =
  'flex min-h-11 items-center rounded-xl px-3 text-sm font-medium text-fg focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent pointer-fine:hover:bg-surface-2'

function ViewMenu({ pair, organizationId }: { pair: FaceDuplicatePair; organizationId: string | undefined }) {
  return (
    <Popover className="relative max-lg:w-full">
      <PopoverButton className={clsx(SECONDARY_BUTTON, 'max-lg:w-full')}>
        {DUPLICATES.viewIn}
        <ChevronDownIcon aria-hidden="true" className="size-4" />
      </PopoverButton>
      <PopoverPanel anchor="bottom end" className="z-30 mt-1 w-72 max-w-[calc(100vw-2rem)] rounded-2xl border border-border bg-surface p-1.5 shadow-card [--anchor-gap:4px]">
        {[pair.a, pair.b].map((account) => (
          <Link key={account.id} to={facePath(account, organizationId)} className={LINK_CLASS}>
            <span className="truncate">{DUPLICATES.viewPerson(account.name)}</span>
          </Link>
        ))}
      </PopoverPanel>
    </Popover>
  )
}

interface FaceReviewDuplicatesProps {
  organizationId?: string
  minSimilarity: number
  /** Puede abrir "Registro de rostro" de Usuarios (permisos `biometrics.manage`, `users.read` y `users.update`). */
  canOpenFaceRegistry: boolean
  onApply: (value: number) => void
}

/**
 * Pestaña "Duplicados": cuentas distintas con rostros registrados muy parecidos. Sin imágenes. La búsqueda es cara y el
 * servidor la limita a 6 por minuto: no corre sola al abrir la pestaña ni al mover el control, solo al pulsar Buscar.
 */
export function FaceReviewDuplicates({ organizationId, minSimilarity, canOpenFaceRegistry, onApply }: FaceReviewDuplicatesProps) {
  const [draft, setDraft] = useState(minSimilarity)
  // Lo que se buscó (no el de la URL, que cambia un instante después): `null` hasta pulsar Buscar.
  const [applied, setApplied] = useState<number | null>(null)
  useEffect(() => setDraft(minSimilarity), [minSimilarity])
  const query = useFaceDuplicates({ minSimilarity: applied ?? minSimilarity, organizationId }, { enabled: applied !== null })
  const data = query.data

  const search = () => {
    if (applied !== null && Math.abs(draft - applied) < 0.0001) {
      void query.refetch()
      return
    }
    setApplied(draft)
    if (Math.abs(draft - minSimilarity) > 0.0001) onApply(draft)
  }

  const control = (
    <div className="flex flex-wrap items-end gap-2">
      <label className="flex flex-col gap-1.5 text-sm font-semibold text-fg sm:items-end">
        {DUPLICATES.minLabel}
        <span className="relative inline-flex h-11 items-center rounded-xl bg-surface ring-1 ring-border ring-inset pr-9 pl-3.5 focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-accent">
          <select value={String(draft)} onChange={(event) => setDraft(Number(event.target.value))} className="h-full cursor-pointer appearance-none bg-transparent pr-2 text-base font-medium text-fg outline-none sm:text-sm">
            {SIMILARITY_OPTIONS.map((option) => (
              <option key={option} value={String(option)}>
                {percentLabel(option)}
                {Math.abs(option - FACE_DUPLICATES_DEFAULT_SIMILARITY) < 0.0001 ? ` ${DUPLICATES.defaultTag}` : ''}
              </option>
            ))}
          </select>
          <ChevronDownIcon aria-hidden="true" className="pointer-events-none absolute right-3 size-4 text-fg-muted" />
        </span>
      </label>
      <Button color="brand" className={BRAND_BUTTON_FIT} disabled={query.isFetching} onClick={search}>
        <MagnifyingGlassIcon aria-hidden="true" className="size-4" />
        {query.isFetching ? DUPLICATES.searching : DUPLICATES.search}
      </Button>
    </div>
  )

  const notices = data === undefined ? [] : duplicatesNotices(data)
  const noticeBlock =
    notices.length > 0 ? (
      <div className="flex flex-col gap-1.5">
        {notices.map((notice) => (
          <p key={notice} role="status" className="text-sm font-medium text-fg">
            {notice}
          </p>
        ))}
      </div>
    ) : null

  let content
  if (query.isLoading) {
    content = <ListSkeleton label={DUPLICATES.loading} rows={4} />
  } else if (data === undefined && query.isError) {
    content = <LoadError message={loadErrorMessage(query.error, DUPLICATES.loadError)} onRetry={() => void query.refetch()} />
  } else if (data === undefined) {
    content = (
      <div className={CARD}>
        <EmptyState icon={MagnifyingGlassIcon} title={DUPLICATES.idleTitle}>
          {DUPLICATES.idleBody}
        </EmptyState>
      </div>
    )
  } else if (data.items.length === 0) {
    content = (
      <div className={CARD}>
        <EmptyState icon={UsersIcon} title={DUPLICATES.emptyTitle}>
          {DUPLICATES.emptyBody}
        </EmptyState>
        {noticeBlock ? <div className="border-t border-hairline px-5 py-4">{noticeBlock}</div> : null}
      </div>
    )
  } else {
    content = (
      <div className={clsx(CARD, 'overflow-hidden')}>
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline px-5 py-4">
          <h3 className="text-sm font-semibold text-fg">{DUPLICATES.pairs(data.items.length)}</h3>
          <p className="text-xs text-fg-muted">{DUPLICATES.order}</p>
        </div>
        <div aria-hidden="true" className={clsx('hidden gap-x-4 px-5 pt-3 pb-2 text-[11px] font-semibold tracking-wider text-fg-muted uppercase lg:grid', COLUMNS)}>
          <span>{DUPLICATES.account}</span>
          <span>{DUPLICATES.other}</span>
          <span>{DUPLICATES.similarity}</span>
          <span />
        </div>
        <ul aria-label={DUPLICATES.title} aria-busy={query.isFetching || undefined} className={clsx('transition-opacity duration-150 motion-reduce:transition-none', query.isFetching && 'opacity-60')}>
          {data.items.map((pair) => {
            const { sameHousehold } = duplicatePairHouseholds(pair)
            return (
              <li key={`${pair.a.id}.${pair.b.id}`} className={clsx('grid items-center gap-x-4 gap-y-3 border-t border-hairline px-5 py-4 first:border-t-0 lg:py-3.5', COLUMNS)}>
                <Account account={pair.a} />
                <div className="flex min-w-0 items-center gap-2">
                  <LinkIcon aria-hidden="true" className="size-4 shrink-0 text-fg-muted max-lg:hidden" />
                  <Account account={pair.b} />
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[15px] font-semibold text-fg tabular-nums">
                    <span className="sr-only">{DUPLICATES.similarity}: </span>
                    {formatSimilarity(pair.similarity)}
                  </span>
                  {sameHousehold ? <StatusChip tone="accent">{DUPLICATES.sameHousehold}</StatusChip> : null}
                </div>
                {canOpenFaceRegistry ? <ViewMenu pair={pair} organizationId={organizationId} /> : <span />}
              </li>
            )
          })}
        </ul>
        <div className="flex flex-col gap-1.5 border-t border-hairline px-5 py-4">
          {noticeBlock}
          <p className="text-xs leading-snug text-fg-muted">{DUPLICATES.footnote}</p>
        </div>
      </div>
    )
  }

  return (
    <section aria-label="Duplicados" className="flex flex-col gap-5">
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div className="flex max-w-2xl flex-col gap-1">
          <h2 className="text-xl font-semibold tracking-[-0.01em] text-fg">{DUPLICATES.title}</h2>
          <p className="text-[15px] leading-relaxed text-fg-muted">{DUPLICATES.body}</p>
        </div>
        {control}
      </div>
      {query.isError && data !== undefined ? <RefreshNotice error={query.error} fetching={query.isFetching} onRetry={() => void query.refetch()} /> : null}
      {content}
    </section>
  )
}
