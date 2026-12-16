import {
  ArrowDownIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  CheckCircleIcon,
  ChevronDownIcon,
  ExclamationCircleIcon,
  EyeIcon,
  EyeSlashIcon,
  InformationCircleIcon,
  LockClosedIcon,
  PencilIcon,
  QuestionMarkCircleIcon,
  UsersIcon,
} from '@heroicons/react/24/outline'
import clsx from 'clsx'
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { CropFrame, PhotoStage } from '@/components/face-review/FaceReviewImages'
import { FaceReviewShots, type ShotScoresState } from '@/components/face-review/FaceReviewShots'
import { PersonSearch } from '@/components/face-review/PersonSearch'
import { StatusChip } from '@/components/onboarding/StatusChip'
import { Button } from '@/components/ui/Button'
import { BRAND_BUTTON_FIT, SECONDARY_BUTTON } from '@/components/visits/visitButtonStyles'
import {
  defaultFaceReviewDraft,
  describeReviewPerson,
  faceReviewImagePaths,
  faceReviewReasonLabel,
  formatSimilarity,
  isBlindReview,
  isProposalHidden,
  validateFaceReviewDraft,
} from '@/helpers/faceReview'
import type { FaceReviewDraft } from '@/helpers/faceReview'
import {
  canConfirmPerson,
  describeReviewOutcome,
  directionLabel,
  formatPassageDateLine,
  formatPassageMoment,
  formatPassageWhen,
  resolveShortcut,
  statusChipOf,
  type OutcomeNarrative,
  type OutcomeTone,
} from '@/helpers/faceReviewView'
import { DETAIL, QUEUE } from '@/helpers/faceReviewViewText'
import { friendlyErrorMessage } from '@/helpers/friendlyError'
import { getInitials } from '@/helpers/visitsView'
import { useAuthenticatedImage } from '@/hooks/useAuthenticatedImage'
import { useFaceReviewProposalDetail, useRevealFaceProposal, useReviewFacePassage } from '@/hooks/useFaceReview'
import { usePermissions } from '@/hooks/usePermissions'
import { SHEET_BODY_ATTRIBUTE } from '@/hooks/useSheetDrag'
import type { FaceReviewItem, FaceReviewOutcome, FaceReviewPerson, FaceReviewProposal, FaceReviewReason } from '@/types/faceReview'

/** Estado y título del paso, para la cabecera del panel (en el celular va dentro de la hoja). */
export function DetailHeading({ item, title }: { item: FaceReviewItem; title: string }) {
  const chip = statusChipOf(item)
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
      <span>{title}</span>
      <StatusChip tone={chip.tone} live>
        {chip.label}
      </StatusChip>
    </span>
  )
}

function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="inline-flex min-w-5 items-center justify-center rounded-md border border-border bg-surface px-1 text-[11px] font-semibold text-fg-muted">{children}</kbd>
}

function ShortcutHint({ text, parts }: { text: string; parts: ReadonlyArray<readonly [ReactNode, string]> }) {
  return (
    <p className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[13px] text-fg-muted max-lg:hidden">
      <span className="sr-only">{text}</span>
      {parts.map(([key, label], index) => (
        <span key={label} aria-hidden="true" className="inline-flex items-center gap-1.5">
          <Kbd>{key}</Kbd>
          {label}
          {index < parts.length - 1 ? <span className="pl-1.5 text-border">·</span> : null}
        </span>
      ))}
    </p>
  )
}

const HINT_FULL = [
  ['1', 'Confirmar'],
  ['2', 'No registrado'],
  ['3', 'No se distingue'],
  [<ArrowDownIcon key="d" className="size-3" />, 'Siguiente'],
] as const
const HINT_RESTRICTED = [
  ['3', 'Ir a No se distingue'],
  [<ArrowDownIcon key="d" className="size-3" />, 'Siguiente'],
] as const
const HINT_RESULT = [[<ArrowDownIcon key="d" className="size-3" />, 'Siguiente']] as const

