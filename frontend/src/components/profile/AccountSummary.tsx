import { StatusChip, type StatusChipTone } from '@/components/onboarding/StatusChip'
import { roleSentence } from '@/helpers/profileIdentity'
import type { User } from '@/types/index'
import { Block } from './ProfileParts'

interface AccountStatus {
  tone: StatusChipTone
  label: string
}

/** El estado de la cuenta en palabras. Sin `status` (respuesta antigua) vale el correo confirmado. */
function accountStatusOf(user: Pick<User, 'status' | 'emailVerified'>): AccountStatus {
  switch (user.status) {
    case 'active':
      return { tone: 'success', label: 'Activa' }
    case 'pending':
      return { tone: 'warning', label: 'Pendiente de confirmación' }
    case 'disabled':
      return { tone: 'danger', label: 'Deshabilitada' }
    case 'anonymized':
      return { tone: 'muted', label: 'Anonimizada' }
    default:
      return user.emailVerified === false
        ? { tone: 'warning', label: 'Pendiente de confirmación' }
        : { tone: 'success', label: 'Activa' }
  }
}

function formatCreatedAt(date: Date): string {
  return Number.isNaN(date.getTime())
    ? ''
    : date.toLocaleDateString('es-CL', { day: 'numeric', month: 'long', year: 'numeric' })
}

/** "Tu cuenta": estado, desde cuándo existe y el rol en palabras. Sin la lista técnica de permisos. */
export function AccountSummary({ user }: { user: User }) {
  const status = accountStatusOf(user)
  const created = formatCreatedAt(user.createdAt)
  const role = roleSentence(user)

  return (
    <Block title="Tu cuenta" id="cuenta">
      <dl className="grid gap-x-6 gap-y-4 sm:grid-cols-3">
        <div className="flex flex-col gap-1">
          <dt className="text-xs text-fg-muted">Estado</dt>
          <dd>
            <StatusChip tone={status.tone}>{status.label}</StatusChip>
          </dd>
        </div>
        {created ? (
          <div className="flex flex-col gap-1">
            <dt className="text-xs text-fg-muted">Creada el</dt>
            <dd className="text-[15px] text-fg">{created}</dd>
          </div>
        ) : null}
        {role ? (
          <div className="flex flex-col gap-1">
            <dt className="text-xs text-fg-muted">Rol</dt>
            <dd className="text-[15px] text-fg">{role}</dd>
          </div>
        ) : null}
      </dl>
    </Block>
  )
}
