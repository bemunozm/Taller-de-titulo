import { forwardRef } from 'react'
import { QRCodeSVG } from 'qrcode.react'
import { wrapLines } from '@/helpers/virtualAccess'

/** Lienzo del afiche: 180 × 250 mm en vertical (cabe en Carta y en A4 con 10 mm de margen). */
export const POSTER_WIDTH = 1800
export const POSTER_HEIGHT = 2500

const FONT = '"Helvetica Neue", Helvetica, Arial, sans-serif'
const QR_SIZE = 1000
const QR_X = (POSTER_WIDTH - QR_SIZE) / 2
const QR_Y = 880

const STEPS: ReadonlyArray<readonly string[]> = [
  ['Escanea el QR con la', 'cámara de tu celular'],
  ['Escribe el código que', 'te compartieron'],
  ['La puerta se abre'],
]

interface VirtualAccessPosterProps {
  /** Nombre del condominio (el que entrega el estado del acceso). */
  condominiumName: string
  /** Dirección que codifica el QR (`origen + /acceso/<token>`). */
  accessUrl: string
  /** Dirección legible del aviso de privacidad. */
  privacyDisplayUrl: string
}

/**
 * Afiche del kiosco virtual. Es un solo SVG con textos de tipografía del sistema: se imprime, se previsualiza y
 * se exporta a PNG idéntico (un SVG dentro de una imagen no carga fuentes externas). Negro sobre blanco y trazos
 * gruesos: se lee igual impreso en blanco y negro. El QR lleva corrección de errores alta y zona de silencio de
 * 4 módulos; mide unos 100 mm, suficiente para leerlo a un metro.
 */
export const VirtualAccessPoster = forwardRef<SVGSVGElement, VirtualAccessPosterProps>(function VirtualAccessPoster(
  { condominiumName, accessUrl, privacyDisplayUrl },
  ref,
) {
  const nameLines = condominiumName ? wrapLines(condominiumName.toUpperCase(), 22, 2) : []
  const longest = Math.max(0, ...nameLines.map((line) => line.length))
  const nameSize = longest > 26 ? 44 : nameLines.length > 1 || longest > 20 ? 54 : 64

  return (
    <svg
      ref={ref}
      xmlns="http://www.w3.org/2000/svg"
      viewBox={`0 0 ${POSTER_WIDTH} ${POSTER_HEIGHT}`}
      role="img"
      aria-label="Afiche del acceso por QR"
      fontFamily={FONT}
      className="block h-auto w-full"
    >
      <rect width={POSTER_WIDTH} height={POSTER_HEIGHT} fill="#ffffff" />
      <rect x="30" y="30" width={POSTER_WIDTH - 60} height={POSTER_HEIGHT - 60} rx="64" fill="none" stroke="#000000" strokeWidth="14" />

      {nameLines.map((line, index) => (
        <text
          key={line}
          x={POSTER_WIDTH / 2}
          y={170 + index * (nameSize + 14)}
          textAnchor="middle"
          fontSize={nameSize}
          fontWeight="700"
          letterSpacing="6"
          fill="#000000"
        >
          {line}
        </text>
      ))}

      <text x={POSTER_WIDTH / 2} y="460" textAnchor="middle" fontSize="215" fontWeight="800" letterSpacing="-4" fill="#000000">
        ¿Vienes
      </text>
      <text x={POSTER_WIDTH / 2} y="665" textAnchor="middle" fontSize="215" fontWeight="800" letterSpacing="-4" fill="#000000">
        de visita?
      </text>
      <text x={POSTER_WIDTH / 2} y="780" textAnchor="middle" fontSize="58" fill="#000000">
        Abre la puerta desde tu celular, sin instalar nada.
      </text>

      <rect x={QR_X - 24} y={QR_Y - 24} width={QR_SIZE + 48} height={QR_SIZE + 48} rx="36" fill="#ffffff" stroke="#000000" strokeWidth="12" />
      <g transform={`translate(${QR_X} ${QR_Y})`}>
        <QRCodeSVG value={accessUrl} size={QR_SIZE} level="H" marginSize={4} bgColor="#ffffff" fgColor="#000000" />
      </g>

      {STEPS.map((lines, index) => {
        const cx = 300 + index * 600
        return (
          <g key={lines[0]}>
            <circle cx={cx} cy="2105" r="48" fill="#000000" />
            <text x={cx} y="2125" textAnchor="middle" fontSize="58" fontWeight="800" fill="#ffffff">
              {index + 1}
            </text>
            {lines.map((line, lineIndex) => (
              <text key={line} x={cx} y={2210 + lineIndex * 50} textAnchor="middle" fontSize="42" fontWeight="600" fill="#000000">
                {line}
              </text>
            ))}
          </g>
        )
      })}

      <line x1="140" y1="2326" x2={POSTER_WIDTH - 140} y2="2326" stroke="#000000" strokeWidth="4" />
      <text x={POSTER_WIDTH / 2} y="2384" textAnchor="middle" fontSize="34" fill="#000000">
        Tus datos se tratan según el aviso de privacidad:
      </text>
      <text x={POSTER_WIDTH / 2} y="2430" textAnchor="middle" fontSize="36" fontWeight="700" fill="#000000">
        {privacyDisplayUrl}
      </text>
    </svg>
  )
})
