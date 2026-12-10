import { describe, expect, it } from 'vitest'
import { accessUser } from '@/test/accessUsers'
import type { AttentionItem, AttentionKind } from '@/types/home'
import { HOME_SYSTEM_ANCHOR, describeAttention } from './homeAttention'

const NOW = new Date('2026-12-09T18:00:00.000Z') // 15:00 en Chile (UTC-3 en verano)

function minutesAgo(minutes: number): string {
  return new Date(NOW.getTime() - minutes * 60_000).toISOString()
}

function item(kind: AttentionKind, extra: Partial<AttentionItem> = {}): AttentionItem {
  return { kind, severity: 'warning', since: null, ...extra }
}

const EVERYTHING = accessUser('Administrador', [
  'admin.dashboard',
  'detections.read',
  'visits.read',
  'cameras.read',
  'users.read',
  'users.update',
  'units.read',
  'families.read',
])

describe('describeAttention: textos', () => {
  it('vehículo pendiente: patente, casa, y cuánto falta para que se cierre', () => {
    const view = describeAttention(
      item('vehicle-pending', {
        severity: 'critical',
        label: 'RTKB61',
        unit: 'Casa 14',
        ref: 'att-1',
        expiresAt: new Date(NOW.getTime() + 40_000).toISOString(),
      }),
      accessUser('Administrador', ['admin.dashboard', 'detections.read']),
      NOW,
    )
    expect(view.title).toBe('Un vehículo espera en el portón')
    expect(view.detail).toBe('Patente RTKB61, dice ir a Casa 14. Portería aún no responde; se cierra en 40 s.')
    expect(view.tone).toBe('danger')
  })

  it('vehículo pendiente ya vencido no inventa una cuenta regresiva en cero', () => {
    const view = describeAttention(
      item('vehicle-pending', { label: 'RTKB61', expiresAt: new Date(NOW.getTime() - 1000).toISOString() }),
      EVERYTHING,
      NOW,
    )
    expect(view.detail).toContain('ya venció')
    expect(view.detail).not.toContain('0 s')
  })

  it('portón sin conexión: "El portón vehicular no responde", desde cuándo y qué deja de funcionar', () => {
    const view = describeAttention(
      item('access-point-offline', { severity: 'critical', label: 'Portón vehicular', since: minutesAgo(20) }),
      EVERYTHING,
      NOW,
    )
    expect(view.title).toBe('El portón vehicular no responde')
    expect(view.detail).toBe(
      'Sin conexión desde las 14:40. Mientras siga así, no se puede abrir desde Vigilia ni con la lectura de patentes.',
    )
  })

  it('puerta sin conexión: artículo "La" y sin hablar de la lectura de patentes', () => {
    const view = describeAttention(item('access-point-offline', { label: 'Puerta peatonal', since: null }), EVERYTHING, NOW)
    expect(view.title).toBe('La puerta peatonal no responde')
    expect(view.detail).toBe('Sin conexión. Mientras siga así, no se puede abrir desde Vigilia.')
  })

  it('lectura de patentes detenida: la cámara y hace cuánto', () => {
    const view = describeAttention(item('plates-stopped', { label: 'Acceso HD', since: minutesAgo(12) }), EVERYTHING, NOW)
    expect(view.title).toBe('Se detuvo la lectura de patentes en Acceso HD')
    expect(view.detail).toBe('Hace 12 min. Los vehículos que pasan por esa cámara no se están registrando.')
  })

  it('alertas del Guardián: singular, plural y la más antigua', () => {
    const many = describeAttention(
      item('anomalies-open', { count: 2, label: 'Pasillo 2', since: new Date('2026-12-09T16:05:00.000Z').toISOString() }),
      EVERYTHING,
      NOW,
    )
    expect(many.title).toBe('2 alertas del Guardián sin revisar')
    expect(many.detail).toBe('La más antigua es de las 13:05, en Pasillo 2.')
    expect(describeAttention(item('anomalies-open', { count: 1 }), EVERYTHING, NOW).title).toBe(
      '1 alerta del Guardián sin revisar',
    )
  })

  it('cuentas, casas y familias: concuerdan en número', () => {
    expect(describeAttention(item('accounts-not-activated', { count: 3, severity: 'info' }), EVERYTHING, NOW).title).toBe(
      '3 cuentas sin activar',
    )
    expect(describeAttention(item('accounts-not-activated', { count: 1 }), EVERYTHING, NOW).title).toBe('1 cuenta sin activar')
    expect(describeAttention(item('units-without-family', { count: 3 }), EVERYTHING, NOW).title).toBe('3 casas sin familia')
    expect(describeAttention(item('families-without-unit', { count: 1 }), EVERYTHING, NOW).title).toBe('1 familia sin casa')
  })

  it('el tono sigue la gravedad: crítico, advertencia e informativo', () => {
    expect(describeAttention(item('visit-awaiting', { severity: 'critical' }), EVERYTHING, NOW).tone).toBe('danger')
    expect(describeAttention(item('camera-no-video', { severity: 'warning', label: 'Pasillo 3' }), EVERYTHING, NOW).tone).toBe('warning')
    expect(describeAttention(item('units-without-family', { severity: 'info', count: 2 }), EVERYTHING, NOW).tone).toBe('muted')
  })

  it('ningún texto lleva rayas largas', () => {
    const kinds: AttentionKind[] = [
      'vehicle-pending',
      'visit-awaiting',
      'access-point-offline',
      'passage-no-signal',
      'camera-no-video',
      'plates-stopped',
      'guardian-stopped',
      'intercom-offline',
      'anomalies-open',
      'accounts-not-activated',
      'units-without-family',
      'families-without-unit',
    ]
    for (const kind of kinds) {
      const view = describeAttention(item(kind, { label: 'X', since: minutesAgo(5), count: 2, unit: 'Casa 1' }), EVERYTHING, NOW)
      expect(`${view.title} ${view.detail} ${view.actionLabel}`).not.toContain('—')
    }
  })
})

