import clsx from 'clsx'
import { useId, useState, type ReactNode } from 'react'
import { BottomSheet, BottomSheetBody, BottomSheetFooter, BottomSheetHeader } from '@/components/ui/BottomSheet'
import { SECONDARY_BUTTON } from '@/components/visits/visitButtonStyles'
import { DELETED_USER_NAME } from '@/helpers/userDisplay'
import { describeDisableWarning } from '@/helpers/userStatus'
import type { UserListItem } from '@/types/userAdmin'

const DANGER_BUTTON =
  'inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-danger px-4 text-sm font-semibold whitespace-nowrap text-white ' +
  'transition-[opacity,scale] duration-150 ease-(--ease-out) active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ' +
  'disabled:opacity-50 disabled:active:scale-100 motion-reduce:transition-none motion-reduce:active:scale-100 pointer-fine:hover:opacity-90'

interface ConfirmSheetProps {
  open: boolean
  title: string
  children: ReactNode
  confirmLabel: string
  busyLabel: string
  busy: boolean
  /** Bloquea la confirmación hasta que la persona acepte lo que implica. */
  confirmDisabled?: boolean
  error: string | null
  onConfirm: () => void
  onClose: () => void
}

/** Hoja de confirmación: texto, error del servidor y dos botones. Mientras se guarda no se cierra. */
function ConfirmSheet({ open, title, children, confirmLabel, busyLabel, busy, confirmDisabled = false, error, onConfirm, onClose }: ConfirmSheetProps) {
  return (
    <BottomSheet open={open} onClose={onClose} dismissible={!busy} size="md" desktopSurface="surface" spacious>
      <BottomSheetHeader title={title} />
      <BottomSheetBody className="flex flex-col gap-3.5 pt-1">
        {children}
        {error ? (
          <p role="alert" className="rounded-xl bg-danger/12 p-3 text-sm text-danger">
            {error}
          </p>
        ) : null}
      </BottomSheetBody>
      <BottomSheetFooter>
        <div className="flex gap-2.5 lg:justify-end">
          <button type="button" className={clsx(SECONDARY_BUTTON, 'flex-1 lg:flex-none')} disabled={busy} onClick={onClose}>
            Cancelar
          </button>
          <button type="button" className={clsx(DANGER_BUTTON, 'flex-1 lg:flex-none')} disabled={busy || confirmDisabled} onClick={onConfirm}>
            {busy ? busyLabel : confirmLabel}
          </button>
        </div>
      </BottomSheetFooter>
    </BottomSheet>
  )
}

/** Mantiene la última cuenta mientras la hoja se cierra, para que el texto no desaparezca a mitad de la salida. */
function useShownUser(user: UserListItem | null): UserListItem | null {
  const [shown, setShown] = useState<UserListItem | null>(user)
  if (user && user !== shown) setShown(user)
  return user ?? shown
}

interface AccountSheetProps {
  /** La cuenta a la que se aplica; `null` cierra la hoja. */
  user: UserListItem | null
  busy: boolean
  error: string | null
  onConfirm: (user: UserListItem) => void
  onClose: () => void
}

/**
 * Deshabilitar es la única baja: la cuenta se conserva unos días y luego se anonimiza (Ley 21.719). El aviso dice la
 * fecha exacta y qué se borra.
 */
export function UserDisableSheet({ user, busy, error, onConfirm, onClose }: AccountSheetProps) {
  const shown = useShownUser(user)
  return (
    <ConfirmSheet
      open={user !== null}
      title={`¿Deshabilitar a ${shown?.name ?? ''}?`}
      confirmLabel="Deshabilitar"
      busyLabel="Deshabilitando…"
      busy={busy}
      error={error}
      onConfirm={() => shown && onConfirm(shown)}
      onClose={onClose}
    >
      <p className="text-sm leading-relaxed text-fg-muted">{describeDisableWarning()}</p>
    </ConfirmSheet>
  )
}

/** Borrar ahora: lo mismo que la anonimización a los 30 días, pero sin esperar. Pide aceptar que no tiene vuelta. */
export function UserEraseSheet({ user, busy, error, onConfirm, onClose }: AccountSheetProps) {
  const shown = useShownUser(user)
  const [acknowledged, setAcknowledged] = useState(false)
  // Al cerrarse la hoja (por cancelar o por terminar) la próxima apertura parte sin aceptar.
  if (user === null && acknowledged) setAcknowledged(false)
  const checkboxId = useId()

  return (
    <ConfirmSheet
      open={user !== null}
      title={`¿Borrar ahora los datos de ${shown?.name ?? ''}?`}
      confirmLabel="Borrar sus datos ahora"
      busyLabel="Borrando…"
      busy={busy}
      confirmDisabled={!acknowledged}
      error={error}
      onConfirm={() => shown && onConfirm(shown)}
      onClose={onClose}
    >
      <p className="text-sm leading-relaxed text-fg-muted">
        La cuenta se anonimiza en este momento: se borran su nombre, correo, RUT, teléfono y foto, y también sus vehículos.
        Sus visitas quedan a nombre de "{DELETED_USER_NAME}". No se puede deshacer ni volver a habilitar la cuenta.
      </p>
      <label htmlFor={checkboxId} className="flex min-h-11 cursor-pointer items-start gap-3 rounded-xl bg-surface-2 p-3 text-sm text-fg">
        <input
          id={checkboxId}
          type="checkbox"
          checked={acknowledged}
          onChange={(event) => setAcknowledged(event.target.checked)}
          className="mt-0.5 size-5 shrink-0 accent-brand"
        />
        Entiendo que es irreversible.
      </label>
    </ConfirmSheet>
  )
}
