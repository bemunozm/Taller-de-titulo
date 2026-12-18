import { describe, expect, it } from 'vitest'
import { buildAuditDiff, formatAuditDateTime, humanizeKey, softenMask, summarizeDiff, type AuditDiff, type DiffRow } from './auditDiff'

const CAMERA = { id: 'c1', organizationId: 'o1', name: 'Portón 1', enableLpr: false, enableGuardian: true, active: true }

function rows(diff: AuditDiff): DiffRow[] {
  if (diff.mode === 'none' || diff.mode === 'unchanged' || diff.mode === 'note') throw new Error(`sin filas: ${diff.mode}`)
  return diff.rows
}

describe('buildAuditDiff: edición', () => {
  it('solo muestra lo que cambió, con rótulos y valores en español', () => {
    const diff = buildAuditDiff({
      action: 'UPDATE',
      entityType: 'Camera',
      oldValue: CAMERA,
      newValue: { ...CAMERA, enableLpr: true },
    })
    expect(diff.mode).toBe('edit')
    expect(rows(diff)).toHaveLength(1)
    expect(rows(diff)[0]).toMatchObject({
      label: 'Lectura de patentes',
      before: { text: 'Apagada' },
      after: { text: 'Encendida' },
      summary: 'Encendió la lectura de patentes',
    })
  })

  it('los booleanos sin rótulo propio se dicen "Sí" y "No"', () => {
    const diff = buildAuditDiff({ action: 'UPDATE', entityType: 'User', oldValue: { emailVerified: false }, newValue: { emailVerified: true } })
    expect(rows(diff)[0]).toMatchObject({ label: 'Correo verificado', before: { text: 'No' }, after: { text: 'Sí' } })
  })

  it('las fechas se leen en hora local legible', () => {
    const iso = new Date(2026, 11, 8, 15, 28).toISOString()
    const diff = buildAuditDiff({ action: 'UPDATE', entityType: 'Unit', oldValue: { deactivatedAt: null }, newValue: { deactivatedAt: iso } })
    expect(rows(diff)[0]).toMatchObject({ label: 'Desactivada el', before: { text: 'Sin dato', empty: true }, after: { text: '8 dic 2026, 15:28' } })
  })

  it('los valores de enumeración se traducen', () => {
    const diff = buildAuditDiff({ action: 'UPDATE', entityType: 'User', oldValue: { status: 'active' }, newValue: { status: 'disabled' } })
    expect(rows(diff)[0]).toMatchObject({ before: { text: 'Activa' }, after: { text: 'Deshabilitada' } })
  })

  it('un dato protegido se dice "Dato protegido", nunca como texto técnico', () => {
    const diff = buildAuditDiff({ action: 'UPDATE', entityType: 'Visit', oldValue: { requestedPlate: '[REDACTED]' }, newValue: { requestedPlate: 'AB**12' } })
    const [row] = rows(diff)
    expect(row.before).toEqual({ text: 'Dato protegido', protected: true })
    expect(row.after?.text).toBe('AB••12')
    expect(JSON.stringify(diff)).not.toContain('REDACTED')
  })

  it('una lista dice cuánto se agregó y se quitó, con el detalle', () => {
    const diff = buildAuditDiff({
      action: 'UPDATE',
      entityType: 'Camera',
      oldValue: { roles: [{ id: 'r1', name: 'Administrador' }, { id: 'r2', name: 'Conserje' }] },
      newValue: { roles: [{ id: 'r1', name: 'Administrador' }, { id: 'r3', name: 'Guardia' }, { id: 'r4', name: 'Jardinería' }] },
    })
    const [row] = rows(diff)
    expect(row.list).toEqual({ added: ['Guardia', 'Jardinería'], removed: ['Conserje'], protectedCount: 0 })
    expect(row.summary).toBe('Agregó 2, quitó 1 en roles con acceso')
  })

  it('los ids sin nombre se omiten (quedan en los datos técnicos)', () => {
    const diff = buildAuditDiff({
      action: 'UPDATE',
      entityType: 'Visit',
      oldValue: { hostId: 'a', familyId: 'b', status: 'pending' },
      newValue: { hostId: 'c', familyId: 'd', status: 'active' },
    })
    expect(rows(diff).map((row) => row.key)).toEqual(['status'])
  })

  it('un objeto relacionado se dice por su nombre, no por su id', () => {
    const diff = buildAuditDiff({
      action: 'UPDATE',
      entityType: 'Family',
      oldValue: { unit: { id: 'u1', identifier: 'A-101' } },
      newValue: { unit: { id: 'u2', identifier: 'B-202' } },
    })
    expect(rows(diff)[0]).toMatchObject({ label: 'Unidad', before: { text: 'A-101' }, after: { text: 'B-202' } })
  })

  it('un campo desconocido recibe una etiqueta legible derivada del nombre', () => {
    const diff = buildAuditDiff({ action: 'UPDATE', entityType: 'Camera', oldValue: { fieldOfView: 90 }, newValue: { fieldOfView: 120 } })
    expect(rows(diff)[0].label).toBe('Field of view')
  })

  it('una clave ausente en un lado no se inventa', () => {
    const diff = buildAuditDiff({ action: 'UPDATE', entityType: 'Camera', oldValue: { name: 'A' }, newValue: { name: 'A', location: 'Norte' } })
    expect(diff.mode).toBe('unchanged')
  })

  it('sin cambios detectables lo dice', () => {
    expect(buildAuditDiff({ action: 'UPDATE', entityType: 'Camera', oldValue: CAMERA, newValue: { ...CAMERA } }).mode).toBe('unchanged')
  })

  it('un tipo de dato sin diccionario también compara', () => {
    const diff = buildAuditDiff({ action: 'UPDATE', entityType: 'Algo', oldValue: { color: 'rojo' }, newValue: { color: 'azul' } })
    expect(rows(diff)[0]).toMatchObject({ label: 'Color', before: { text: 'rojo' }, after: { text: 'azul' } })
  })
})

