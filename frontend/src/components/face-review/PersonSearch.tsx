import { MagnifyingGlassIcon } from '@heroicons/react/24/outline'
import clsx from 'clsx'
import { useEffect, useId, useState, type KeyboardEvent, type RefObject } from 'react'
import { SECONDARY_BUTTON } from '@/components/visits/visitButtonStyles'
import { canSearchPeople, describeReviewPerson, normalizePeopleSearch, peopleSearchHint } from '@/helpers/faceReview'
import { PEOPLE_SEARCH } from '@/helpers/faceReviewMessages'
import { DETAIL, SEARCH } from '@/helpers/faceReviewViewText'
import { friendlyErrorMessage } from '@/helpers/friendlyError'
import { getInitials } from '@/helpers/visitsView'
import { useDebouncedValue } from '@/hooks/useDebouncedValue'
import { useFaceReviewPeople } from '@/hooks/useFaceReview'
import type { FaceReviewPerson } from '@/types/faceReview'

/** Pausa entre la última tecla y la consulta (el servidor limita las lecturas: no se consulta en cada tecla). */
export const PEOPLE_SEARCH_DEBOUNCE_MS = 350

function Avatar({ name }: { name: string }) {
  return (
    <span aria-hidden="true" className="flex size-10 shrink-0 items-center justify-center rounded-full bg-selected text-xs font-semibold text-accent">
      {getInitials(name)}
    </span>
  )
}

interface PersonSearchProps {
  organizationId?: string
  selected: FaceReviewPerson | null
  onSelect: (person: FaceReviewPerson) => void
  onClear: () => void
  inputRef: RefObject<HTMLInputElement | null>
  disabled?: boolean
}

