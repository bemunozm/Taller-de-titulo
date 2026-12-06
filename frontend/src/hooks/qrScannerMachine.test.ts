import { describe, expect, it } from 'vitest'
import type { Visit } from '@/types/index'
import {
  deriveStage,
  initialScannerState,
  reticleToneFor,
  scannerReducer,
  type ScannerAction,
  type ScannerState,
} from './qrScannerMachine'

const NOW = new Date(2026, 11, 5, 18, 0)
const VISIT = { id: 'v1', visitorName: 'María González' } as Visit

function run(actions: ScannerAction[], from: ScannerState = initialScannerState): ScannerState {
  return actions.reduce(scannerReducer, from)
}

describe('scannerReducer: el ciclo de una lectura', () => {
  it('buscando → verificando → resultado → registrado → buscando', () => {
    let state = run([{ type: 'camera-armed' }])
    expect(state.phase).toBe('searching')

    state = run([{ type: 'lookup-start' }], state)
    expect(state.phase).toBe('verifying')

    state = run([{ type: 'lookup-done', outcome: { kind: 'visit', visit: VISIT, readAt: NOW } }], state)
    expect(state.phase).toBe('result')

    state = run(
      [{ type: 'register-start' }, { type: 'register-done', registered: { kind: 'check-in', visitorName: 'María', at: NOW, remainingUses: 1 } }],
      state,
    )
    expect(state.phase).toBe('registered')
    expect(state.registered).not.toBeNull()

    state = run([{ type: 'dismiss' }], state)
    expect(state.phase).toBe('searching')
    expect(state.outcome).toBeNull()
    expect(state.registered).toBeNull()
  })

  it('no se puede empezar otra búsqueda desde "registrado" ni mientras verifica', () => {
    const registered = run([
      { type: 'lookup-done', outcome: { kind: 'visit', visit: VISIT, readAt: NOW } },
      { type: 'register-done', registered: { kind: 'check-in', visitorName: 'María', at: NOW, remainingUses: null } },
    ])
    expect(scannerReducer(registered, { type: 'lookup-start' })).toBe(registered)

    const verifying = run([{ type: 'lookup-start' }])
    expect(scannerReducer(verifying, { type: 'lookup-start' })).toBe(verifying)
  })

  it('desde un resultado de error se puede reintentar la búsqueda', () => {
    const failed = run([{ type: 'lookup-done', outcome: { kind: 'error', status: null, readAt: NOW } }])

    expect(scannerReducer(failed, { type: 'lookup-start' }).phase).toBe('verifying')
  })

  it('un registro fallido deja el resultado abierto con el motivo', () => {
    const state = run([
      { type: 'lookup-done', outcome: { kind: 'visit', visit: VISIT, readAt: NOW } },
      { type: 'register-start' },
      { type: 'register-failed', message: 'La visita cambió' },
    ])

    expect(state.phase).toBe('result')
    expect(state.register).toEqual({ status: 'error', message: 'La visita cambió' })
  })

  it('actualizar el resultado no pisa el aviso de error del registro', () => {
    const state = run([
      { type: 'lookup-done', outcome: { kind: 'visit', visit: VISIT, readAt: NOW } },
      { type: 'register-failed', message: 'La visita cambió' },
      { type: 'lookup-refreshed', visit: { ...VISIT, status: 'active' }, readAt: NOW },
    ])

    expect(state.register.status).toBe('error')
    expect(state.outcome).toMatchObject({ kind: 'visit', visit: { status: 'active' } })
  })

  it('una actualización tardía no abre un resultado que ya se cerró', () => {
    const state = run([{ type: 'lookup-refreshed', visit: VISIT, readAt: NOW }])

    expect(state.outcome).toBeNull()
  })

  it('una actualización de OTRA visita no pisa el resultado abierto', () => {
    const open = run([{ type: 'lookup-done', outcome: { kind: 'visit', visit: VISIT, readAt: NOW } }])

    const state = scannerReducer(open, { type: 'lookup-refreshed', visit: { ...VISIT, id: 'v2' }, readAt: NOW })

    expect(state).toBe(open)
  })

  it('un registro que termina cuando ya no hay resultado abierto no abre un "registrado"', () => {
    const closed = run([
      { type: 'lookup-done', outcome: { kind: 'visit', visit: VISIT, readAt: NOW } },
      { type: 'register-start' },
      { type: 'dismiss' },
    ])

    const state = scannerReducer(closed, {
      type: 'register-done',
      registered: { kind: 'check-in', visitorName: 'María', at: NOW, remainingUses: null },
    })

    expect(state).toBe(closed)
    expect(state.phase).toBe('searching')
  })
})

