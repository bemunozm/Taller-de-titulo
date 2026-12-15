import { ChevronRightIcon, PlusIcon } from '@heroicons/react/16/solid'
import { ArrowPathIcon, TrashIcon, VideoCameraIcon } from '@heroicons/react/24/outline'
import clsx from 'clsx'
import { createContext, useContext, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { FaceCapturePanel } from '@/components/biometrics/FaceCapturePanel'
import { FaceConsentChecks } from '@/components/biometrics/FaceConsentChecks'
import { FaceConsentText } from '@/components/biometrics/FaceConsentText'
import { POSE_ICONS } from '@/components/biometrics/poseIconMap'
import { ListSkeleton, LoadError } from '@/components/onboarding/OnboardingParts'
import { StatusChip, type StatusChipTone } from '@/components/onboarding/StatusChip'
import { Button } from '@/components/ui/Button'
import { BottomSheet, BottomSheetBody, BottomSheetFooter, BottomSheetHeader } from '@/components/ui/BottomSheet'
import { BRAND_BUTTON_FIT, SECONDARY_BUTTON } from '@/components/visits/visitButtonStyles'
import { POSE_LABELS } from '@/helpers/biometricMessages'
import { canCapturePose, faceEnrollmentStatus, faceProgress, isFaceEnrollmentOffered, type FaceEnrollmentStatus } from '@/helpers/biometrics'
import { formatFullDate, formatSavedShort } from '@/helpers/faceProfile'
import { friendlyErrorMessage } from '@/helpers/friendlyError'
import { useBiometricMutations, useBiometricState } from '@/hooks/useBiometrics'
import { useFaceCaptureController } from '@/hooks/useFaceCaptureController'
import { useFaceConsentForm } from '@/hooks/useFaceConsentForm'
import { useIsDesktop } from '@/hooks/useMediaQuery'
import type { BiometricPose, BiometricState } from '@/types/biometrics'

const DANGER_OUTLINE = clsx(SECONDARY_BUTTON, 'border-danger/50! text-danger!')
const DANGER_SOLID = clsx(SECONDARY_BUTTON, 'border-transparent! bg-danger! text-bg! pointer-fine:hover:bg-danger/90!')

const STATUS_CHIP: Record<FaceEnrollmentStatus, { tone: StatusChipTone; label: string }> = {
  enrolled: { tone: 'success', label: 'Completo' },
  incomplete: { tone: 'warning', label: 'Incompleto' },
  no_consent: { tone: 'muted', label: 'Sin configurar' },
  consent_outdated: { tone: 'warning', label: 'Hay que revisarla' },
  disabled: { tone: 'muted', label: 'Función apagada' },
  underage: { tone: 'muted', label: 'No disponible' },
}

type View = { name: 'overview' } | { name: 'consent' } | { name: 'capture'; pose: BiometricPose | undefined }

const FRONT_FIRST_MESSAGE = 'Primero vuelve a tomar la de frente.'

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1)
}

function takes(count: number): string {
  return count === 1 ? '1 toma' : `${count} tomas`
}

// ---------------------------------------------------------------------------------------------
// Foco: al abrir algo en el lugar el foco va ahí; al cerrarlo vuelve al control que lo abrió
// ---------------------------------------------------------------------------------------------

interface SectionFocus {
  /** Recuerda el control que abre algo (su `data-face-focus`); al cerrar, `restore` le devuelve el foco. */
  remember: (key: string) => void
  /** Pide devolver el foco al control recordado (o al título de la sección si ya no existe) tras el próximo render. */
  restore: () => void
}

const SectionFocusContext = createContext<SectionFocus>({ remember: () => undefined, restore: () => undefined })

