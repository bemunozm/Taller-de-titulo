import { VisitType } from '../visits/entities/visit.entity';
import { accessForVisitType, conciergeVisitType } from './concierge-access';

describe('qué se abre al aprobar una visita del conserje', () => {
  it.each([
    ['dijo que viene en vehículo y dio una patente válida', true, 'BBCD12'],
    [
      'dijo que viene en vehículo, pero su patente se rechazó por formato',
      true,
      null,
    ],
    ['dio una patente válida (sin respuesta explícita)', null, 'BBCD12'],
  ])('%s: portón (vehicular)', (_label, arrivesByVehicle, vehiclePlate) => {
    const type = conciergeVisitType({ arrivesByVehicle, vehiclePlate });

    expect(type).toBe(VisitType.VEHICULAR);
    expect(accessForVisitType(type)).toBe('vehicular');
  });

  it.each([
    ['dijo que viene a pie', false, null],
    ['no se sabe (nunca respondió)', null, null],
  ])('%s: puerta peatonal', (_label, arrivesByVehicle, vehiclePlate) => {
    const type = conciergeVisitType({ arrivesByVehicle, vehiclePlate });

    expect(type).toBe(VisitType.PEDESTRIAN);
    expect(accessForVisitType(type)).toBe('pedestrian');
  });

  it('sin visita (o un tipo desconocido) nunca abre el portón', () => {
    expect(accessForVisitType(null)).toBe('pedestrian');
    expect(accessForVisitType(undefined)).toBe('pedestrian');
  });
});
