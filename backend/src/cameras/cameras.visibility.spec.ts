import 'reflect-metadata';
import { NotFoundException } from '@nestjs/common';
import type { DataSource, Repository } from 'typeorm';
import { CamerasService } from './cameras.service';
import { Camera } from './entities/camera.entity';
import { Role } from '../roles/entities/role.entity';
import type { CameraActor } from './camera-visibility';
import type { TenantContextService } from '../common/tenant/tenant-context.service';
import { createMockRepository } from '../test-utils/mock-repository';
import { createTenantContextDouble } from '../test-utils/tenant-context.double';

const ORG_A = '11111111-1111-4111-8111-111111111111';
const CAM_ASSIGNED = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CAM_OTHER_ROLE = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const CAM_NO_ROLES = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

const RESIDENT_ROLE = 'rrrrrrrr-0000-4000-8000-000000000001';
const GUARD_ROLE = 'rrrrrrrr-0000-4000-8000-000000000002';
const ADMIN_ROLE = 'rrrrrrrr-0000-4000-8000-000000000003';

const SUMMARY_KEYS = [
  'active',
  'hasSubStream',
  'id',
  'location',
  'mountPath',
  'name',
  'registeredInMediamtx',
];

function role(id: string): Role {
  return Object.assign(new Role(), { id, name: id });
}

function camera(id: string, roles: Role[], name = id): Camera {
  return Object.assign(new Camera(), {
    id,
    organizationId: ORG_A,
    name,
    location: 'Portón',
    mountPath: `mount-${name}`,
    registeredInMediamtx: true,
    enableLpr: true,
    enableGuardian: true,
    guardianZones: [
      {
        points: [
          { x: 0.1, y: 0.1 },
          { x: 0.9, y: 0.1 },
          { x: 0.5, y: 0.9 },
        ],
        type: 'intrusion',
      },
    ],
    guardianPassageLine: {
      from: { x: 0, y: 0 },
      to: { x: 1, y: 1 },
      exitSide: 'left',
    },
    lprSettings: { action: 'register' },
    guardianFaceMode: 'off',
    active: true,
    roles,
  });
}

function actorWith(roleId: string, permissions: string[] = []): CameraActor {
  return {
    roles: [{ id: roleId, permissions: permissions.map((name) => ({ name })) }],
  };
}

