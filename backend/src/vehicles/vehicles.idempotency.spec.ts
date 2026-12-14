import {
  ConflictException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  FindOperator,
  QueryFailedError,
  type DataSource,
  type Repository,
} from 'typeorm';
import { VehiclesService } from './vehicles.service';
import type { Vehicle } from './entities/vehicle.entity';
import type { UsersService } from '../users/users.service';
import type { NotificationsService } from '../notifications/notifications.service';
import type { TenantContextService } from '../common/tenant/tenant-context.service';
import type { TenantContext } from '../common/tenant/tenant-context.types';
import { createTenantContextDouble } from '../test-utils/tenant-context.double';
import type { FamilyScope } from '../common/tenant/tenant-actor';
import {
  hashIdempotentBody,
  IDEMPOTENT_BODY_MISMATCH_MESSAGE,
  IDEMPOTENT_RECORD_DELETED_MESSAGE,
  IDEMPOTENT_REPLAY_WINDOW_MS,
  IDEMPOTENT_REQUEST_EXPIRED_MESSAGE,
} from '../common/idempotency/idempotency';

const ORG_A = '11111111-1111-4111-8111-111111111111';
const ORG_B = '22222222-2222-4222-8222-222222222222';
const KEY_1 = '3f2b8c1e-5d4a-4e7b-9a60-1c2d3e4f5a6b';
const KEY_2 = '8a1c9d2e-7b3f-4c5d-8e6f-0a1b2c3d4e5f';
const CTX_A: TenantContext = { organizationId: ORG_A, isSuperAdmin: false };

function uniqueViolation(constraint: string): QueryFailedError {
  return new QueryFailedError(
    'INSERT INTO "vehicles"',
    [],
    Object.assign(new Error('duplicate key'), { code: '23505', constraint }),
  );
}

type Where = Record<string, unknown>;

/** Repositorio en memoria con los dos índices únicos: patente e idempotencia. */
class FakeVehicleRepository {
  readonly rows: Vehicle[] = [];
  raceLoserOnNextSave: { winner: Vehicle } | null = null;
  private seq = 0;

  create = jest.fn((data: Partial<Vehicle>) => ({ ...data }) as Vehicle);

  save = jest.fn((vehicle: Vehicle): Promise<Vehicle> => {
    if (this.raceLoserOnNextSave) {
      this.rows.push(this.raceLoserOnNextSave.winner);
      this.raceLoserOnNextSave = null;
      // Postgres puede reportar el índice de la patente en vez del de la clave.
      return Promise.reject(uniqueViolation('UQ_vehicles_organization_plate'));
    }
    const samePlate = this.rows.some(
      (row) =>
        row.organizationId === vehicle.organizationId &&
        row.plate === vehicle.plate,
    );
    if (samePlate) {
      return Promise.reject(uniqueViolation('UQ_vehicles_organization_plate'));
    }
    this.seq += 1;
    vehicle.id = `veh-${this.seq}`;
    vehicle.createdAt = new Date();
    this.rows.push({ ...vehicle });
    return Promise.resolve(vehicle);
  });

  findOne = jest.fn(
    (options: {
      where: Where;
      select?: Record<string, boolean>;
    }): Promise<Vehicle | null> => {
      const found = this.rows.find((row) =>
        Object.entries(options.where).every(([key, expected]) => {
          const actual = (row as unknown as Record<string, unknown>)[key];
          return expected instanceof FindOperator
            ? actual === null || actual === undefined
            : actual === expected;
        }),
      );
      if (!found) {
        return Promise.resolve(null);
      }
      // `select: false` de la entidad: la BD real no devuelve estas columnas
      // (la huella solo si la consulta la pide explícitamente).
      const {
        idempotencyKey,
        idempotencyActorId,
        idempotencyBodyHash,
        ...visible
      } = found;
      void idempotencyKey;
      void idempotencyActorId;
      return Promise.resolve(
        (options.select?.idempotencyBodyHash
          ? { ...visible, idempotencyBodyHash }
          : visible) as Vehicle,
      );
    },
  );
}

