import { describe, expect, it } from 'vitest'
import { alertsLink } from './metricsLinks'

describe('alertsLink', () => {
  it('lleva a la pestaña de alertas con el mismo período', () => {
    expect(alertsLink({ preset: '30d', from: '', to: '' })).toBe('/traceability?tab=alerts&range=30days')
    expect(alertsLink({ preset: '7d', from: '', to: '' })).toBe('/traceability?tab=alerts&range=7days')
    expect(alertsLink({ preset: 'today', from: '', to: '' })).toBe('/traceability?tab=alerts&range=today')
  })

  it('un período elegido a mano lleva sus fechas', () => {
    expect(alertsLink({ preset: 'custom', from: '2026-10-01', to: '2026-10-31' })).toBe(
      '/traceability?tab=alerts&range=custom&from=2026-10-01&to=2026-10-31',
    )
  })
})
