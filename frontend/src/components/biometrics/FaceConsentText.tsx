import clsx from 'clsx'
import { useEffect, useId, useRef } from 'react'
import { splitConsentText } from '@/helpers/faceConsentText'

interface FaceConsentTextProps {
  /** El texto exacto que entrega el servidor (`state.consentText`). Nunca se guarda una copia aquí. */
  text: string
  className?: string
  /** Lleva el foco al título al mostrarse (cuando abre en el lugar de lo que la persona tocó). */
  focusTitle?: boolean
}

/** Muestra la autorización tal como la entrega el servidor, sin reescribirla. */
export function FaceConsentText({ text, className, focusTitle = false }: FaceConsentTextProps) {
  const titleId = useId()
  const titleRef = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    if (focusTitle) titleRef.current?.focus({ preventScroll: true })
  }, [focusTitle])
  const { title, paragraphs } = splitConsentText(text)

  return (
    <section aria-labelledby={titleId} className={clsx('flex flex-col gap-3 rounded-2xl border border-hairline bg-surface-2/60 p-5', className)}>
      <h2 id={titleId} ref={titleRef} tabIndex={focusTitle ? -1 : undefined} className="text-[17px] leading-snug font-semibold text-fg outline-none">
        {title}
      </h2>
      {paragraphs.map((paragraph, slot) => (
        // El texto del servidor es fijo durante la lectura: el orden no cambia.
        <p key={`${slot}-${paragraph.slice(0, 24)}`} className="text-[15px] leading-relaxed whitespace-pre-line text-fg">
          {paragraph}
        </p>
      ))}
    </section>
  )
}