describe('buildAuditDiff: sin antes y sin después', () => {
  it('creación: solo valores nuevos, y solo los que se conocen', () => {
    const diff = buildAuditDiff({
      action: 'CREATE',
      entityType: 'Camera',
      oldValue: null,
      newValue: { id: 'c1', name: 'Portón 2', location: 'Norte', sourceUrl: '[REDACTED]', extraTechnicalField: 7, enableLpr: false },
    })
    expect(diff.mode).toBe('created')
    expect(rows(diff).map((row) => row.label)).toEqual(['Nombre', 'Ubicación', 'Lectura de patentes'])
    expect(rows(diff).every((row) => row.before === null)).toBe(true)
  })

  it('eliminación: solo los valores anteriores', () => {
    const diff = buildAuditDiff({ action: 'DELETE', entityType: 'Vehicle', oldValue: { id: 'v1', plate: 'AB**12', brand: 'Kia', ownerId: 'x' }, newValue: null })
    expect(diff.mode).toBe('deleted')
    expect(rows(diff).map((row) => [row.label, row.before?.text])).toEqual([
      ['Patente', 'AB••12'],
      ['Marca', 'Kia'],
    ])
  })

  it('un cambio sin valor anterior lo dice y muestra los valores nuevos', () => {
    const diff = buildAuditDiff({ action: 'UPDATE', entityType: 'Family', oldValue: null, newValue: { id: 'f1', active: true, deletedAt: null, memberCount: 3 } })
    expect(diff.mode).toBe('no-before')
    expect(rows(diff).map((row) => row.label)).toEqual(['Estado', 'Miembros'])
  })

  it('una orden o lectura sin nada que comparar no genera tabla', () => {
    expect(buildAuditDiff({ action: 'CREATE', entityType: 'DoorOpenCommand', oldValue: null, newValue: { source: 'lpr', delivered: true } }).mode).toBe('none')
    expect(buildAuditDiff({ action: 'READ', entityType: null, oldValue: null, newValue: null }).mode).toBe('none')
  })
})