describe('describeAttention: destinos', () => {
  const user = EVERYTHING

  it('vehículo pendiente va al detalle del intento; visita, al detalle de la visita', () => {
    // La ruta de Trazabilidad exige también un rol (por nombre): un rol propio con el permiso no entra.
    expect(describeAttention(item('vehicle-pending', { ref: 'abc' }), accessUser('Rol propio', ['detections.read']), NOW).to).toBeNull()
    const trace = describeAttention(item('vehicle-pending', { ref: 'abc' }), user, NOW)
    expect(trace.to).toBe('/traceability/abc')
    expect(trace.actionLabel).toBe('Responder')
    expect(describeAttention(item('visit-awaiting', { ref: 'v1' }), user, NOW).to).toBe('/visits?visit=v1')
  })

  it('portón, puerta y citófono llevan a la tarjeta del estado del sistema, en la misma página', () => {
    for (const kind of ['access-point-offline', 'intercom-offline'] as const) {
      expect(describeAttention(item(kind), user, NOW).to).toBe(`#${HOME_SYSTEM_ANCHOR}`)
    }
  })

  it('cámaras, patentes, Guardián y sensor llevan a /cameras; alertas a Trazabilidad', () => {
    for (const kind of ['camera-no-video', 'plates-stopped', 'guardian-stopped', 'passage-no-signal'] as const) {
      expect(describeAttention(item(kind), user, NOW).to).toBe('/cameras')
    }
    expect(describeAttention(item('anomalies-open', { count: 1 }), user, NOW).to).toBe('/traceability?tab=alerts')
  })

  it('cuentas a Usuarios, casas a Unidades, familias a Familias', () => {
    expect(describeAttention(item('accounts-not-activated', { count: 1 }), user, NOW).to).toBe('/settings/users')
    expect(describeAttention(item('units-without-family', { count: 1 }), user, NOW).to).toBe('/settings/units')
    expect(describeAttention(item('families-without-unit', { count: 1 }), user, NOW).to).toBe('/settings/families')
  })

  it('sin permiso para el destino, la fila informa pero no ofrece acción', () => {
    const limited = accessUser('Rol propio', ['admin.dashboard'])
    for (const kind of [
      'camera-no-video',
      'plates-stopped',
      'anomalies-open',
      'accounts-not-activated',
      'units-without-family',
      'families-without-unit',
      'visit-awaiting',
    ] as const) {
      const view = describeAttention(item(kind, { count: 1 }), limited, NOW)
      expect(view.to, kind).toBeNull()
      expect(view.actionLabel, kind).toBeNull()
      expect(view.title.length).toBeGreaterThan(0)
    }
  })

  it('el ancla del sistema se ofrece siempre que haya sesión', () => {
    const view = describeAttention(item('intercom-offline'), accessUser('Rol propio', ['admin.dashboard']), NOW)
    expect(view.to).toBe(`#${HOME_SYSTEM_ANCHOR}`)
    expect(view.actionLabel).toBe('Ver el estado')
  })
})

