import { useMutation, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { toast } from 'react-toastify'
import { resendFamilyMemberActivation } from '@/api/FamilyAPI'
import { SECONDARY_BUTTON } from '@/components/visits/visitButtonStyles'
import { visibleUserEmail } from '@/helpers/userDisplay'
import { getInitials } from '@/helpers/visitsView'
import { MY_HOUSEHOLD_KEY } from '@/hooks/useMyHousehold'
import type { HouseholdMember } from '@/types/household'

interface HouseholdMembersListProps {
  members: ReadonlyArray<HouseholdMember>
  viewerId: string
  /** El titular puede reenviar el correo a quien aún no activó su cuenta. */
  canResend: boolean
}

function Tag({ tone, children }: { tone: 'accent' | 'warning' | 'muted'; children: string }) {
  return (
    <span
      className={clsx(
        'inline-flex items-center rounded-full px-2 py-0.5 text-[11px] leading-4 font-semibold whitespace-nowrap',
        tone === 'accent' && 'bg-selected text-accent',
        tone === 'warning' && 'bg-warning/15 text-warning',
        tone === 'muted' && 'bg-surface-2 text-fg-muted',
      )}
    >
      {children}
    </span>
  )
}

/** Las personas del hogar, con su estado: quién es el titular y quién aún no activa su cuenta. */
export function HouseholdMembersList({ members, viewerId, canResend }: HouseholdMembersListProps) {
  const queryClient = useQueryClient()
  const resend = useMutation({
    mutationFn: (member: HouseholdMember) => resendFamilyMemberActivation(member.id),
    onSuccess: (_result, member) => toast.success(`Le enviamos de nuevo el correo a ${member.name || 'tu familiar'}.`),
    onError: (error: Error) => toast.error(error.message),
    onSettled: () => queryClient.invalidateQueries({ queryKey: MY_HOUSEHOLD_KEY }),
  })
  const resendingId = resend.isPending ? resend.variables?.id : undefined

  return (
    <ul aria-label="Personas de tu hogar" className="flex flex-col gap-2.5">
      {members.map((member) => {
        const email = visibleUserEmail(member.email)
        const isViewer = member.id === viewerId
        const displayName = member.name || email || 'Persona sin nombre'
        return (
          <li key={member.id} className="flex items-center gap-3.5 rounded-2xl border border-border bg-surface p-3.5">
            <span aria-hidden="true" className="flex size-10 shrink-0 items-center justify-center rounded-full bg-selected text-sm font-semibold text-accent">
              {getInitials(displayName) || '·'}
            </span>
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                <p className="min-w-0 truncate text-[15px] font-semibold text-fg" title={displayName}>
                  {displayName}
                </p>
                {isViewer ? <Tag tone="muted">Tú</Tag> : null}
                {member.isHead ? <Tag tone="accent">Titular</Tag> : null}
                {member.status === 'pending' ? <Tag tone="warning">Falta activar la cuenta</Tag> : null}
                {member.status === 'disabled' ? <Tag tone="muted">Cuenta deshabilitada</Tag> : null}
              </div>
              {email ? (
                <p className="truncate text-xs text-fg-muted" title={email}>
                  {email}
                </p>
              ) : null}
            </div>
            {canResend && member.status === 'pending' ? (
              <button
                type="button"
                disabled={resend.isPending}
                onClick={() => resend.mutate(member)}
                aria-label={`Reenviar el correo a ${displayName}`}
                className={clsx(SECONDARY_BUTTON, 'shrink-0 px-3 text-[13px]')}
              >
                {resendingId === member.id ? 'Enviando…' : 'Reenviar'}
              </button>
            ) : null}
          </li>
        )
      })}
    </ul>
  )
}
