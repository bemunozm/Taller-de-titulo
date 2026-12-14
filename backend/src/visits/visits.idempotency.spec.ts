import {
  ConflictException,
  ForbiddenException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { FindOperator, QueryFailedError, type Repository } from 'typeorm';
import { VisitsService } from './visits.service';
import { Visit, VisitType } from './entities/visit.entity';
import type { CreateVisitDto } from './dto/create-visit.dto';
import type { UsersService } from '../users/users.service';
import type { FamiliesService } from '../families/families.service';
import type { VehiclesService } from '../vehicles/vehicles.service';
import type { Vehicle } from '../vehicles/entities/vehicle.entity';
import type { NotificationsService } from '../notifications/notifications.service';
import type { TenantContextService } from '../common/tenant/tenant-context.service';
import type { TenantContext } from '../common/tenant/tenant-context.types';
import type { TenantActor } from '../common/tenant/tenant-actor';
import type { User } from '../users/entities/user.entity';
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

const dto: CreateVisitDto = {
  type: VisitType.PEDESTRIAN,
  visitorName: 'Visitante Test',
  validFrom: new Date().toISOString(),
  validUntil: new Date(Date.now() + 3600_000).toISOString(),
  hostId: 'host-1',
};

function actorOf(userId: string, organizationId: string): TenantActor {
  return {
    userId,
    organizationId,
    isSuperAdmin: false,
    // Con `condominium.view-all`: sin alcance por familia (no es lo que se prueba).
    permissionNames: new Set(['condominium.view-all']),
    familyId: null,
  };
}

function uniqueViolation(constraint: string): QueryFailedError {
  return new QueryFailedError(
    'INSERT INTO "visits"',
    [],
    Object.assign(new Error('duplicate key'), {
      code: '23505',
      constraint,
    }),
  );
}

type Where = Record<string, unknown>;

/**
 * Repositorio en memoria con el índice único parcial
 * `(organizationId, idempotencyActorId, idempotencyKey)` de la migración: lo
 * que la BD real garantiza, para probar las repeticiones y la carrera.
 */
class FakeVisitRepository {
  readonly rows: Visit[] = [];
  /** Si está, el próximo `save` falla como la BD tras perder la carrera. */
  raceLoserOnNextSave: { winner: Visit } | null = null;
  private seq = 0;

  create = jest.fn((data: Partial<Visit>) => ({ ...data }) as Visit);

  save = jest.fn((visit: Visit): Promise<Visit> => {
    if (this.raceLoserOnNextSave) {
      this.rows.push(this.raceLoserOnNextSave.winner);
      this.raceLoserOnNextSave = null;
      return Promise.reject(uniqueViolation('UQ_visits_idempotency'));
    }
    if (visit.idempotencyKey) {
      const taken = this.rows.some(
        (row) =>
          row.organizationId === visit.organizationId &&
          row.idempotencyActorId === visit.idempotencyActorId &&
          row.idempotencyKey === visit.idempotencyKey,
      );
      if (taken) {
        return Promise.reject(uniqueViolation('UQ_visits_idempotency'));
      }
    }
    this.seq += 1;
    visit.id = `visit-${this.seq}`;
    visit.createdAt = new Date();
    this.rows.push({ ...visit });
    return Promise.resolve(visit);
  });

  findOne = jest.fn(
    (options: {
      where: Where;
      withDeleted?: boolean;
      select?: Record<string, boolean>;
    }): Promise<Visit | null> => {
      const found = this.rows.find((row) =>
        Object.entries(options.where).every(([key, expected]) => {
          const actual = (row as unknown as Record<string, unknown>)[key];
          // `IsNull()`: la BD trata `undefined` y `null` igual.
          return expected instanceof FindOperator
            ? actual === null || actual === undefined
            : actual === expected;
        }),
      );
      if (!found || (found.deletedAt && !options.withDeleted)) {
        return Promise.resolve(null);
      }
      // `select: false` de la entidad: la BD real no devuelve estas columnas.
      // Solo se devuelve la huella si la consulta la pide explícitamente.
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
          : visible) as Visit,
      );
    },
  );
}

