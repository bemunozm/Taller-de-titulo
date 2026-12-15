import clsx from 'clsx'
import { formatChileanPlate, normalizePlate } from '@/helpers/visitsView'

interface LicensePlateProps {
  plate: string
  className?: string
}

/**
 * Patente dibujada como patente. Es un objeto físico (fondo blanco, letras
 * oscuras) y se ve igual en los dos temas, por eso lleva colores fijos.
 */
export function LicensePlate({ plate, className }: LicensePlateProps) {
  return (
    <span
      role="img"
      aria-label={`Patente ${normalizePlate(plate)}`}
      className={clsx(
        'inline-flex flex-col items-center rounded-md border-[1.5px] border-[#0b1f33] bg-white px-[9px] pt-[3px] pb-0.5 font-mono text-sm leading-none font-bold tracking-[0.1em] text-[#0b1f33]',
        className,
      )}
    >
      {formatChileanPlate(plate)}
      <span aria-hidden="true" className="mt-0.5 font-sans text-[6px] leading-[1.2] font-semibold tracking-[0.3em]">
        CHILE
      </span>
    </span>
  )
}
