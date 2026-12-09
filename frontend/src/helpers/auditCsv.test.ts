import { describe, expect, it } from 'vitest'
import { makeAuditRow, makeLogRow } from '@/test/auditFixtures'
import { buildAuditCsv } from './auditCsv'
import { buildAuditHappened } from './auditFacts'
import { buildLogCsv, buildLogQuery, DEFAULT_LOG_FILTERS, hasActiveLogFilters, logFilterChanges, readLogFilters } from './logsUrl'
import { describeLogSummary, formatDuration, levelMeta, levelQuery, serviceLabel, statusTone, typeLabel } from './logLabels'
import { getAuditTechnicalData, isMaskedIp } from './auditTechnical'

describe('buildAuditCsv', () => {
  it('trae BOM, cabeceras en español (la fecha dice su zona) y la frase de cada registro', () => {
    const csv = buildAuditCsv([makeAuditRow({ createdAt: '2026-12-08T18:28:05.000Z' })])
    expect(csv.startsWith('﻿Fecha (hora de Chile),Quién,Correo de quien lo hizo,Qué pasó,Área,Acción,Tipo de lo afectado,Identificador de lo afectado,Detalle,IP,Resultado')).toBe(true)
    expect(csv).toContain('2026-12-08 15:28:05,Carla Rojas,carla.rojas@sanlorenzo.cl,Carla Rojas cambió la cámara Portón 1,Cámaras,Actualizar,Cámara,cam-1,,190.12.34.12,Listo')
  })

  it('la fecha sale en horario de Chile aunque el navegador esté en otra zona (verano e invierno)', () => {
    const lines = (iso: string) => buildAuditCsv([makeAuditRow({ createdAt: iso })]).split(String.fromCharCode(13, 10))[1]
    expect(lines('2026-12-08T18:28:05.000Z')).toMatch(/^2026-12-08 15:28:05,/)
    expect(lines('2026-07-08T18:28:05.000Z')).toMatch(/^2026-07-08 14:28:05,/)
  })

  it('la IP sale tal como llegó: enmascarada para quien no es super administrador, sin volver a enmascararla', () => {
    const csv = buildAuditCsv([makeAuditRow({ metadata: { ip: '190.•••.•••.12' } })])
    expect(csv).toContain(',190.•••.•••.12,Listo')
  })

  it('el correo de una cuenta anonimizada no sale', () => {
    const csv = buildAuditCsv([makeAuditRow({ user: { id: 'u', name: 'Usuario eliminado', email: 'deleted+abc@vigilia.invalid' } })])
    expect(csv).not.toContain('vigilia.invalid')
  })

  it('el tipo de lo afectado va en español y el identificador tal cual', () => {
    const csv = buildAuditCsv([makeAuditRow({ module: 'ROLES', entityType: 'Role', entityId: 'role-1', entityLabel: 'Jardinería' })])
    expect(csv).toContain(',Actualizar,Rol,role-1,')
  })

  it('un tipo que la interfaz no conoce sale con el nombre que llega', () => {
    expect(buildAuditCsv([makeAuditRow({ entityType: 'NuevoTipo' })])).toContain(',NuevoTipo,')
  })

  it('escapa comillas y comas', () => {
    const csv = buildAuditCsv([makeAuditRow({ entityLabel: 'Portón "norte", lado B' })])
    expect(csv).toContain('"Carla Rojas cambió la cámara Portón ""norte"", lado B"')
  })

  it('un registro fallido dice "No se completó" y no trae el texto crudo', () => {
    const csv = buildAuditCsv([makeAuditRow({ description: 'x - FAILED: ECONNREFUSED', metadata: { statusCode: 500 } })])
    expect(csv).toContain('No se completó')
    expect(csv).not.toContain('ECONNREFUSED')
  })

  it('sin actor dice "Sistema"', () => {
    expect(buildAuditCsv([makeAuditRow({ userId: null, user: null })])).toContain(',Sistema,')
  })

  it('la columna de condominio aparece solo para el super administrador', () => {
    expect(buildAuditCsv([makeAuditRow()]).split('\r\n')[0]).not.toContain('Condominio')
    const csv = buildAuditCsv([makeAuditRow({ organization: { id: 'o', name: 'San Lorenzo' } })])
    expect(csv.split('\r\n')[0]).toMatch(/,Condominio$/)
    expect(csv).toContain(',San Lorenzo')
  })

  it('neutraliza una celda que empiece como fórmula', () => {
    const csv = buildAuditCsv([makeAuditRow({ user: { id: 'u', name: '=HYPERLINK("x")', email: '' } })])
    expect(csv).toContain(`"'=HYPERLINK(""x"")"`)
  })
})