describe('buildAuditDiff: formas nuevas del contrato', () => {
  it('encender el lector de patentes: {id, name, enableLpr}', () => {
    const diff = buildAuditDiff({
      action: 'UPDATE',
      entityType: 'Camera',
      oldValue: { id: 'c1', name: 'Portón 1', enableLpr: false },
      newValue: { id: 'c1', name: 'Portón 1', enableLpr: true },
    })
    expect(summarizeDiff(diff)).toBe('Encendió la lectura de patentes')
  })

  it('encender el Guardián', () => {
    const diff = buildAuditDiff({ action: 'UPDATE', entityType: 'Camera', oldValue: { enableGuardian: true }, newValue: { enableGuardian: false } })
    expect(summarizeDiff(diff)).toBe('Apagó el Guardián')
  })

  it('zonas: cantidad y tipos', () => {
    const diff = buildAuditDiff({
      action: 'UPDATE',
      entityType: 'Camera',
      oldValue: { id: 'c1', name: 'Patio', zoneCount: 1, zoneTypes: ['intrusion'] },
      newValue: { id: 'c1', name: 'Patio', zoneCount: 2, zoneTypes: ['intrusion', 'loitering'] },
    })
    expect(rows(diff).map((row) => [row.label, row.before?.text, row.after?.text])).toEqual([
      ['Zonas de detección', '1', '2'],
      ['Tipos de zona', 'Intrusión', 'Intrusión, Merodeo'],
    ])
  })

  it('zonas: si solo cambió el dibujo, no dice "sin cambios"', () => {
    const same = { id: 'c1', name: 'Patio', zoneCount: 1, zoneTypes: ['intrusion'] }
    const diff = buildAuditDiff({ action: 'UPDATE', entityType: 'Camera', oldValue: same, newValue: { ...same }, description: 'Zonas del guardián visual actualizadas' })
    expect(diff).toEqual({ mode: 'note', text: 'Se modificó el dibujo de las zonas.' })
  })

  it('línea de paso del Guardián', () => {
    const diff = buildAuditDiff({
      action: 'UPDATE',
      entityType: 'Camera',
      oldValue: { id: 'c1', name: 'Acceso', hasPassageLine: false, passageLineExitSide: null },
      newValue: { id: 'c1', name: 'Acceso', hasPassageLine: true, passageLineExitSide: 'left' },
    })
    expect(rows(diff).map((row) => [row.label, row.before?.text, row.after?.text])).toEqual([
      ['Línea de paso', 'Sin línea', 'Dibujada'],
      ['Lado de salida', 'Sin dato', 'Izquierda'],
    ])
  })

  it('ajustes del lector: de valores por defecto a personalizados', () => {
    const diff = buildAuditDiff({
      action: 'UPDATE',
      entityType: 'Camera',
      oldValue: { id: 'c1', name: 'Acceso', enableLpr: true, lprSettings: null },
      newValue: { id: 'c1', name: 'Acceso', enableLpr: true, lprSettings: { sampleFps: 5, zoneCount: 0 } },
    })
    expect(rows(diff)[0]).toMatchObject({ label: 'Ajustes del lector de patentes', before: { text: 'Valores por defecto' }, after: { text: 'Personalizados' } })
  })

  it('ajustes del lector: compara cada ajuste cuando ambos lados los traen', () => {
    const diff = buildAuditDiff({
      action: 'UPDATE',
      entityType: 'Camera',
      oldValue: { enableLpr: true, lprSettings: { sampleFps: 5, hasDirectionLine: false, crop: { minWidth: 40 } } },
      newValue: { enableLpr: true, lprSettings: { sampleFps: 8, hasDirectionLine: true, crop: { minWidth: 60 } } },
    })
    expect(rows(diff).map((row) => [row.label, row.before?.text, row.after?.text])).toEqual([
      ['Lecturas por segundo', '5', '8'],
      ['Línea de dirección', 'Sin línea', 'Dibujada'],
      ['Ancho mínimo de la patente', '40', '60'],
    ])
  })

  it('ajustes del lector: "cuenta los vehículos del acceso" y "cuándo registra" con rótulos propios', () => {
    const diff = buildAuditDiff({
      action: 'UPDATE',
      entityType: 'Camera',
      oldValue: { enableLpr: true, lprSettings: { countsTraffic: false, emitOn: 'read' } },
      newValue: { enableLpr: true, lprSettings: { countsTraffic: true, emitOn: 'lineCrossing' } },
    })
    expect(rows(diff).map((row) => [row.label, row.before?.text, row.after?.text])).toEqual([
      ['Cuándo registra la patente', 'Al leerla', 'Solo al cruzar la línea'],
      ['Cuenta los vehículos del acceso', 'No', 'Sí'],
    ])
  })

  it('miembros de una familia: memberCount antes y después', () => {
    const diff = buildAuditDiff({ action: 'UPDATE', entityType: 'Family', oldValue: { id: 'f', memberCount: 2 }, newValue: { id: 'f', memberCount: 3 } })
    expect(rows(diff)[0]).toMatchObject({ label: 'Miembros', before: { text: '2' }, after: { text: '3' } })
  })

  it('deshabilitar un usuario: estado y fecha', () => {
    const diff = buildAuditDiff({
      action: 'UPDATE',
      entityType: 'User',
      oldValue: { id: 'u', status: 'active', deletedAt: null },
      newValue: { id: 'u', status: 'disabled', deletedAt: new Date(2026, 11, 8, 9, 5).toISOString() },
    })
    expect(rows(diff).map((row) => [row.label, row.before?.text, row.after?.text])).toEqual([
      ['Estado de la cuenta', 'Activa', 'Deshabilitada'],
      ['Deshabilitada el', 'Sin dato', '8 dic 2026, 09:05'],
    ])
  })

  it('check-in de una visita: estado, usos y hora de ingreso', () => {
    const diff = buildAuditDiff({
      action: 'VISIT_CHECK_IN',
      entityType: 'Visit',
      oldValue: { status: 'pending', usedCount: 0, entryTime: null },
      newValue: { status: 'active', usedCount: 1, entryTime: new Date(2026, 11, 8, 14, 47).toISOString() },
    })
    expect(rows(diff).map((row) => [row.label, row.before?.text, row.after?.text])).toEqual([
      ['Estado', 'Programada', 'Dentro'],
      ['Usos', '0', '1'],
      ['Ingresó', 'Sin dato', '8 dic 2026, 14:47'],
    ])
  })

  it('módulo de acceso: compara solo lo enviado en changes', () => {
    const diff = buildAuditDiff({
      action: 'UPDATE',
      entityType: 'Hub',
      oldValue: { hubId: 'hub-001', changes: { location: 'Portón', active: true } },
      newValue: { hubId: 'hub-001', changes: { location: 'Acceso norte', active: false } },
    })
    expect(rows(diff).map((row) => [row.label, row.before?.text, row.after?.text])).toEqual([
      ['Ubicación', 'Portón', 'Acceso norte'],
      ['Estado', 'Activo', 'Inactivo'],
    ])
  })

  it('revisar una anomalía: status y previousStatus como antes → después', () => {
    const diff = buildAuditDiff({ action: 'UPDATE', entityType: 'AnomalyEvent', oldValue: null, newValue: { status: 'reviewed', previousStatus: 'open' } })
    expect(diff.mode).toBe('edit')
    expect(rows(diff)).toHaveLength(1)
    expect(rows(diff)[0].before?.text).not.toBe(rows(diff)[0].after?.text)
  })

  it('restaurar una familia: sin antes, con el estado nuevo', () => {
    const diff = buildAuditDiff({ action: 'UPDATE', entityType: 'Family', oldValue: null, newValue: { id: 'f', active: true, deletedAt: null } })
    expect(diff.mode).toBe('no-before')
  })

  it('una orden al módulo (OTA, reinicio…) no genera tabla', () => {
    expect(buildAuditDiff({ action: 'UPDATE', entityType: 'HubReboot', oldValue: null, newValue: { hubId: 'hub-001' } }).mode).toBe('none')
  })
})