function useSectionFocus(autoFocus: boolean) {
  const rootRef = useRef<HTMLElement | null>(null)
  const titleRef = useRef<HTMLHeadingElement | null>(null)
  const keyRef = useRef<string | null>(null)
  const [tick, setTick] = useState(0)

  // Entrada por `/my-profile#reconocimiento`: la sección se trae a la vista y el foco va a su título.
  useEffect(() => {
    if (!autoFocus) return
    const title = titleRef.current
    if (!title) return
    const reduceMotion = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
    if (typeof title.scrollIntoView === 'function') title.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' })
    title.focus({ preventScroll: true })
  }, [autoFocus])

  useEffect(() => {
    if (tick === 0) return
    const key = keyRef.current
    keyRef.current = null
    const target = key ? rootRef.current?.querySelector<HTMLElement>(`[data-face-focus="${key}"]:not(:disabled)`) : null
    ;(target ?? titleRef.current)?.focus()
  }, [tick])

  const api: SectionFocus = {
    remember: (key) => {
      keyRef.current = key
    },
    restore: () => setTick((value) => value + 1),
  }
  return { rootRef, titleRef, api }
}

/** Una confirmación en el lugar: el foco entra a su pregunta al abrirse. */
function InlineConfirm({
  title,
  detail,
  confirmLabel,
  pendingLabel,
  pending,
  error,
  className,
  onCancel,
  onConfirm,
}: {
  title: string
  detail?: string
  confirmLabel: string
  pendingLabel: string
  pending: boolean
  error: string | null
  className?: string
  onCancel: () => void
  onConfirm: () => void
}) {
  const titleId = useId()
  const titleRef = useRef<HTMLParagraphElement>(null)
  useEffect(() => {
    titleRef.current?.focus()
  }, [])

  return (
    <div role="group" aria-labelledby={titleId} className={clsx('flex flex-col gap-3 rounded-2xl border border-danger/30 bg-danger/8 p-4', className)}>
      <div className="flex flex-col gap-1">
        <p id={titleId} ref={titleRef} tabIndex={-1} className="text-[17px] font-semibold text-fg outline-none">
          {title}
        </p>
        {detail ? <p className="text-[15px] text-fg-muted">{detail}</p> : null}
      </div>
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={onCancel} disabled={pending} className={clsx(SECONDARY_BUTTON, 'flex-1 sm:flex-none')}>
          Volver
        </button>
        <button type="button" disabled={pending} onClick={onConfirm} className={clsx(DANGER_SOLID, 'flex-1 sm:flex-none')}>
          {pending ? pendingLabel : confirmLabel}
        </button>
      </div>
      {error ? (
        <p role="alert" className="text-sm font-medium text-danger">
          {error}
        </p>
      ) : null}
    </div>
  )
}

interface FaceProfileSectionProps {
  /** Entró por `/my-profile#reconocimiento`: se trae a la vista y el foco va al título de la sección. */
  autoFocus?: boolean
}

/**
 * "Reconocimiento en el acceso" de Mi perfil: estado, las 5 posiciones con repetir, borrar y tomar, agregar
 * tomas, ver la autorización aceptada y revocarla. Revocar está disponible siempre que exista una autorización,
 * incluso con la función apagada. Sin imágenes del rostro: solo posición, fecha y estado. Todo lo destructivo
 * se confirma en el lugar, y el foco nunca se pierde: entra a lo que se abre y vuelve al control que lo abrió.
 */
