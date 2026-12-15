import clsx from 'clsx'
import { USER_STATUS_LABEL } from '@/helpers/userStatus'
import type { UserStatus } from '@/types/userAdmin'

interface UserStatusTagProps {
  status: UserStatus
  className?: string
}

/**
 * El estado de la cuenta. Color solo para las excepciones: "Activa" es texto gris; se pintan las cuentas por
 * activar (ámbar) y las deshabilitadas (rojo). La anonimizada va en una píldora neutra.
 */
export function UserStatusTag({ status, className }: UserStatusTagProps) {
  if (status === 'active') {
    return <span className={clsx('text-sm text-fg-muted', className)}>{USER_STATUS_LABEL.active}</span>
  }
  return (
    <span
      className={clsx(
        'inline-flex w-fit items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold whitespace-nowrap',
        status === 'pending' && 'bg-warning/16 text-warning',
        status === 'disabled' && 'bg-danger/14 text-danger',
        status === 'anonymized' && 'bg-surface-2 text-fg-muted',
        className,
      )}
    >
      <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />
      {USER_STATUS_LABEL[status]}
    </span>
  )
}
