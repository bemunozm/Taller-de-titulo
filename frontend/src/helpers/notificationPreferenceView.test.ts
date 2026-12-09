import { describe, expect, it } from 'vitest'
import type { NotificationPreferenceEvent, NotificationPreferences } from '@/types/notificationSettings'
import {
  buildTimeOptions,
  groupEventsByTopic,
  inAppStateLabel,
  pushStateLabel,
  summarizeDoNotDisturb,
} from './notificationPreferenceView'

function event(overrides: Partial<NotificationPreferenceEvent> = {}): NotificationPreferenceEvent {
  return {
    key: 'visit.arrived',
    topic: 'visits',
    label: 'Llegó una visita',
    description: '',
    urgency: 'important',
    inApp: { value: true, default: true, locked: false },
    push: { value: true, default: true, available: true },
    ...overrides,
  }
}

describe('groupEventsByTopic', () => {
  it('agrupa por tema en el orden del servidor y omite los temas sin avisos', () => {
    const groups = groupEventsByTopic({
      topics: [
        { id: 'visits', label: 'Visitas' },
        { id: 'security', label: 'Seguridad' },
        { id: 'system', label: 'Sistema' },
      ],
      events: [event({ key: 'a', topic: 'security' }), event({ key: 'b', topic: 'visits' }), event({ key: 'c', topic: 'visits' })],
    })

    expect(groups.map((group) => [group.id, group.events.map((item) => item.key)])).toEqual([
      ['visits', ['b', 'c']],
      ['security', ['a']],
    ])
  })

  it('un aviso de un tema que no vino en "topics" no se pierde', () => {
    const groups = groupEventsByTopic({ topics: [], events: [event({ topic: 'nuevo' })] })

    expect(groups).toEqual([{ id: 'nuevo', label: 'Otros avisos', events: [expect.objectContaining({ key: 'visit.arrived' })] }])
  })
})

describe('etiquetas de estado', () => {
  it('"Dentro de Vigilia": Siempre para los bloqueados, Activado o Apagado para el resto', () => {
    expect(inAppStateLabel(event({ inApp: { value: true, default: true, locked: true } }))).toBe('Siempre')
    expect(inAppStateLabel(event({ inApp: { value: true, default: true, locked: false } }))).toBe('Activado')
    expect(inAppStateLabel(event({ inApp: { value: false, default: true, locked: false } }))).toBe('Apagado')
  })

  it('"Con Vigilia cerrada": No se envía si ese aviso nunca sale por ahí', () => {
    expect(pushStateLabel(event({ push: { value: false, default: false, available: false } }))).toBe('No se envía')
    expect(pushStateLabel(event({ push: { value: true, default: true, available: true } }))).toBe('Activado')
    expect(pushStateLabel(event({ push: { value: false, default: false, available: true } }))).toBe('Apagado')
  })
})

describe('buildTimeOptions', () => {
  it('ofrece una hora cada 30 minutos, ordenadas', () => {
    const options = buildTimeOptions()

    expect(options).toHaveLength(48)
    expect(options[0]).toBe('00:00')
    expect(options[1]).toBe('00:30')
    expect(options.at(-1)).toBe('23:30')
  })

  it('conserva una hora guardada que no sea múltiplo de 30 minutos, sin repetir las demás', () => {
    const options = buildTimeOptions('22:15', '07:00')

    expect(options).toHaveLength(49)
    expect(options.filter((value) => value === '07:00')).toHaveLength(1)
    expect(options.indexOf('22:15')).toBe(options.indexOf('22:00') + 1)
  })
})

describe('summarizeDoNotDisturb', () => {
  const base: NotificationPreferences['doNotDisturb'] = {
    enabled: true,
    from: '22:00',
    to: '07:00',
    allowUrgent: true,
    timeZone: 'America/Santiago',
    activeNow: false,
  }

  it('resume el horario y si lo urgente suena igual', () => {
    expect(summarizeDoNotDisturb(base)).toBe('22:00 a 07:00 · Lo urgente suena igual')
    expect(summarizeDoNotDisturb({ ...base, allowUrgent: false })).toBe('22:00 a 07:00 · Se silencia todo')
    expect(summarizeDoNotDisturb({ ...base, enabled: false })).toBe('Apagado')
  })
})
