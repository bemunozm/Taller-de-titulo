import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateVisitDto } from './create-visit.dto';
import { UpdateVisitDto } from './update-visit.dto';
import { VisitType } from '../entities/visit.entity';

const HOST_ID = '11111111-1111-4111-8111-111111111111';

async function visitorNameErrors(visitorName: unknown): Promise<string[]> {
  const dto = plainToInstance(CreateVisitDto, {
    type: VisitType.PEDESTRIAN,
    visitorName,
    validFrom: '2026-10-09T10:00:00Z',
    validUntil: '2026-10-09T22:00:00Z',
    hostId: HOST_ID,
  });
  const errors = await validate(dto);
  return errors
    .filter((error) => error.property === 'visitorName')
    .flatMap((error) => Object.keys(error.constraints ?? {}));
}

/**
 * Fase 4 · P6.M: `visitorName` con el mismo tope que `UpdateVisitDto` y que
 * la columna (128). El nombre termina, saneado, en el contexto del conserje de
 * voz.
 */
describe('CreateVisitDto.visitorName', () => {
  it('acepta 128 caracteres (con tildes y ñ)', async () => {
    await expect(visitorNameErrors('Ñ'.repeat(128))).resolves.toEqual([]);
    await expect(visitorNameErrors('José Peña Núñez')).resolves.toEqual([]);
  });

  it('rechaza más de 128 caracteres', async () => {
    await expect(visitorNameErrors('a'.repeat(129))).resolves.toContain(
      'maxLength',
    );
  });

  it('sigue exigiendo un string', async () => {
    await expect(visitorNameErrors(42)).resolves.toContain('isString');
  });
});

/**
 * Payloads tal como los arma el formulario del frontend (`buildVisitPayload`):
 * "Una vez" -> maxUses 1, "Varias" -> N, "Sin límite" -> sin maxUses al crear y
 * `maxUses: null` al editar.
 */
describe('CreateVisitDto / UpdateVisitDto: límites del servidor', () => {
  const base = {
    type: VisitType.VEHICULAR,
    visitorName: 'Juan Pérez',
    visitorRut: '12.345.678-9',
    visitorPhone: '+56912345678',
    reason: 'Reunión familiar',
    validFrom: '2026-12-05T10:00:00.000Z',
    validUntil: '2026-12-05T22:00:00.000Z',
    hostId: HOST_ID,
    vehiclePlate: 'KJTR42',
    vehicleBrand: 'Toyota',
    vehicleModel: 'Corolla',
    vehicleColor: 'Blanco',
  };

  async function createErrors(overrides: Record<string, unknown>) {
    const errors = await validate(
      plainToInstance(CreateVisitDto, { ...base, ...overrides }),
    );
    return errors.map((error) => error.property);
  }

  async function updateErrors(payload: Record<string, unknown>) {
    const errors = await validate(plainToInstance(UpdateVisitDto, payload));
    return errors.map((error) => error.property);
  }

  it.each([
    ['Una vez', { maxUses: 1 }],
    ['Varias', { maxUses: 5 }],
    ['Varias (tope)', { maxUses: 1000 }],
    ['Sin límite (ausente)', {}],
    ['Sin límite (null)', { maxUses: null }],
  ])('crear, %s: pasa', async (_label, extra) => {
    await expect(createErrors(extra)).resolves.toEqual([]);
  });

  it.each([0, -1, 1001, 1.5, '3'])(
    'crear: maxUses %p se rechaza',
    async (maxUses) => {
      await expect(createErrors({ maxUses })).resolves.toEqual(['maxUses']);
    },
  );

  it.each([
    ['visitorRut', '1'.repeat(33)],
    ['visitorPhone', '1'.repeat(16)],
    ['reason', 'a'.repeat(257)],
    ['vehiclePlate', 'A'.repeat(17)],
    ['vehiclePlate', 'KJ-TR-42'],
    ['vehiclePlate', 'KJ TR42'],
    ['vehicleBrand', 'a'.repeat(129)],
    ['vehicleModel', 'a'.repeat(65)],
    ['vehicleColor', 'a'.repeat(33)],
  ])('crear: %s inválido (%s) se rechaza', async (field, value) => {
    await expect(createErrors({ [field]: value })).resolves.toEqual([field]);
  });

  it('crear: los topes exactos pasan (también en minúsculas)', async () => {
    await expect(
      createErrors({
        visitorRut: '1'.repeat(32),
        visitorPhone: '1'.repeat(15),
        reason: 'a'.repeat(256),
        vehiclePlate: 'kjtr42'.padEnd(16, '0'),
        vehicleBrand: 'a'.repeat(128),
        vehicleModel: 'a'.repeat(64),
        vehicleColor: 'a'.repeat(32),
      }),
    ).resolves.toEqual([]);
  });

  it('editar: Sin límite viaja maxUses null y pasa; 0 y 1001 no', async () => {
    await expect(updateErrors({ maxUses: null })).resolves.toEqual([]);
    await expect(updateErrors({ maxUses: 1 })).resolves.toEqual([]);
    await expect(updateErrors({ maxUses: 0 })).resolves.toEqual(['maxUses']);
    await expect(updateErrors({ maxUses: 1001 })).resolves.toEqual(['maxUses']);
  });

  it('editar: vehiclePlate vacío (quitar el vehículo) pasa; con símbolos no', async () => {
    await expect(updateErrors({ vehiclePlate: '' })).resolves.toEqual([]);
    await expect(updateErrors({ vehiclePlate: 'KJTR42' })).resolves.toEqual([]);
    await expect(updateErrors({ vehiclePlate: 'KJ-TR' })).resolves.toEqual([
      'vehiclePlate',
    ]);
  });
});
