import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { toast } from 'react-toastify'
import { resendFamilyMemberActivation } from '@/api/FamilyAPI'
import { InlineConfirm } from '@/components/onboarding/InlineConfirm'
import { StatusChip } from '@/components/onboarding/StatusChip'
import { StepList, StepRow } from '@/components/onboarding/StepRow'
import { TEXT_BUTTON } from '@/components/visits/visitButtonStyles'
import { visibleUserEmail } from '@/helpers/userDisplay'
import { getInitials } from '@/helpers/visitsView'
import { MY_HOUSEHOLD_KEY } from '@/hooks/useMyHousehold'
import type { HouseholdMember } from '@/types/household'

interface HouseholdMembersListProps {
  members: ReadonlyArray<HouseholdMember>
  viewerId: string
  /** El titular puede reenviar el correo a quien aún no activó su cuenta. */
  canResend: boolean
  /** `none`: el reenvío se confirma en la fila, sin aviso flotante (asistente de bienvenida). */
  successFeedback?: 'toast' | 'none'
}

/** Las personas del hogar, con su estado: quién es el titular y quién aún no activa su cuenta. */
export function HouseholdMembersList({ members, viewerId, canResend, successFeedback = 'toast' }: HouseholdMembersListProps) {
  const queryClient = useQueryClient()
  const [resentId, setResentId] = useState<string | null>(null)
  const resend = useMutation({
    mutationFn: (member: HouseholdMember) => resendFamilyMemberActivation(member.id),
    onSuccess: (_result, member) => {
      if (successFeedback === 'toast') toast.success(`Le enviamos de nuevo el correo a ${member.name || 'tu familiar'}.`)
      else setResentId(member.id)
    },
    onError: (error: Error) => toast.error(error.message),
    onSettled: () => queryClient.invalidateQueries({ queryKey: MY_HOUSEHOLD_KEY }),
  })
  const resendingId = resend.isPending ? resend.variables?.id : undefined

  return (
    <StepList label="Personas de tu hogar">
      {members.map((member) => {
        const email = visibleUserEmail(member.email)
        const isViewer = member.id === viewerId
        const displayName = member.name || email || 'Persona sin nombre'
        return (
          <StepRow
            key={member.id}
            leading={
              <span aria-hidden="true" className="flex size-10 shrink-0 items-center justify-center rounded-full bg-selected text-sm font-semibold text-accent">
                {getInitials(displayName) || '·'}
              </span>
            }
            title={
              <span className="block truncate" title={displayName}>
                {displayName}
              </span>
            }
            chips={
              <>
                {isViewer ? <StatusChip tone="accent">Tú</StatusChip> : null}
                {member.isHead ? <StatusChip tone="muted">Titular</StatusChip> : null}
                {member.status === 'pending' ? <StatusChip tone="warning">Falta activar la cuenta</StatusChip> : null}
                {member.status === 'disabled' ? <StatusChip tone="muted">Cuenta deshabilitada</StatusChip> : null}
              </>
            }
            detail={
              email ? (
                <span className="block truncate text-xs" title={email}>
                  {email}
                </span>
              ) : undefined
            }
            trailing={
              canResend && member.status === 'pending' ? (
                <button
                  type="button"
                  disabled={resend.isPending}
                  onClick={() => {
                    setResentId(null)
                    resend.mutate(member)
                  }}
                  aria-label={`Reenviar el correo a ${displayName}`}
                  className={`${TEXT_BUTTON} px-3`}
                >
                  {resendingId === member.id ? 'Enviando…' : 'Reenviar'}
                </button>
              ) : undefined
            }
          >
            {successFeedback === 'none' && canResend && member.status === 'pending' ? (
              <InlineConfirm message={resentId === member.id ? 'Correo reenviado' : null} className="mt-1" />
            ) : null}
          </StepRow>
        )
      })}
    </StepList>
  )
}
