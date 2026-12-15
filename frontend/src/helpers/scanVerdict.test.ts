import { describe, expect, it } from 'vitest'
import {
  getLookupErrorVerdict,
  getVisitVerdict,
  NOT_VIGILIA_VERDICT,
  type ScanVerdict,
  type ScanVisit,
} from './scanVerdict'

// Sábado 5 de diciembre de 2026, 18:00 hora local.
const NOW = new Date(2026, 11, 5, 18, 0)

function at(day: number, hours: number, minutes = 0): Date {
  return new Date(2026, 11, day, hours, minutes)
}

function makeVisit(overrides: Partial<ScanVisit> = {}): ScanVisit {
  return {
    status: 'pending',
    validFrom: at(5, 17),
    validUntil: at(5, 23),
    maxUses: 2,
    usedCount: 0,
    host: { name: 'Camila Rojas' },
    ...overrides,
  }
}

function pick({ id, tone, title, reason, action }: ScanVerdict) {
  return { id, tone, title, reason, action }
}

describe('getVisitVerdict: los 15 veredictos del diseño', () => {
  it('1. Puede entrar: vigente y con ingresos', () => {
    expect(pick(getVisitVerdict(makeVisit(), NOW))).toEqual({
      id: 'can-enter',
      tone: 'success',
      title: 'Puede entrar',
      reason: 'Pase vigente hasta las 23:00',
      action: 'check-in',
    })
  })

  it('2. Puede volver a entrar: salió y le quedan ingresos', () => {
    const visit = makeVisit({ status: 'ready', usedCount: 1, exitTime: at(5, 17, 20) })

    expect(pick(getVisitVerdict(visit, NOW))).toEqual({
      id: 'can-reenter',
      tone: 'success',
      title: 'Puede volver a entrar',
      reason: 'Salió a las 17:20 · le queda 1 ingreso',
      action: 'check-in',
    })
  })

  it('3. Está adentro: se ofrece la salida', () => {
    const visit = makeVisit({ status: 'active', usedCount: 1, entryTime: at(5, 16, 5) })

    expect(pick(getVisitVerdict(visit, NOW))).toEqual({
      id: 'inside',
      tone: 'accent',
      title: 'Está adentro',
      reason: 'Entró a las 16:05',
      action: 'check-out',
    })
  })

  it('4. Todavía no puede entrar: el pase vale desde más tarde', () => {
    const visit = makeVisit({ validFrom: at(5, 20, 30) })

    expect(pick(getVisitVerdict(visit, NOW))).toEqual({
      id: 'not-yet',
      tone: 'warning',
      title: 'Todavía no puede entrar',
      reason: 'El pase vale desde las 20:30',
      action: null,
    })
  })

  it('4b. Si vale desde otro día lo dice', () => {
    const visit = makeVisit({ validFrom: at(6, 10), validUntil: at(6, 12) })

    expect(getVisitVerdict(visit, NOW).reason).toBe('El pase vale desde mañana a las 10:00')
  })

  it('5. Falta la respuesta del residente: nombra al anfitrión', () => {
    const visit = makeVisit({ status: 'awaiting_approval' })

    expect(pick(getVisitVerdict(visit, NOW))).toEqual({
      id: 'awaiting-approval',
      tone: 'warning',
      title: 'Falta la respuesta del residente',
      reason: 'Camila Rojas aún no aprueba esta visita',
      action: null,
    })
  })

  it('5b. Sin nombre de anfitrión dice "El residente"', () => {
    const visit = makeVisit({ status: 'awaiting_approval', host: undefined })

    expect(getVisitVerdict(visit, NOW).reason).toBe('El residente aún no aprueba esta visita')
  })

  it('6. Está adentro, fuera de horario: el pase ya venció pero se ofrece la salida', () => {
    const visit = makeVisit({ status: 'active', usedCount: 1, entryTime: at(5, 13), validUntil: at(5, 15) })

    expect(pick(getVisitVerdict(visit, NOW))).toEqual({
      id: 'inside-late',
      tone: 'warning',
      title: 'Está adentro, fuera de horario',
      reason: 'El pase venció a las 15:00',
      action: 'check-out',
    })
  })

  it('7. No puede entrar: el pase venció ayer', () => {
    const visit = makeVisit({ status: 'expired', validFrom: at(4, 12), validUntil: at(4, 23) })

    expect(pick(getVisitVerdict(visit, NOW))).toEqual({
      id: 'expired',
      tone: 'danger',
      title: 'No puede entrar',
      reason: 'El pase venció ayer a las 23:00',
      action: null,
    })
  })

  it('7b. Una visita esperada cuya ventana terminó se ve vencida aunque el servidor no la haya marcado', () => {
    const visit = makeVisit({ status: 'pending', validFrom: at(5, 10), validUntil: at(5, 15) })

    expect(pick(getVisitVerdict(visit, NOW))).toMatchObject({ id: 'expired', reason: 'El pase venció a las 15:00', action: null })
  })

  it('7c. Una solicitud sin responder cuya ventana terminó también se ve vencida', () => {
    const visit = makeVisit({ status: 'awaiting_approval', validFrom: at(5, 10), validUntil: at(5, 15) })

    expect(getVisitVerdict(visit, NOW).id).toBe('expired')
  })

  it('8. No puede entrar: la canceló el anfitrión', () => {
    expect(pick(getVisitVerdict(makeVisit({ status: 'cancelled' }), NOW))).toEqual({
      id: 'cancelled',
      tone: 'danger',
      title: 'No puede entrar',
      reason: 'Camila Rojas canceló esta visita',
      action: null,
    })
  })

  it('9. No puede entrar: el residente la rechazó', () => {
    expect(pick(getVisitVerdict(makeVisit({ status: 'denied' }), NOW))).toEqual({
      id: 'denied',
      tone: 'danger',
      title: 'No puede entrar',
      reason: 'El residente rechazó esta visita',
      action: null,
    })
  })

  it('10. No puede entrar: ya usó todos sus ingresos', () => {
    const visit = makeVisit({ status: 'pending', usedCount: 2 })

    expect(pick(getVisitVerdict(visit, NOW))).toEqual({
      id: 'no-uses-left',
      tone: 'danger',
      title: 'No puede entrar',
      reason: 'Ya usó sus 2 ingresos',
      action: null,
    })
  })

  it('10b. Con un solo ingreso lo dice en singular', () => {
    const visit = makeVisit({ status: 'ready', maxUses: 1, usedCount: 1 })

    expect(getVisitVerdict(visit, NOW).reason).toBe('Ya usó su único ingreso')
  })

  it('11. Visita finalizada: cuándo salió', () => {
    const visit = makeVisit({ status: 'completed', usedCount: 2, exitTime: at(5, 14, 10) })

    expect(pick(getVisitVerdict(visit, NOW))).toEqual({
      id: 'finished',
      tone: 'neutral',
      title: 'Visita finalizada',
      reason: 'Salió hoy a las 14:10',
      action: null,
    })
  })

  it('11b. Finalizada sin hora de salida', () => {
    expect(getVisitVerdict(makeVisit({ status: 'completed' }), NOW).reason).toBe('Esta visita ya terminó')
  })

  it('12. No reconocemos este código: un 404', () => {
    expect(pick(getLookupErrorVerdict(404))).toEqual({
      id: 'unknown-code',
      tone: 'neutral',
      title: 'No reconocemos este código',
      reason: 'No hay ningún pase con este código',
      action: null,
    })
  })

  it('13. Este código no es de Vigilia: formato inválido (400) o un QR ajeno', () => {
    expect(pick(NOT_VIGILIA_VERDICT)).toEqual({
      id: 'not-vigilia',
      tone: 'neutral',
      title: 'Este código no es de Vigilia',
      reason: 'Pídele a la visita el código de su pase',
      action: null,
    })
    expect(getLookupErrorVerdict(400)).toBe(NOT_VIGILIA_VERDICT)
  })

  it.each([null, 500, 502, 503])('14. No pudimos verificar el código: estado %s (red caída o servidor)', (status) => {
    expect(pick(getLookupErrorVerdict(status))).toEqual({
      id: 'cannot-verify',
      tone: 'neutral',
      title: 'No pudimos verificar el código',
      reason: 'Revisa la conexión de este equipo',
      action: null,
    })
  })

  it('14b. Un 429 dice que espere, sin culpar a la red', () => {
    expect(pick(getLookupErrorVerdict(429))).toMatchObject({
      id: 'cannot-verify',
      reason: 'Hiciste muchas lecturas seguidas: espera un momento',
    })
  })

  it('15. Tu cuenta no puede validar pases: un 403', () => {
    expect(pick(getLookupErrorVerdict(403))).toEqual({
      id: 'forbidden',
      tone: 'neutral',
      title: 'Tu cuenta no puede validar pases',
      reason: 'Pídele acceso a la administración',
      action: null,
    })
  })
})