const TONE: Record<OutcomeTone, { box: string; icon: typeof CheckCircleIcon; iconClass: string }> = {
  success: { box: 'bg-success/12', icon: CheckCircleIcon, iconClass: 'text-[color-mix(in_srgb,var(--c-success),black_20%)] dark:text-success' },
  warning: { box: 'bg-warning/12', icon: ExclamationCircleIcon, iconClass: 'text-warning' },
  neutral: { box: 'bg-surface-2', icon: InformationCircleIcon, iconClass: 'text-fg-muted' },
}

function OutcomeBlock({ narrative }: { narrative: OutcomeNarrative }) {
  const tone = TONE[narrative.tone]
  const Icon = tone.icon
  return (
    <div data-tone={narrative.tone} className={clsx('flex items-start gap-3 rounded-2xl p-4', tone.box)}>
      <Icon aria-hidden="true" className={clsx('size-7 shrink-0', tone.iconClass)} />
      <div className="flex min-w-0 flex-col gap-1">
        <h4 className="text-[15px] font-semibold text-fg">{narrative.title}</h4>
        {narrative.lines.map((line) => (
          <p key={line} className="text-sm leading-snug text-fg">
            {line}
          </p>
        ))}
        {narrative.footnote ? <p className="text-[13px] text-fg-muted">{narrative.footnote}</p> : null}
      </div>
    </div>
  )
}

function TechnicalDetails({ narrative }: { narrative: OutcomeNarrative }) {
  if (narrative.technicalRows.length === 0 && narrative.technicalSummary === null) return null
  return (
    <details className="group border-y border-hairline">
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-3 px-1 py-2 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent [&::-webkit-details-marker]:hidden">
        <span className="font-semibold text-fg">{DETAIL.technical}</span>
        {narrative.technicalSummary ? <span className="min-w-0 flex-1 truncate text-[13px] text-fg-muted group-open:hidden">{narrative.technicalSummary}</span> : <span className="flex-1" />}
        <ChevronDownIcon aria-hidden="true" className="size-4 shrink-0 text-fg-muted transition-transform duration-150 group-open:rotate-180 motion-reduce:transition-none" />
      </summary>
      <dl className="grid grid-cols-[auto_1fr] gap-x-5 gap-y-2 px-1 pt-1 pb-4 text-sm sm:grid-cols-[auto_1fr_auto_1fr]">
        {narrative.technicalRows.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-fg-muted">{label}</dt>
            <dd className="font-medium text-fg">{value}</dd>
          </div>
        ))}
      </dl>
    </details>
  )
}

function DecisionCard({ label, description, shortcut, pressed, disabled, onClick }: { label: string; description: string; shortcut: string; pressed: boolean; disabled: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      disabled={disabled}
      onClick={onClick}
      className={clsx(
        'flex min-h-14 items-center gap-3 rounded-xl border px-3.5 py-2.5 text-left transition-[background-color,border-color,scale] duration-150 ease-(--ease-out) active:scale-[0.99] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-50 motion-reduce:transition-none motion-reduce:active:scale-100',
        pressed ? 'border-accent bg-selected' : 'border-border bg-surface pointer-fine:hover:bg-surface-2',
      )}
    >
      <span aria-hidden="true" className={clsx('flex size-5 shrink-0 items-center justify-center rounded-full border-2', pressed ? 'border-accent' : 'border-border')}>
        {pressed ? <span className="size-2.5 rounded-full bg-accent" /> : null}
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <b className="text-[15px] font-semibold text-fg">{label}</b>
        <small className="text-[13px] text-fg-muted">{description}</small>
      </span>
      <span aria-hidden="true" className="max-lg:hidden">
        <Kbd>{shortcut}</Kbd>
      </span>
    </button>
  )
}

