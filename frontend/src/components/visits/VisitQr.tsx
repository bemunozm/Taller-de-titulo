import { QRCodeSVG } from 'qrcode.react'
import { forwardRef } from 'react'

interface VisitQrProps {
  /** Valor del QR (el `qrCode` de la visita). */
  value: string
  /** Lado en píxeles. El SVG es vectorial: las miniaturas también se exportan nítidas. */
  size?: number
  className?: string
}

/**
 * QR de una visita. Fondo blanco con margen de silencio, para que lo lea
 * cualquier lector en los dos temas. Acepta `ref` al `<svg>` para exportarlo.
 */
export const VisitQr = forwardRef<SVGSVGElement, VisitQrProps>(function VisitQr(
  { value, size = 204, className },
  ref,
) {
  return (
    <QRCodeSVG
      ref={ref}
      value={value}
      size={size}
      level="H"
      marginSize={2}
      role="img"
      aria-label="Código QR de la visita"
      className={className}
    />
  )
})
