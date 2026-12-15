import { render, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { buildAuditDiff } from '@/helpers/auditDiff'
import { AuditChanges } from './AuditChanges'

describe('AuditChanges', () => {
  it('edición: Antes → Después de lo que cambió', () => {
    const diff = buildAuditDiff({ action: 'UPDATE', entityType: 'Camera', oldValue: { enableLpr: false }, newValue: { enableLpr: true } })
    render(<AuditChanges diff={diff} />)
    const section = screen.getByRole('region', { name: 'Qué cambió' })
    expect(within(section).getByText('Lectura de patentes')).toBeInTheDocument()
    expect(within(section).getByText('Apagada')).toBeInTheDocument()
    expect(within(section).getByText('Encendida')).toBeInTheDocument()
  })

  it('registro nuevo: "Quedó así", solo valores nuevos', () => {
    const diff = buildAuditDiff({ action: 'CREATE', entityType: 'Camera', oldValue: null, newValue: { name: 'Portón 2', location: 'Norte' } })
    render(<AuditChanges diff={diff} />)
    expect(screen.getByRole('region', { name: 'Quedó así' })).toBeInTheDocument()
    expect(screen.getByText('Portón 2')).toBeInTheDocument()
    expect(screen.queryByText('Antes:')).toBeNull()
  })

  it('eliminación: "Lo que había"', () => {
    const diff = buildAuditDiff({ action: 'DELETE', entityType: 'Vehicle', oldValue: { plate: 'AB**12', brand: 'Kia' }, newValue: null })
    render(<AuditChanges diff={diff} />)
    expect(screen.getByRole('region', { name: 'Lo que había' })).toBeInTheDocument()
    expect(screen.getByText('AB••12')).toBeInTheDocument()
  })

  it('un dato protegido se ve como "Dato protegido"', () => {
    const diff = buildAuditDiff({ action: 'UPDATE', entityType: 'Visit', oldValue: { requestedPlate: '[REDACTED]' }, newValue: { requestedPlate: 'AB**12' } })
    render(<AuditChanges diff={diff} />)
    expect(screen.getByText('Dato protegido')).toBeInTheDocument()
    expect(screen.queryByText(/REDACTED/)).toBeNull()
  })

  it('una lista dice qué se agregó y qué se quitó', () => {
    const diff = buildAuditDiff({
      action: 'UPDATE',
      entityType: 'Camera',
      oldValue: { roles: [{ id: '1', name: 'Conserje' }] },
      newValue: { roles: [{ id: '2', name: 'Guardia' }] },
    })
    render(<AuditChanges diff={diff} />)
    expect(screen.getByText('Agregó 1, quitó 1')).toBeInTheDocument()
    expect(screen.getByText(/Guardia/)).toBeInTheDocument()
    expect(screen.getByText(/Conserje/)).toBeInTheDocument()
  })

  it('un rol: agrega y quita permisos y los dice con frases llanas, no con nombres técnicos', () => {
    const role = { id: 'r1', name: 'Jardinería', description: null, permissions: ['visits.check-in', 'visits.read'] }
    const diff = buildAuditDiff({
      action: 'PERMISSION_GRANT',
      entityType: 'Role',
      oldValue: role,
      newValue: { ...role, permissions: ['visits.read', 'visits.create', 'cameras.read'] },
    })
    render(<AuditChanges diff={diff} />)
    const section = screen.getByRole('region', { name: 'Qué cambió' })
    expect(within(section).getByText('Agregó 2, quitó 1')).toBeInTheDocument()
    expect(within(section).getByText(/Crear una visita, Ver la lista de cámaras/)).toBeInTheDocument()
    expect(within(section).getByText(/Registrar la entrada de una visita/)).toBeInTheDocument()
    expect(section.textContent).not.toMatch(/visits.|cameras./)
  })

  it('restaurar un rol dice que volvió, no "sin cambios"', () => {
    const role = { id: 'r1', name: 'Jardinería', description: null, permissions: ['visits.read'] }
    const diff = buildAuditDiff({ action: 'UPDATE', entityType: 'Role', oldValue: role, newValue: { ...role }, description: 'Rol restaurado' })
    render(<AuditChanges diff={diff} />)
    expect(screen.getByText('El rol volvió a estar disponible con el mismo nombre y los mismos permisos.')).toBeInTheDocument()
    expect(screen.queryByText(/No se detectaron cambios/)).toBeNull()
  })

  it('sin cambios detectables lo dice', () => {
    const diff = buildAuditDiff({ action: 'UPDATE', entityType: 'Camera', oldValue: { name: 'A' }, newValue: { name: 'A' } })
    render(<AuditChanges diff={diff} />)
    expect(screen.getByText(/No se detectaron cambios/)).toBeInTheDocument()
  })

  it('el dibujo de las zonas se dice con una frase', () => {
    const same = { zoneCount: 1, zoneTypes: ['intrusion'] }
    const diff = buildAuditDiff({ action: 'UPDATE', entityType: 'Camera', oldValue: same, newValue: { ...same }, description: 'Zonas del guardián visual actualizadas' })
    render(<AuditChanges diff={diff} />)
    expect(screen.getByText('Se modificó el dibujo de las zonas.')).toBeInTheDocument()
  })

  it('sin nada que mostrar no pinta nada', () => {
    const { container } = render(<AuditChanges diff={{ mode: 'none' }} />)
    expect(container).toBeEmptyDOMElement()
  })
})
