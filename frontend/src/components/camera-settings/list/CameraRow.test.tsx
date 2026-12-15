import { screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { getCameraStatus } from '@/helpers/cameraStatus'
import { PASSAGE_LINE, makeCamera, makeEntry, zoneOf } from '@/test/cameraFixtures'
import { renderWithProviders } from '@/test/renderWithProviders'
import type { CameraStatusEntry } from '@/api/CameraAPI'
import type { Camera } from '@/types/index'
import { CameraRow } from './CameraRow'

function renderRow(camera: Camera, entry?: CameraStatusEntry, options: { selected?: boolean; showOrganization?: boolean } = {}) {
  return renderWithProviders(
    <CameraRow
      camera={camera}
      status={getCameraStatus(camera, entry)}
      href={`?camera=${camera.id}`}
      selected={options.selected ?? false}
      replace={false}
      showOrganization={options.showOrganization ?? false}
    />,
  )
}

describe('CameraRow', () => {
  it('es un enlace con el nombre, el lugar y el estado', () => {
    renderRow(makeCamera(), makeEntry({ state: 'working', plates: { enabled: true, worker: 'running' } }))
    const link = screen.getByRole('link')
    expect(link).toHaveAttribute('href', expect.stringContaining('?camera='))
    expect(within(link).getByText('Portón principal')).toBeInTheDocument()
    expect(within(link).getByText('Acceso vehicular')).toBeInTheDocument()
    expect(within(link).getByText('Funcionando')).toBeInTheDocument()
  })

  it('"Abre el portón" solo con patentes encendido y control de acceso', () => {
    renderRow(makeCamera({ enableLpr: true, lprSettings: { action: 'access' } }), makeEntry())
    expect(screen.getByText('Abre el portón')).toBeInTheDocument()
    expect(screen.queryByText('Registra patentes')).not.toBeInTheDocument()
  })

  it('con patentes en solo registrar dice "Registra patentes" y no abre el portón', () => {
    renderRow(makeCamera({ enableLpr: true, lprSettings: { action: 'register' } }), makeEntry())
    expect(screen.getByText('Registra patentes')).toBeInTheDocument()
    expect(screen.queryByText('Abre el portón')).not.toBeInTheDocument()
  })

  it('patentes apagado con control de acceso guardado no abre el portón', () => {
    renderRow(makeCamera({ enableLpr: false, lprSettings: { action: 'access' } }), makeEntry())
    expect(screen.queryByText('Abre el portón')).not.toBeInTheDocument()
    expect(screen.getByText('Solo video')).toBeInTheDocument()
  })

  it('el Guardián resume zonas, portón y conteo de personas', () => {
    renderRow(
      makeCamera({
        enableGuardian: true,
        guardianZones: [zoneOf('intrusion'), zoneOf('loitering'), zoneOf('gate-safety')],
        guardianPassageLine: PASSAGE_LINE,
      }),
      makeEntry(),
    )
    expect(screen.getByText('2 zonas de alerta')).toBeInTheDocument()
    expect(screen.getByText('Protege el portón')).toBeInTheDocument()
    expect(screen.getByText('Cuenta personas')).toBeInTheDocument()
  })

  it('una zona de alerta va en singular', () => {
    renderRow(makeCamera({ enableGuardian: true, guardianZones: [zoneOf('intrusion')] }), makeEntry())
    expect(screen.getByText('1 zona de alerta')).toBeInTheDocument()
  })

  it.each([
    ['unregistered', 'Sin registrar'],
    ['degraded', 'Con fallas'],
    ['idle', 'En espera'],
  ] as const)('estado %s se ve como "%s"', (state, label) => {
    renderRow(makeCamera(), makeEntry({ state }))
    expect(screen.getByText(label)).toBeInTheDocument()
  })

  it('conectando cuando el lector está iniciando', () => {
    renderRow(makeCamera({ enableLpr: true }), makeEntry({ plates: { enabled: true, worker: 'starting' } }))
    expect(screen.getByText('Conectando')).toBeInTheDocument()
  })

  it('desactivada: estado propio y la fila va atenuada', () => {
    renderRow(makeCamera({ active: false }), makeEntry({ state: 'disabled' }))
    expect(screen.getByText('Desactivada')).toBeInTheDocument()
    expect(screen.getByText('Portón principal').closest('span')).toHaveClass('opacity-60')
  })

  it('el super administrador ve el condominio junto al lugar; los demás no', () => {
    const camera = makeCamera({ organizationName: 'Condominio San Lorenzo' })
    const view = renderRow(camera, makeEntry(), { showOrganization: true })
    expect(screen.getByText('Acceso vehicular · Condominio San Lorenzo')).toBeInTheDocument()
    view.unmount()
    renderRow(camera, makeEntry(), { showOrganization: false })
    expect(screen.queryByText(/San Lorenzo/)).not.toBeInTheDocument()
  })

  it('marca la fila seleccionada para lectores de pantalla', () => {
    renderRow(makeCamera(), makeEntry(), { selected: true })
    expect(screen.getByRole('link')).toHaveAttribute('aria-current', 'true')
  })

  it('una cámara sin nombre ni lugar no rompe la fila', () => {
    renderRow(makeCamera({ name: '', location: undefined }), makeEntry())
    expect(screen.getByText('Sin nombre')).toBeInTheDocument()
  })
})
