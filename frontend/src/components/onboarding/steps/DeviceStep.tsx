import { DevicePhoneMobileIcon } from '@heroicons/react/24/outline'
import { CameraBlock } from '@/components/onboarding/device/CameraBlock'
import { InstallBlock } from '@/components/onboarding/device/InstallBlock'
import { NotificationsBlock } from '@/components/onboarding/device/NotificationsBlock'
import { StepScaffold } from '@/components/onboarding/OnboardingFrame'
import type { OnboardingStepScreenProps } from '@/components/onboarding/onboardingStepProps'
import { recordDismissal } from '@/helpers/pushInvitation'
import { deriveNotificationSignal } from '@/hooks/useDeviceSignals'
import { usePushChannel } from '@/hooks/usePushChannel'

/**
 * "Instala Vigilia y activa los permisos": instalar la app, activar los avisos y permitir la cámara. Es opcional y
 * no pide ningún permiso por su cuenta: cada uno se pide solo cuando la persona toca su botón.
 *
 * Quien termina de instalar abre la app instalada (otra ventana, con su propio almacenamiento), inicia sesión y
 * cae de nuevo aquí (ver `resolveInitialStepIndex`): por eso este paso va justo después de Privacidad.
 */
export function DeviceStep({ user, onNext, onBack, onSkip }: OnboardingStepScreenProps) {
  const channel = usePushChannel()
  const noticesPending = deriveNotificationSignal(channel.status) === 'pending'

  // Seguir sin activar los avisos cuenta como "ahora no": la invitación automática de Vigilia no vuelve a
  // insistir de inmediato (`usePushInvitation` la pospone por semanas). Si los activó, ya no hay nada que insistir.
  const leave = (advance: () => void) => () => {
    if (noticesPending) recordDismissal()
    advance()
  }

  return (
    <StepScaffold
      icon={DevicePhoneMobileIcon}
      title="Instala Vigilia y activa los permisos"
      lead="Con Vigilia instalada y los avisos activos te enteras al instante de lo que pasa en tu hogar. Todo es opcional y se hace con un toque: no pedimos ningún permiso sin que tú lo decidas."
      primary={{ label: 'Continuar', onClick: leave(onNext) }}
      onBack={onBack}
      onSkip={noticesPending ? leave(onSkip) : null}
    >
      <div className="flex flex-col divide-y divide-hairline overflow-hidden rounded-2xl border border-hairline bg-surface shadow-card">
        <InstallBlock />
        <NotificationsBlock channel={channel} isHouseholdHead={user.isHouseholdHead === true} />
        <CameraBlock />
      </div>
    </StepScaffold>
  )
}
