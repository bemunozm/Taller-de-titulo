import { describe, expect, it } from 'vitest'
import { describeVehicleOwner } from './vehicleOwner'

const OWNER = { id: 'u-1', name: 'Camila Rojas' }

describe('describeVehicleOwner', () => {
  it('quien ve todo el condominio: nombre real y casa', () => {
    expect(describeVehicleOwner({ owner: OWNER, household: 'Casa 14' }, { canViewAll: true })).toEqual({
      name: 'Camila Rojas',
      detail: 'Casa 14',
      hasOwner: true,
      isViewer: false,
    })
  })

  it('sin casa registrada, el detalle queda vacío', () => {
    expect(describeVehicleOwner({ owner: OWNER, household: null }, { canViewAll: true }).detail).toBe('')
  })

  it('el residente se ve a sí mismo como "Tú"', () => {
    expect(describeVehicleOwner({ owner: OWNER }, { canViewAll: false, viewerId: 'u-1' })).toMatchObject({
      name: 'Tú',
      detail: 'A tu nombre',
      isViewer: true,
    })
  })

  it('el residente ve a su familia por nombre y "De tu casa"', () => {
    expect(describeVehicleOwner({ owner: { id: 'u-2', name: 'Tomás Rojas' } }, { canViewAll: false, viewerId: 'u-1' })).toMatchObject({
      name: 'Tomás Rojas',
      detail: 'De tu casa',
      isViewer: false,
    })
  })

  it.each([
    ['visitante', 'Vehículo de visita'],
    ['servicio', 'Vehículo de servicio'],
    ['residente', ''],
    [null, ''],
  ])('sin propietario (%s)', (accessLevel, detail) => {
    expect(describeVehicleOwner({ owner: null, accessLevel }, { canViewAll: true })).toEqual({
      name: 'Sin propietario',
      detail,
      hasOwner: false,
      isViewer: false,
    })
  })
})