describe('VehiclesService — registro idempotente (Idempotency-Key)', () => {
  let vehicles: FakeVehicleRepository;
  let tenantContext: ReturnType<typeof createTenantContextDouble>;
  let service: VehiclesService;

  beforeEach(() => {
    vehicles = new FakeVehicleRepository();
    tenantContext = createTenantContextDouble(CTX_A, [ORG_A, ORG_B]);
    service = new VehiclesService(
      vehicles as unknown as Repository<Vehicle>,
      {
        findByFamily: jest.fn().mockResolvedValue([]),
        findOneWithFamily: jest.fn(),
      } as unknown as UsersService,
      {
        notify: jest.fn().mockResolvedValue([]),
      } as unknown as NotificationsService,
      tenantContext as unknown as TenantContextService,
      {
        query: jest.fn().mockResolvedValue([{ ok: 1 }]),
      } as unknown as DataSource,
    );
  });

  const idem = (actorId: string, key: string) => ({ actorId, key });

  it('misma clave dos veces: un solo vehículo y la repetición no da 409 de patente', async () => {
    const first = await service.createIdempotent(
      { plate: 'ABCD12' },
      null,
      idem('user-1', KEY_1),
    );
    const second = await service.createIdempotent(
      { plate: 'ABCD12' },
      null,
      idem('user-1', KEY_1),
    );

    expect(first.replayed).toBe(false);
    expect(second.replayed).toBe(true);
    expect(second.entity.id).toBe(first.entity.id);
    expect(vehicles.rows).toHaveLength(1);
  });

  it('claves distintas con distinta patente: dos filas', async () => {
    await service.createIdempotent({ plate: 'ABCD12' }, null, idem('u', KEY_1));
    await service.createIdempotent({ plate: 'WXYZ34' }, null, idem('u', KEY_2));

    expect(vehicles.rows).toHaveLength(2);
  });

  it('claves distintas con la MISMA patente: el segundo intento sigue siendo 409', async () => {
    await service.createIdempotent({ plate: 'ABCD12' }, null, idem('u', KEY_1));

    await expect(
      service.createIdempotent({ plate: 'ABCD12' }, null, idem('u', KEY_2)),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('la misma clave de OTRO usuario no colisiona (la patente repetida sí da 409)', async () => {
    await service.createIdempotent(
      { plate: 'ABCD12' },
      null,
      idem('u1', KEY_1),
    );

    const other = service.createIdempotent(
      { plate: 'ABCD12' },
      null,
      idem('u2', KEY_1),
    );

    await expect(other).rejects.toBeInstanceOf(ConflictException);
    expect(vehicles.rows).toHaveLength(1);
  });

  it('la misma clave del mismo usuario en OTRO condominio no colisiona', async () => {
    await service.createIdempotent({ plate: 'ABCD12' }, null, idem('u', KEY_1));

    tenantContext.getContext.mockResolvedValue({
      organizationId: ORG_B,
      isSuperAdmin: false,
    });
    const inOtherOrg = await service.createIdempotent(
      { plate: 'ABCD12' },
      null,
      idem('u', KEY_1),
    );

    expect(inOtherOrg.replayed).toBe(false);
    expect(vehicles.rows).toHaveLength(2);
  });

  it('carrera: la que pierde (la BD la rechaza, aunque sea por patente) devuelve el vehículo ganador', async () => {
    vehicles.raceLoserOnNextSave = {
      winner: {
        id: 'veh-ganador',
        organizationId: ORG_A,
        plate: 'ABCD12',
        idempotencyActorId: 'u',
        idempotencyKey: KEY_1,
        idempotencyBodyHash: hashIdempotentBody({ plate: 'ABCD12' }),
        createdAt: new Date(),
      } as Vehicle,
    };

    const result = await service.createIdempotent(
      { plate: 'ABCD12' },
      null,
      idem('u', KEY_1),
    );

    expect(result.replayed).toBe(true);
    expect(result.entity.id).toBe('veh-ganador');
  });

  it('sin clave: igual que antes (no consulta por clave; la patente repetida da 409)', async () => {
    await service.create({ plate: 'ABCD12' }, null);

    await expect(
      service.create({ plate: 'ABCD12' }, null),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(vehicles.findOne).not.toHaveBeenCalled();
    expect(vehicles.rows[0].idempotencyKey).toBeUndefined();
  });

  it('la clave no viaja en la respuesta ni en la repetición', async () => {
    const first = await service.createIdempotent(
      { plate: 'ABCD12' },
      null,
      idem('u', KEY_1),
    );
    const second = await service.createIdempotent(
      { plate: 'ABCD12' },
      null,
      idem('u', KEY_1),
    );

    for (const { entity } of [first, second]) {
      const json = JSON.stringify(entity);
      expect(json).not.toContain(KEY_1);
    }
    expect(first.entity.idempotencyKey).toBeUndefined();
  });

  describe('la repetición aplica la visibilidad de GET /vehicles/:id', () => {
    const familyScope = (familyId: string | null): FamilyScope => ({
      userId: 'u1',
      familyId,
    });

    it('con el vehículo todavía de su familia, la repetición lo devuelve', async () => {
      const scope = familyScope(null);
      await service.createIdempotent(
        { plate: 'ABCD12' },
        scope,
        idem('u1', KEY_1),
      );

      const second = await service.createIdempotent(
        { plate: 'ABCD12' },
        scope,
        idem('u1', KEY_1),
      );

      expect(second.replayed).toBe(true);
    });

    it('el vehículo se reasignó a otra familia: 409 como si estuviera eliminado, sin crear otro', async () => {
      const scope = familyScope(null);
      await service.createIdempotent(
        { plate: 'ABCD12' },
        scope,
        idem('u1', KEY_1),
      );
      vehicles.rows[0].ownerId = 'dueno-de-otra-familia';

      const attempt = service.createIdempotent(
        { plate: 'ABCD12' },
        scope,
        idem('u1', KEY_1),
      );

      await expect(attempt).rejects.toBeInstanceOf(ConflictException);
      await expect(attempt).rejects.toThrow(IDEMPOTENT_RECORD_DELETED_MESSAGE);
      expect(vehicles.rows).toHaveLength(1);
    });

    it('perdió condominium.view-all: el vehículo de otro dueño ya no se devuelve (409)', async () => {
      // Con view-all (scope null) registró un vehículo sin propietario.
      await service.createIdempotent(
        { plate: 'ABCD12' },
        null,
        idem('u1', KEY_1),
      );

      const attempt = service.createIdempotent(
        { plate: 'ABCD12' },
        familyScope('fam-1'),
        idem('u1', KEY_1),
      );

      await expect(attempt).rejects.toThrow(IDEMPOTENT_RECORD_DELETED_MESSAGE);
      expect(vehicles.rows).toHaveLength(1);
    });

    it('el vehículo ya no está en el condominio del actor: 409 (misma regla de tenant que el GET)', async () => {
      await service.createIdempotent(
        { plate: 'ABCD12' },
        null,
        idem('u1', KEY_1),
      );
      // Mismo condominio de escritura, pero el GET por id ya no lo encuentra.
      const original = vehicles.findOne.getMockImplementation();
      vehicles.findOne.mockImplementation((options) =>
        options.where.id !== undefined
          ? Promise.resolve(null)
          : (original as NonNullable<typeof original>)(options),
      );

      await expect(
        service.createIdempotent({ plate: 'ABCD12' }, null, idem('u1', KEY_1)),
      ).rejects.toThrow(IDEMPOTENT_RECORD_DELETED_MESSAGE);
    });
  });

  describe('vencimiento de la repetición (24 h)', () => {
    const CREATED_AT = new Date('2026-12-01T10:00:00.000Z');

    beforeEach(() => {
      jest.useFakeTimers({ now: CREATED_AT });
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    it('exactamente a las 24 h todavía devuelve el vehículo', async () => {
      await service.createIdempotent(
        { plate: 'ABCD12' },
        null,
        idem('u', KEY_1),
      );
      jest.setSystemTime(CREATED_AT.getTime() + IDEMPOTENT_REPLAY_WINDOW_MS);

      const replay = await service.createIdempotent(
        { plate: 'ABCD12' },
        null,
        idem('u', KEY_1),
      );

      expect(replay.replayed).toBe(true);
    });

    it('pasadas las 24 h: 409 "Esta solicitud ya se procesó.", sin devolverlo ni crear otro', async () => {
      await service.createIdempotent(
        { plate: 'ABCD12' },
        null,
        idem('u', KEY_1),
      );
      jest.setSystemTime(
        CREATED_AT.getTime() + IDEMPOTENT_REPLAY_WINDOW_MS + 1,
      );

      const attempt = service.createIdempotent(
        { plate: 'ABCD12' },
        null,
        idem('u', KEY_1),
      );

      await expect(attempt).rejects.toBeInstanceOf(ConflictException);
      await expect(attempt).rejects.toThrow(IDEMPOTENT_REQUEST_EXPIRED_MESSAGE);
      expect(vehicles.rows).toHaveLength(1);
    });
  });

  describe('misma clave con otro cuerpo', () => {
    it('guarda la huella SHA-256 del cuerpo y no la devuelve', async () => {
      const first = await service.createIdempotent(
        { plate: 'ABCD12' },
        null,
        idem('u', KEY_1),
      );

      expect(vehicles.rows[0].idempotencyBodyHash).toBe(
        hashIdempotentBody({ plate: 'ABCD12' }),
      );
      expect(vehicles.rows[0].idempotencyBodyHash).toMatch(/^[0-9a-f]{64}$/);
      expect(first.entity.idempotencyBodyHash).toBeUndefined();
    });

    it('cuerpo distinto: 422 con el mensaje del contrato, sin crear otro', async () => {
      await service.createIdempotent(
        { plate: 'ABCD12', brand: 'Toyota' },
        null,
        idem('u', KEY_1),
      );

      const attempt = service.createIdempotent(
        { plate: 'ABCD12', brand: 'Honda' },
        null,
        idem('u', KEY_1),
      );

      await expect(attempt).rejects.toBeInstanceOf(
        UnprocessableEntityException,
      );
      await expect(attempt).rejects.toThrow(IDEMPOTENT_BODY_MISMATCH_MESSAGE);
      expect(vehicles.rows).toHaveLength(1);
    });

    it('mismo contenido con las claves en otro orden: sigue siendo la misma solicitud', async () => {
      await service.createIdempotent(
        { plate: 'ABCD12', brand: 'Toyota' },
        null,
        idem('u', KEY_1),
      );

      const second = await service.createIdempotent(
        { brand: 'Toyota', plate: 'ABCD12' },
        null,
        idem('u', KEY_1),
      );

      expect(second.replayed).toBe(true);
    });

    it('carrera con otro cuerpo: la que pierde también recibe 422', async () => {
      vehicles.raceLoserOnNextSave = {
        winner: {
          id: 'veh-ganador',
          organizationId: ORG_A,
          plate: 'ABCD12',
          idempotencyActorId: 'u',
          idempotencyKey: KEY_1,
          idempotencyBodyHash: hashIdempotentBody({ plate: 'OTRA99' }),
          createdAt: new Date(),
        } as Vehicle,
      };

      await expect(
        service.createIdempotent({ plate: 'ABCD12' }, null, idem('u', KEY_1)),
      ).rejects.toBeInstanceOf(UnprocessableEntityException);
    });
  });
});
