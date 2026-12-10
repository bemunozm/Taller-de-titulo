import { HomeIcon, UserPlusIcon } from '@heroicons/react/24/outline'
import { useState } from 'react'
import { HouseholdInvitationsList } from '@/components/onboarding/HouseholdInvitationsList'
import { HouseholdMembersList } from '@/components/onboarding/HouseholdMembersList'
import { InlineConfirm } from '@/components/onboarding/InlineConfirm'
import { InviteMemberSheet } from '@/components/onboarding/InviteMemberSheet'
import { StepScaffold } from '@/components/onboarding/OnboardingFrame'
import { EmptyState, ListSkeleton, LoadError } from '@/components/onboarding/OnboardingParts'
import type { OnboardingStepScreenProps } from '@/components/onboarding/onboardingStepProps'
import { SECONDARY_BUTTON } from '@/components/visits/visitButtonStyles'
import { describeHouseholdSize, hasInvitedSomeone, isHouseholdFull } from '@/helpers/familyInvite'
import { useMyHousehold } from '@/hooks/useMyHousehold'
import { householdUnitLabel } from '@/types/household'

export function HouseholdStep({ user, onNext, onBack, onSkip }: OnboardingStepScreenProps) {
  const [inviteOpen, setInviteOpen] = useState(false)
  const [sentTo, setSentTo] = useState<string | null>(null)
  const household = useMyHousehold()
  const data = household.data
  const isHead = user.isHouseholdHead === true

  // El tope y el "N de M" son los del servidor (`currentMembers`: miembros vigentes + solicitudes pendientes).
  const full = data ? isHouseholdFull(data.currentMembers, data.maxMembers) : false
  const canInvite = isHead && !!data && data.canInvite && !full
  const unit = data ? householdUnitLabel(data.unit) : null
  const invitedSomeone = data ? hasInvitedSomeone(data, user.id) : false
  // "Ahora no" solo mientras el titular no haya invitado a nadie.
  const nothingDone = isHead && !invitedSomeone

  const headMember = data?.members.find((member) => member.isHead || member.id === data.headUserId)

  // Otra acción (invitar de nuevo) borra la confirmación anterior.
  const openInvite = () => {
    setSentTo(null)
    setInviteOpen(true)
  }
  const primary =
    canInvite && !invitedSomeone
      ? { label: 'Invitar a un familiar', onClick: openInvite }
      : { label: 'Continuar', onClick: onNext, disabled: household.isLoading }

  return (
    <>
      <StepScaffold
        icon={HomeIcon}
        title={isHead ? 'Invita a tu hogar' : 'Tu hogar'}
        lead={
          isHead
            ? 'Eres el titular de tu hogar: puedes pedir que sumen a las demás personas que viven contigo. La administración revisa cada solicitud y, si la aprueba, esa persona recibe un correo para activar su cuenta.'
            : 'Estas son las personas de tu hogar. Solo el titular puede invitar a otras personas.'
        }
        primary={primary}
        onBack={onBack}
        onSkip={nothingDone ? onSkip : null}
      >
        {household.isLoading ? (
          <ListSkeleton label="Cargando tu hogar" rows={3} />
        ) : household.isError ? (
          <LoadError message="No pudimos cargar tu hogar." onRetry={() => void household.refetch()} />
        ) : !data ? (
          <EmptyState icon={HomeIcon} title="Todavía no tienes un hogar asignado">
            La administración del condominio te asigna a tu hogar. Cuando lo haga, podrás verlo aquí.
          </EmptyState>
        ) : (
          <div className="flex flex-col gap-4">
            <div className="flex min-w-0 flex-col gap-0.5">
              <p className="truncate text-[17px] font-semibold text-fg">{unit ? `${data.name || 'Tu hogar'} · ${unit}` : data.name || 'Tu hogar'}</p>
              <p className="text-[13px] text-fg-muted">{describeHouseholdSize(data.currentMembers, data.maxMembers)}</p>
            </div>

            <InlineConfirm message={sentTo ? `Solicitud enviada a ${sentTo}` : null} />

            <HouseholdMembersList members={data.members} viewerId={user.id} canResend={isHead} successFeedback="none" />

            {isHead ? (
              <>
                <HouseholdInvitationsList invitations={data.invitations} canCancel={isHead} successFeedback="none" />
                {full ? (
                  <p role="status" className="rounded-xl bg-surface-2 px-3.5 py-3 text-sm text-fg-muted">
                    Tu hogar ya llegó al máximo de {data.maxMembers} personas, contando las solicitudes pendientes. Si necesitas sumar a alguien más, pídeselo a la administración.
                  </p>
                ) : !data.canInvite ? (
                  <p role="status" className="rounded-xl bg-surface-2 px-3.5 py-3 text-sm text-fg-muted">
                    Por ahora no puedes invitar a más personas. Consulta con la administración.
                  </p>
                ) : invitedSomeone ? (
                  <button type="button" onClick={openInvite} className={`${SECONDARY_BUTTON} self-start`}>
                    <UserPlusIcon aria-hidden="true" className="size-4" />
                    Invitar a otra persona
                  </button>
                ) : null}
              </>
            ) : (
              <p className="rounded-xl bg-surface-2 px-3.5 py-3 text-sm leading-snug text-fg-muted">
                {headMember
                  ? `${headMember.name} es el titular del hogar.`
                  : 'Tu hogar aún no tiene un titular definido. La administración puede asignarlo.'}
              </p>
            )}
          </div>
        )}
      </StepScaffold>

      <InviteMemberSheet open={inviteOpen} onClose={() => setInviteOpen(false)} onSent={setSentTo} />
    </>
  )
}