describe('describeAttention: casos sin dato (semántica del backend)', () => {
  it('patentes o Guardián detenidos en varias cámaras, sin ref ni cámara puntual', () => {
    const plates = describeAttention(item('plates-stopped', { count: 3 }), EVERYTHING, NOW)
    expect(plates.title).toBe('Se detuvo la lectura de patentes en 3 cámaras')
    expect(plates.detail).toBe('Los vehículos que pasan por esas cámaras no se están registrando.')
    expect(plates.actionLabel).toBe('Ver las cámaras')
    expect(plates.to).toBe('/cameras')

    const guardian = describeAttention(item('guardian-stopped', { count: 2 }), EVERYTHING, NOW)
    expect(guardian.title).toBe('Se detuvo el Guardián en 2 cámaras')
    expect(guardian.detail).toBe('Esas cámaras no están vigilando movimientos sospechosos.')
  })

  it('con una sola cámara sin nombre', () => {
    expect(describeAttention(item('plates-stopped', { count: 1 }), EVERYTHING, NOW).title).toBe(
      'Se detuvo la lectura de patentes en una cámara',
    )
  })

  it('con since null no dice "desde" ni "hace": solo el hecho', () => {
    const kinds: AttentionKind[] = [
      'camera-no-video',
      'plates-stopped',
      'guardian-stopped',
      'passage-no-signal',
      'access-point-offline',
      'intercom-offline',
      'anomalies-open',
    ]
    for (const kind of kinds) {
      const view = describeAttention(item(kind, { since: null, label: 'Acceso HD', count: 1 }), EVERYTHING, NOW)
      expect(/desde (las|el) |hace \d/i.test(view.detail), kind).toBe(false)
      expect(view.detail.length, kind).toBeGreaterThan(0)
    }
    expect(describeAttention(item('plates-stopped', { label: 'Acceso HD' }), EVERYTHING, NOW).detail).toBe(
      'Los vehículos que pasan por esa cámara no se están registrando.',
    )
    expect(describeAttention(item('intercom-offline'), EVERYTHING, NOW).detail).toBe('No se está reportando.')
  })

  it('vehículo pendiente sin casa (el backend ya no la manda) y con patente enmascarada', () => {
    const view = describeAttention(
      item('vehicle-pending', { severity: 'critical', label: 'RT••61', expiresAt: new Date(NOW.getTime() + 40_000).toISOString() }),
      EVERYTHING,
      NOW,
    )
    expect(view.detail).toBe('Patente RT••61. Portería aún no responde; se cierra en 40 s.')
  })

  it('visita en espera sin nombre usa un texto genérico', () => {
    const view = describeAttention(item('visit-awaiting', { severity: 'critical', since: minutesAgo(2) }), EVERYTHING, NOW)
    expect(view.detail).toBe('Una visita espera en el citófono. Llamó hace 2 min y la casa aún no responde.')
    expect(
      describeAttention(item('visit-awaiting', { severity: 'critical', label: 'Pedro P.', unit: 'Casa 14' }), EVERYTHING, NOW).detail,
    ).toBe('Pedro P. busca a Casa 14. La casa aún no responde.')
  })

  it('un portón caído desde antes del último reinicio (since null) solo dice que no hay conexión', () => {
    const view = describeAttention(item('access-point-offline', { severity: 'critical', label: 'Portón vehicular' }), EVERYTHING, NOW)
    expect(view.detail).toBe('Sin conexión. Mientras siga así, no se puede abrir desde Vigilia ni con la lectura de patentes.')
  })

  it('camera-no-video sin ref ni nombre y con cuenta: el servidor de video está caído', () => {
    const view = describeAttention(item('camera-no-video', { severity: 'warning', count: 6 }), EVERYTHING, NOW)
    expect(view.title).toBe('Las cámaras no están entregando video')
    expect(view.detail).toBe('Ninguna de las 6 cámaras tiene imagen en este momento.')
    expect(view.actionLabel).toBe('Ver las cámaras')
    expect(view.to).toBe('/cameras')
  })

  it('camera-no-video de una cámara puntual sigue igual', () => {
    const view = describeAttention(item('camera-no-video', { label: 'Pasillo 3', ref: 'c3', since: minutesAgo(4) }), EVERYTHING, NOW)
    expect(view.title).toBe('Pasillo 3 dejó de entregar video')
    expect(view.actionLabel).toBe('Ver la cámara')
  })

  it('visita en espera sin casa (falta de permiso): el texto no la nombra', () => {
    const view = describeAttention(item('visit-awaiting', { severity: 'critical', label: 'Pedro P.', since: minutesAgo(3) }), EVERYTHING, NOW)
    expect(view.detail).toBe('Pedro P. espera en el citófono. Llamó hace 3 min y la casa aún no responde.')
  })
})