describe('scannerReducer: la acción cambió tras un fallo', () => {
  const READY = { id: 'v1', visitorName: 'María', status: 'pending', validFrom: new Date(NOW.getTime() - 3_600_000), validUntil: new Date(NOW.getTime() + 3_600_000), maxUses: 2, usedCount: 0 } as unknown as Visit
  const INSIDE = { ...READY, status: 'active', usedCount: 1, entryTime: NOW } as unknown as Visit
  const open = () =>
    run([
      { type: 'lookup-done', outcome: { kind: 'visit', visit: READY, readAt: NOW } },
      { type: 'register-start' },
      { type: 'register-failed', message: 'La visita cambió' },
    ])

  it('si el veredicto pasa de entrada a salida se avisa y la acción se bloquea', () => {
    const state = scannerReducer(open(), { type: 'lookup-refreshed', visit: INSIDE, readAt: NOW })

    expect(state.actionChanged).toBe(true)
    expect(state.actionLocked).toBe(true)
    expect(scannerReducer(state, { type: 'action-unlock' }).actionLocked).toBe(false)
    expect(scannerReducer(state, { type: 'action-unlock' }).actionChanged).toBe(true)
  })

  it('si la acción sigue siendo la misma no hay aviso', () => {
    const state = scannerReducer(open(), { type: 'lookup-refreshed', visit: READY, readAt: NOW })

    expect(state.actionChanged).toBe(false)
    expect(state.actionLocked).toBe(false)
  })

  it('sin un fallo de registro de por medio, actualizar el resultado no avisa', () => {
    const fresh = run([{ type: 'lookup-done', outcome: { kind: 'visit', visit: READY, readAt: NOW } }])

    expect(scannerReducer(fresh, { type: 'lookup-refreshed', visit: INSIDE, readAt: NOW }).actionChanged).toBe(false)
  })

  it('volver a registrar o cerrar el resultado limpia el aviso', () => {
    const changed = scannerReducer(open(), { type: 'lookup-refreshed', visit: INSIDE, readAt: NOW })

    expect(scannerReducer(changed, { type: 'register-start' })).toMatchObject({ actionChanged: false, actionLocked: false })
    expect(scannerReducer(changed, { type: 'dismiss' })).toMatchObject({ actionChanged: false, actionLocked: false })
  })
})

describe('scannerReducer: aviso de un QR ajeno', () => {
  it('solo aparece mientras busca', () => {
    const verifying = run([{ type: 'lookup-start' }])

    expect(scannerReducer(verifying, { type: 'invalid-read' })).toBe(verifying)
    expect(run([{ type: 'invalid-read' }]).notice).toBe('not-vigilia')
  })

  it('se renueva con cada lectura y se quita solo', () => {
    const once = run([{ type: 'invalid-read' }])
    const twice = scannerReducer(once, { type: 'invalid-read' })

    expect(twice.noticeTick).toBe(once.noticeTick + 1)
    expect(scannerReducer(twice, { type: 'notice-clear' }).notice).toBeNull()
  })

  it('una lectura de Vigilia lo quita', () => {
    expect(run([{ type: 'invalid-read' }, { type: 'lookup-start' }]).notice).toBeNull()
  })
})

describe('scannerReducer: código escrito', () => {
  it('abrirlo cierra un resultado y rechazarlo deja el campo abierto con su error', () => {
    const state = run([
      { type: 'lookup-done', outcome: { kind: 'error', status: 404, readAt: NOW } },
      { type: 'manual-open' },
      { type: 'lookup-start' },
      { type: 'manual-rejected', message: 'No hay ningún pase' },
    ])

    expect(state.phase).toBe('searching')
    expect(state.outcome).toBeNull()
    expect(state.manualOpen).toBe(true)
    expect(state.manualError).toBe('No hay ningún pase')
    expect(scannerReducer(state, { type: 'manual-edit' }).manualError).toBeNull()
  })

  it('un resultado encontrado cierra el campo', () => {
    const state = run([{ type: 'manual-open' }, { type: 'lookup-start' }, { type: 'lookup-done', outcome: { kind: 'visit', visit: VISIT, readAt: NOW } }])

    expect(state.manualOpen).toBe(false)
  })

  it('no se abre mientras verifica ni mientras se muestra un registrado', () => {
    const verifying = run([{ type: 'lookup-start' }])
    expect(scannerReducer(verifying, { type: 'manual-open' })).toBe(verifying)
  })
})

describe('deriveStage', () => {
  const base = { phase: 'searching', cameraArmed: true, permissionPending: false } as const

  it.each([
    [{ ...base, cameraArmed: false, permissionPending: true }, 'off', 'permission'],
    [{ ...base, cameraArmed: false }, 'off', 'starting'],
    [base, 'starting', 'starting'],
    [base, 'running', 'searching'],
    [base, 'error', 'camera-error'],
    [{ ...base, phase: 'verifying' }, 'error', 'verifying'],
    [{ ...base, phase: 'result' }, 'running', 'result'],
    [{ ...base, phase: 'registered' }, 'running', 'registered'],
  ] as const)('%j con cámara "%s" es "%s"', (state, cameraStatus, expected) => {
    expect(deriveStage(state, cameraStatus)).toBe(expected)
  })
})

describe('reticleToneFor', () => {
  it('celeste buscando, verde al leer y el tono del veredicto en el resultado', () => {
    expect(reticleToneFor('searching', null)).toBe('idle')
    expect(reticleToneFor('verifying', null)).toBe('success')
    expect(reticleToneFor('registered', null)).toBe('success')
    expect(reticleToneFor('result', 'success')).toBe('success')
    expect(reticleToneFor('result', 'accent')).toBe('success')
    expect(reticleToneFor('result', 'warning')).toBe('warning')
    expect(reticleToneFor('result', 'danger')).toBe('danger')
    expect(reticleToneFor('result', 'neutral')).toBe('idle')
  })
})
