import { CheckIcon } from '@heroicons/react/16/solid'
import { CheckIcon as CheckHeroIcon, DocumentTextIcon, ShieldCheckIcon, TrashIcon, UserIcon, VideoCameraIcon, ViewfinderCircleIcon } from '@heroicons/react/24/outline'
import { useEffect, useState } from 'react'
import { FaceCapturePanel } from '@/components/biometrics/FaceCapturePanel'
import { FaceConsentChecks } from '@/components/biometrics/FaceConsentChecks'
import { FaceConsentText } from '@/components/biometrics/FaceConsentText'
import { POSE_ICONS } from '@/components/biometrics/poseIconMap'
import { StepScaffold } from '@/components/onboarding/OnboardingFrame'
import { ListSkeleton, LoadError } from '@/components/onboarding/OnboardingParts'
import type { OnboardingStepScreenProps } from '@/components/onboarding/onboardingStepProps'
import { StepList, StepRow } from '@/components/onboarding/StepRow'
import { POSE_LABELS } from '@/helpers/biometricMessages'
import { canRequestConsent, faceEnrollmentStatus, faceProgress, isFaceEnrollmentOffered } from '@/helpers/biometrics'
import { formatSavedOn } from '@/helpers/faceProfile'
import { useBiometricState } from '@/hooks/useBiometrics'
import { useFaceCaptureController } from '@/hooks/useFaceCaptureController'
import { useFaceConsentForm } from '@/hooks/useFaceConsentForm'
import type { BiometricState } from '@/types/biometrics'

type Stage = 'intro' | 'consent' | 'capture' | 'result'

/** Dónde se retoma según lo que el servidor ya sabe de la persona. */
function initialStage(state: BiometricState): Stage {
  switch (faceEnrollmentStatus(state)) {
    case 'enrolled':
      return 'result'
    case 'incomplete':
      return 'capture'
    case 'consent_outdated':
      return 'consent'
    default:
      return 'intro'
  }
}

const INTRO_POINTS = [
  { icon: UserIcon, title: 'Tú decides', detail: 'Si prefieres no hacerlo, todo lo demás funciona igual.' },
  { icon: DocumentTextIcon, title: 'Qué guardamos', detail: 'Un código numérico de tu rostro y un recorte pequeño. La foto original no se guarda.' },
  { icon: ShieldCheckIcon, title: 'Para qué sirve', detail: 'Sirve para medir si el sistema te reconoce cuando cruzas el acceso. Solo la administración ve el resultado, y no abre puertas ni portones.' },
  { icon: TrashIcon, title: 'Puedes borrarlo', detail: 'Revocas la autorización desde Mi perfil y se borran tus códigos y recortes.' },
] as const

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1)
}

/**
 * "Reconocimiento en el acceso": explicación, autorización (texto del servidor, dos casillas), captura de las
 * tomas y resultado. Es opcional. La cámara solo se enciende con un toque en "Encender cámara" y se apaga al salir
 * de la captura. Sin imágenes del rostro en ninguna parte: solo posición y fecha.
 */
export function FaceStep(props: OnboardingStepScreenProps) {
  const query = useBiometricState()
  const state = query.data

  if (!state) {
    return (
      <StepScaffold
        icon={ViewfinderCircleIcon}
        title="Reconocimiento en el acceso"
        primary={{ label: 'Continuar', onClick: props.onSkip, disabled: query.isLoading }}
        onBack={props.onBack}
      >
        {query.isError ? (
          <LoadError message="No pudimos cargar el estado de tu registro." onRetry={() => void query.refetch()} />
        ) : (
          <ListSkeleton label="Cargando" rows={3} />
        )}
      </StepScaffold>
    )
  }

  if (!isFaceEnrollmentOffered(state)) {
    return (
      <StepScaffold
        icon={ViewfinderCircleIcon}
        title="Reconocimiento en el acceso"
        lead="Esta función no está disponible por ahora. Puedes seguir con el resto de la configuración."
        primary={{ label: 'Continuar', onClick: props.onNext }}
        onBack={props.onBack}
      >
        {null}
      </StepScaffold>
    )
  }

  return <FaceFlow state={state} {...props} />
}

function FaceFlow({ state, onNext, onBack, onSkip }: OnboardingStepScreenProps & { state: BiometricState }) {
  const [start] = useState<Stage>(() => initialStage(state))
  const [stage, setStage] = useState<Stage>(start)

  if (stage === 'intro') {
    return (
      <StepScaffold
        icon={ViewfinderCircleIcon}
        title="Reconocimiento en el acceso"
        lead="Puedes registrar tu rostro para que el sistema pueda reconocerte como residente cuando cruzas el acceso. Es opcional y puedes borrarlo cuando quieras."
        primary={{ label: 'Ver la autorización', onClick: () => setStage('consent'), disabled: !canRequestConsent(state) }}
        onBack={onBack}
        onSkip={onSkip}
      >
        <StepList label="Qué debes saber">
          {INTRO_POINTS.map((point) => (
            <StepRow key={point.title} icon={point.icon} title={point.title} detail={point.detail} />
          ))}
        </StepList>
        <p className="text-sm text-fg-muted">Toma unos 2 minutos. Necesitas la cámara de este equipo y buena luz.</p>
        {!canRequestConsent(state) ? (
          <p role="status" className="text-sm font-medium text-danger">
            No pudimos cargar la autorización. Vuelve a intentarlo más tarde.
          </p>
        ) : null}
      </StepScaffold>
    )
  }

  if (stage === 'consent') {
    return (
      <ConsentStage
        state={state}
        outdated={faceEnrollmentStatus(state) === 'consent_outdated'}
        onBack={start === 'intro' ? () => setStage('intro') : onBack}
        onSkip={onSkip}
        onGranted={() => setStage('capture')}
      />
    )
  }

  if (stage === 'capture') {
    return <CaptureStage state={state} onBack={onBack} onSkip={onSkip} onFinish={() => setStage('result')} />
  }

  // Con todas las tomas ya no hay nada más que capturar: "Atrás" sale del paso en vez de volver a una cámara sin toma pendiente.
  const progress = faceProgress(state)
  const nothingLeft = progress.complete && progress.pending.length === 0
  return <ResultStage state={state} onBack={nothingLeft ? onBack : () => setStage('capture')} onNext={onNext} />
}