describe('getVisitVerdict: bordes', () => {
  it('un estado que el cliente no conoce no ofrece ninguna acción', () => {
    const verdict = getVisitVerdict(makeVisit({ status: 'archivada' }), NOW)

    expect(verdict).toMatchObject({ id: 'unknown-status', tone: 'neutral', action: null })
  })

  it('sin límite de ingresos, al volver a entrar no cuenta ingresos', () => {
    const visit = makeVisit({ status: 'ready', maxUses: null, usedCount: 3, exitTime: at(5, 17, 20) })

    expect(getVisitVerdict(visit, NOW).reason).toBe('Salió a las 17:20 · sin límite de ingresos')
  })

  it('un pase vigente hasta otro día lo nombra', () => {
    const visit = makeVisit({ validUntil: at(8, 12) })

    expect(getVisitVerdict(visit, NOW).reason).toBe('Pase vigente hasta el martes 8')
  })

  it('acepta fechas como texto ISO (respuesta cruda de la API)', () => {
    const visit = makeVisit({ validFrom: at(5, 17).toISOString(), validUntil: at(5, 23).toISOString() })

    expect(getVisitVerdict(visit, NOW).id).toBe('can-enter')
  })

  it('solo "Puede entrar", "Puede volver a entrar" y "Está adentro" ofrecen una acción', () => {
    const withAction = [
      getVisitVerdict(makeVisit(), NOW),
      getVisitVerdict(makeVisit({ status: 'ready', exitTime: at(5, 17) }), NOW),
      getVisitVerdict(makeVisit({ status: 'active', entryTime: at(5, 17) }), NOW),
      getVisitVerdict(makeVisit({ status: 'active', validUntil: at(5, 15) }), NOW),
    ]
    const withoutAction = [
      getVisitVerdict(makeVisit({ status: 'cancelled' }), NOW),
      getVisitVerdict(makeVisit({ status: 'denied' }), NOW),
      getVisitVerdict(makeVisit({ status: 'completed' }), NOW),
      getVisitVerdict(makeVisit({ status: 'expired' }), NOW),
      getVisitVerdict(makeVisit({ status: 'awaiting_approval' }), NOW),
      getVisitVerdict(makeVisit({ validFrom: at(5, 20) }), NOW),
    ]

    expect(withAction.map((verdict) => verdict.action)).toEqual(['check-in', 'check-in', 'check-out', 'check-out'])
    expect(withoutAction.every((verdict) => verdict.action === null)).toBe(true)
  })
})
