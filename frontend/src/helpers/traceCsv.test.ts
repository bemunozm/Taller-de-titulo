import { describe, expect, it } from 'vitest'
import { makeAttempt, makeCrossing } from '@/test/traceFixtures'
import { buildVehicleCsv, escapeCsvCell, formatLocalDateTime, VEHICLE_CSV_HEADERS } from './traceCsv'

const NOW = new Date(2026, 11, 5, 19, 0, 0)

describe('buildVehicleCsv', () => {
  it('empieza con BOM para que Excel lea las tildes, y usa los nombres nuevos', () => {
    const csv = buildVehicleCsv([makeAttempt()], NOW)

    expect(csv.charCodeAt(0)).toBe(0xfeff)
    const [header, row] = csv.slice(1).split('\r\n')
    expect(header).toBe(VEHICLE_CSV_HEADERS.join(','))
    expect(row).toBe(
      '2026-12-05 18:04:12,Permitido,KJTR42,Familia Rojas Pérez,Portón principal,Entrada,Vehículo residente registrado y activo,97 %,96 %,Sí',
    )
  })

  it('traduce las decisiones técnicas', () => {
    const csv = buildVehicleCsv(
      [makeAttempt({ decision: 'Duplicado' }), makeAttempt({ decision: 'Expirado' }), makeAttempt({ decision: 'Registrado' })],
      NOW,
    )

    expect(csv).toContain(',Repetido,')
    expect(csv).toContain(',Sin respuesta,')
    expect(csv).toContain(',Solo registrado,')
  })

  it('sin datos opcionales deja las celdas vacías', () => {
    const attempt = makeAttempt()
    const csv = buildVehicleCsv(
      [{ ...attempt, reason: null, passage: null, method: null, detection: { ...attempt.detection, det_confidence: null, ocr_confidence: null, hasCrop: false, hasFrame: false, cameraName: null } }],
      NOW,
    )

    expect(csv.split('\r\n')[1]).toBe('2026-12-05 18:04:12,Permitido,KJTR42,Familia Rojas Pérez,cam-1,Sin determinar,,,,No')
  })

  it('una lista vacía deja solo los encabezados', () => {
    expect(buildVehicleCsv([], NOW).slice(1)).toBe(`${VEHICLE_CSV_HEADERS.join(',')}\r\n`)
  })
})

describe('escapeCsvCell', () => {
  it('encierra en comillas lo que lleva coma, comillas o saltos', () => {
    expect(escapeCsvCell('a,b')).toBe('"a,b"')
    expect(escapeCsvCell('dijo "hola"')).toBe('"dijo ""hola"""')
    expect(escapeCsvCell('uno\ndos')).toBe('"uno\ndos"')
  })

  it('neutraliza lo que Excel ejecutaría como fórmula', () => {
    expect(escapeCsvCell('=1+1')).toBe("'=1+1")
    expect(escapeCsvCell('@SUM(A1)')).toBe("'@SUM(A1)")
    expect(escapeCsvCell('+56 9')).toBe("'+56 9")
  })
})

describe('formatLocalDateTime', () => {
  it('usa la hora local, no UTC', () => {
    expect(formatLocalDateTime(new Date(2026, 0, 2, 3, 4, 5).toISOString())).toBe('2026-01-02 03:04:05')
    expect(formatLocalDateTime('basura')).toBe('')
  })
})

describe('buildVehicleCsv con vehículos sin patente leída', () => {
  it('agrega la fila con fecha, cámara y sentido; sin patente ni quién, y la mezcla por hora', () => {
    const attempt = makeAttempt() // 18:04:12
    const crossing = makeCrossing({ crossedAt: new Date(2026, 11, 5, 18, 10, 30).toISOString(), direction: 'exit', cameraName: 'Portón HD' })

    const csv = buildVehicleCsv([attempt], NOW, [crossing])
    const lines = csv.slice(1).split('\r\n')

    expect(lines[1]).toBe('2026-12-05 18:10:30,Vehículo sin patente leída,,,Portón HD,Salida,,,,Sí')
    expect(lines[2].startsWith('2026-12-05 18:04:12,Permitido,KJTR42')).toBe(true)
  })

  it('sin foto dice "No" y sin nombre de cámara usa el id', () => {
    const csv = buildVehicleCsv([], NOW, [makeCrossing({ hasSnapshot: false, hasFrame: false, cameraName: null, cameraId: 'cam-7' })])

    expect(csv.split('\r\n')[1]).toBe('2026-12-05 18:10:30,Vehículo sin patente leída,,,cam-7,Entrada,,,,No')
  })

  it('sin cruces el resultado es el de siempre', () => {
    expect(buildVehicleCsv([makeAttempt()], NOW, [])).toBe(buildVehicleCsv([makeAttempt()], NOW))
  })
})