describe('buildAuditHappened', () => {
  it('una orden entregada dice que fue una acción, no una edición', () => {
    const happened = buildAuditHappened(
      makeAuditRow({ module: 'DIGITAL_CONCIERGE', action: 'CREATE', entityType: 'DoorOpenCommand', entityLabel: 'Portón 1', newValue: { source: 'manual', delivered: true } }),
    )
    expect(happened).toMatchObject({ headline: 'Orden entregada al módulo del acceso', tone: 'success' })
    expect(happened?.note).toContain('no una edición')
    expect(happened?.facts).toEqual([
      { label: 'Acceso', value: 'Portón 1' },
      { label: 'Motivo', value: 'Apertura desde la web' },
    ])
  })

  it('una orden sin módulos conectados avisa', () => {
    const happened = buildAuditHappened(
      makeAuditRow({ module: 'DIGITAL_CONCIERGE', action: 'CREATE', entityType: 'DoorOpenCommand', newValue: { delivered: false } }),
    )
    expect(happened?.tone).toBe('warning')
  })

  it('un ingreso fallido muestra el correo enmascarado', () => {
    const happened = buildAuditHappened(
      makeAuditRow({ module: 'AUTH', action: 'LOGIN_FAILED', entityType: 'User', entityLabel: null, userId: null, user: null, newValue: { attemptedEmail: 'c***@gmail.com', reason: 'INVALID_PASSWORD' } }),
    )
    expect(happened?.facts).toContainEqual({ label: 'Correo usado', value: 'c•••@gmail.com' })
    expect(happened?.tone).toBe('danger')
  })

  it('una edición no es una acción', () => {
    expect(buildAuditHappened(makeAuditRow())).toBeNull()
  })
})

describe('getAuditTechnicalData: la IP es la que entrega el servidor', () => {
  const ipRow = (log: ReturnType<typeof makeAuditRow>) => getAuditTechnicalData(log).rows.find((row) => row.label.startsWith('Dirección IP'))

  it('completa (super administrador): se muestra tal cual, sin enmascarar de nuevo', () => {
    const row = ipRow(makeAuditRow({ metadata: { ip: '190.12.34.12' } }))
    expect(row).toMatchObject({ label: 'Dirección IP', value: '190.12.34.12' })
  })

  it('ya enmascarada por el servidor: se muestra igual y se presenta como parcial', () => {
    const row = ipRow(makeAuditRow({ metadata: { ip: '190.•••.•••.12' } }))
    expect(row).toMatchObject({ label: 'Dirección IP (parcial)', value: '190.•••.•••.12' })
  })

  it('el JSON es el registro tal como llegó y no trae una IP más completa', () => {
    const model = getAuditTechnicalData(makeAuditRow({ metadata: { ip: '190.•••.•••.12' } }))
    expect(model.json).toContain('190.•••.•••.12')
    expect(model.json).not.toContain('190.12.34.12')
  })

  it('sin IP no hay fila', () => {
    expect(ipRow(makeAuditRow({ metadata: {} }))).toBeUndefined()
  })

  it('isMaskedIp reconoce lo enmascarado', () => {
    expect(isMaskedIp('2800:a1:•••:77')).toBe(true)
    expect(isMaskedIp('***')).toBe(true)
    expect(isMaskedIp('190.12.34.12')).toBe(false)
  })
})

