import { ExclamationCircleIcon, MagnifyingGlassIcon } from '@heroicons/react/24/outline'
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { useEffect, useMemo, useState } from 'react'
import { toast } from 'react-toastify'
import { listFamilies, updateFamily } from '@/api/FamilyAPI'
import { PersonAvatars } from '@/components/household/PersonAvatars'
import { BottomSheet, BottomSheetBody, BottomSheetFooter, BottomSheetHeader } from '@/components/ui/BottomSheet'
import { SECONDARY_BUTTON } from '@/components/visits/visitButtonStyles'
import { describePeople, unitTitle } from '@/helpers/unitDisplay'
import { useDebouncedValue } from '@/hooks/useDebouncedValue'
import { invalidateHousehold } from '@/hooks/householdKeys'
import { fieldClasses } from '@/components/visits/visitFieldUtils'
import type { FamilyListItem, UnitListItem } from '@/types/index'

const SEARCH_DEBOUNCE_MS = 250
const CANDIDATES_LIMIT = 50

interface AssignFamilySheetProps {
  /** Unidad a la que se le asigna una familia; `null` cierra. */
  unit: UnitListItem | null
  onClose: () => void
}

/** Asignar a una unidad libre una familia que ya existe y no tiene unidad. */
export function AssignFamilySheet({ unit, onClose }: AssignFamilySheetProps) {
  const [shown, setShown] = useState(unit)
  if (unit && unit !== shown) setShown(unit)

  return (
    <BottomSheet
      open={unit !== null}
      onClose={onClose}
      size="lg"
      desktopSurface="surface"
      spacious
      mobileLayout="fullscreen"
      initialFocus="first-control"
    >
      {shown ? <AssignFamilyBody key={shown.id} unit={shown} onClose={onClose} /> : null}
    </BottomSheet>
  )
}

function AssignFamilyBody({ unit, onClose }: { unit: UnitListItem; onClose: () => void }) {
  const queryClient = useQueryClient()
  const [search, setSearch] = useState('')
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const query = useDebouncedValue(search.trim(), SEARCH_DEBOUNCE_MS)

  // El servidor no filtra por "activa": `without-unit` incluye las desactivadas. Se pide por páginas y se ofrecen solo
  // las activas; si una página trae solo desactivadas se sigue con la siguiente, y "Ver más" pide más.
  const candidates = useInfiniteQuery({
    queryKey: ['families', 'without-unit', query],
    initialPageParam: 1,
    queryFn: ({ pageParam }) => listFamilies({ status: 'without-unit', search: query || undefined, limit: CANDIDATES_LIMIT, page: pageParam }),
    getNextPageParam: (lastPage, pages) => {
      const loaded = pages.reduce((count, page) => count + page.items.length, 0)
      return lastPage.items.length > 0 && loaded < lastPage.total ? lastPage.page + 1 : undefined
    },
  })
  const families = useMemo(
    () => (candidates.data?.pages ?? []).flatMap((page) => page.items).filter((family) => family.active),
    [candidates.data],
  )
  const { hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage } = candidates
  useEffect(() => {
    if (families.length === 0 && hasNextPage && !isFetchingNextPage && !isFetchNextPageError) void fetchNextPage()
  }, [families.length, hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage])

  const assign = useMutation({
    mutationFn: (family: FamilyListItem) => updateFamily({ id: family.id, formData: { unitId: unit.id } }),
    onSuccess: (_family, family) => {
      toast.success(`${family.name} ahora vive en ${unitTitle(unit)}.`)
      onClose()
    },
    onError: (error) => setErrorMessage(error.message),
    onSettled: () => invalidateHousehold(queryClient),
  })

  return (
    <>
      <BottomSheetHeader title="Asignar una familia" description={`Elige quién vive en ${unitTitle(unit)}.`} />
      <BottomSheetBody className="flex flex-col gap-3 pt-1">
        <label className="relative block">
          <span className="sr-only">Buscar una familia sin unidad</span>
          <MagnifyingGlassIcon aria-hidden="true" className="pointer-events-none absolute top-1/2 left-3.5 size-[18px] -translate-y-1/2 text-fg-muted" />
          <input
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Buscar una familia sin unidad"
            autoComplete="off"
            className={clsx(fieldClasses(false), 'pl-10')}
          />
        </label>

        {errorMessage ? (
          <p role="alert" className="flex items-start gap-2 rounded-xl bg-danger/10 px-3.5 py-3 text-[13px] leading-snug text-danger">
            <ExclamationCircleIcon aria-hidden="true" className="mt-px size-[18px] shrink-0" />
            {errorMessage}
          </p>
        ) : null}

        {candidates.isLoading ? (
          <p role="status" className="py-6 text-center text-sm text-fg-muted">
            Buscando familias…
          </p>
        ) : candidates.isError ? (
          <p role="alert" className="py-6 text-center text-sm text-fg-muted">
            No pudimos cargar las familias.{' '}
            <button type="button" onClick={() => void candidates.refetch()} className="min-h-11 font-semibold text-accent">
              Reintentar
            </button>
          </p>
        ) : families.length === 0 && (hasNextPage || isFetchingNextPage) ? (
          <p role="status" className="py-6 text-center text-sm text-fg-muted">
            Buscando familias…
          </p>
        ) : families.length === 0 ? (
          <p className="py-6 text-center text-sm text-fg-muted">
            {query ? `Ninguna familia sin unidad coincide con "${query}".` : 'No hay familias sin unidad. Puedes crear una nueva.'}
          </p>
        ) : (
          <ul aria-label="Familias sin unidad" className="flex flex-col">
            {families.map((family) => (
              <li key={family.id} className="flex items-center gap-3 border-b border-hairline py-2.5 last:border-b-0">
                <PersonAvatars people={family.memberPreview} total={family.memberCount} />
                <span className="flex min-w-0 flex-1 flex-col">
                  <b title={family.name} className="truncate text-sm font-semibold text-fg">
                    {family.name}
                  </b>
                  <small className="truncate text-xs text-fg-muted">{describePeople(family.memberCount)}</small>
                </span>
                <button
                  type="button"
                  disabled={assign.isPending}
                  onClick={() => {
                    setErrorMessage(null)
                    assign.mutate(family)
                  }}
                  aria-label={`Asignar a ${family.name}`}
                  className={clsx(SECONDARY_BUTTON, 'shrink-0')}
                >
                  Asignar
                </button>
              </li>
            ))}
          </ul>
        )}

        {families.length > 0 && hasNextPage ? (
          <button type="button" className={clsx(SECONDARY_BUTTON, 'self-center')} disabled={isFetchingNextPage} onClick={() => void fetchNextPage()}>
            {isFetchingNextPage ? 'Cargando…' : 'Ver más'}
          </button>
        ) : null}
      </BottomSheetBody>
      <BottomSheetFooter>
        <div className="flex gap-2.5 lg:justify-end">
          <button type="button" className={clsx(SECONDARY_BUTTON, 'flex-1 lg:flex-none')} onClick={onClose} disabled={assign.isPending}>
            Cancelar
          </button>
        </div>
      </BottomSheetFooter>
    </>
  )
}