/** Buscador de personas registradas: nombre o casa, desde 2 letras, con pausa antes de consultar. */
export function PersonSearch({ organizationId, selected, onSelect, onClear, inputRef, disabled = false }: PersonSearchProps) {
  const [text, setText] = useState('')
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const listId = useId()
  const hintId = useId()
  const debounced = useDebouncedValue(text, PEOPLE_SEARCH_DEBOUNCE_MS)
  const people = useFaceReviewPeople(debounced, { organizationId, enabled: selected === null })

  const searchable = canSearchPeople(text)
  const settled = normalizePeopleSearch(text) === normalizePeopleSearch(debounced)
  const items = canSearchPeople(debounced) ? (people.data?.items ?? []) : []
  const hint = peopleSearchHint(text)
  const searching = searchable && (!settled || people.isFetching) && !people.isError
  const showList = open && searchable && selected === null
  // Se anuncia solo cuando la lista ya es la de lo escrito: no el conteo de una búsqueda anterior.
  const liveText = showList && !searching && !people.isError ? SEARCH.found(items.length) : ''

  useEffect(() => {
    setActive(0)
  }, [debounced])

  if (selected !== null) {
    const household = describeReviewPerson(selected)
    return (
      <div className="flex items-center gap-3 rounded-2xl border border-accent bg-selected p-3" data-testid="chosen-person">
        <Avatar name={selected.name} />
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="text-xs font-semibold tracking-wider text-fg-muted uppercase">{DETAIL.chosenPerson}</span>
          <b className="truncate text-[15px] font-semibold text-fg" title={selected.name}>
            {selected.name}
          </b>
          {household ? <small className="truncate text-[13px] text-fg-muted">{household}</small> : null}
        </div>
        <button
          type="button"
          disabled={disabled}
          onClick={() => {
            setText('')
            onClear()
            requestAnimationFrame(() => inputRef.current?.focus())
          }}
          className={SECONDARY_BUTTON}
        >
          {DETAIL.changePerson}
        </button>
      </div>
    )
  }

  const choose = (person: FaceReviewPerson) => {
    setOpen(false)
    setText('')
    onSelect(person)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown' && items.length > 0) {
      event.preventDefault()
      setOpen(true)
      setActive((index) => Math.min(items.length - 1, index + 1))
    } else if (event.key === 'ArrowUp' && items.length > 0) {
      event.preventDefault()
      setActive((index) => Math.max(0, index - 1))
    } else if (event.key === 'Enter' && showList && !searching && items[active]) {
      event.preventDefault()
      choose(items[active])
    } else if (event.key === 'Escape' && open) {
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
    }
  }

  return (
    <div className="relative flex flex-col gap-1.5">
      <label className="relative block">
        <span className="sr-only">{DETAIL.searchLabel}</span>
        <MagnifyingGlassIcon aria-hidden="true" className="pointer-events-none absolute top-1/2 left-3.5 size-5 -translate-y-1/2 text-fg-muted" />
        <input
          ref={inputRef}
          type="text"
          role="combobox"
          aria-expanded={showList}
          aria-controls={showList ? listId : undefined}
          aria-autocomplete="list"
          aria-activedescendant={showList && items[active] ? `${listId}-${items[active].userId}` : undefined}
          aria-describedby={hint ? hintId : undefined}
          autoComplete="off"
          maxLength={80}
          disabled={disabled}
          value={text}
          placeholder={SEARCH.placeholder}
          onChange={(event) => {
            setText(event.target.value)
            setOpen(true)
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => setOpen(false)}
          onKeyDown={onKeyDown}
          className="h-12 w-full rounded-xl border border-border bg-surface pr-3 pl-11 text-base text-fg outline-none placeholder:text-fg-muted focus:border-accent focus:ring-[3px] focus:ring-selected sm:text-sm"
        />
      </label>
      <p role="status" aria-live="polite" className="sr-only">
        {liveText}
      </p>
      {hint ? (
        <p id={hintId} className="text-[13px] text-fg-muted">
          {hint}
        </p>
      ) : null}
      {showList ? (
        <div
          onMouseDown={(event) => event.preventDefault()}
          className="absolute top-[52px] right-0 left-0 z-20 overflow-hidden rounded-2xl border border-border bg-surface shadow-card"
        >
          {people.isError ? (
            <div role="alert" className="flex flex-wrap items-center justify-between gap-3 p-3 text-sm text-fg">
              <span>{friendlyErrorMessage(people.error, PEOPLE_SEARCH.error)}</span>
              <button type="button" className={SECONDARY_BUTTON} onClick={() => void people.refetch()}>
                {SEARCH.retry}
              </button>
            </div>
          ) : searching && items.length === 0 ? (
            <p role="status" className="px-4 py-3 text-sm text-fg-muted">
              {SEARCH.searching}
            </p>
          ) : items.length === 0 ? (
            <p role="status" className="px-4 py-3 text-sm text-fg-muted">
              {PEOPLE_SEARCH.noResults}
            </p>
          ) : (
            <ul id={listId} role="listbox" aria-label={SEARCH.listLabel} aria-busy={searching || undefined} className={clsx('p-1.5', searching && 'opacity-60')}>
              {items.map((person, index) => {
                const household = describeReviewPerson(person)
                return (
                  <li
                    key={person.userId}
                    id={`${listId}-${person.userId}`}
                    role="option"
                    aria-selected={index === active}
                    onMouseEnter={() => setActive(index)}
                    onClick={() => choose(person)}
                    className={clsx('flex min-h-11 cursor-pointer items-center gap-3 rounded-xl px-3 py-2', index === active ? 'bg-selected' : 'pointer-fine:hover:bg-surface-2')}
                  >
                    <Avatar name={person.name} />
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate text-[15px] font-semibold text-fg">{person.name}</span>
                      {household ? <span className="truncate text-[13px] text-fg-muted">{household}</span> : null}
                    </span>
                  </li>
                )
              })}
            </ul>
          )}
          <p className="border-t border-hairline px-4 py-2.5 text-[13px] text-fg-muted">{SEARCH.onlyRegistered}</p>
        </div>
      ) : null}
    </div>
  )
}