describe('CamerasService: vista de GET /cameras según quién llama (H2)', () => {
  let stored: Camera[];
  let isSuperAdmin: boolean;
  let service: CamerasService;

  beforeEach(() => {
    isSuperAdmin = false;
    stored = [
      camera(CAM_ASSIGNED, [role(RESIDENT_ROLE), role(ADMIN_ROLE)], 'Acceso'),
      camera(CAM_OTHER_ROLE, [role(GUARD_ROLE), role(ADMIN_ROLE)], 'Bodega'),
      camera(CAM_NO_ROLES, [], 'Sin roles'),
    ];
    const repo = createMockRepository<Camera>();
    (repo.find as jest.Mock).mockImplementation(() => Promise.resolve(stored));
    (repo.findOne as jest.Mock).mockImplementation(
      (options: { where: { id?: string } }) =>
        Promise.resolve(stored.find((c) => c.id === options.where.id) ?? null),
    );
    const tenant = createTenantContextDouble(
      { organizationId: ORG_A, isSuperAdmin: false },
      [ORG_A],
    );
    tenant.getContext.mockImplementation(() =>
      Promise.resolve({
        organizationId: isSuperAdmin ? null : ORG_A,
        isSuperAdmin,
      }),
    );
    service = new CamerasService(
      repo as unknown as Repository<Camera>,
      createMockRepository<Role>() as unknown as Repository<Role>,
      tenant as unknown as TenantContextService,
    );
  });

  describe('sin cameras.update (Residente)', () => {
    const resident = (): CameraActor =>
      actorWith(RESIDENT_ROLE, ['cameras.read', 'streams.read']);

    it('lista solo las cámaras asignadas a alguno de sus roles', async () => {
      const list = await service.findAllForActor(resident());

      expect(list.map((c) => c.id)).toEqual([CAM_ASSIGNED]);
    });

    it('cada cámara es una vista reducida con solo los 7 campos permitidos', async () => {
      const [only] = await service.findAllForActor(resident());

      expect(Object.keys(only).sort()).toEqual(SUMMARY_KEYS);
      expect(only).toEqual({
        id: CAM_ASSIGNED,
        name: 'Acceso',
        location: 'Portón',
        mountPath: 'mount-Acceso',
        active: true,
        registeredInMediamtx: true,
        hasSubStream: false,
      });
      const wire = JSON.stringify(only);
      for (const leaked of [
        'guardianZones',
        'guardianPassageLine',
        'lprSettings',
        'enableLpr',
        'enableGuardian',
        'roles',
        'organizationId',
      ]) {
        expect(wire).not.toContain(leaked);
      }
    });

    it('sin roles en la sesión no ve ninguna cámara', async () => {
      await expect(service.findAllForActor({ roles: [] })).resolves.toEqual([]);
      await expect(service.findAllForActor({})).resolves.toEqual([]);
    });

    it('GET /:id de una cámara asignada devuelve la vista reducida', async () => {
      const found = await service.findOneForActor(CAM_ASSIGNED, resident());

      expect(Object.keys(found).sort()).toEqual(SUMMARY_KEYS);
    });

    it.each([CAM_OTHER_ROLE, CAM_NO_ROLES])(
      'GET /:id de una cámara NO asignada a sus roles (%s) -> 404',
      async (id) => {
        await expect(
          service.findOneForActor(id, resident()),
        ).rejects.toBeInstanceOf(NotFoundException);
      },
    );
  });

  describe('con cameras.update', () => {
    const admin = (): CameraActor =>
      actorWith(ADMIN_ROLE, ['cameras.read', 'cameras.update']);

    it('lista completa: entidad entera, con zonas, LPR y roles', async () => {
      const list = (await service.findAllForActor(admin())) as Camera[];

      expect(list).toBe(stored);
      expect(list).toHaveLength(3);
      expect(list[0].guardianZones).toHaveLength(1);
      expect(list[0].lprSettings).toEqual({ action: 'register' });
      expect(list[0].roles.map((r) => r.id)).toContain(RESIDENT_ROLE);
    });

    it('lista completa aunque no tenga ningún rol asignado a las cámaras', async () => {
      const list = await service.findAllForActor(
        actorWith('otro-rol', ['cameras.update']),
      );

      expect(list).toHaveLength(3);
    });

    it('GET /:id devuelve la entidad completa (también una no asignada a sus roles)', async () => {
      const found = (await service.findOneForActor(
        CAM_NO_ROLES,
        admin(),
      )) as Camera;

      expect(found.id).toBe(CAM_NO_ROLES);
      expect(found).toHaveProperty('roles');
      expect(found).toHaveProperty('guardianZones');
    });
  });

  describe('super-admin', () => {
    it('sin cameras.update explícito recibe exactamente lo de siempre', async () => {
      isSuperAdmin = true;
      const actor = actorWith('super-rol', []);

      await expect(service.findAllForActor(actor)).resolves.toBe(stored);
      await expect(service.findOneForActor(CAM_NO_ROLES, actor)).resolves.toBe(
        stored[2],
      );
    });
  });

  it('GET /:id inexistente sigue siendo 404 para cualquiera', async () => {
    await expect(
      service.findOneForActor(
        'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
        actorWith(ADMIN_ROLE, ['cameras.update']),
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('CamerasService: GET /cameras para el super-admin y lprSettings', () => {
  const ORG_B = '22222222-2222-4222-8222-222222222222';
  let stored: Camera[];
  let query: jest.Mock;
  let isSuperAdmin: boolean;
  let service: CamerasService;

  beforeEach(() => {
    isSuperAdmin = true;
    stored = [
      camera(CAM_ASSIGNED, [role(ADMIN_ROLE)], 'Acceso'),
      camera(CAM_OTHER_ROLE, [role(ADMIN_ROLE)], 'Bodega'),
      Object.assign(camera(CAM_NO_ROLES, [], 'Huérfana'), {
        organizationId: ORG_B,
      }),
    ];
    stored[0].encryptedSourceUrl = 'cifrada-secreta';
    query = jest.fn().mockResolvedValue([
      { id: ORG_A, name: 'Condominio Alameda' },
      { id: ORG_B, name: 'Condominio Bosque' },
    ]);
    const repo = createMockRepository<Camera>();
    (repo.find as jest.Mock).mockImplementation(() => Promise.resolve(stored));
    const tenant = createTenantContextDouble(
      { organizationId: null, isSuperAdmin: true },
      [ORG_A, ORG_B],
    );
    tenant.getContext.mockImplementation(() =>
      Promise.resolve({
        organizationId: isSuperAdmin ? null : ORG_A,
        isSuperAdmin,
      }),
    );
    service = new CamerasService(
      repo as unknown as Repository<Camera>,
      createMockRepository<Role>() as unknown as Repository<Role>,
      tenant as unknown as TenantContextService,
      undefined,
      { query } as unknown as DataSource,
    );
  });

  it('el super-admin recibe organizationName por cámara con UNA consulta por lote (sin N+1)', async () => {
    const list = (await service.findAllForActor(
      actorWith('super-rol', []),
    )) as Array<Camera & { organizationName?: string | null }>;

    expect(list.map((c) => c.organizationName)).toEqual([
      'Condominio Alameda',
      'Condominio Alameda',
      'Condominio Bosque',
    ]);
    expect(query).toHaveBeenCalledTimes(1);
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('FROM organization'),
      [[ORG_A, ORG_B]],
    );
  });

  it('el nombre viaja por la red pero la URL de origen cifrada sigue sin salir', async () => {
    const list = await service.findAllForActor(actorWith('super-rol', []));

    const body = JSON.stringify(list);
    expect(body).toContain('Condominio Alameda');
    expect(body).not.toContain('encryptedSourceUrl');
    expect(body).not.toContain('cifrada-secreta');
  });

  it('una cámara sin condominio, o si la consulta falla, sale con organizationName null (la lista no se cae)', async () => {
    stored[1].organizationId = null;
    query.mockRejectedValueOnce(new Error('db caída'));

    const list = (await service.findAllForActor(
      actorWith('super-rol', []),
    )) as Array<Camera & { organizationName?: string | null }>;

    expect(list).toHaveLength(3);
    expect(list.every((c) => c.organizationName === null)).toBe(true);
  });

  it('un administrador de condominio NO recibe organizationName ni consulta organizaciones', async () => {
    isSuperAdmin = false;

    const list = await service.findAllForActor(
      actorWith(ADMIN_ROLE, ['cameras.update']),
    );

    expect(query).not.toHaveBeenCalled();
    expect(JSON.stringify(list)).not.toContain('organizationName');
  });

  it('lprSettings viaja con cameras.update y NO con solo cameras.read', async () => {
    isSuperAdmin = false;

    const withUpdate = (await service.findAllForActor(
      actorWith(ADMIN_ROLE, ['cameras.read', 'cameras.update']),
    )) as Camera[];
    const readOnly = await service.findAllForActor(
      actorWith(ADMIN_ROLE, ['cameras.read']),
    );

    expect(withUpdate[0].lprSettings).toEqual({ action: 'register' });
    expect(readOnly).toHaveLength(2);
    for (const summary of readOnly) {
      expect(summary).not.toHaveProperty('lprSettings');
      expect(summary).not.toHaveProperty('organizationName');
    }
  });
});
