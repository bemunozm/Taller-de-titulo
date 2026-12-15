import { describe, expect, it } from 'vitest'
import { createVisitSchema } from './index'

const HOST_ID = '55555555-5555-4555-8555-555555555555'
const START = new Date(2026, 11, 5, 18, 0)
const END = new Date(2026, 11, 5, 22, 0)

function input(overrides: Record<string, unknown> = {}) {
  return {
    type: 'pedestrian',
    visitorName: 'María González',
    validFrom: START.toISOString(),
    validUntil: END.toISOString(),
    hostId: HOST_ID,
    ...overrides,
  }
}

function errorsOf(overrides: Record<string, unknown> = {}): Record<string, string> {
  const result = createVisitSchema.safeParse(input(overrides))
  if (result.success) return {}
  // Como react-hook-form, se queda con el primer mensaje de cada campo.
  const errors: Record<string, string> = {}
  for (const issue of result.error.issues) {
    const key = issue.path.join('.')
    if (!(key in errors)) errors[key] = issue.message
  }
  return errors
}

describe('createVisitSchema', () => {
  it('acepta una visita peatonal mínima', () => {
    expect(createVisitSchema.safeParse(input()).success).toBe(true)
  })

  describe('nombre', () => {
    it('es obligatorio y no acepta solo espacios', () => {
      expect(errorsOf({ visitorName: '' }).visitorName).toBe('Escribe el nombre de la visita')
      expect(errorsOf({ visitorName: '   ' }).visitorName).toBe('Escribe el nombre de la visita')
    })

    it('se recorta', () => {
      const result = createVisitSchema.parse(input({ visitorName: '  Ana  ' }))
      expect(result.visitorName).toBe('Ana')
    })

    it('tiene tope de 128 caracteres', () => {
      expect(errorsOf({ visitorName: 'a'.repeat(129) }).visitorName).toBe(
        'El nombre no puede tener más de 128 caracteres',
      )
    })
  })

  describe('ventana de validez', () => {
    it('el fin debe ser posterior al inicio (igual tampoco sirve)', () => {
      expect(errorsOf({ validFrom: END.toISOString(), validUntil: START.toISOString() }).validUntil).toBe(
        'La visita debe terminar después de su inicio',
      )
      expect(errorsOf({ validFrom: START.toISOString(), validUntil: START.toISOString() }).validUntil).toBe(
        'La visita debe terminar después de su inicio',
      )
    })

    it('dura como máximo un año', () => {
      const exactlyOneYear = new Date(START)
      exactlyOneYear.setFullYear(exactlyOneYear.getFullYear() + 1)
      const overOneYear = new Date(exactlyOneYear.getTime() + 60_000)

      expect(errorsOf({ validUntil: exactlyOneYear.toISOString() }).validUntil).toBeUndefined()
      expect(errorsOf({ validUntil: overOneYear.toISOString() }).validUntil).toBe(
        'La visita no puede durar más de un año',
      )
    })

    it('inicio y fin vacíos o inválidos piden corregirlos', () => {
      expect(errorsOf({ validFrom: '' }).validFrom).toBe('Indica cuándo empieza la visita')
      expect(errorsOf({ validUntil: '' }).validUntil).toBe('Indica cuándo termina la visita')
      expect(errorsOf({ validFrom: 'mañana' }).validFrom).toBe('Indica una fecha de inicio válida')
    })

    it('una fecha inválida no dispara además el error de orden', () => {
      expect(errorsOf({ validFrom: 'mañana' }).validUntil).toBeUndefined()
    })
  })

  describe('patente', () => {
    it('la visita vehicular la exige', () => {
      expect(errorsOf({ type: 'vehicular' }).vehiclePlate).toBe('Ingresa la patente, por ejemplo KJTR42')
      expect(errorsOf({ type: 'vehicular', vehiclePlate: '  ' }).vehiclePlate).toBe(
        'Ingresa la patente, por ejemplo KJTR42',
      )
    })

    it('con menos de 4 caracteres faltan caracteres', () => {
      expect(errorsOf({ type: 'vehicular', vehiclePlate: 'KJ' }).vehiclePlate).toBe(
        'Faltan caracteres, por ejemplo KJTR42',
      )
    })

    it('con más de 10 caracteres sobran', () => {
      expect(errorsOf({ type: 'vehicular', vehiclePlate: 'ABCDEFGHIJK' }).vehiclePlate).toBe(
        'La patente tiene demasiados caracteres',
      )
    })

    it('una patente válida pasa; la peatonal no la necesita', () => {
      expect(errorsOf({ type: 'vehicular', vehiclePlate: 'KJTR42' }).vehiclePlate).toBeUndefined()
      expect(errorsOf({ type: 'pedestrian' }).vehiclePlate).toBeUndefined()
    })
  })

  describe('ingresos', () => {
    it('vacío significa sin límite', () => {
      expect(createVisitSchema.parse(input()).maxUses).toBeUndefined()
      expect(createVisitSchema.parse(input({ maxUses: '' })).maxUses).toBeUndefined()
      expect(createVisitSchema.parse(input({ maxUses: Number.NaN })).maxUses).toBeUndefined()
    })

    it('entre 1 y 1000, entero', () => {
      expect(createVisitSchema.parse(input({ maxUses: 3 })).maxUses).toBe(3)
      for (const bad of [0, -1, 1001, 2.5]) {
        expect(errorsOf({ maxUses: bad }).maxUses).toBe('Indica cuántas veces puede entrar (de 1 a 1000)')
      }
    })
  })

  describe('contacto del visitante', () => {
    it('el teléfono debe tener formato válido', () => {
      expect(errorsOf({ visitorPhone: '+56955550142' }).visitorPhone).toBeUndefined()
      expect(errorsOf({ visitorPhone: '' }).visitorPhone).toBeUndefined()
      expect(errorsOf({ visitorPhone: '+56 9' }).visitorPhone).toBe('Ingresa un teléfono válido')
      expect(errorsOf({ visitorPhone: 'abc' }).visitorPhone).toBe('Ingresa un teléfono válido')
    })

    it('el tope es de 15 caracteres contando el +, como la columna del backend', () => {
      const tooLong = 'El teléfono puede tener hasta 15 caracteres, contando el +'
      // 15 caracteres con + (14 dígitos) y 15 dígitos sin +: caben.
      expect(errorsOf({ visitorPhone: `+${'5'.repeat(14)}` }).visitorPhone).toBeUndefined()
      expect(errorsOf({ visitorPhone: '5'.repeat(15) }).visitorPhone).toBeUndefined()
      // 16 caracteres: un E.164 de 15 dígitos con + ya no cabe y el mensaje lo dice.
      expect(errorsOf({ visitorPhone: `+${'5'.repeat(15)}` }).visitorPhone).toBe(tooLong)
      expect(errorsOf({ visitorPhone: '5'.repeat(16) }).visitorPhone).toBe(tooLong)
    })

    it('el RUT o pasaporte debe ser válido si se informa', () => {
      expect(errorsOf({ visitorRut: '' }).visitorRut).toBeUndefined()
      expect(errorsOf({ visitorRut: '12.345.678-5' }).visitorRut).toBeUndefined()
      expect(errorsOf({ visitorRut: '1' }).visitorRut).toBe('Ingresa un RUT o pasaporte válido')
    })
  })

  it('el anfitrión debe ser un id válido', () => {
    expect(errorsOf({ hostId: '' }).hostId).toBe('Elige quién recibe la visita')
    expect(errorsOf({ hostId: 'no-es-uuid' }).hostId).toBe('Elige quién recibe la visita')
  })
})
