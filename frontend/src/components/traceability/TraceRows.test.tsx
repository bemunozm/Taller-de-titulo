import { screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { imageBlob } from '@/test/imageBlob'
import { renderWithProviders } from '@/test/renderWithProviders'
import { makeAnomalyItem, makeAttempt, makePassage } from '@/test/traceFixtures'
import { AlertRow, PersonRow, VehicleRow } from './TraceRows'

const http = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() }))
vi.mock('@/lib/axios', () => ({ default: http }))

const NOW = new Date(2026, 11, 5, 18, 30, 0)

beforeEach(() => {
  vi.clearAllMocks()
  http.get.mockResolvedValue({ data: imageBlob() })
})

function row(attempt = makeAttempt(), selected = false) {
  return renderWithProviders(<VehicleRow attempt={attempt} now={NOW} href="/traceability?tab=vehicles&item=x" selected={selected} />)
}

describe('VehicleRow', () => {
  it('es un solo enlace con hora, patente, quién, cámara, dirección y resultado', () => {
    row()

    const link = screen.getByRole('link')
    expect(link).toHaveAttribute('href', '/traceability?tab=vehicles&item=x')
    expect(link).toHaveTextContent('18:04')
    expect(link).toHaveTextContent('Familia Rojas Pérez')
    expect(link).toHaveTextContent('Portón principal · Casa 14')
    expect(link).toHaveTextContent('Entrada')
    expect(link).toHaveTextContent('Permitido')
    expect(screen.getByRole('img', { name: 'Patente KJTR42' })).toBeInTheDocument()
  })

  it('la fila seleccionada se marca con aria-current', () => {
    row(makeAttempt(), true)

    expect(screen.getByRole('link')).toHaveAttribute('aria-current', 'true')
  })

  it('una fila sin seleccionar no lleva aria-current', () => {
    row()

    expect(screen.getByRole('link')).not.toHaveAttribute('aria-current')
  })

  it('Por aprobar: "espera en la entrada" y la etiqueta ámbar', () => {
    row(makeAttempt({ decision: 'Pendiente', residente: null, expiresAt: new Date(2026, 11, 5, 18, 35).toISOString() }))

    const link = screen.getByRole('link')
    expect(link).toHaveTextContent('Vehículo desconocido')
    expect(link).toHaveTextContent('Portón principal · espera en la entrada')
    expect(link).toHaveTextContent('Por aprobar')
  })

  it('un pendiente vencido se ve como "Sin respuesta"', () => {
    row(makeAttempt({ decision: 'Pendiente', residente: null, expiresAt: new Date(2026, 11, 5, 18, 10).toISOString() }))

    expect(screen.getByRole('link')).toHaveTextContent('Sin respuesta')
    expect(screen.getByRole('link')).not.toHaveTextContent('Por aprobar')
  })

  it('Denegado, Solo registrado y Sin respuesta usan sus nombres nuevos', () => {
    const { unmount } = row(makeAttempt({ decision: 'Denegado', residente: null }))
    expect(screen.getByRole('link')).toHaveTextContent('Denegado')
    unmount()

    const second = row(makeAttempt({ decision: 'Registrado', passage: null, method: 'Patente - Registro' }))
    expect(screen.getByRole('link')).toHaveTextContent('Solo registrado')
    expect(screen.getByRole('link')).toHaveTextContent('Sin determinar')
    second.unmount()

    row(makeAttempt({ decision: 'Expirado', residente: null }))
    expect(screen.getByRole('link')).toHaveTextContent('Sin respuesta')
  })

  it('una lectura repetida se ve atenuada, salvo que esté seleccionada', () => {
    const first = row(makeAttempt({ decision: 'Duplicado' }))
    expect(screen.getByRole('link')).toHaveTextContent('Repetido')
    expect(screen.getByRole('link').className).toContain('opacity-75')
    first.unmount()

    row(makeAttempt({ decision: 'Duplicado' }), true)
    expect(screen.getByRole('link').className).not.toContain('opacity-75')
  })

  it('pide la miniatura del cuadro; sin cuadro, la del recorte; sin ninguna, no pide nada', async () => {
    const attempt = makeAttempt()
    const first = row(attempt)
    await vi.waitFor(() => expect(http.get).toHaveBeenCalledWith('/detections/plates/d1/frame', expect.anything()))
    first.unmount()

    http.get.mockClear()
    const cropOnly = row({ ...attempt, detection: { ...attempt.detection, hasFrame: false } })
    await vi.waitFor(() => expect(http.get).toHaveBeenCalledWith('/detections/plates/d1/crop', expect.anything()))
    cropOnly.unmount()

    http.get.mockClear()
    row({ ...attempt, detection: { ...attempt.detection, hasFrame: false, hasCrop: false } })
    expect(http.get).not.toHaveBeenCalled()
  })
})

