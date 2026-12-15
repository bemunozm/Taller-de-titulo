import { describe, expect, it } from 'vitest'
import { makeAnomaly, makeAttempt, makePassage } from '@/test/traceFixtures'
import {
  formatMilliseconds,
  formatPercent,
  formatPhotoExpiry,
  getAlertTechnicalData,
  getPersonTechnicalData,
  getVehicleTechnicalData,
  isPhotoRetentionOver,
} from './technicalData'

const labels = (rows: ReadonlyArray<{ label: string }>) => rows.map((row) => row.label)

describe('getVehicleTechnicalData', () => {
  it('muestra cada dato con su nombre y unidad', () => {
    const model = getVehicleTechnicalData(makeAttempt({ createdAt: new Date(2026, 11, 5, 18, 4, 12, 182).toISOString() }))
    const byLabel = Object.fromEntries(model.rows.map((row) => [row.label, row.value]))

    expect(byLabel['Seguridad de la detección']).toBe('97 %')
    expect(byLabel['Seguridad de la lectura']).toBe('96 %')
    expect(byLabel['Lecturas del mismo paso']).toBe('8, coincidieron 7')
    expect(byLabel['Tiempo de proceso']).toBe('182 ms')
    expect(byLabel['Cómo se supo la dirección']).toBe('Cruce de línea')
    expect(byLabel['Confirmado por']).toBe('Votación entre lecturas')
    expect(byLabel['Método']).toBe('Patente - Entrada')
  })

  it('solo incluye los campos que existen', () => {
    const attempt = makeAttempt()
    const model = getVehicleTechnicalData({
      ...attempt,
      method: null,
      passage: null,
      detection: { ...attempt.detection, plate_raw: null, det_confidence: null, ocr_confidence: undefined, meta: null },
    })

    expect(labels(model.rows)).toEqual(['Registro', 'Tiempo de proceso'])
  })

  it('el registro y la lectura sin corregir se pueden copiar', () => {
    const model = getVehicleTechnicalData(makeAttempt())

    expect(model.rows.filter((row) => row.copy).map((row) => row.label)).toEqual(['Registro', 'Lectura sin corregir'])
  })

  it('el JSON completo no lleva datos de personas', () => {
    const model = getVehicleTechnicalData(makeAttempt())

    expect(model.json).not.toContain('Camila')
    expect(model.json).not.toContain('Rojas')
    expect(JSON.parse(model.json)).toMatchObject({ decision: 'Permitido', detection: { plate: 'KJTR42' } })
    expect(model.filename).toBe('vehiculo-a41f09c2')
  })
})

describe('getAlertTechnicalData', () => {
  it('seguimiento, duración, revisión de la IA y foto guardada', () => {
    const model = getAlertTechnicalData(makeAnomaly({ timestamp: new Date(2026, 11, 5, 18, 10).toISOString() }))
    const byLabel = Object.fromEntries(model.rows.map((row) => [row.label, row.value]))

    expect(byLabel['Seguimiento']).toBe('track 318')
    expect(byLabel['Duración']).toBe('42 segundos')
    expect(byLabel['Revisión de la IA']).toBe('Terminada')
    expect(byLabel['La IA la cree falsa']).toBe('No')
    expect(byLabel['Foto guardada']).toBe('Sí, hasta el 4 de enero')
  })

  it('omite lo que el servidor no entregó', () => {
    const model = getAlertTechnicalData(
      makeAnomaly({ trackId: null, durationSeconds: null, aiStatus: null, aiFalsePositive: null, hasSnapshot: false }),
    )

    expect(labels(model.rows)).toEqual(['Registro', 'Tipo (código)', 'Foto guardada'])
    expect(model.rows.find((row) => row.label === 'Foto guardada')?.value).toBe('No')
  })
})

describe('getPersonTechnicalData', () => {
  it('registro, momento exacto y foto', () => {
    const model = getPersonTechnicalData(makePassage())

    expect(labels(model.rows)).toEqual(['Registro', 'Momento exacto', 'Foto guardada'])
    expect(JSON.parse(model.json)).toMatchObject({ direction: 'entry', hasSnapshot: true })
  })
})

describe('formato', () => {
  it('porcentaje y milisegundos', () => {
    expect(formatPercent(0.974)).toBe('97 %')
    expect(formatPercent(null)).toBeNull()
    expect(formatPercent(Number.NaN)).toBeNull()
    expect(formatMilliseconds(182)).toBe('182 ms')
    expect(formatMilliseconds(1250)).toBe('1,3 s')
  })

  it('la foto se borra 30 días después', () => {
    expect(formatPhotoExpiry(new Date(2026, 11, 5, 12).toISOString())).toBe('4 de enero')
    expect(formatPhotoExpiry('no es fecha')).toBeNull()
    expect(isPhotoRetentionOver(new Date(2026, 10, 1).toISOString(), new Date(2026, 11, 5))).toBe(true)
    expect(isPhotoRetentionOver(new Date(2026, 11, 1).toISOString(), new Date(2026, 11, 5))).toBe(false)
  })
})