describe('VisitsService — creación idempotente (Idempotency-Key)', () => {
  let visits: FakeVisitRepository;
  let usersService: { findOne: jest.Mock };
  let notificationsService: { notify: jest.Mock };
  let tenantContext: { getContext: jest.Mock };
  let service: VisitsService;

  const hostOf = (organizationId: string): User =>
    ({
      id: 'host-1',
      name: 'Host Uno',
      family: { id: 'family-1', organizationId },
    }) as unknown as User;

  const setContext = (ctx: TenantContext): void => {
    tenantContext.getContext.mockResolvedValue(ctx);
  };

  beforeEach(() => {
    visits = new FakeVisitRepository();
    usersService = { findOne: jest.fn().mockResolvedValue(hostOf(ORG_A)) };
    notificationsService = { notify: jest.fn().mockResolvedValue([]) };
    tenantContext = { getContext: jest.fn() };
    setContext({ organizationId: ORG_A, isSuperAdmin: false });

    service = new VisitsService(
      visits as unknown as Repository<Visit>,
      { findOne: jest.fn() } as unknown as Repository<Vehicle>,
      usersService as unknown as UsersService,
      {} as FamiliesService,
      {} as VehiclesService,
      notificationsService as unknown as NotificationsService,
      tenantContext as unknown as TenantContextService,
    );
  });

  it('misma clave dos veces: una sola fila, misma visita y sin segundo aviso', async () => {
    const actor = actorOf('user-1', ORG_A);

    const first = await service.createForActorIdempotent(dto, actor, KEY_1);
    const second = await service.createForActorIdempotent(dto, actor, KEY_1);

    expect(first.replayed).toBe(false);
    expect(second.replayed).toBe(true);
    expect(visits.rows).toHaveLength(1);
    expect(second.entity.id).toBe(first.entity.id);
    expect(notificationsService.notify).toHaveBeenCalledTimes(1);
  });

  it('la repetición se responde antes de validar al anfitrión (pudo cambiar)', async () => {
    const actor = actorOf('user-1', ORG_A);
    await service.createForActorIdempotent(dto, actor, KEY_1);
    usersService.findOne.mockClear();
    usersService.findOne.mockResolvedValue(null);

    const replay = await service.createForActorIdempotent(dto, actor, KEY_1);

    expect(replay.replayed).toBe(true);
    expect(usersService.findOne).not.toHaveBeenCalled();
  });

  it('claves distintas: dos filas', async () => {
    const actor = actorOf('user-1', ORG_A);

    await service.createForActorIdempotent(dto, actor, KEY_1);
    await service.createForActorIdempotent(dto, actor, KEY_2);

    expect(visits.rows).toHaveLength(2);
    expect(notificationsService.notify).toHaveBeenCalledTimes(2);
  });

  it('la misma clave de OTRO usuario no colisiona', async () => {
    await service.createForActorIdempotent(
      dto,
      actorOf('user-1', ORG_A),
      KEY_1,
    );
    const other = await service.createForActorIdempotent(
      dto,
      actorOf('user-2', ORG_A),
      KEY_1,
    );

    expect(other.replayed).toBe(false);
    expect(visits.rows).toHaveLength(2);
  });

  it('la misma clave del mismo usuario en OTRO condominio no colisiona', async () => {
    const actor = actorOf('user-1', ORG_A);
    await service.createForActorIdempotent(dto, actor, KEY_1);

    setContext({ organizationId: ORG_B, isSuperAdmin: false });
    usersService.findOne.mockResolvedValue(hostOf(ORG_B));
    const inOtherOrg = await service.createForActorIdempotent(
      dto,
      actor,
      KEY_1,
    );

    expect(inOtherOrg.replayed).toBe(false);
    expect(visits.rows.map((row) => row.organizationId)).toEqual([
      ORG_A,
      ORG_B,
    ]);
  });

  it('super-administrador: el condominio sale del anfitrión y la repetición tampoco duplica', async () => {
    setContext({ organizationId: null, isSuperAdmin: true });
    const admin: TenantActor = {
      ...actorOf('admin-1', ORG_A),
      organizationId: null,
      isSuperAdmin: true,
    };

    const first = await service.createForActorIdempotent(dto, admin, KEY_1);
    const second = await service.createForActorIdempotent(dto, admin, KEY_1);

    expect(first.replayed).toBe(false);
    expect(second.replayed).toBe(true);
    expect(visits.rows).toHaveLength(1);
  });

  it('carrera: la petición que pierde captura la unicidad y devuelve la visita ganadora', async () => {
    const winner = {
      id: 'visit-ganadora',
      organizationId: ORG_A,
      idempotencyActorId: 'user-1',
      idempotencyKey: KEY_1,
      idempotencyBodyHash: hashIdempotentBody(dto),
      createdAt: new Date(),
      deletedAt: null,
      host: hostOf(ORG_A),
    } as unknown as Visit;
    visits.raceLoserOnNextSave = { winner };

    const result = await service.createForActorIdempotent(
      dto,
      actorOf('user-1', ORG_A),
      KEY_1,
    );

    expect(result.replayed).toBe(true);
    expect(result.entity.id).toBe('visit-ganadora');
    expect(notificationsService.notify).not.toHaveBeenCalled();
  });

  it('una violación de unicidad sin ganadora con esa clave se propaga tal cual', async () => {
    visits.save.mockRejectedValueOnce(uniqueViolation('UQ_visits_qrCode'));

    await expect(
      service.createForActorIdempotent(dto, actorOf('user-1', ORG_A), KEY_1),
    ).rejects.toBeInstanceOf(QueryFailedError);
  });

  it('visita eliminada después: 409 con el mensaje del contrato, sin crear otra', async () => {
    const actor = actorOf('user-1', ORG_A);
    await service.createForActorIdempotent(dto, actor, KEY_1);
    visits.rows[0].deletedAt = new Date();

    const attempt = service.createForActorIdempotent(dto, actor, KEY_1);

    await expect(attempt).rejects.toBeInstanceOf(ConflictException);
    await expect(attempt).rejects.toThrow(IDEMPOTENT_RECORD_DELETED_MESSAGE);
    expect(visits.rows).toHaveLength(1);
  });

  it('sin clave: se comporta como antes (dos creaciones, dos filas, sin columnas de clave)', async () => {
    const actor = actorOf('user-1', ORG_A);

    const first = await service.createForActorIdempotent(dto, actor, null);
    const second = await service.createForActorIdempotent(dto, actor, null);

    expect(first.replayed).toBe(false);
    expect(second.replayed).toBe(false);
    expect(visits.rows).toHaveLength(2);
    expect(visits.rows[0].idempotencyKey).toBeUndefined();
    expect(visits.findOne).not.toHaveBeenCalled();
  });

  it('la clave no viaja en la respuesta ni en la repetición', async () => {
    const actor = actorOf('user-1', ORG_A);

    const first = await service.createForActorIdempotent(dto, actor, KEY_1);
    const second = await service.createForActorIdempotent(dto, actor, KEY_1);

    for (const { entity } of [first, second]) {
      const json = JSON.stringify(entity);
      expect(json).not.toContain(KEY_1);
      expect(json).not.toContain('idempotency');
    }
  });

  it('los demás llamadores de create (conserje, agente) no usan ni guardan clave', async () => {
    await service.create(dto, { organizationId: ORG_A });

    expect(visits.rows[0].idempotencyKey).toBeUndefined();
    expect(visits.findOne).not.toHaveBeenCalled();
  });

  it('sigue aplicando el aislamiento por condominio del anfitrión al crear con clave', async () => {
    usersService.findOne.mockResolvedValue(hostOf(ORG_B));

    await expect(
      service.createForActorIdempotent(dto, actorOf('user-1', ORG_A), KEY_1),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(visits.rows).toHaveLength(0);
  });

  describe('la repetición aplica la visibilidad de GET /visits/:id', () => {
    const familyActor = (familyId: string | null): TenantActor => ({
      userId: 'user-1',
      organizationId: ORG_A,
      isSuperAdmin: false,
      // Sin `condominium.view-all`: solo ve lo de él y su familia.
      permissionNames: new Set<string>(),
      familyId,
    });

    it('con su familia intacta, la repetición devuelve la visita', async () => {
      const actor = familyActor('family-1');
      const first = await service.createForActorIdempotent(dto, actor, KEY_1);

      const second = await service.createForActorIdempotent(dto, actor, KEY_1);

      expect(second.replayed).toBe(true);
      expect(second.entity.id).toBe(first.entity.id);
    });

    it('el anfitrión de la visita pasó a otra familia: 409 como si estuviera eliminada, sin crear otra', async () => {
      const actor = familyActor('family-1');
      await service.createForActorIdempotent(dto, actor, KEY_1);
      visits.rows[0].host = { id: 'host-9' } as unknown as User;
      visits.rows[0].family = { id: 'family-2' } as unknown as Visit['family'];

      const attempt = service.createForActorIdempotent(dto, actor, KEY_1);

      await expect(attempt).rejects.toBeInstanceOf(ConflictException);
      await expect(attempt).rejects.toThrow(IDEMPOTENT_RECORD_DELETED_MESSAGE);
      expect(visits.rows).toHaveLength(1);
      expect(notificationsService.notify).toHaveBeenCalledTimes(1);
    });

    it('perdió condominium.view-all: la visita de otra familia ya no se devuelve (409)', async () => {
      await service.createForActorIdempotent(
        dto,
        actorOf('user-1', ORG_A),
        KEY_1,
      );
      // Ahora solo ve su propia familia (family-9), no la del anfitrión.
      const demoted = familyActor('family-9');

      const attempt = service.createForActorIdempotent(dto, demoted, KEY_1);

      await expect(attempt).rejects.toBeInstanceOf(ConflictException);
      await expect(attempt).rejects.toThrow(IDEMPOTENT_RECORD_DELETED_MESSAGE);
      expect(visits.rows).toHaveLength(1);
    });

    it('la visita salió del condominio del actor: 409 (misma regla de tenant que el GET)', async () => {
      const actor = actorOf('user-1', ORG_A);
      await service.createForActorIdempotent(dto, actor, KEY_1);
      // El contexto del actor ya no es el condominio de la fila; la búsqueda por
      // clave (con el condominio de la escritura) sigue encontrándola.
      visits.rows[0].organizationId = ORG_A;
      const original = visits.findOne.getMockImplementation();
      visits.findOne.mockImplementation((options) =>
        options.where.id !== undefined && options.where.organizationId === ORG_A
          ? Promise.resolve(null)
          : (original as NonNullable<typeof original>)(options),
      );

      await expect(
        service.createForActorIdempotent(dto, actor, KEY_1),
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

    it('exactamente a las 24 h todavía devuelve la visita', async () => {
      const actor = actorOf('user-1', ORG_A);
      await service.createForActorIdempotent(dto, actor, KEY_1);
      jest.setSystemTime(CREATED_AT.getTime() + IDEMPOTENT_REPLAY_WINDOW_MS);

      const replay = await service.createForActorIdempotent(dto, actor, KEY_1);

      expect(replay.replayed).toBe(true);
    });

    it('pasadas las 24 h: 409 "Esta solicitud ya se procesó.", sin devolverla ni crear otra', async () => {
      const actor = actorOf('user-1', ORG_A);
      await service.createForActorIdempotent(dto, actor, KEY_1);
      jest.setSystemTime(
        CREATED_AT.getTime() + IDEMPOTENT_REPLAY_WINDOW_MS + 1,
      );

      const attempt = service.createForActorIdempotent(dto, actor, KEY_1);

      await expect(attempt).rejects.toBeInstanceOf(ConflictException);
      await expect(attempt).rejects.toThrow(IDEMPOTENT_REQUEST_EXPIRED_MESSAGE);
      expect(IDEMPOTENT_REQUEST_EXPIRED_MESSAGE).toBe(
        'Esta solicitud ya se procesó.',
      );
      expect(visits.rows).toHaveLength(1);
      expect(notificationsService.notify).toHaveBeenCalledTimes(1);
    });

    it('vencida y además fuera de alcance: gana el mensaje del registro eliminado (no revela más)', async () => {
      await service.createForActorIdempotent(
        dto,
        actorOf('user-1', ORG_A),
        KEY_1,
      );
      jest.setSystemTime(
        CREATED_AT.getTime() + IDEMPOTENT_REPLAY_WINDOW_MS + 1,
      );

      await expect(
        service.createForActorIdempotent(
          dto,
          {
            ...actorOf('user-1', ORG_A),
            permissionNames: new Set<string>(),
            familyId: 'family-9',
          },
          KEY_1,
        ),
      ).rejects.toThrow(IDEMPOTENT_RECORD_DELETED_MESSAGE);
    });
  });

  describe('misma clave con otro cuerpo', () => {
    it('guarda la huella SHA-256 del cuerpo y no la devuelve', async () => {
      const actor = actorOf('user-1', ORG_A);

      const first = await service.createForActorIdempotent(dto, actor, KEY_1);

      expect(visits.rows[0].idempotencyBodyHash).toBe(hashIdempotentBody(dto));
      expect(visits.rows[0].idempotencyBodyHash).toMatch(/^[0-9a-f]{64}$/);
      expect(first.entity.idempotencyBodyHash).toBeUndefined();
    });

    it('mismo cuerpo: devuelve la visita existente', async () => {
      const actor = actorOf('user-1', ORG_A);
      await service.createForActorIdempotent(dto, actor, KEY_1);

      const second = await service.createForActorIdempotent(dto, actor, KEY_1);

      expect(second.replayed).toBe(true);
    });

    it('cuerpo distinto: 422 con el mensaje del contrato, sin crear otra', async () => {
      const actor = actorOf('user-1', ORG_A);
      await service.createForActorIdempotent(dto, actor, KEY_1);

      const attempt = service.createForActorIdempotent(
        { ...dto, visitorName: 'Otra Persona' },
        actor,
        KEY_1,
      );

      await expect(attempt).rejects.toBeInstanceOf(
        UnprocessableEntityException,
      );
      await expect(attempt).rejects.toThrow(IDEMPOTENT_BODY_MISMATCH_MESSAGE);
      expect(IDEMPOTENT_BODY_MISMATCH_MESSAGE).toBe(
        'Ya se guardó un registro con los datos del primer intento. Revisa tu lista y edítalo desde ahí.',
      );
      expect(visits.rows).toHaveLength(1);
    });

    it('mismo contenido con las claves en otro orden: sigue siendo la misma solicitud', async () => {
      const actor = actorOf('user-1', ORG_A);
      await service.createForActorIdempotent(dto, actor, KEY_1);
      const reordered = Object.fromEntries(
        Object.entries(dto).reverse(),
      ) as unknown as CreateVisitDto;

      const second = await service.createForActorIdempotent(
        reordered,
        actor,
        KEY_1,
      );

      expect(second.replayed).toBe(true);
    });

    it('carrera con otro cuerpo: la que pierde también recibe 422', async () => {
      visits.raceLoserOnNextSave = {
        winner: {
          id: 'visit-ganadora',
          organizationId: ORG_A,
          idempotencyActorId: 'user-1',
          idempotencyKey: KEY_1,
          idempotencyBodyHash: hashIdempotentBody({ ...dto, visitorName: 'X' }),
          createdAt: new Date(),
          deletedAt: null,
          host: hostOf(ORG_A),
        } as unknown as Visit,
      };

      await expect(
        service.createForActorIdempotent(dto, actorOf('user-1', ORG_A), KEY_1),
      ).rejects.toBeInstanceOf(UnprocessableEntityException);
    });
  });
});
