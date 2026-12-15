interface RoleDeletedToastProps {
  name: string
  onUndo: () => void
  closeToast?: () => void
}

/** Aviso de rol eliminado, con "Deshacer" (restaura el rol). */
export function RoleDeletedToast({ name, onUndo, closeToast }: RoleDeletedToastProps) {
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <span>{name} quedó en Eliminados.</span>
      <button
        type="button"
        onClick={() => {
          onUndo()
          closeToast?.()
        }}
        className="inline-flex min-h-11 items-center rounded-lg px-1 font-semibold underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
      >
        Deshacer
      </button>
    </span>
  )
}