describe('registros técnicos: etiquetas', () => {
  it('nombres llanos', () => {
    expect(serviceLabel('WORKER_PYTHON')).toBe('Lector de patentes')
    expect(serviceLabel('OPENAI')).toBe('Asistente de voz')
    expect(serviceLabel('NUEVO_SERVICIO')).toBe('Nuevo servicio')
    expect(typeLabel('AGENT_TOOL_CALL')).toBe('Acción del asistente')
  })

  it('el nivel se dice con palabras', () => {
    expect(levelMeta('ERROR')).toEqual({ label: 'Error', tone: 'danger' })
    expect(levelMeta('FATAL')).toEqual({ label: 'Error grave', tone: 'danger' })
    expect(levelMeta('WARN')).toEqual({ label: 'Aviso', tone: 'warning' })
    expect(levelMeta('INFO')).toEqual({ label: 'Información', tone: 'muted' })
    expect(levelMeta('DEBUG')).toEqual({ label: 'Depuración', tone: 'muted' })
  })

  it('el filtro de nivel se traduce a lo que entiende el servidor (errores incluye los fatales)', () => {
    expect(levelQuery('all')).toBeUndefined()
    expect(levelQuery('error')).toBe('ERROR,FATAL')
    expect(levelQuery('warn')).toBe('WARN')
    expect(levelQuery('info')).toBe('INFO')
    expect(levelQuery('debug')).toBe('DEBUG')
  })

  it('duraciones y código', () => {
    expect(formatDuration(84)).toBe('84 ms')
    expect(formatDuration(1800)).toBe('1,8 s')
    expect(formatDuration(null)).toBe('—')
    expect(statusTone(504)).toBe('danger')
    expect(statusTone(404)).toBe('warning')
    expect(statusTone(200)).toBe('muted')
  })

  it('línea de resumen', () => {
    expect(describeLogSummary({ totalLogs: 1204, errorCount: 3, medianResponseTime: 84 }, 'hoy')).toEqual(['3 errores hoy', '1.204 registros', 'respuesta típica 84 ms'])
    expect(describeLogSummary({ totalLogs: 1, errorCount: 0, medianResponseTime: 0 }, 'hoy')).toEqual(['Sin errores hoy', '1 registro'])
  })
})

describe('logsUrl', () => {
  it('por defecto: hoy, todos los niveles', () => {
    expect(readLogFilters(new URLSearchParams())).toEqual(DEFAULT_LOG_FILTERS)
    expect(hasActiveLogFilters(DEFAULT_LOG_FILTERS)).toBe(false)
  })

  it('ida y vuelta', () => {
    const original = { ...DEFAULT_LOG_FILTERS, level: 'debug' as const, service: 'MEDIAMTX', type: 'AGENT_TOOL_CALL', query: 'timeout' }
    const params = new URLSearchParams()
    for (const [name, value] of Object.entries(logFilterChanges(original))) if (value !== null) params.set(name, value)
    expect(readLogFilters(params)).toEqual(original)
    expect(hasActiveLogFilters(original)).toBe(true)
  })

  it('descarta valores inválidos', () => {
    const filters = readLogFilters(new URLSearchParams('level=FATAL&service=drop table&range=hoy'))
    expect(filters).toEqual(DEFAULT_LOG_FILTERS)
  })

  it('arma la consulta del servidor', () => {
    const query = buildLogQuery({ ...DEFAULT_LOG_FILTERS, level: 'warn', query: 'x' }, { from: 'a', to: 'b' })
    expect(query).toMatchObject({ level: 'WARN', search: 'x', startDate: 'a', endDate: 'b' })
  })

  it('CSV con BOM, cabeceras y datos en español, con método, dirección e IP', () => {
    const csv = buildLogCsv([
      makeLogRow({ level: 'ERROR', service: 'MEDIAMTX', method: 'POST', url: '/streams/open', ipAddress: '10.0.0.8', statusCode: 504, responseTime: 5012, errorMessage: 'sin respuesta', message: 'No se pudo, "así"' }),
    ])
    expect(csv.startsWith('﻿Fecha (hora de Chile),Nivel,Servicio,Tipo,Mensaje,Método,Dirección (URL),Tardó,Código de respuesta,Error,IP')).toBe(true)
    expect(csv).toContain('Error,Video,Petición recibida,"No se pudo, ""así""",POST,/streams/open,"5,0 s",504,sin respuesta,10.0.0.8')
  })

  it('el CSV de registros técnicos va en horario de Chile (verano e invierno)', () => {
    const first = (iso: string) => buildLogCsv([makeLogRow({ createdAt: iso })]).split(String.fromCharCode(13, 10))[1]
    expect(first('2026-12-08T18:32:08.000Z')).toMatch(/^2026-12-08 15:32:08,/)
    expect(first('2026-07-08T18:32:08.000Z')).toMatch(/^2026-07-08 14:32:08,/)
  })

  it('sin método, URL ni IP deja las celdas vacías', () => {
    const csv = buildLogCsv([makeLogRow({ method: null, url: null, ipAddress: null, statusCode: null, responseTime: null })])
    expect(csv).toMatch(/Petición recibida,Se consultó la lista de visitas,,,,,,$/m)
  })
})