describe('estructura apilada (celular)', () => {
  // jsdom no mide layout. Ancho mínimo a 320px: 248px de fila - 72px de miniatura - 12px de gap
  // = 164px de texto; cada dato va en su propio elemento (patente, título y subtítulo no comparten
  // línea con nada), con `min-w-0` + `truncate`, así ninguno puede quedar reducido a una letra.
  it('patente, título y subtítulo son elementos separados; dirección y etiqueta van en la línea de pie', () => {
    row()

    const plate = screen.getByRole('img', { name: 'Patente KJTR42' })
    const title = screen.getByText('Familia Rojas Pérez')
    const subtitle = screen.getByText('Portón principal · Casa 14')
    const direction = screen.getByText('Entrada')
    const tag = screen.getByText('Permitido')

    for (const [a, b] of [[plate, title], [title, subtitle], [plate, subtitle]] as const) {
      expect(a.contains(b)).toBe(false)
      expect(b.contains(a)).toBe(false)
    }
    expect(title.className).toContain('truncate')
    expect(title.className).toContain('min-w-0')
    expect(subtitle.className).toContain('truncate')
    const footer = direction.closest('.flex-wrap')
    expect(footer).not.toBeNull()
    expect(footer).toContainElement(tag)
    expect(footer).not.toContainElement(title)
  })

  it('sin patente, el título ocupa su propia línea y las etiquetas están en el pie', () => {
    renderWithProviders(<AlertRow alert={makeAnomalyItem()} href="/x" selected={false} />)

    const title = screen.getByText('Intrusión en zona prohibida')
    const risk = screen.getByText('Riesgo alto')
    const status = screen.getByText('Abierta')
    expect(title.className).toContain('truncate')
    expect(risk.closest('.flex-wrap')).toContainElement(status)
    expect(risk.closest('.flex-wrap')).not.toContainElement(title)
  })
})

describe('AlertRow', () => {
  function alertRow(overrides = {}) {
    return renderWithProviders(<AlertRow alert={makeAnomalyItem(overrides)} href="/traceability?tab=alerts&item=y" selected={false} />)
  }

  it('tipo, cámara, lo que vio la IA y las dos etiquetas: riesgo y estado', () => {
    alertRow()

    const link = screen.getByRole('link')
    expect(link).toHaveTextContent('18:10')
    expect(link).toHaveTextContent('Intrusión en zona prohibida')
    expect(link).toHaveTextContent('Cerco norte · Una persona adulta cruzó el cerco norte')
    expect(link).toHaveTextContent('Riesgo alto')
    expect(link).toHaveTextContent('Abierta')
  })

  it('Analizando y Sin evaluar, con el mismo tipo de alerta que el detalle', () => {
    const first = alertRow({ aiStatus: 'pending', suspicionLevel: null, aiReasoning: null, anomalyType: 'loitering' })
    expect(screen.getByRole('link')).toHaveTextContent('Merodeo prolongado')
    expect(screen.getByRole('link')).toHaveTextContent('Analizando')
    expect(screen.getByRole('link')).toHaveTextContent('La IA está revisando la imagen')
    first.unmount()

    alertRow({ aiStatus: 'failed', suspicionLevel: null, aiReasoning: null, status: 'dismissed', anomalyType: 'x' })
    expect(screen.getByRole('link')).toHaveTextContent('Actividad anómala')
    expect(screen.getByRole('link')).toHaveTextContent('Sin evaluar')
    expect(screen.getByRole('link')).toHaveTextContent('Descartada')
  })

  it('el riesgo bajo va en neutro, no en verde', () => {
    alertRow({ suspicionLevel: 'LOW', status: 'false_alarm' })

    const low = screen.getByText('Riesgo bajo')
    expect(low.className).toContain('text-fg-muted')
    expect(low.className).not.toContain('success')
    expect(screen.getByText('Falsa alarma')).toBeInTheDocument()
  })

  it('una cámara sin nombre no muestra el identificador interno', () => {
    alertRow({ cameraName: null, cameraId: 'ffffffff-1111' })

    expect(screen.getByRole('link')).toHaveTextContent('Cámara sin identificar')
    expect(screen.getByRole('link')).not.toHaveTextContent('ffffffff')
  })
})

