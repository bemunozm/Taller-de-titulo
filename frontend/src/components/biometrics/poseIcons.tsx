import type { ComponentType, SVGProps } from 'react'

type IconProps = SVGProps<SVGSVGElement>
type Icon = ComponentType<IconProps>

/**
 * Siluetas de cabeza de cada posición. Trazo con `currentColor`, decorativas (`aria-hidden`): el nombre de la
 * posición siempre va escrito al lado. "Izquierda" y "derecha" se dibujan como las ve la persona en la vista
 * previa, que es un espejo: la marca de la izquierda queda a la izquierda de la pantalla.
 */
function PoseSvg({ children, ...props }: IconProps) {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.9}
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    >
      {children}
    </svg>
  )
}

export const FrontPoseIcon: Icon = (props) => (
  <PoseSvg {...props}>
    <path d="M12 5.5a4.2 4.2 0 1 0 0 8.4 4.2 4.2 0 0 0 0-8.4zM5 21c.8-3.6 3.4-5.2 7-5.2s6.2 1.6 7 5.2" />
  </PoseSvg>
)

export const LeftPoseIcon: Icon = (props) => (
  <PoseSvg {...props}>
    <path d="M10.5 5.5a4.2 4.2 0 1 0 0 8.4 4.2 4.2 0 0 0 0-8.4zM6 21c.8-3.6 3.4-5.2 6.5-5.2s5.7 1.6 6.5 5.2M3.5 6L1.5 9.5 3.5 13" />
  </PoseSvg>
)

export const RightPoseIcon: Icon = (props) => (
  <PoseSvg {...props}>
    <path d="M13.5 5.5a4.2 4.2 0 1 0 0 8.4 4.2 4.2 0 0 0 0-8.4zM5 21c.8-3.6 3.4-5.2 6.5-5.2s5.7 1.6 6.5 5.2M20.5 6l2 3.5-2 3.5" />
  </PoseSvg>
)

export const DownPoseIcon: Icon = (props) => (
  <PoseSvg {...props}>
    <path d="M12 6.5a4.2 4.2 0 1 0 0 8.4 4.2 4.2 0 0 0 0-8.4zM5 21c.8-3 3.4-4 7-4s6.2 1 7 4M10 2.5l2 2 2-2" />
  </PoseSvg>
)

export const UpPoseIcon: Icon = (props) => (
  <PoseSvg {...props}>
    <path d="M12 4.5a4.2 4.2 0 1 0 0 8.4 4.2 4.2 0 0 0 0-8.4zM5 21c.8-3.6 3.4-5.2 7-5.2s6.2 1.6 7 5.2M10 16.5l2-2 2 2" />
  </PoseSvg>
)
