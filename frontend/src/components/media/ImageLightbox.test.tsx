import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { ImageLightbox } from './ImageLightbox'

const props = { open: true, onClose: () => undefined, src: 'blob:x', blob: new Blob(['x'], { type: 'image/jpeg' }), alt: 'Foto', downloadName: 'foto' }

describe('ImageLightbox', () => {
  it('por defecto ofrece descargar (Trazabilidad no cambia)', () => {
    render(<ImageLightbox {...props} />)
    expect(screen.getByRole('button', { name: /Descargar/ })).toBeInTheDocument()
  })

  it('con allowDownload apagado no ofrece descargar y deja cerrar', () => {
    render(<ImageLightbox {...props} allowDownload={false} />)
    expect(screen.queryByRole('button', { name: /Descargar/ })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Cerrar' })).toBeInTheDocument()
  })
})