describe('summarizeDiff', () => {
  it('varios cambios se nombran', () => {
    const diff = buildAuditDiff({ action: 'UPDATE', entityType: 'Camera', oldValue: { name: 'A', location: 'x' }, newValue: { name: 'B', location: 'y' } })
    expect(summarizeDiff(diff)).toBe('Cambió nombre y ubicación')
  })

  it('muchos cambios se resumen', () => {
    const diff = buildAuditDiff({
      action: 'UPDATE',
      entityType: 'Vehicle',
      oldValue: { plate: 'a', brand: 'b', model: 'c', color: 'd', year: 1 },
      newValue: { plate: 'z', brand: 'y', model: 'x', color: 'w', year: 2 },
    })
    expect(summarizeDiff(diff)).toBe('Cambió patente, marca y 3 campos más')
  })

  it('solo resume ediciones', () => {
    expect(summarizeDiff({ mode: 'none' })).toBeNull()
  })
})

describe('buildAuditDiff: roles (misma forma antes y después, permisos como nombres)', () => {
  const ROLE = {
    id: 'r1',
    name: 'Jardinería',
    description: 'Mantiene las áreas verdes',
    permissions: ['cameras.read', 'visits.check-in', 'visits.read'],
  }

  it('UPDATE: compara los permisos por valor y dice cuántos se agregaron y quitaron, con frases llanas', () => {
    const diff = buildAuditDiff({
      action: 'UPDATE',
      entityType: 'Role',
      oldValue: ROLE,
      newValue: { ...ROLE, permissions: ['cameras.read', 'visits.read', 'visits.create', 'visits.approve'] },
    })
    expect(diff.mode).toBe('edit')
    const [row] = rows(diff)
    expect(rows(diff)).toHaveLength(1)
    expect(row.label).toBe('Permisos')
    expect(row.summary).toBe('Agregó 2, quitó 1 en permisos')
    expect(row.list?.removed).toEqual(['Registrar la entrada de una visita'])
    expect(row.list?.added).toEqual(['Crear una visita', 'Aprobar una visita'])
    expect(JSON.stringify(diff)).not.toContain('visits.check-in')
  })

  it('el orden de los permisos no cuenta: la misma lista en otro orden no es un cambio', () => {
    const diff = buildAuditDiff({
      action: 'UPDATE',
      entityType: 'Role',
      oldValue: ROLE,
      newValue: { ...ROLE, permissions: [...ROLE.permissions].reverse() },
    })
    expect(diff).toEqual({ mode: 'unchanged' })
  })

  it('UPDATE de solo el nombre no toca los permisos', () => {
    const diff = buildAuditDiff({ action: 'UPDATE', entityType: 'Role', oldValue: ROLE, newValue: { ...ROLE, name: 'Jardinería y aseo' } })
    expect(rows(diff).map((row) => row.key)).toEqual(['name'])
    expect(summarizeDiff(diff)).toBe('Nombre: jardinería y aseo')
  })

  it('PERMISSION_GRANT se compara igual que un UPDATE', () => {
    const diff = buildAuditDiff({
      action: 'PERMISSION_GRANT',
      entityType: 'Role',
      oldValue: ROLE,
      newValue: { ...ROLE, permissions: [] },
    })
    expect(diff.mode).toBe('edit')
    expect(rows(diff)[0].summary).toBe('Quitó 3 en permisos')
    expect(summarizeDiff(diff)).toBe('Quitó 3 en permisos')
  })

  it('DELETE muestra lo que había, con los permisos en frases llanas', () => {
    const diff = buildAuditDiff({ action: 'DELETE', entityType: 'Role', oldValue: ROLE, newValue: null })
    expect(diff.mode).toBe('deleted')
    const permissions = rows(diff).find((row) => row.key === 'permissions')
    expect(permissions?.before?.text).toContain('Registrar la entrada de una visita')
  })

  it('restaurar deja el mismo contenido: se explica con una frase, no como "sin cambios"', () => {
    const diff = buildAuditDiff({ action: 'UPDATE', entityType: 'Role', oldValue: ROLE, newValue: { ...ROLE }, description: 'Rol restaurado' })
    expect(diff.mode).toBe('note')
    expect(diff.mode === 'note' ? diff.text : '').toContain('volvió a estar disponible')
  })

  it('un permiso que el catálogo no conoce se muestra con su nombre', () => {
    const diff = buildAuditDiff({ action: 'UPDATE', entityType: 'Role', oldValue: ROLE, newValue: { ...ROLE, permissions: [...ROLE.permissions, 'invoices.export'] } })
    expect(rows(diff)[0].list?.added).toEqual(['invoices.export'])
  })

  it('una fila antigua (permisos como objetos) y una nueva (textos) se comparan por nombre', () => {
    const diff = buildAuditDiff({
      action: 'UPDATE',
      entityType: 'Role',
      oldValue: { ...ROLE, permissions: [{ id: 'p1', name: 'cameras.read' }, { id: 'p2', name: 'visits.read' }] },
      newValue: { ...ROLE, permissions: ['cameras.read', 'visits.read', 'visits.create'] },
    })
    expect(rows(diff)[0].summary).toBe('Agregó 1 en permisos')
  })

  it('CREATE muestra cómo quedó el rol', () => {
    const diff = buildAuditDiff({ action: 'CREATE', entityType: 'Role', oldValue: null, newValue: ROLE })
    expect(diff.mode).toBe('created')
    expect(rows(diff).map((row) => row.key)).toEqual(['name', 'description', 'permissions'])
  })
})

describe('utilidades', () => {
  it('humanizeKey', () => {
    expect(humanizeKey('enableLpr')).toBe('Enable lpr')
    expect(humanizeKey('deactivated_at')).toBe('Deactivated at')
  })

  it('softenMask cambia asteriscos por puntos', () => {
    expect(softenMask('AB**12')).toBe('AB••12')
    expect(softenMask('***-5')).toBe('•••-5')
  })

  it('formatAuditDateTime rechaza lo que no es fecha', () => {
    expect(formatAuditDateTime('no es fecha')).toBeNull()
  })
})
