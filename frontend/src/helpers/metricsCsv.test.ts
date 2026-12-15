import { describe, expect, it } from 'vitest'
import type { ResponseTimeExportRow } from '@/types/metrics'
import { buildResponseTimeCsv, responseTimeCsvFilename, responseTimeCsvHeaders } from './metricsCsv'

function row(overrides: Partial<ResponseTimeExportRow> = {}): ResponseTimeExportRow {
  return {
    attemptId: 'a1',
    detectionId: 'd1',
    plateMasked: 'AB**12',
    cameraId: 'c1',
    cameraName: 'Portón 1',
    detectionCreatedAt: '2026-12-08T02:30:05Z',
    decidedAt: '2026-12-08T02:30:06Z',
    decision: 'Permitido',
    outcome: 'openedAlone',
    method: 'Automático',
    responseTimeMs: 1800,
    withinTarget: true,
    detConfidence: 0.9,
    ocrConfidence: 0.876,
    ...overrides,
  }
}

const lines = (csv: string) => csv.replace('﻿', '').split('\r\n')

describe('buildResponseTimeCsv', () => {
  it('empieza con BOM UTF-8, cabeceras en español y fechas en horario de Chile', () => {
    const csv = buildResponseTimeCsv([row()])
    expect(csv.startsWith('﻿')).toBe(true)
    const [header, first] = lines(csv)
    expect(header).toBe(responseTimeCsvHeaders().join(','))
    expect(header).toContain('Fecha de decisión (hora de Chile)')
    expect(first).toBe('a1,d1,2026-12-07 23:30:06,2026-12-07 23:30:05,AB**12,Portón 1,Abrió solo,Permitido,Automático,1800,1.8,Sí,90,88')
  })

  it('conserva el 0 (tiempo y seguridad) y deja vacío lo que no hay', () => {
    const csv = buildResponseTimeCsv([row({ responseTimeMs: 0, detConfidence: 0, ocrConfidence: null, cameraName: null, method: null })])
    expect(lines(csv)[1]).toBe('a1,d1,2026-12-07 23:30:06,2026-12-07 23:30:05,AB**12,,Abrió solo,Permitido,,0,0,Sí,0,')
  })

  it('escapa comillas y comas, y neutraliza fórmulas', () => {
    const csv = buildResponseTimeCsv([row({ cameraName: 'Portón "norte", lado 2', method: '=HYPERLINK("x")' })])
    const line = lines(csv)[1]
    expect(line).toContain('"Portón ""norte"", lado 2"')
    expect(line).toContain("\"'=HYPERLINK(\"\"x\"\")\"")
  })

  it('la patente sale enmascarada, con su columna, y sin dato queda vacía', () => {
    expect(responseTimeCsvHeaders()).toContain('Patente (enmascarada)')
    const csv = buildResponseTimeCsv([row({ plateMasked: null })])
    expect(lines(csv)[1]).toMatch(/^a1,d1,[^,]+,[^,]+,,Portón 1,/)
  })

  it('fecha cada fila por la decisión, no por la detección', () => {
    const csv = buildResponseTimeCsv([row({ decidedAt: '2026-12-09T03:10:00Z', detectionCreatedAt: '2026-12-09T02:59:59Z' })])
    const [, , decided, detected] = lines(csv)[1].split(',')
    expect(decided).toBe('2026-12-09 00:10:00')
    expect(detected).toBe('2026-12-08 23:59:59')
  })

  it('un resultado desconocido sale como "Otro"; sin fecha de detección deja la celda vacía', () => {
    const csv = buildResponseTimeCsv([row({ outcome: 'other', detectionCreatedAt: null })])
    expect(lines(csv)[1]).toMatch(/^a1,d1,2026-12-07 23:30:06,,AB\*\*12,Portón 1,Otro,/)
  })

  it('el tiempo en segundos acompaña a los milisegundos', () => {
    const csv = buildResponseTimeCsv([row({ responseTimeMs: 11234 })])
    expect(lines(csv)[1]).toContain(',11234,11.23,')
  })

  it('nombre del archivo', () => {
    expect(responseTimeCsvFilename('2026-12-08', '2026-12-08')).toBe('pasadas_2026-12-08.csv')
    expect(responseTimeCsvFilename('2026-11-09', '2026-12-08')).toBe('pasadas_2026-11-09_a_2026-12-08.csv')
  })
})
