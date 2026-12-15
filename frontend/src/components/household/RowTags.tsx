import { SparklesIcon } from '@heroicons/react/24/outline'

/** "Conserje digital": solo aparece cuando está encendido (lo que se sale de lo normal). */
export function ConciergeTag() {
  return (
    <span className="inline-flex items-center gap-1.5 text-[13px] whitespace-nowrap text-fg-muted">
      <SparklesIcon aria-hidden="true" className="size-4 shrink-0" />
      Conserje digital
    </span>
  )
}

/** Etiqueta gris de una fila que no está en uso: "Desactivada" o "Eliminada". */
export function StateTag({ kind }: { kind: 'inactive' | 'deleted' }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-surface-2 px-2.5 py-1 text-xs font-semibold whitespace-nowrap text-fg-muted">
      <span aria-hidden="true" className="size-1.5 rounded-full bg-fg-muted/70" />
      {kind === 'deleted' ? 'Eliminada' : 'Desactivada'}
    </span>
  )
}
