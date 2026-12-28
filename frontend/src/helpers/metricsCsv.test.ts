import { describe, expect, it } from 'vitest'
import type { GateResponseExportRow, PlateReadRateExportRow, ResponseTimeExportRow } from '@/types/metrics'
import {
  buildGateResponseCsv,
  buildPlateReadCsv,
  buildResponseTimeCsv,
  gateResponseCsvFilename,
  gateResponseCsvHeaders,
  plateReadCsvFilename,
  plateReadCsvHeaders,
  responseTimeCsvFilename,
  responseTimeCsvHeaders,
} from './metricsCsv'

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

describe('buildPlateReadCsv', () => {
  const crossing = (overrides: Partial<PlateReadRateExportRow> = {}): PlateReadRateExportRow => ({
    crossingId: 'x1',
    crossedAt: '2026-12-08T15:30:05Z',
    cameraId: 'c1',
    cameraName: 'Portón HD',
    direction: 'entry',
    readBy: 'self',
    readingCameraId: 'c1',
    readingCameraName: 'Portón HD',
    daytime: true,
    ...overrides,
  })

  it('cabeceras en español, BOM y una fila por vehículo contado, sin patente', () => {
    const csv = buildPlateReadCsv([crossing(), crossing({ crossingId: 'x2', direction: 'exit', readBy: 'none', readingCameraId: null, readingCameraName: null, daytime: false })])
    const rows = lines(csv)
    expect(csv.startsWith('﻿')).toBe(true)
    expect(rows[0]).toBe(plateReadCsvHeaders().join(','))
    expect(rows[1]).toBe('x1,2026-12-08 12:30:05,Portón HD,Entrada,La leyó la misma cámara,Portón HD,Diurno')
    expect(rows[2]).toBe('x2,2026-12-08 12:30:05,Portón HD,Salida,Sin patente leída,,Nocturno')
    expect(rows[0]).not.toMatch(/patente \(/i)
  })

  it('el vehículo leído por otra cámara dice cuál', () => {
    const csv = buildPlateReadCsv([crossing({ readBy: 'other_camera', readingCameraName: 'Acceso HD' })])
    expect(lines(csv)[1]).toContain(',La leyó otra cámara,Acceso HD,')
  })

  it('el nombre del archivo lleva el período', () => {
    expect(plateReadCsvFilename('2026-12-01', '2026-12-08')).toBe('lectura_patentes_2026-12-01_a_2026-12-08.csv')
    expect(plateReadCsvFilename('2026-12-08', '2026-12-08')).toBe('lectura_patentes_2026-12-08.csv')
  })
})

describe('buildGateResponseCsv', () => {
  const attempt = (overrides: Partial<GateResponseExportRow> = {}): GateResponseExportRow => ({
    attemptId: 'a1',
    cameraId: 'c1',
    cameraName: 'Portón HD',
    vehicleFirstSeenAt: '2026-12-08T15:30:00Z',
    openConfirmedAt: '2026-12-08T15:30:03Z',
    totalMs: 3300,
    appearToFirstReadMs: 1000,
    firstReadToEmitMs: 1300,
    emitToDecisionMs: 500,
    decisionToOrderMs: 30,
    orderToConfirmMs: 470,
    withinTarget: true,
    crossedAt: '2026-12-08T15:30:02Z',
    crossingToConfirmMs: 900,
    withinTargetSinceCrossing: true,
    ...overrides,
  })

  it('una fila por apertura con el tiempo de cada tramo y sin patente', () => {
    const csv = buildGateResponseCsv([attempt(), attempt({ attemptId: 'a2', totalMs: 6100, withinTarget: false })])
    const rows = lines(csv)
    expect(rows[0]).toBe(gateResponseCsvHeaders().join(','))
    expect(rows[1]).toBe('a1,Portón HD,2026-12-08 12:30:00,2026-12-08 12:30:03,3300,3.3,1000,1300,500,30,470,Sí,2026-12-08 12:30:02,900,0.9,Sí')
    expect(rows[2]).toBe('a2,Portón HD,2026-12-08 12:30:00,2026-12-08 12:30:03,6100,6.1,1000,1300,500,30,470,No,2026-12-08 12:30:02,900,0.9,Sí')
  })

  it('sin cruce válido (o servidor sin actualizar) las columnas del cruce quedan vacías', () => {
    const csv = buildGateResponseCsv([
      attempt({ crossedAt: null, crossingToConfirmMs: null, withinTargetSinceCrossing: null }),
      attempt({ crossedAt: undefined, crossingToConfirmMs: undefined, withinTargetSinceCrossing: undefined }),
    ])
    expect(lines(csv)[1]).toMatch(/,470,Sí,,,,$/)
    expect(lines(csv)[2]).toMatch(/,470,Sí,,,,$/)
  })

  it('el nombre del archivo lleva el período', () => {
    expect(gateResponseCsvFilename('2026-12-01', '2026-12-08')).toBe('respuesta_porton_2026-12-01_a_2026-12-08.csv')
    expect(gateResponseCsvFilename('2026-12-08', '2026-12-08')).toBe('respuesta_porton_2026-12-08.csv')
  })
})
