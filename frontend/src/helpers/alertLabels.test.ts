import { describe, expect, it } from 'vitest'
import { alertAiText, alertRiskLabel, alertStatusLabel, alertTypeText } from './alertLabels'

describe('alertStatusLabel', () => {
  it.each([
    ['open', 'Abierta', 'warning'],
    ['reviewed', 'Revisada', 'success'],
    ['false_alarm', 'Falsa alarma', 'accent'],
    ['dismissed', 'Descartada', 'muted'],
  ] as const)('%s es "%s"', (status, label, tone) => {
    expect(alertStatusLabel(status)).toEqual({ label, tone })
  })
})

describe('alertRiskLabel', () => {
  it('Alto, Medio y Bajo; el bajo va en neutro, no en verde', () => {
    expect(alertRiskLabel('HIGH', 'done')).toEqual({ label: 'Riesgo alto', tone: 'danger' })
    expect(alertRiskLabel('MEDIUM', 'done')).toEqual({ label: 'Riesgo medio', tone: 'warning' })
    expect(alertRiskLabel('LOW', 'done')).toEqual({ label: 'Riesgo bajo', tone: 'muted' })
    expect(alertRiskLabel('low', 'done').label).toBe('Riesgo bajo')
  })

  it('mientras la IA analiza dice "Analizando", aunque haya un nivel viejo', () => {
    expect(alertRiskLabel(null, 'pending')).toEqual({ label: 'Analizando', tone: 'accent' })
    expect(alertRiskLabel('HIGH', 'pending').label).toBe('Analizando')
  })

  it('sin nivel (la IA falló, no se usó o devolvió algo raro) dice "Sin evaluar"', () => {
    expect(alertRiskLabel(null, 'failed').label).toBe('Sin evaluar')
    expect(alertRiskLabel(undefined, 'skipped').label).toBe('Sin evaluar')
    expect(alertRiskLabel('EXTREME', 'done').label).toBe('Sin evaluar')
  })
})

describe('alertTypeText', () => {
  it('es igual en la lista y en el detalle', () => {
    expect(alertTypeText('intrusion')).toBe('Intrusión en zona prohibida')
    expect(alertTypeText('loitering')).toBe('Merodeo prolongado')
    expect(alertTypeText('otra-cosa')).toBe('Actividad anómala')
    expect(alertTypeText(null)).toBe('Actividad anómala')
  })
})

describe('alertAiText', () => {
  it('analizando, con texto, fallida, omitida y sin dato', () => {
    expect(alertAiText({ aiStatus: 'pending' }).kind).toBe('pending')
    expect(alertAiText({ aiStatus: 'done', aiReasoning: ' Persona en el cerco ' })).toEqual({ kind: 'text', text: 'Persona en el cerco' })
    expect(alertAiText({ aiStatus: 'failed' }).kind).toBe('failed')
    expect(alertAiText({ aiStatus: 'skipped' }).kind).toBe('skipped')
    expect(alertAiText({ aiStatus: null }).kind).toBe('none')
  })
})
