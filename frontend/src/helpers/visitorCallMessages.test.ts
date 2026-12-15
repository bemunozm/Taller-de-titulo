import { describe, expect, it } from 'vitest'
import { describeCallOutcome } from './visitorCallMessages'

describe('describeCallOutcome: nombra la puerta o el portón', () => {
  it('aprobada a pie: la puerta se está abriendo', () => {
    expect(describeCallOutcome('admitted', 'pedestrian')).toMatchObject({
      tone: 'success',
      title: 'Puedes pasar',
      detail: 'El residente autorizó tu ingreso. La puerta se está abriendo.',
    })
  })

  it('aprobada en vehículo: el portón se está abriendo', () => {
    expect(describeCallOutcome('admitted', 'vehicular').detail).toBe('El residente autorizó tu ingreso. El portón se está abriendo.')
  })

  it('aprobada sin apertura: nombra lo que no se abrió, con la concordancia correcta', () => {
    expect(describeCallOutcome('approved-not-opened', 'vehicular').detail).toBe(
      'El residente autorizó tu ingreso, pero el portón no se abrió solo. Espera en portería.',
    )
    expect(describeCallOutcome('approved-not-opened', 'pedestrian').detail).toBe(
      'El residente autorizó tu ingreso, pero la puerta no se abrió sola. Espera en portería.',
    )
  })

  it('sin access se mantiene el texto de siempre, y los demás resultados no cambian', () => {
    expect(describeCallOutcome('admitted').detail).toBe('El residente autorizó tu ingreso. La puerta se está abriendo.')
    expect(describeCallOutcome('denied', 'vehicular')).toEqual(describeCallOutcome('denied'))
  })
})
