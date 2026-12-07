import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { SystemStatus } from '@/api/CameraAPI'
import { HealthLine } from './HealthLine'

const OK: SystemStatus = { video: 'ok', plates: 'ok', guardian: 'ok', platesStopped: 0, guardianStopped: 0 }

describe('HealthLine', () => {
  it('muestra el total y los indicadores; solo los que fallan se pintan', () => {
    render(<HealthLine count={6} system={{ ...OK, plates: 'down' }} />)
    expect(screen.getByText('6 cámaras')).toBeInTheDocument()
    expect(screen.getByText('Lectura de patentes detenida').closest('span')).toHaveClass('text-danger')
    expect(screen.getByText('Video funcionando').closest('span')).not.toHaveClass('text-danger')
  })

  it('una cámara en singular y sin datos del sistema solo queda el total', () => {
    render(<HealthLine count={1} system={undefined} />)
    expect(screen.getByText('1 cámara')).toBeInTheDocument()
    expect(screen.queryByText(/funcionando/)).not.toBeInTheDocument()
  })

  it('sin resumen del sistema muestra solo el total, sin afirmar que algo funciona', () => {
    render(<HealthLine count={4} system={undefined} />)
    expect(screen.getByText('4 cámaras')).toBeInTheDocument()
    expect(screen.queryByText(/funcionando|detenid|en espera/)).not.toBeInTheDocument()
  })
})
