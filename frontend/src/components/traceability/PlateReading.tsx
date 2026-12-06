import clsx from 'clsx'
import { getPlateReading } from '@/helpers/plateReading'

interface PlateReadingProps {
  plate: string
  meta: unknown
}

/**
 * Lectura de la patente letra por letra: marca en ámbar las letras que el
 * lector leyó con dudas. Si el servidor no entregó datos de la lectura, no
 * muestra nada.
 */
export function PlateReading({ plate, meta }: PlateReadingProps) {
  const reading = getPlateReading(plate, meta)
  if (!reading) return null

  return (
    <section aria-labelledby="plate-reading-title" className="flex flex-col gap-2.5">
      <h3 id="plate-reading-title" className="text-xs font-semibold tracking-[0.06em] text-fg-muted">
        LECTURA DE LA PATENTE
      </h3>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <ol className="flex gap-1.5">
          {reading.letters.map((letter, index) => (
            <li
              // La patente puede repetir letras: la posición es parte de su identidad y la lista nunca se reordena.
              key={`${index}-${letter.char}`}
              className="flex w-8 flex-col items-center gap-0.5 rounded-md bg-surface-2 pt-1 pb-1.5 font-mono text-[15px] leading-none font-bold text-fg"
            >
              {letter.char}
              {letter.confidence !== null ? (
                <span
                  aria-hidden="true"
                  className={clsx('h-0.5 w-4 rounded-full', letter.doubtful ? 'bg-warning' : 'bg-success')}
                />
              ) : null}
              {letter.doubtful ? <span className="sr-only">, leída con dudas</span> : null}
            </li>
          ))}
        </ol>
        <p className="min-w-0 flex-1 basis-40 text-xs text-fg-muted">
          {reading.agreement}
          {reading.agreement && reading.verdict ? <br /> : null}
          {reading.verdict}
        </p>
      </div>
    </section>
  )
}