interface ConsentStageProps {
  state: BiometricState
  outdated: boolean
  onBack: (() => void) | null
  onSkip: () => void
  onGranted: () => void
}

function ConsentStage({ state, outdated, onBack, onSkip, onGranted }: ConsentStageProps) {
  const form = useFaceConsentForm(state, onGranted)

  return (
    <StepScaffold
      icon={DocumentTextIcon}
      title="Autoriza el registro de tu rostro"
      lead={outdated ? 'La autorización cambió. Léela de nuevo y acéptala para seguir con tu registro.' : undefined}
      primary={{ label: 'Autorizar y continuar', onClick: form.submit, disabled: !form.canSubmit, pending: form.pending, pendingLabel: 'Registrando…' }}
      onBack={onBack}
      onSkip={onSkip}
      footerTop={<FaceConsentChecks form={form} />}
    >
      {form.text ? (
        <FaceConsentText text={form.text} />
      ) : (
        <p role="alert" className="text-sm font-medium text-danger">
          No pudimos cargar la autorización. Vuelve a intentarlo más tarde.
        </p>
      )}
    </StepScaffold>
  )
}

interface CaptureStageProps {
  state: BiometricState
  onBack: (() => void) | null
  onSkip: () => void
  onFinish: () => void
}

function CaptureStage({ state, onBack, onSkip, onFinish }: CaptureStageProps) {
  const controller = useFaceCaptureController(state)
  const { session, progress, primary, primaryRef } = controller
  const frontDone = state.enrollments.some((entry) => entry.pose === 'front')
  // La cámara se apaga en toda salida explícita; desmontar y ocultar la pestaña ya la apagan el hook.
  const leave = (action: () => void) => () => {
    session.stop()
    action()
  }
  const allDone = progress.complete && progress.pending.length === 0

  // Con las cinco tomas no hay una siguiente: se apaga la cámara y se muestra el resultado directamente.
  const { stop } = session
  useEffect(() => {
    if (!allDone) return
    stop()
    onFinish()
  }, [allDone, stop, onFinish])

  return (
    <StepScaffold
      title="Toma tus fotos"
      hideHeading={session.cameraStatus === 'live'}
      fill
      lead={`Son ${state.minPoses} tomas como mínimo. ${frontDone ? 'Con más posiciones tienes más ángulos registrados.' : 'Empezamos por la de frente.'}`}
      primary={{ label: primary.label, icon: VideoCameraIcon, onClick: primary.onClick, disabled: primary.disabled, pending: primary.pending, pendingLabel: 'Revisando…', buttonRef: primaryRef }}
      onBack={onBack ? leave(onBack) : null}
      onSkip={progress.complete ? leave(onFinish) : leave(onSkip)}
      skipLabel={progress.complete ? 'Terminar' : 'Terminar después'}
      skipVariant={progress.complete ? 'secondary' : 'text'}
    >
      <FaceCapturePanel controller={controller} />
    </StepScaffold>
  )
}

function ResultStage({ state, onBack, onNext }: { state: BiometricState; onBack: (() => void) | null; onNext: () => void }) {
  const saved = faceProgress(state).done.flatMap((pose) => {
    const entry = state.enrollments.find((candidate) => candidate.pose === pose)
    return entry ? [{ pose, savedOn: formatSavedOn(entry.createdAt) }] : []
  })
  const count = saved.length

  return (
    <StepScaffold
      icon={CheckHeroIcon}
      hero
      title="Tu rostro quedó registrado"
      lead={`${count === 1 ? '1 toma guardada' : `${count} tomas guardadas`}. La cámara ya está apagada.`}
      primary={{ label: 'Continuar', onClick: onNext }}
      onBack={onBack}
    >
      <StepList label="Tomas guardadas">
        {saved.map(({ pose, savedOn }) => (
          <StepRow
            key={pose}
            icon={POSE_ICONS[pose]}
            title={capitalize(POSE_LABELS[pose])}
            detail={savedOn ? `Guardada ${savedOn}` : 'Guardada'}
            trailing={<CheckIcon aria-hidden="true" className="size-5 text-success" />}
          />
        ))}
      </StepList>
      <p className="text-center text-[13px] text-fg-muted">Puedes revisar, repetir o borrar tus tomas en Mi perfil.</p>
    </StepScaffold>
  )
}
