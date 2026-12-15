import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { BIOMETRIC_POSES } from '@/types/biometrics'
import { POSE_ICONS } from './poseIconMap'

function pathOf(pose: (typeof BIOMETRIC_POSES)[number]): string {
  const Icon = POSE_ICONS[pose]
  const { container } = render(<Icon className="size-5" />)
  return container.querySelector('path')?.getAttribute('d') ?? ''
}

describe('siluetas de las posiciones', () => {
  it('cada posición tiene su propia silueta, decorativa y con el color del texto', () => {
    const paths = new Set<string>()
    for (const pose of BIOMETRIC_POSES) {
      const Icon = POSE_ICONS[pose]
      const { container, unmount } = render(<Icon className="size-5" />)
      const svg = container.querySelector('svg')
      expect(svg).toHaveAttribute('aria-hidden', 'true')
      expect(svg).toHaveAttribute('stroke', 'currentColor')
      expect(svg).toHaveAttribute('fill', 'none')
      expect(svg).toHaveClass('size-5')
      paths.add(pathOf(pose))
      unmount()
    }
    expect(paths.size).toBe(BIOMETRIC_POSES.length)
  })

  it('la vista previa es un espejo: la marca de "izquierda" queda a la izquierda de la pantalla y la de "derecha" a la derecha', () => {
    // La marca es el último trazo de la silueta: x pequeña (borde izquierdo) para la izquierda, x grande para la derecha.
    const left = pathOf('left')
    const right = pathOf('right')
    expect(left.endsWith('M3.5 6L1.5 9.5 3.5 13')).toBe(true)
    expect(right.endsWith('M20.5 6l2 3.5-2 3.5')).toBe(true)
  })
})
