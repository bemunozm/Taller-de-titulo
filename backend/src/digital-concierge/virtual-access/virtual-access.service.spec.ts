import { QueryFailedError } from 'typeorm';
import type { DataSource, Repository } from 'typeorm';
import type { AuditService } from '../../audit/audit.service';
import {
  AuditAction,
  AuditModule,
} from '../../audit/entities/audit-log.entity';
import { Hub, HubType } from '../../hub/entities/hub.entity';
import { VirtualAccessService } from './virtual-access.service';
import { VirtualHubStateCache } from './virtual-hub-state-cache';
import type { VisitorGateway } from './visitor.gateway';

describe('VirtualAccessService', () => {
  const ORG = '11111111-1111-4111-8111-111111111111';
  const ACTOR = 'actor-1';
  const TOKEN_PATTERN = /^[A-Za-z0-9_-]{22}$/;

  let stored: Hub | null;
  let repository: {
    findOne: jest.Mock;
    create: jest.Mock;
    save: jest.Mock;
  };
  let cache: VirtualHubStateCache;
  let invalidate: jest.SpyInstance;
  let audit: { log: jest.Mock };
  let visitorGateway: { revokeHub: jest.Mock };
  let service: VirtualAccessService;
  let query: jest.Mock;

  beforeEach(() => {
    stored = null;
    repository = {
      findOne: jest.fn(() => Promise.resolve(stored)),
      create: jest.fn((data: Partial<Hub>) => ({
        id: 'hub-uuid',
        createdAt: new Date('2026-12-15T12:00:00.000Z'),
        ...data,
      })),
      save: jest.fn((hub: Hub) => {
        stored = hub;
        return Promise.resolve(stored);
      }),
    };
    query = jest.fn().mockResolvedValue([{ name: 'Condominio San Lorenzo' }]);
    cache = new VirtualHubStateCache();
    invalidate = jest.spyOn(cache, 'invalidate');
    audit = { log: jest.fn().mockResolvedValue({}) };
    visitorGateway = { revokeHub: jest.fn().mockReturnValue(0) };
    service = new VirtualAccessService(
      repository as unknown as Repository<Hub>,
      cache,
      audit as unknown as AuditService,
      { query } as unknown as DataSource,
      visitorGateway as unknown as VisitorGateway,
    );
  });

  describe('corte de sockets y llamadas de visitantes', () => {
    it('rotar corta los sockets /visitor y las llamadas del hub (revokeHub)', async () => {
      const enabled = await service.enable(ORG, 'admin-1');
      visitorGateway.revokeHub.mockClear();

      await service.rotate(ORG, 'admin-1');

      expect(enabled.enabled).toBe(true);
      expect(visitorGateway.revokeHub).toHaveBeenCalledTimes(1);
      expect(visitorGateway.revokeHub).toHaveBeenCalledWith(
        `vk-${ORG}`,
        'rotate',
      );
    });

    it('deshabilitar también los corta', async () => {
      await service.enable(ORG, 'admin-1');
      visitorGateway.revokeHub.mockClear();

      await service.disable(ORG, 'admin-1');

      expect(visitorGateway.revokeHub).toHaveBeenCalledWith(
        `vk-${ORG}`,
        'disable',
      );
    });

    it('rotar o deshabilitar un acceso que no está activo no corta nada', async () => {
      await service.rotate(ORG, 'admin-1');
      await service.disable(ORG, 'admin-1');

      expect(visitorGateway.revokeHub).not.toHaveBeenCalled();
    });

    it('si el corte de sockets falla, la rotación igual queda hecha y auditada', async () => {
      await service.enable(ORG, 'admin-1');
      visitorGateway.revokeHub.mockImplementation(() => {
        throw new Error('gateway caído');
      });

      const rotated = await service.rotate(ORG, 'admin-1');

      expect(rotated.enabled).toBe(true);
      expect(invalidate).toHaveBeenCalled();
    });
  });

  it('estado inicial: deshabilitado, sin token', async () => {
    await expect(service.getStatus(ORG)).resolves.toEqual({
      condominiumName: 'Condominio San Lorenzo',
      enabled: false,
      accessToken: null,
      createdAt: null,
      rotatedAt: null,
    });
  });

  it('GET, enable, rotate y disable incluyen condominiumName (aunque esté deshabilitado)', async () => {
    const results = [
      await service.getStatus(ORG),
      await service.enable(ORG, ACTOR),
      await service.rotate(ORG, ACTOR),
      await service.disable(ORG, ACTOR),
      await service.getStatus(ORG),
    ];

    for (const status of results) {
      expect(status.condominiumName).toBe('Condominio San Lorenzo');
    }
  });

  it('organización sin nombre: condominiumName es string vacío, nunca null', async () => {
    query.mockResolvedValue([]);

    await expect(service.getStatus(ORG)).resolves.toMatchObject({
      condominiumName: '',
    });
  });

  it('enable crea el kiosco virtual del condominio sin secret y con token de 128 bits', async () => {
    const status = await service.enable(ORG, ACTOR);

    expect(status.enabled).toBe(true);
    expect(status.accessToken).toMatch(TOKEN_PATTERN);
    expect(status.createdAt).toBe('2026-12-15T12:00:00.000Z');
    expect(status.rotatedAt).toBeNull();
    expect(repository.create).toHaveBeenCalledWith(
      expect.objectContaining({
        type: HubType.VIRTUAL_KIOSK,
        organizationId: ORG,
        secretHash: null,
        active: true,
      }),
    );
    expect(invalidate).toHaveBeenCalledWith(`vk-${ORG}`);
  });

  it('enable es idempotente: si ya está activo no cambia el token ni audita de nuevo', async () => {
    const first = await service.enable(ORG, ACTOR);
    const second = await service.enable(ORG, ACTOR);

    expect(second.accessToken).toBe(first.accessToken);
    expect(repository.save).toHaveBeenCalledTimes(1);
    expect(audit.log).toHaveBeenCalledTimes(1);
  });

  it('enable concurrente: gana el primero y el segundo devuelve el mismo estado', async () => {
    const winner = await service.enable(ORG, ACTOR);
    const reader = repository.findOne;
    // El segundo `enable` no ve la fila al leer, pero el INSERT choca con el índice único.
    reader.mockResolvedValueOnce(null);
    repository.save.mockRejectedValueOnce(
      Object.assign(new QueryFailedError('INSERT', [], new Error('dup')), {
        driverError: { code: '23505' },
      }),
    );

    const loser = await service.enable(ORG, 'actor-2');

    expect(loser.accessToken).toBe(winner.accessToken);
  });

  it('rotate cambia el token, marca rotatedAt e invalida la caché (corta las sesiones)', async () => {
    const before = await service.enable(ORG, ACTOR);
    invalidate.mockClear();

    const after = await service.rotate(ORG, ACTOR);

    expect(after.accessToken).toMatch(TOKEN_PATTERN);
    expect(after.accessToken).not.toBe(before.accessToken);
    expect(after.rotatedAt).not.toBeNull();
    expect(invalidate).toHaveBeenCalledWith(`vk-${ORG}`);
  });

  it('disable es lógico: borra el token, deja active=false e invalida la caché', async () => {
    await service.enable(ORG, ACTOR);
    invalidate.mockClear();

    const status = await service.disable(ORG, ACTOR);

    expect(status).toMatchObject({ enabled: false, accessToken: null });
    expect(stored).toMatchObject({ active: false, publicAccessToken: null });
    expect(repository.save).toHaveBeenCalled();
    expect(invalidate).toHaveBeenCalledWith(`vk-${ORG}`);
  });

  it('reactivar tras deshabilitar entrega un token NUEVO (el afiche viejo no revive)', async () => {
    const first = await service.enable(ORG, ACTOR);
    await service.disable(ORG, ACTOR);

    const again = await service.enable(ORG, ACTOR);

    expect(again.enabled).toBe(true);
    expect(again.accessToken).not.toBe(first.accessToken);
  });

  it('rotate / disable sobre un acceso inexistente o apagado no hacen nada', async () => {
    await expect(service.rotate(ORG, ACTOR)).resolves.toMatchObject({
      enabled: false,
    });
    await expect(service.disable(ORG, ACTOR)).resolves.toMatchObject({
      enabled: false,
    });
    expect(repository.save).not.toHaveBeenCalled();
    expect(audit.log).not.toHaveBeenCalled();
  });

  it('audita quién y qué, y NUNCA escribe el token', async () => {
    const enabled = await service.enable(ORG, ACTOR);
    const rotated = await service.rotate(ORG, ACTOR);
    await service.disable(ORG, ACTOR);

    const entries = audit.log.mock.calls.map(
      ([entry]) => entry as Record<string, unknown>,
    );
    expect(
      entries.map((e) => (e.newValue as { operation: string }).operation),
    ).toEqual(['enable', 'rotate', 'disable']);
    expect(entries[0]).toMatchObject({
      module: AuditModule.DIGITAL_CONCIERGE,
      action: AuditAction.CREATE,
      userId: ACTOR,
      organizationId: ORG,
      entityType: 'VirtualAccess',
    });
    const serialized = JSON.stringify(entries);
    expect(serialized).not.toContain(enabled.accessToken);
    expect(serialized).not.toContain(rotated.accessToken);
  });

  it('un fallo de auditoría no deshace el cambio ni lo propaga', async () => {
    audit.log.mockRejectedValue(new Error('audit down'));

    await expect(service.enable(ORG, ACTOR)).resolves.toMatchObject({
      enabled: true,
    });
  });
});
