import type { ComponentType, ReactNode, SVGProps } from 'react'

interface HomeEmptyProps {
  icon: ComponentType<SVGProps<SVGSVGElement>>
  title: string
  description: string
  /** Siguiente paso: un botón o un enlace. */
  action?: ReactNode
}

/** Una tarjeta sin nada que mostrar: explica para qué sirve y ofrece el siguiente paso. */
export function HomeEmpty({ icon: Icon, title, description, action }: HomeEmptyProps) {
  return (
    <div className="flex items-start gap-3.5">
      <span aria-hidden="true" className="flex size-10 shrink-0 items-center justify-center rounded-full bg-surface-2 text-fg-muted">
        <Icon className="size-5" />
      </span>
      <div className="flex min-w-0 flex-col items-start gap-3">
        <div>
          <p className="text-base font-semibold text-fg">{title}</p>
          <p className="text-sm text-fg-muted">{description}</p>
        </div>
        {action}
      </div>
    </div>
  )
}