function proposalSentence(source: { matched: FaceReviewProposal['matched']; score: number | null; reason: FaceReviewReason | null }): string {
  const similarity = source.score === null ? null : formatSimilarity(source.score)
  if (source.matched) return DETAIL.proposalOf(source.matched.name, similarity)
  return DETAIL.proposalNobody(source.reason === null ? 'sin motivo' : faceReviewReasonLabel(source.reason), similarity)
}

interface FaceReviewDetailProps {
  item: FaceReviewItem
  organizationId?: string
  canSeeImages: boolean
  now: Date
  /** En el celular el detalle va dentro de una hoja que ya trae su cabecera. */
  inSheet: boolean
  /** Atajos de teclado (solo en PC). */
  shortcuts: boolean
  onNext: () => void
  onSaved: (item: FaceReviewItem) => void
  onAnnounce: (message: string) => void
}

/**
 * Detalle de un paso: foto y recorte (solo de este paso), quién es, y, tras decidir, qué había propuesto el sistema.
 * El estado (borrador, persona elegida, propuesta vista) es de este paso: el padre lo monta con `key={passageId}`.
 */
export function FaceReviewDetail({ item, organizationId, canSeeImages, now, inSheet, shortcuts, onNext, onSaved, onAnnounce }: FaceReviewDetailProps) {
  const { user } = usePermissions()
  const paths = faceReviewImagePaths(item)
  const photo = useAuthenticatedImage(canSeeImages ? paths.snapshot : null)
  const crop = useAuthenticatedImage(canSeeImages ? paths.face : null)
  const reveal = useRevealFaceProposal()
  const review = useReviewFacePassage()

  const [draft, setDraft] = useState<FaceReviewDraft>(() => defaultFaceReviewDraft(item))
  const [person, setPerson] = useState<FaceReviewPerson | null>(null)
  const [editing, setEditing] = useState(false)
  const [asking, setAsking] = useState(false)
  const [proposalOpen, setProposalOpen] = useState(false)
  const [focusSearch, setFocusSearch] = useState(0)
  const [focusSave, setFocusSave] = useState(0)
  const [focusResult, setFocusResult] = useState(0)
  const [blocked, setBlocked] = useState(false)
  const submitting = useRef(false)
  const consequenceId = useId()
  const resultRef = useRef<HTMLElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const saveRef = useRef<HTMLButtonElement>(null)

  const hidden = isProposalHidden(item)
  const deciding = item.review === null || editing
  const cropMissing = canSeeImages && (!item.hasFace || crop.status === 'not-found')
  const canConfirm = canConfirmPerson({ hasCrop: !cropMissing, canSeeImages })
  const seen = item.review === null && (!hidden || reveal.isSuccess)
  const validation = validateFaceReviewDraft(draft)
  const camera = item.cameraName ?? QUEUE.noCamera
  const revealedProposal = reveal.data ?? null
  const warnReveal = hidden && !reveal.isSuccess

  // Recortes del paso: calidad y momento salen del listado; a quién se parece cada uno es parte de la propuesta, así que solo
  // se pide y se muestra cuando la propuesta ya se está viendo (nunca se lee una propuesta oculta por esta vía).
  const hasShots = canSeeImages && item.faceShots.length > 0
  const scoresWanted = hasShots && (!deciding || proposalOpen)
  const shotsDetail = useFaceReviewProposalDetail(item.passageId, organizationId, scoresWanted && !hidden && revealedProposal === null)
  const scoresSource = revealedProposal ?? shotsDetail.data ?? null
  let scoresState: ShotScoresState = 'hidden'
  if (scoresWanted) scoresState = scoresSource ? 'ready' : shotsDetail.isError ? 'error' : 'loading'

  useEffect(() => {
    if (!blocked) return undefined
    const timer = setTimeout(() => setBlocked(false), 4000)
    return () => clearTimeout(timer)
  }, [blocked])

  useEffect(() => {
    if (focusSearch > 0) searchRef.current?.focus()
  }, [focusSearch])
  useEffect(() => {
    if (focusSave > 0) saveRef.current?.focus()
  }, [focusSave])
  useEffect(() => {
    if (focusResult > 0) resultRef.current?.focus()
  }, [focusResult])

  const choose = (outcome: FaceReviewOutcome) => {
    setPerson(null)
    setDraft({ outcome, userId: null })
    onAnnounce(DETAIL.announceChosen(outcome === 'unknown' ? DETAIL.noneRegisteredLabel : DETAIL.unusableLabel))
    setFocusSave((value) => value + 1)
  }
  const choosePerson = (selected: FaceReviewPerson) => {
    setPerson(selected)
    setDraft({ outcome: 'confirmed', userId: selected.userId })
    onAnnounce(DETAIL.announceChosen(selected.name))
    setFocusSave((value) => value + 1)
  }
  const clearPerson = () => {
    setPerson(null)
    setDraft({ outcome: null, userId: null })
  }

  const submit = (value: { outcome: FaceReviewOutcome; userId?: string }) => {
    if (submitting.current || !canSeeImages) return
    submitting.current = true
    review.mutate(
      { passageId: item.passageId, organizationId, ...value },
      {
        onSuccess: (saved) => {
          setEditing(false)
          setAsking(false)
          setFocusResult((value) => value + 1)
          onSaved(saved)
          const title = describeReviewOutcome(saved)?.title
          onAnnounce(DETAIL.announceSaved(title ?? statusChipOf(saved).label))
        },
        onSettled: () => {
          submitting.current = false
        },
      },
    )
  }
  const save = () => {
    if (validation.ok && !review.isPending) submit(validation.value)
  }
  const markUnusable = () => {
    if (!review.isPending) submit({ outcome: 'unusable' })
  }

  const startEditing = () => {
    const previous = item.review
    setDraft(defaultFaceReviewDraft(item))
    setPerson(previous?.confirmed ? { userId: previous.confirmed.id, name: previous.confirmed.name, unit: previous.confirmed.unit, family: previous.confirmed.family } : null)
    setAsking(false)
    review.reset()
    setEditing(true)
    setFocusSearch((value) => value + 1)
  }

  const askReveal = () => {
    if (!canSeeImages) return
    if (!hidden || reveal.isSuccess) {
      setProposalOpen((open) => !open)
      return
    }
    reveal.mutate({ passageId: item.passageId, organizationId }, { onSuccess: () => setProposalOpen(true) })
  }

  useEffect(() => {
    if (!shortcuts) return undefined
    const onKey = (event: KeyboardEvent) => {
      const action = resolveShortcut(event, { dialogOpen: document.querySelector('[role="dialog"]') !== null })
      if (action === null) return
      if (action === 'next') {
        if (deciding && (editing || draft.outcome !== null || review.isPending)) {
          setBlocked(true)
          onAnnounce(DETAIL.unsavedBlocked)
          return
        }
        event.preventDefault()
        onNext()
        return
      }
      if (!deciding || review.isPending || !canSeeImages) return
      if (action === 'focus-search' && canConfirm) {
        event.preventDefault()
        if (person !== null) clearPerson()
        setFocusSearch((value) => value + 1)
      } else if (action === 'choose-unknown' && canConfirm) {
        event.preventDefault()
        choose('unknown')
      } else if (action === 'choose-unusable') {
        event.preventDefault()
        if (canConfirm) {
          choose('unusable')
        } else {
          onAnnounce(DETAIL.announceChosenRestricted)
          setFocusSave((value) => value + 1)
        }
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
    // `choose` y `clearPerson` solo escriben estado local: no hace falta volver a registrar el atajo por ellos.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shortcuts, deciding, canConfirm, canSeeImages, person, editing, draft.outcome, review.isPending, onNext, onAnnounce])

  const narrative = item.review ? describeReviewOutcome(item, revealedProposal) : null
  const proposal = !hidden ? item.identification : revealedProposal
  const when = item.review?.reviewedAt ? formatPassageWhen(item.review.reviewedAt, now) : ''
  const mine = item.review?.reviewedBy !== null && item.review?.reviewedBy?.id === user?.id

  const body = (
    <div className="flex flex-col gap-5">
      {canSeeImages ? (
        <div className="grid grid-cols-[minmax(0,1fr)_clamp(104px,30%,168px)] items-start gap-3">
          <PhotoStage image={photo} hasSnapshot={item.hasSnapshot} cameraName={camera} />
          <CropFrame image={crop} hasFace={item.hasFace} />
        </div>
      ) : (
        <div role="status" className="flex scroll-mb-5 items-start gap-3 rounded-2xl bg-surface-2 p-4">
          <LockClosedIcon aria-hidden="true" className="size-6 shrink-0 text-fg-muted" />
          <div className="flex flex-col gap-0.5">
            <h4 className="text-[15px] font-semibold text-fg">{DETAIL.noImagesTitle}</h4>
            <p className="text-sm leading-snug text-fg">{DETAIL.noImagesBody}</p>
          </div>
        </div>
      )}

      {hasShots ? (
        <FaceReviewShots
          passageId={item.passageId}
          organizationId={organizationId}
          shots={item.faceShots}
          scores={{ state: scoresState, crops: scoresSource?.crops ?? null, aggregation: scoresSource?.aggregation ?? null, matchedId: scoresSource?.matched?.id ?? null }}
        />
      ) : null}

      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm sm:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_minmax(0,1.2fr)]">
        <div className="col-span-2 flex min-w-0 flex-col gap-0.5 sm:col-span-1">
          <dt className="text-[13px] text-fg-muted">{DETAIL.camera}</dt>
          <dd className="text-[15px] font-semibold break-words text-fg">{camera}</dd>
        </div>
        <div className="flex flex-col gap-0.5">
          <dt className="text-[13px] text-fg-muted">{DETAIL.direction}</dt>
          <dd className="inline-flex items-center gap-1.5 text-[15px] font-semibold text-fg">
            {item.direction === 'entry' ? <ArrowRightIcon aria-hidden="true" className="size-4 text-success" /> : <ArrowLeftIcon aria-hidden="true" className="size-4 text-accent" />}
            {directionLabel(item.direction)}
          </dd>
        </div>
        <div className="flex flex-col gap-0.5">
          <dt className="text-[13px] text-fg-muted">{DETAIL.crossing}</dt>
          <dd className="text-[15px] font-semibold text-fg">{formatPassageMoment(item.crossedAt, now)}</dd>
          <dd className="text-[13px] text-fg-muted">{formatPassageDateLine(item.crossedAt, now)}</dd>
        </div>
      </dl>

      <div className="border-t border-hairline" />

      {deciding && !canSeeImages ? null : deciding ? (
        <section aria-label={DETAIL.question} className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <h3 className="text-base font-semibold text-fg">{DETAIL.question}</h3>
            {seen && !proposalOpen ? <StatusChip tone="muted">{DETAIL.seenMark}</StatusChip> : null}
          </div>

          {proposalOpen && proposal ? (
            <div className="flex items-start gap-3 rounded-2xl bg-surface-2 p-4">
              <EyeIcon aria-hidden="true" className="size-6 shrink-0 text-fg-muted" />
              <div className="flex flex-col gap-0.5">
                <p className="text-[15px] font-semibold text-fg">{proposalSentence(proposal)}</p>
                <p className="text-sm text-fg">{DETAIL.seenMarkHelp}</p>
              </div>
            </div>
          ) : null}

          {canConfirm ? (
            <>
              <p className="text-sm text-fg-muted">{item.review === null ? DETAIL.questionHelp : DETAIL.questionHelpEdit}</p>
              <PersonSearch organizationId={organizationId} selected={person} onSelect={choosePerson} onClear={clearPerson} inputRef={searchRef} disabled={review.isPending} />
              <div className="grid gap-2.5 sm:grid-cols-2">
                <DecisionCard label={DETAIL.noneRegisteredLabel} description={DETAIL.noneRegisteredDescription} shortcut="2" pressed={draft.outcome === 'unknown'} disabled={review.isPending} onClick={() => choose('unknown')} />
                <DecisionCard label={DETAIL.unusableLabel} description={DETAIL.unusableHelp} shortcut="3" pressed={draft.outcome === 'unusable'} disabled={review.isPending} onClick={() => choose('unusable')} />
              </div>
            </>
          ) : canSeeImages ? (
            <div role="status" className="flex items-start gap-3 rounded-2xl bg-surface-2 p-4">
              <InformationCircleIcon aria-hidden="true" className="size-6 shrink-0 text-fg-muted" />
              <div className="flex flex-col gap-0.5">
                <h4 className="text-[15px] font-semibold text-fg">{DETAIL.restrictedTitle}</h4>
                <p className="text-sm leading-snug text-fg">{DETAIL.restrictedBody}</p>
              </div>
            </div>
          ) : null}

          {reveal.isError ? (
            <p role="alert" className="scroll-mb-5 text-sm font-medium text-danger">
              {friendlyErrorMessage(reveal.error, DETAIL.revealError)}
            </p>
          ) : null}
          {review.isError ? (
            <p role="alert" className="scroll-mb-5 text-sm font-medium text-danger">
              {friendlyErrorMessage(review.error, DETAIL.saveError)}
            </p>
          ) : null}
        </section>
      ) : (
        <section ref={resultRef} tabIndex={-1} aria-label={DETAIL.decisionMine} className="flex flex-col gap-4 outline-none">
          <div className="flex items-center gap-3">
            {item.review?.outcome === 'confirmed' ? (
              <span aria-hidden="true" className="flex size-11 shrink-0 items-center justify-center rounded-full bg-selected text-sm font-semibold text-accent">
                {getInitials(item.review.confirmed?.name ?? '?')}
              </span>
            ) : (
              <span aria-hidden="true" className="flex size-11 shrink-0 items-center justify-center rounded-full bg-surface-2 text-fg-muted">
                {item.review?.outcome === 'unknown' ? <UsersIcon className="size-5" /> : <QuestionMarkCircleIcon className="size-5" />}
              </span>
            )}
            <div className="flex min-w-0 flex-1 flex-col">
              <b className="text-[15px] font-semibold break-words text-fg">
                {item.review?.outcome === 'confirmed'
                  ? [item.review.confirmed?.name ?? 'Una persona', item.review.confirmed ? describeReviewPerson(item.review.confirmed) : null].filter(Boolean).join(' · ')
                  : item.review?.outcome === 'unknown'
                    ? DETAIL.noneRegisteredResult
                    : DETAIL.unusableResult}
              </b>
              <small className="text-[13px] text-fg-muted">
                {[mine ? DETAIL.decisionMine : null, DETAIL.reviewedBy(item.review?.reviewedBy?.name ?? null, mine, when), isBlindReview(item) ? DETAIL.blindMark : DETAIL.seenMark].filter(Boolean).join(' · ')}
              </small>
            </div>
          </div>
          {narrative ? (
            <>
              <OutcomeBlock narrative={narrative} />
              <TechnicalDetails narrative={narrative} />
            </>
          ) : null}
        </section>
      )}
    </div>
  )

  const restricted = !canConfirm
  const footer = deciding && !canSeeImages ? null : deciding ? (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        {item.review === null ? (
          <div className="flex min-w-0 flex-col items-start gap-0.5">
            <button
              type="button"
              onClick={askReveal}
              disabled={reveal.isPending}
              aria-describedby={warnReveal ? consequenceId : undefined}
              className="inline-flex min-h-11 items-center gap-2 rounded-xl px-1 text-sm font-semibold text-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-60"
            >
              {proposalOpen ? <EyeSlashIcon aria-hidden="true" className="size-[18px]" /> : <EyeIcon aria-hidden="true" className="size-[18px]" />}
              {reveal.isPending ? DETAIL.revealing : proposalOpen ? DETAIL.hideProposal : seen ? DETAIL.showProposal : DETAIL.revealAction}
            </button>
            {warnReveal ? (
              <p id={consequenceId} className="max-w-[36ch] px-1 text-[13px] leading-snug text-fg-muted">
                {DETAIL.revealConsequence}
              </p>
            ) : null}
          </div>
        ) : (
          <button
            type="button"
            onClick={() => {
              setEditing(false)
              review.reset()
            }}
            className={SECONDARY_BUTTON}
          >
            {DETAIL.cancelEdit}
          </button>
        )}
        {restricted ? (
          <Button ref={saveRef} color="brand" className={BRAND_BUTTON_FIT} disabled={review.isPending} onClick={markUnusable}>
            {review.isPending ? DETAIL.saving : DETAIL.markUnusable}
            <span aria-hidden="true" className="max-lg:hidden">
              <Kbd>3</Kbd>
            </span>
          </Button>
        ) : (
          <Button ref={saveRef} color="brand" className={clsx(BRAND_BUTTON_FIT, 'min-w-32')} disabled={!validation.ok || review.isPending} onClick={save}>
            {review.isPending ? DETAIL.saving : DETAIL.save}
          </Button>
        )}
      </div>
      {blocked ? (
        <p role="status" className="rounded-xl bg-warning/12 px-3 py-2 text-[13px] text-fg">
          {DETAIL.unsavedBlocked}
        </p>
      ) : null}
      {shortcuts ? <ShortcutHint text={restricted ? DETAIL.hintRestricted : DETAIL.hint} parts={restricted ? HINT_RESTRICTED : HINT_FULL} /> : null}
    </div>
  ) : (
    <div className="flex flex-col gap-3">
      {asking ? (
        <div role="alert" className="flex flex-col gap-3 rounded-2xl bg-warning/12 p-4">
          <p className="text-sm font-medium text-fg">{DETAIL.changeNotice}</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={startEditing} className={SECONDARY_BUTTON}>
              {DETAIL.changeConfirm}
            </button>
            <button type="button" onClick={() => setAsking(false)} className={SECONDARY_BUTTON}>
              {DETAIL.changeCancel}
            </button>
          </div>
        </div>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-2">
        {canSeeImages ? (
          <button type="button" onClick={() => (isBlindReview(item) ? setAsking(true) : startEditing())} aria-expanded={asking} className={clsx(SECONDARY_BUTTON, 'max-sm:w-full')}>
            <PencilIcon aria-hidden="true" className="size-4" />
            {DETAIL.changeDecision}
          </button>
        ) : (
          <span />
        )}
        <Button color="brand" className={clsx(BRAND_BUTTON_FIT, 'max-sm:w-full')} onClick={onNext}>
          {DETAIL.nextPending}
          <span aria-hidden="true" className="flex size-5 items-center justify-center rounded-md bg-white/20 max-lg:hidden">
            <ArrowDownIcon className="size-3.5" />
          </span>
        </Button>
      </div>
      {shortcuts ? <ShortcutHint text={DETAIL.hintResult} parts={HINT_RESULT} /> : null}
    </div>
  )

  return (
    <aside aria-label={DETAIL.title} className="flex min-h-0 flex-1 flex-col">
      {inSheet ? null : (
        <header className="shrink-0 px-5.5 pt-5 pb-3">
          <h2 className="text-lg font-semibold text-fg">
            <DetailHeading item={item} title={DETAIL.title} />
          </h2>
        </header>
      )}
      <div {...(inSheet ? { [SHEET_BODY_ATTRIBUTE]: '' } : {})} className={clsx('min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain', inSheet ? 'px-4 pb-4' : 'px-5.5 pb-5')}>
        {body}
      </div>
      {footer === null ? null : (
        <div className={clsx('shrink-0 border-t border-hairline bg-surface', inSheet ? 'bg-bg px-4 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))]' : 'px-5.5 py-4')}>{footer}</div>
      )}
    </aside>
  )
}