export function FaceProfileSection({ autoFocus = false }: FaceProfileSectionProps) {
  const query = useBiometricState()
  const [view, setView] = useState<View>({ name: 'overview' })
  const [revoked, setRevoked] = useState(false)
  const revokedRef = useRef<HTMLParagraphElement>(null)
  const desktop = useIsDesktop()
  // Se espera a que el estado cargue: con la página aún corta el scroll no llegaría hasta el título.
  const { rootRef, titleRef, api: focus } = useSectionFocus(autoFocus && !query.isLoading)

  // Tras revocar la vista cambia por completo: el foco va al aviso del resultado.
  useEffect(() => {
    if (revoked) revokedRef.current?.focus()
  }, [revoked])

  const state = query.data
  const status = state ? faceEnrollmentStatus(state) : null
  const chip = status ? STATUS_CHIP[status] : null

  // Con `key` fija el encabezado es el mismo nodo en todos los estados (carga, error, resumen…): si se recreara, el
  // foco que el enlace directo le dio al título se perdería al llegar el estado.
  const header = (
    <div key="header" className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
      <div className="flex min-w-0 flex-col gap-1">
        <h2 ref={titleRef} tabIndex={-1} className="scroll-mt-24 text-xl leading-tight font-semibold tracking-[-0.01em] text-fg outline-none sm:text-2xl">
          Reconocimiento en el acceso
        </h2>
        {state?.consent && status !== 'disabled' && status !== 'no_consent' ? (
          <p className="text-[15px] text-fg-muted">Autorizaste el {formatFullDate(state.consent.grantedAt) ?? 'día registrado'}</p>
        ) : null}
      </div>
      {chip ? <StatusChip tone={chip.tone}>{chip.label}</StatusChip> : null}
    </div>
  )

  const shell = (children: ReactNode) => (
    <SectionFocusContext.Provider value={focus}>
      <section ref={rootRef} aria-label="Reconocimiento en el acceso" className="flex flex-col gap-6">
        {children}
      </section>
    </SectionFocusContext.Provider>
  )

  if (query.isLoading) {
    return shell(
      <>
        {header}
        <ListSkeleton label="Cargando tu registro" rows={3} />
      </>,
    )
  }
  if (!state || status === null) {
    return shell(
      <>
        {header}
        <LoadError message="No pudimos cargar el estado de tu registro." onRetry={() => void query.refetch()} />
      </>,
    )
  }

  const hasConsent = state.consent !== null
  const offered = isFaceEnrollmentOffered(state)

  if (view.name === 'consent' && offered) {
    return shell(
      <>
        {header}
        <ConsentView
          state={state}
          outdated={status === 'consent_outdated'}
          onCancel={() => {
            setView({ name: 'overview' })
            focus.restore()
          }}
          onGranted={() => setView({ name: 'capture', pose: undefined })}
        />
      </>,
    )
  }

  const capturing = view.name === 'capture' && offered && hasConsent
  const closeCapture = () => {
    setView({ name: 'overview' })
    focus.restore()
  }
  const capturePose = view.name === 'capture' ? view.pose : undefined
  if (capturing && desktop) {
    return shell(
      <>
        {header}
        <CaptureWorkspace state={state} pose={capturePose} onClose={closeCapture} inSheet={false} />
      </>,
    )
  }

  const openCapture = (pose: BiometricPose | undefined, key: string) => {
    focus.remember(key)
    setView({ name: 'capture', pose })
  }
  const openConsent = (key: string) => {
    focus.remember(key)
    setView({ name: 'consent' })
  }

  return shell(
    <>
      {capturing ? (
        <BottomSheet open onClose={closeCapture} size="lg">
          <CaptureWorkspace state={state} pose={capturePose} onClose={closeCapture} inSheet />
        </BottomSheet>
      ) : null}
      {header}
      {status === 'no_consent' ? (
        <div className="flex flex-col gap-4">
          <div role="status" className="empty:hidden">
            {revoked ? (
              <p ref={revokedRef} tabIndex={-1} className="text-sm font-semibold text-success outline-none">
                Revocaste tu autorización. Se borraron tus tomas.
              </p>
            ) : null}
          </div>
          <p className="text-[15px] leading-relaxed text-fg-muted">
            Puedes registrar tu rostro para que el sistema pueda reconocerte como residente cuando cruzas el acceso. Donde tu condominio lo active, tu rostro se compara con el de quienes cruzan; solo la administración ve el resultado y no abre nada. Es opcional y
            puedes borrarlo cuando quieras.
          </p>
          <div>
            <Button type="button" color="brand" data-face-focus="configure" className={BRAND_BUTTON_FIT} onClick={() => openConsent('configure')}>
              Configurar
            </Button>
          </div>
        </div>
      ) : null}

      {status === 'consent_outdated' ? (
        <div className="flex flex-col gap-4">
          <p className="text-[15px] leading-relaxed text-fg-muted">La autorización cambió. Hay que aceptarla de nuevo para seguir con tu registro.</p>
          <AcceptedText state={state} />
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" color="brand" data-face-focus="review" className={BRAND_BUTTON_FIT} onClick={() => openConsent('review')}>
              Revisar
            </Button>
            <RevokeZone state={state} compact onRevoked={() => setRevoked(true)} />
          </div>
        </div>
      ) : null}

      {status === 'disabled' && hasConsent ? (
        <div className="flex flex-col gap-4">
          <p className="text-[15px] leading-relaxed text-fg-muted">
            Tu condominio no tiene activo el reconocimiento en el acceso. Tu autorización sigue guardada: puedes revocarla aquí.
          </p>
          <div>
            <RevokeZone state={state} compact onRevoked={() => setRevoked(true)} />
          </div>
        </div>
      ) : null}

      {status === 'disabled' && !hasConsent ? <p className="text-[15px] leading-relaxed text-fg-muted">Esta función no está disponible para tu cuenta por ahora.</p> : null}

      {status === 'enrolled' || status === 'incomplete' ? <Overview state={state} onCapture={openCapture} onRevoked={() => setRevoked(true)} /> : null}
    </>,
  )
}