describe('PersonRow', () => {
  it('"Una persona entró al condominio", la cámara y la etiqueta Entró', () => {
    renderWithProviders(<PersonRow passage={makePassage()} href="/traceability?tab=people&item=z" selected={false} />)

    const link = screen.getByRole('link')
    expect(link).toHaveTextContent('18:06')
    expect(link).toHaveTextContent('Una persona entró al condominio')
    expect(link).toHaveTextContent('Acceso peatonal')
    expect(link).toHaveTextContent('Entró')
  })

  it('con rostro muestra una etiqueta discreta y sin él no', () => {
    const withFace = renderWithProviders(<PersonRow passage={makePassage({ hasFace: true })} href="/x" selected={false} />)
    expect(screen.getByRole('link')).toHaveTextContent('Con rostro')
    withFace.unmount()

    renderWithProviders(<PersonRow passage={makePassage({ hasFace: false })} href="/x" selected={false} />)
    expect(screen.getByRole('link')).not.toHaveTextContent('Con rostro')
  })

  it('una salida dice Salió', () => {
    renderWithProviders(<PersonRow passage={makePassage({ direction: 'exit' })} href="/x" selected />)

    expect(screen.getByRole('link')).toHaveTextContent('Una persona salió del condominio')
    expect(screen.getByRole('link')).toHaveAttribute('aria-current', 'true')
  })
})

describe('miniaturas de alertas y personas', () => {
  it('alerta: pide la foto solo con hasSnapshot true', async () => {
    const withPhoto = renderWithProviders(<AlertRow alert={makeAnomalyItem({ id: 'al-1', hasSnapshot: true })} href="/x" selected={false} />)
    await vi.waitFor(() => expect(http.get).toHaveBeenCalledWith('/anomalies/al-1/snapshot', expect.anything()))
    withPhoto.unmount()

    http.get.mockClear()
    renderWithProviders(<AlertRow alert={makeAnomalyItem({ id: 'al-2', hasSnapshot: false })} href="/x" selected={false} />)
    expect(http.get).not.toHaveBeenCalled()
  })

  it('persona: pide la foto solo con hasSnapshot true', async () => {
    const withPhoto = renderWithProviders(<PersonRow passage={makePassage({ id: 'pp-1', hasSnapshot: true })} href="/x" selected={false} />)
    await vi.waitFor(() => expect(http.get).toHaveBeenCalledWith('/pedestrian-passages/pp-1/snapshot', expect.anything()))
    withPhoto.unmount()

    http.get.mockClear()
    renderWithProviders(<PersonRow passage={makePassage({ id: 'pp-2', hasSnapshot: false })} href="/x" selected={false} />)
    expect(http.get).not.toHaveBeenCalled()
  })

  it('si tras un refetch la fila pasa de sin foto a con foto, la pide entonces', async () => {
    const view = (hasSnapshot: boolean) => <PersonRow passage={makePassage({ id: 'pp-3', hasSnapshot })} href="/x" selected={false} />
    const { rerender } = renderWithProviders(view(false))
    expect(http.get).not.toHaveBeenCalled()

    rerender(view(true))
    await vi.waitFor(() => expect(http.get).toHaveBeenCalledWith('/pedestrian-passages/pp-3/snapshot', expect.anything()))
  })
})
