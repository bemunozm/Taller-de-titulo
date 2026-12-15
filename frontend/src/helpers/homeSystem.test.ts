import { describe, expect, it } from 'vitest'
import type { SystemStatus } from '@/types/home'
import { buildSystemRows, isSystemClean } from './homeSystem'

const NOW = new Date('2026-12-09T18:00:00.000Z') // 15:00 en Chile

function system(overrides: Partial<SystemStatus> = {}): SystemStatus {
  return {
    video: { health: 'ok', registered: 6, total: 6 },
    plates: { health: 'degraded', reading: 1, enabled: 2 },
    guardian: { health: 'ok', watching: 3, enabled: 3 },
    accessPoints: [
      { id: 'g', name: 'Portón vehicular', kind: 'vehicular', connected: false, since: '2026-12-09T18:20:00.000Z' },
      { id: 'd', name: 'Puerta peatonal', kind: 'pedestrian', connected: true, since: new Date(NOW.getTime() - 10_000).toISOString() },
    ],
    passage: 'clear',
    intercom: { connected: true, lastCallAt: '2026-12-09T17:48:00.000Z' },
    ...overrides,
  }
}

describe('buildSystemRows', () => {
  it('dice cada parte en frases simples, en el orden de la maqueta', () => {
    const rows = buildSystemRows(system({ accessPoints: [{ id: 'g', name: 'Portón vehicular', kind: 'vehicular', connected: false, since: '2026-12-09T14:20:00.000Z' }, system().accessPoints[1]] }), NOW)
    expect(rows.map((row) => row.name)).toEqual([
      'Video de las cámaras',
      'Lectura de patentes',
      'Guardián',
      'Portón vehicular',
      'Puerta peatonal',
      'Citófono de portería',
    ])
    expect(rows[0]).toMatchObject({ detail: '6 de 6 cámaras registradas', status: { label: 'Funcionando', tone: 'success' } })
    expect(rows[1]).toMatchObject({ detail: '1 de 2 cámaras leyendo', status: { label: 'Con fallas', tone: 'warning' } })
    expect(rows[2]).toMatchObject({ detail: '3 cámaras vigilando', status: { label: 'Funcionando' } })
    expect(rows[3]).toMatchObject({ detail: 'Sin conexión desde las 11:20', status: { label: 'Sin conexión', tone: 'danger' } })
    expect(rows[4]).toMatchObject({
      detail: 'Respondió hace 10 s · paso despejado',
      status: { label: 'Conectada', tone: 'success' },
    })
    expect(rows[5]).toMatchObject({ detail: 'Última llamada a las 14:48', status: { label: 'Encendido' } })
  })

  it('sin citófono en el condominio, la fila no aparece', () => {
    expect(buildSystemRows(system({ intercom: null }), NOW).some((row) => row.key === 'intercom')).toBe(false)
  })

  it('citófono apagado, y sin llamadas todavía', () => {
    const rows = buildSystemRows(system({ intercom: { connected: false, lastCallAt: null } }), NOW)
    expect(rows.at(-1)).toMatchObject({ detail: 'Sin llamadas todavía', status: { label: 'Apagado', tone: 'danger' } })
  })

  it('la puerta conectada con el sensor sin señal figura "Con fallas"', () => {
    const rows = buildSystemRows(system({ passage: 'no-signal' }), NOW)
    expect(rows.find((row) => row.key === 'access-d')).toMatchObject({
      detail: expect.stringContaining('el sensor no responde'),
      status: { label: 'Con fallas', tone: 'warning' },
    })
  })

  it('salud desconocida es "Sin dato", nunca "Funcionando"', () => {
    const rows = buildSystemRows(system({ video: { health: 'unknown', registered: 0, total: 0 } }), NOW)
    expect(rows[0]).toMatchObject({ detail: 'Sin cámaras registradas', status: { label: 'Sin dato', tone: 'muted' } })
  })

  it('no hay wifi, IP ni firmware en ninguna fila', () => {
    const text = JSON.stringify(buildSystemRows(system(), NOW)).toLowerCase()
    for (const word of ['wifi', 'firmware', 'rssi', 'ip']) expect(text).not.toContain(`"${word}`)
  })

  it('sin fecha: conectado dice solo "Conectado" y caído solo "Sin conexión" (nunca "desde" ni "hace")', () => {
    const rows = buildSystemRows(
      system({
        passage: 'not-configured',
        accessPoints: [
          { id: 'g', name: 'Portón vehicular', kind: 'vehicular', connected: true, since: null },
          { id: 'd', name: 'Puerta peatonal', kind: 'pedestrian', connected: false, since: null },
        ],
      }),
      NOW,
    )
    expect(rows.find((row) => row.key === 'access-g')?.detail).toBe('Conectado')
    expect(rows.find((row) => row.key === 'access-d')?.detail).toBe('Sin conexión')
  })

  it('conectado: "Respondió hace N" usa la última respuesta; caído: la hora en que se cayó', () => {
    const rows = buildSystemRows(
      system({
        accessPoints: [
          { id: 'g', name: 'Portón vehicular', kind: 'vehicular', connected: true, since: new Date(NOW.getTime() - 120_000).toISOString() },
          { id: 'd', name: 'Puerta peatonal', kind: 'pedestrian', connected: false, since: '2026-12-09T17:00:00.000Z' },
        ],
      }),
      NOW,
    )
    expect(rows.find((row) => row.key === 'access-g')?.detail).toBe('Respondió hace 2 min')
    expect(rows.find((row) => row.key === 'access-d')?.detail).toBe('Sin conexión desde las 14:00')
  })
})

describe('isSystemClean', () => {
  const clean = system({
    plates: { health: 'ok', reading: 2, enabled: 2 },
    accessPoints: [
      { id: 'g', name: 'Portón vehicular', kind: 'vehicular', connected: true, since: null },
      { id: 'd', name: 'Puerta peatonal', kind: 'pedestrian', connected: true, since: null },
    ],
  })

  it('limpio: todo ok, conectado y con sensor despejado', () => {
    expect(isSystemClean(clean)).toBe(true)
  })

  it('cualquier cosa caída, con fallas, desconectada o sin señal lo ensucia', () => {
    expect(isSystemClean({ ...clean, video: { health: 'down', registered: 0, total: 6 } })).toBe(false)
    expect(isSystemClean({ ...clean, plates: { health: 'degraded', reading: 1, enabled: 2 } })).toBe(false)
    expect(isSystemClean({ ...clean, guardian: { health: 'down', watching: 0, enabled: 3 } })).toBe(false)
    expect(isSystemClean({ ...clean, accessPoints: [{ id: 'g', name: 'Portón', kind: 'vehicular', connected: false, since: null }] })).toBe(false)
    expect(isSystemClean({ ...clean, passage: 'no-signal' })).toBe(false)
    expect(isSystemClean({ ...clean, intercom: { connected: false, lastCallAt: null } })).toBe(false)
  })

  it('sin citófono en el condominio no cuenta en contra', () => {
    expect(isSystemClean({ ...clean, intercom: null })).toBe(true)
  })
})