// ---------------------------------------------------------------------------------------------
// Autorización dentro de la sección
// ---------------------------------------------------------------------------------------------

function ConsentView({ state, outdated, onCancel, onGranted }: { state: BiometricState; outdated: boolean; onCancel: () => void; onGranted: () => void }) {
  const form = useFaceConsentForm(state, onGranted)
  return (
    <div className="flex flex-col gap-4">
      {outdated ? <p className="text-[15px] text-fg-muted">La autorización cambió. Léela de nuevo y acéptala para seguir con tu registro.</p> : null}
      {form.text ? (
        <FaceConsentText text={form.text} focusTitle />
      ) : (
        <p role="alert" className="text-sm font-medium text-danger">
          No pudimos cargar la autorización. Vuelve a intentarlo más tarde.
        </p>
      )}
      <FaceConsentChecks form={form} />
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" color="brand" className={BRAND_BUTTON_FIT} disabled={!form.canSubmit || form.pending} onClick={form.submit}>
          {form.pending ? 'Registrando…' : 'Autorizar y continuar'}
        </Button>
        <button type="button" onClick={onCancel} disabled={form.pending} className={SECONDARY_BUTTON}>
          Volver
        </button>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------------------------
// Resumen: las 5 posiciones
// ---------------------------------------------------------------------------------------------

function Overview({ state, onCapture, onRevoked }: { state: BiometricState; onCapture: (pose: BiometricPose | undefined, key: string) => void; onRevoked: () => void }) {
  const progress = faceProgress(state)
  const focus = useContext(SectionFocusContext)
  const { deleteEnrollment } = useBiometricMutations()
  const [confirmingId, setConfirmingId] = useState<string | null>(null)
  const [deletedNotice, setDeletedNotice] = useState<string | null>(null)
  const [showText, setShowText] = useState(false)
  const noticeRef = useRef<HTMLParagraphElement>(null)
  const frontHintId = useId()
  const total = state.poses.length
  const frontMissing = !state.enrollments.some((entry) => entry.pose === 'front')

  // Tras borrar, el botón que abrió la confirmación ya no existe: el foco va al aviso del resultado.
  useEffect(() => {
    if (deletedNotice) noticeRef.current?.focus()
  }, [deletedNotice])

  return (
    <>
      <div className="flex flex-col gap-2">
        <div className="flex items-baseline justify-between gap-3">
          <h3 className="text-xs font-semibold tracking-wider text-fg-muted uppercase">Tus tomas</h3>
          <p className="text-[13px] text-fg-muted">
            {progress.done.length} de {total} guardadas
          </p>
        </div>
        <div role="status" className="empty:hidden">
          {deletedNotice ? (
            <p ref={noticeRef} tabIndex={-1} className="text-sm font-semibold text-success outline-none">
              {deletedNotice}
            </p>
          ) : null}
        </div>
        <ul aria-label="Tus tomas" className="flex flex-col divide-y divide-hairline">
          {state.poses.map((pose) => {
            const entry = state.enrollments.find((candidate) => candidate.pose === pose)
            const label = capitalize(POSE_LABELS[pose])
            const PoseIcon = POSE_ICONS[pose]
            const confirming = entry !== undefined && confirmingId === entry.id
            const savedOn = entry ? formatSavedShort(entry.createdAt) : null
            const canRepeat = canCapturePose(state, pose)
            const highlightFront = frontMissing && pose === 'front' && !entry
            return (
              <li key={pose} className="flex flex-col gap-3 py-3">
                <div className="flex items-center gap-3">
                  <span aria-hidden="true" className={clsx('flex size-10 shrink-0 items-center justify-center rounded-xl', entry ? 'bg-success/15 text-success' : 'bg-surface-2 text-fg-muted')}>
                    <PoseIcon className="size-5" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-[15px] leading-snug font-semibold text-fg">{label}</p>
                    <p className="text-[13px] whitespace-nowrap text-fg-muted">{entry ? `Guardada ${savedOn ?? ''}`.trim() : 'Sin tomar'}</p>
                  </div>
                  {entry && !confirming ? (
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        data-face-focus={`pose-${pose}`}
                        disabled={!canRepeat}
                        aria-label={`Repetir la toma ${POSE_LABELS[pose]}`}
                        aria-describedby={!canRepeat && frontMissing ? frontHintId : undefined}
                        onClick={() => onCapture(pose, `pose-${pose}`)}
                        className={clsx(SECONDARY_BUTTON, 'px-3 max-sm:border-transparent! max-sm:bg-transparent!')}
                      >
                        <ArrowPathIcon aria-hidden="true" className="size-4" />
                        <span className="max-sm:sr-only">Repetir</span>
                      </button>
                      <button
                        type="button"
                        data-face-focus={`delete-${pose}`}
                        aria-label={`Borrar la toma ${POSE_LABELS[pose]}`}
                        onClick={() => {
                          deleteEnrollment.reset()
                          setDeletedNotice(null)
                          focus.remember(`delete-${pose}`)
                          setConfirmingId(entry.id)
                        }}
                        className={clsx(SECONDARY_BUTTON, 'border-transparent! bg-transparent! px-3 text-danger!')}
                      >
                        <TrashIcon aria-hidden="true" className="size-4" />
                        <span className="max-sm:sr-only">Borrar</span>
                      </button>
                    </div>
                  ) : null}
                  {!entry ? (
                    highlightFront ? (
                      <Button
                        type="button"
                        color="brand"
                        data-face-focus={`pose-${pose}`}
                        disabled={!canRepeat}
                        aria-label={`Tomar la foto ${POSE_LABELS[pose]}`}
                        onClick={() => onCapture(pose, `pose-${pose}`)}
                        className={clsx(BRAND_BUTTON_FIT, 'shrink-0')}
                      >
                        <VideoCameraIcon aria-hidden="true" className="size-4 max-sm:hidden" />
                        Tomar
                      </Button>
                    ) : (
                      <button
                        type="button"
                        data-face-focus={`pose-${pose}`}
                        disabled={!canRepeat}
                        aria-label={`Tomar la foto ${POSE_LABELS[pose]}`}
                        onClick={() => onCapture(pose, `pose-${pose}`)}
                        className={clsx(SECONDARY_BUTTON, 'shrink-0 px-3.5')}
                      >
                        <VideoCameraIcon aria-hidden="true" className="size-4 max-sm:hidden" />
                        Tomar
                      </button>
                    )
                  ) : null}
                </div>
                {confirming && entry ? (
                  <InlineConfirm
                    title={`¿Borrar la toma ${POSE_LABELS[pose]}?`}
                    confirmLabel="Sí, borrar"
                    pendingLabel="Borrando…"
                    pending={deleteEnrollment.isPending}
                    error={deleteEnrollment.isError ? friendlyErrorMessage(deleteEnrollment.error, 'No pudimos borrar esa toma. Inténtalo de nuevo.') : null}
                    className="p-3.5"
                    onCancel={() => {
                      setConfirmingId(null)
                      focus.restore()
                    }}
                    onConfirm={() =>
                      deleteEnrollment.mutate(entry.id, {
                        onSuccess: () => {
                          setConfirmingId(null)
                          setDeletedNotice(`Borraste la toma ${POSE_LABELS[pose]}.`)
                        },
                      })
                    }
                  />
                ) : null}
              </li>
            )
          })}
        </ul>
        {frontMissing && state.enrollments.length > 0 ? (
          <p id={frontHintId} className="text-[13px] leading-relaxed font-medium text-fg">
            {FRONT_FIRST_MESSAGE}
          </p>
        ) : null}
        <p className="text-[13px] leading-relaxed text-fg-muted">
          {progress.complete
            ? `Con ${state.minPoses} tomas tu registro ya está completo. ${progress.pending.length > 0 ? `${progress.pending.length === 1 ? 'La que falta es opcional y suma ángulos' : `Las ${progress.pending.length} que faltan son opcionales y suman ángulos`}.` : ''}`.trim()
            : `Faltan ${takes(progress.remaining)} para completar tu registro.`}
        </p>
      </div>

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:gap-5">
        {progress.next ? (
          <Button type="button" color="brand" data-face-focus="add" className={clsx(BRAND_BUTTON_FIT, 'max-sm:w-full')} onClick={() => onCapture(undefined, 'add')}>
            <PlusIcon aria-hidden="true" className="size-4" />
            Agregar tomas
          </Button>
        ) : null}
        <button
          type="button"
          aria-expanded={showText}
          onClick={() => setShowText((open) => !open)}
          className="inline-flex min-h-11 items-center gap-1 self-start rounded-lg text-sm font-semibold text-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          Ver la autorización que aceptaste
          <ChevronRightIcon aria-hidden="true" className={clsx('size-4 transition-transform duration-150 motion-reduce:transition-none', showText && 'rotate-90')} />
        </button>
      </div>
      {showText ? <AcceptedText state={state} /> : null}

      <RevokeZone state={state} onRevoked={onRevoked} />
    </>
  )
}

/** El texto aceptado solo se puede mostrar si es el vigente: de una versión anterior el servidor no entrega el texto. */
function AcceptedText({ state }: { state: BiometricState }) {
  if (state.consent?.current && state.consentText) return <FaceConsentText text={state.consentText} />
  return (
    <p role="status" className="rounded-2xl bg-surface-2 p-4 text-sm leading-relaxed text-fg-muted">
      Aceptaste una versión anterior de la autorización y ya no la podemos mostrar. Para seguir con tu registro hay que aceptar la actual.
    </p>
  )
}

// ---------------------------------------------------------------------------------------------
// Revocar
// ---------------------------------------------------------------------------------------------

interface RevokeZoneProps {
  state: BiometricState
  /** Solo el botón, sin el bloque explicativo (estados sin tomas que mostrar). */
  compact?: boolean
  onRevoked: () => void
}

function RevokeZone({ state, compact = false, onRevoked }: RevokeZoneProps) {
  const { revokeConsent } = useBiometricMutations()
  const focus = useContext(SectionFocusContext)
  const [confirming, setConfirming] = useState(false)
  const count = state.enrollments.length

  const open = () => {
    revokeConsent.reset()
    focus.remember('revoke')
    setConfirming(true)
  }
  const confirmation = (
    <InlineConfirm
      title="¿Revocar tu autorización?"
      detail={count > 0 ? `Se borran tus ${takes(count)}. No se puede deshacer.` : 'No se puede deshacer.'}
      confirmLabel="Sí, revocar"
      pendingLabel="Revocando…"
      pending={revokeConsent.isPending}
      error={revokeConsent.isError ? friendlyErrorMessage(revokeConsent.error, 'No pudimos revocar tu autorización. Inténtalo de nuevo.') : null}
      onCancel={() => {
        setConfirming(false)
        focus.restore()
      }}
      onConfirm={() => revokeConsent.mutate(undefined, { onSuccess: onRevoked })}
    />
  )
  const trigger = (
    <button type="button" data-face-focus="revoke" onClick={open} className={DANGER_OUTLINE}>
      Revocar
    </button>
  )

  if (compact) {
    return confirming ? <div className="w-full">{confirmation}</div> : trigger
  }

  return (
    <div className="flex flex-col gap-3 border-t border-hairline pt-6">
      <h3 className="text-base font-semibold text-fg">Revocar la autorización</h3>
      <p className="text-[15px] text-fg-muted">Se borran tus códigos y recortes. Puedes volver a registrarte cuando quieras.</p>
      {confirming ? confirmation : <div>{trigger}</div>}
    </div>
  )
}

// ---------------------------------------------------------------------------------------------
// Captura desde el perfil: hoja en celular, en el lugar en PC
// ---------------------------------------------------------------------------------------------

function CaptureWorkspace({ state, pose, onClose, inSheet }: { state: BiometricState; pose: BiometricPose | undefined; onClose: () => void; inSheet: boolean }) {
  const controller = useFaceCaptureController(state, { initialPose: pose })
  const { session, primary, primaryRef } = controller
  const titleRef = useRef<HTMLHeadingElement>(null)
  const close = () => {
    session.stop()
    onClose()
  }

  // En PC la captura reemplaza a la sección en el lugar: el foco entra a su título.
  useEffect(() => {
    if (!inSheet) titleRef.current?.focus({ preventScroll: true })
  }, [inSheet])

  const actions = (
    <div className="flex items-center gap-2">
      <button type="button" onClick={close} className={SECONDARY_BUTTON}>
        Listo
      </button>
      <Button
        ref={primaryRef}
        type="button"
        color="brand"
        className={clsx(BRAND_BUTTON_FIT, 'flex-1 whitespace-nowrap sm:flex-none sm:min-w-44')}
        disabled={primary.disabled || primary.pending}
        onClick={primary.onClick}
      >
        <VideoCameraIcon aria-hidden="true" className="size-4 shrink-0" />
        {primary.pending ? 'Revisando…' : primary.label}
      </Button>
    </div>
  )
  const panel = <FaceCapturePanel controller={controller} completeBanner={false} />

  if (inSheet) {
    return (
      <>
        <BottomSheetHeader title="Agregar tomas" closeLabel="Cerrar y apagar la cámara" />
        <BottomSheetBody className="flex flex-col">{panel}</BottomSheetBody>
        <BottomSheetFooter>{actions}</BottomSheetFooter>
      </>
    )
  }

  return (
    <div className="flex flex-col gap-5">
      <h3 ref={titleRef} tabIndex={-1} className="text-xl font-semibold text-fg outline-none">
        Agregar tomas
      </h3>
      {panel}
      {/* Los botones siguen a la vista aunque la captura sea más alta que la pantalla. */}
      <div className="sticky bottom-0 z-10 -mx-6 -mb-6 border-t border-hairline bg-surface px-6 py-3">{actions}</div>
    </div>
  )
}
