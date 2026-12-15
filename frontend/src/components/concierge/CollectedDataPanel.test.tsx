import { describe, expect, it } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { CollectedDataPanel, type CollectedData } from './CollectedDataPanel'

function renderPanel(data: CollectedData): HTMLElement {
  render(<CollectedDataPanel data={data} />)
  return screen.getByRole('region', { name: 'Datos del visitante' })
}

/** Etiquetas de las celdas, en el orden en que se ven. */
function labels(panel: HTMLElement): string[] {
  return within(panel)
    .getAllByRole('term')
    .map((term) => term.textContent ?? '')
}

/** La celda (etiqueta + valor) de un dato. */
function cell(panel: HTMLElement, label: string): HTMLElement {
  const container = within(panel).getByText(label).parentElement
  if (!container) throw new Error(`Sin celda para ${label}`)
  return container
}

const NAME_AND_ID: CollectedData = { visitorName: 'Ana Pérez', visitorRut: '12.345.678-5' }

describe('CollectedDataPanel', () => {
  it('con 2 datos (sin vehículo) muestra solo nombre y RUT/pasaporte, en una fila', () => {
    const panel = renderPanel(NAME_AND_ID)

    expect(labels(panel)).toEqual(['Nombre', 'RUT/Pasaporte'])
    expect(within(panel).getByText('Ana Pérez')).toBeInTheDocument()
    expect(within(panel).getByText('12.345.678-5')).toBeInTheDocument()
    expect(cell(panel, 'Nombre')).not.toHaveClass('col-span-2')
    expect(cell(panel, 'RUT/Pasaporte')).not.toHaveClass('col-span-2')
  })

  it('con 3 datos agrega la patente en mayúsculas y a todo el ancho', () => {
    const panel = renderPanel({ ...NAME_AND_ID, vehiclePlate: 'abcd12' })

    expect(labels(panel)).toEqual(['Nombre', 'RUT/Pasaporte', 'Vehículo'])
    expect(within(panel).getByText('ABCD12')).toBeInTheDocument()
    expect(cell(panel, 'Vehículo')).toHaveClass('col-span-2')
  })

  it('con 4 datos agrega el motivo a todo el ancho, después de la patente', () => {
    const panel = renderPanel({ ...NAME_AND_ID, vehiclePlate: 'ABCD12', visitReason: 'Entrega de un paquete' })

    expect(labels(panel)).toEqual(['Nombre', 'RUT/Pasaporte', 'Vehículo', 'Motivo de visita'])
    expect(within(panel).getByText('Entrega de un paquete')).toBeInTheDocument()
    expect(cell(panel, 'Vehículo')).toHaveClass('col-span-2')
    expect(cell(panel, 'Motivo de visita')).toHaveClass('col-span-2')
  })

  it('el motivo sin vehículo también se muestra, a todo el ancho', () => {
    const panel = renderPanel({ ...NAME_AND_ID, visitReason: 'Visita familiar' })

    expect(labels(panel)).toEqual(['Nombre', 'RUT/Pasaporte', 'Motivo de visita'])
    expect(cell(panel, 'Motivo de visita')).toHaveClass('col-span-2')
  })

  it.each([
    ['ausentes', {}],
    ['vacíos', { vehiclePlate: '', visitReason: '' }],
    ['solo espacios', { vehiclePlate: '  ', visitReason: '   ' }],
  ])('con vehículo y motivo %s no deja celdas vacías ni rayas de más', (_case, extra: CollectedData) => {
    const panel = renderPanel({ ...NAME_AND_ID, ...extra })

    expect(labels(panel)).toEqual(['Nombre', 'RUT/Pasaporte'])
    expect(within(panel).queryByText('—')).not.toBeInTheDocument()
  })

  it('nunca muestra una celda de teléfono', () => {
    const panel = renderPanel({ ...NAME_AND_ID, vehiclePlate: 'ABCD12', visitReason: 'Entrega' })

    expect(within(panel).queryByText(/tel[eé]fono/i)).not.toBeInTheDocument()
  })

  it('antes de recibir datos, nombre y RUT/pasaporte muestran una raya y nada más', () => {
    const panel = renderPanel({})

    expect(labels(panel)).toEqual(['Nombre', 'RUT/Pasaporte'])
    expect(within(panel).getAllByText('—')).toHaveLength(2)
  })

  it('el residente notificado se muestra con su respuesta, sin sumar celdas', () => {
    const panel = renderPanel({ ...NAME_AND_ID, residentName: 'Carla Rojas', residentResponse: 'pending' })

    expect(within(panel).getByText('Residente notificado')).toBeInTheDocument()
    expect(within(panel).getByText('Carla Rojas')).toBeInTheDocument()
    expect(within(panel).getByText('Pendiente')).toBeInTheDocument()
    expect(labels(panel)).toEqual(['Nombre', 'RUT/Pasaporte'])
  })
})
