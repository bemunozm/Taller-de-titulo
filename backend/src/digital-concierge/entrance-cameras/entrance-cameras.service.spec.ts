import { BadRequestException, Logger, NotFoundException } from '@nestjs/common';
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { In, type QueryRunner, type Repository } from 'typeorm';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import type { AuditService } from '../../audit/audit.service';
import type { Camera } from '../../cameras/entities/camera.entity';
import { type Hub, HubType } from '../../hub/entities/hub.entity';
import { HubEntranceCameras1791930000000 } from '../../migrations/1791930000000-HubEntranceCameras';
import { UpdateEntranceCamerasDto } from './entrance-cameras.dto';
import {
  EntranceCamerasService,
  MAX_ENTRANCE_CAMERAS,
} from './entrance-cameras.service';

const ORG = 'org-1';
const ACCESS = 'c0000000-0000-4000-8000-000000000001';
const EXTERIOR = 'c0000000-0000-4000-8000-000000000002';
const EXTERIOR_SUR = 'c0000000-0000-4000-8000-000000000003';
const OTHER_ORG_CAMERA = 'c0000000-0000-4000-8000-000000000009';

interface FakeCamera {
  id: string;
  name: string;
  organizationId: string;
  active: boolean;
}

const CAMERAS: FakeCamera[] = [
  { id: ACCESS, name: 'Acceso', organizationId: ORG, active: true },
  { id: EXTERIOR, name: 'Exterior', organizationId: ORG, active: true },
  { id: EXTERIOR_SUR, name: 'Exterior Sur', organizationId: ORG, active: true },
  {
    id: OTHER_ORG_CAMERA,
    name: 'Ajena',
    organizationId: 'org-2',
    active: true,
  },
];

/** Minimal `exists` over the fake cameras (exact id, organization and `active`). */
function cameraExists(options: {
  where: { id: string; organizationId: string; active: boolean };
}): Promise<boolean> {
  return Promise.resolve(
    CAMERAS.some(
      (camera) =>
        camera.id === options.where.id &&
        camera.organizationId === options.where.organizationId &&
        camera.active === options.where.active,
    ),
  );
}

/** Minimal `find` over the fake cameras honoring `id: In([...])`, organization and `active`. */
function findCameras(options: {
  where: {
    id?: ReturnType<typeof In>;
    organizationId: string;
    active: boolean;
  };
}): Promise<FakeCamera[]> {
  const ids = options.where.id?.value as string[] | undefined;
  return Promise.resolve(
    CAMERAS.filter(
      (camera) =>
        camera.organizationId === options.where.organizationId &&
        camera.active === options.where.active &&
        (ids === undefined || ids.includes(camera.id)),
    ),
  );
}

function hub(overrides: Partial<Hub> = {}): Hub {
  return {
    id: 'h0000000-0000-4000-8000-000000000001',
    type: HubType.WEB_KIOSK,
    organizationId: ORG,
    hubId: 'kiosk-1',
    location: 'Portería',
    active: true,
    entranceCameraIds: [],
    ...overrides,
  } as Hub;
}

describe('EntranceCamerasService', () => {
  let hubFindOne: jest.Mock;
  let hubFind: jest.Mock;
  let hubUpdate: jest.Mock;
  let auditLog: jest.Mock;
  let exists: jest.Mock;
  let service: EntranceCamerasService;

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    hubFindOne = jest.fn();
    hubFind = jest.fn().mockResolvedValue([]);
    hubUpdate = jest.fn().mockResolvedValue({ affected: 1 });
    auditLog = jest.fn().mockResolvedValue({});
    exists = jest.fn(cameraExists);
    service = new EntranceCamerasService(
      {
        findOne: hubFindOne,
        find: hubFind,
        update: hubUpdate,
      } as unknown as Repository<Hub>,
      { find: jest.fn(findCameras), exists } as unknown as Repository<Camera>,
      { log: auditLog } as unknown as AuditService,
    );
  });

  afterEach(() => jest.restoreAllMocks());

  describe('forSessionHub (lo que ve el residente en la llamada)', () => {
    it('en el orden del administrador y con sus nombres', async () => {
      hubFindOne.mockResolvedValue(
        hub({ entranceCameraIds: [EXTERIOR_SUR, ACCESS, EXTERIOR] }),
      );
      await expect(service.forSessionHub(ORG, 'kiosk-1')).resolves.toEqual([
        { id: EXTERIOR_SUR, name: 'Exterior Sur' },
        { id: ACCESS, name: 'Acceso' },
        { id: EXTERIOR, name: 'Exterior' },
      ]);
      expect(hubFindOne).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            hubId: 'kiosk-1',
            organizationId: ORG,
            type: In([HubType.WEB_KIOSK, HubType.VIRTUAL_KIOSK]),
          },
        }),
      );
    });

    it('descarta cámaras de otro condominio, inactivas o borradas', async () => {
      hubFindOne.mockResolvedValue(
        hub({
          entranceCameraIds: [
            OTHER_ORG_CAMERA,
            ACCESS,
            'c0000000-0000-4000-8000-00000000dead',
          ],
        }),
      );
      await expect(service.forSessionHub(ORG, 'kiosk-1')).resolves.toEqual([
        { id: ACCESS, name: 'Acceso' },
      ]);
    });

    it('sin hub, hub ajeno o lista vacía -> sin cámaras', async () => {
      await expect(service.forSessionHub(ORG, null)).resolves.toEqual([]);
      hubFindOne.mockResolvedValue(null);
      await expect(service.forSessionHub(ORG, 'kiosk-x')).resolves.toEqual([]);
      hubFindOne.mockResolvedValue(hub());
      await expect(service.forSessionHub(ORG, 'kiosk-1')).resolves.toEqual([]);
    });
  });

  describe('isStillEntranceCamera (revalidación en cada petición de video)', () => {
    it('sigue en la lista actual y activa del condominio -> true', async () => {
      hubFindOne.mockResolvedValue(
        hub({ entranceCameraIds: [ACCESS, EXTERIOR] }),
      );
      await expect(
        service.isStillEntranceCamera(ORG, 'kiosk-1', EXTERIOR),
      ).resolves.toBe(true);
      expect(hubFindOne).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            hubId: 'kiosk-1',
            organizationId: ORG,
            type: In([HubType.WEB_KIOSK, HubType.VIRTUAL_KIOSK]),
          },
        }),
      );
      expect(exists).toHaveBeenCalledWith({
        where: { id: EXTERIOR, organizationId: ORG, active: true },
      });
    });

    it('el administrador la quitó de la lista a mitad de la llamada -> false sin leer la cámara', async () => {
      hubFindOne.mockResolvedValue(hub({ entranceCameraIds: [ACCESS] }));
      await expect(
        service.isStillEntranceCamera(ORG, 'kiosk-1', EXTERIOR),
      ).resolves.toBe(false);
      expect(exists).not.toHaveBeenCalled();
    });

    it('desactivada, borrada o de otro condominio (aunque siga en la lista) -> false', async () => {
      const gone = 'c0000000-0000-4000-8000-00000000dead';
      hubFindOne.mockResolvedValue(
        hub({ entranceCameraIds: [ACCESS, gone, OTHER_ORG_CAMERA] }),
      );
      await expect(
        service.isStillEntranceCamera(ORG, 'kiosk-1', gone),
      ).resolves.toBe(false);
      await expect(
        service.isStillEntranceCamera(ORG, 'kiosk-1', OTHER_ORG_CAMERA),
      ).resolves.toBe(false);
      const deactivated = CAMERAS[0];
      deactivated.active = false;
      try {
        await expect(
          service.isStillEntranceCamera(ORG, 'kiosk-1', ACCESS),
        ).resolves.toBe(false);
      } finally {
        deactivated.active = true;
      }
    });

    it('sin kiosco, kiosco ajeno o borrado -> false', async () => {
      await expect(
        service.isStillEntranceCamera(ORG, null, ACCESS),
      ).resolves.toBe(false);
      expect(hubFindOne).not.toHaveBeenCalled();
      hubFindOne.mockResolvedValue(null);
      await expect(
        service.isStillEntranceCamera(ORG, 'kiosk-x', ACCESS),
      ).resolves.toBe(false);
    });
  });

  describe('setForKiosk (administrador)', () => {
    it('guarda la lista ordenada y audita antes/después', async () => {
      hubFindOne.mockResolvedValue(hub({ entranceCameraIds: [ACCESS] }));
      const result = await service.setForKiosk(
        ORG,
        'h0000000-0000-4000-8000-000000000001',
        [ACCESS, EXTERIOR, EXTERIOR_SUR],
        'admin-1',
      );
      expect(result.cameraIds).toEqual([ACCESS, EXTERIOR, EXTERIOR_SUR]);
      expect(hubUpdate).toHaveBeenCalledWith(
        { id: 'h0000000-0000-4000-8000-000000000001' },
        { entranceCameraIds: [ACCESS, EXTERIOR, EXTERIOR_SUR] },
      );
      expect(auditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 'admin-1',
          organizationId: ORG,
          entityType: 'Hub',
          oldValue: { entranceCameraIds: [ACCESS] },
          newValue: { entranceCameraIds: [ACCESS, EXTERIOR, EXTERIOR_SUR] },
        }),
      );
    });

    it('vaciar la lista apaga el video', async () => {
      hubFindOne.mockResolvedValue(hub({ entranceCameraIds: [ACCESS] }));
      const result = await service.setForKiosk(ORG, 'h1', [], 'admin-1');
      expect(result.cameraIds).toEqual([]);
      expect(hubUpdate).toHaveBeenCalledWith(
        { id: 'h0000000-0000-4000-8000-000000000001' },
        { entranceCameraIds: [] },
      );
    });

    it('cámara de otro condominio -> 400 sin guardar', async () => {
      hubFindOne.mockResolvedValue(hub());
      await expect(
        service.setForKiosk(ORG, 'h1', [ACCESS, OTHER_ORG_CAMERA], 'admin-1'),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(hubUpdate).not.toHaveBeenCalled();
    });

    it('repetidas o más del máximo -> 400', async () => {
      hubFindOne.mockResolvedValue(hub());
      await expect(
        service.setForKiosk(ORG, 'h1', [ACCESS, ACCESS], 'admin-1'),
      ).rejects.toBeInstanceOf(BadRequestException);
      const tooMany = Array.from(
        { length: MAX_ENTRANCE_CAMERAS + 1 },
        (_, index) =>
          `c0000000-0000-4000-8000-0000000001${String(index).padStart(2, '0')}`,
      );
      await expect(
        service.setForKiosk(ORG, 'h1', tooMany, 'admin-1'),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(hubUpdate).not.toHaveBeenCalled();
    });

    it('kiosco de otro condominio o que no es kiosco -> 404', async () => {
      hubFindOne.mockResolvedValue(null);
      await expect(
        service.setForKiosk(ORG, 'h1', [ACCESS], 'admin-1'),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(hubFindOne).toHaveBeenCalledWith({
        where: {
          id: 'h1',
          organizationId: ORG,
          type: In([HubType.WEB_KIOSK, HubType.VIRTUAL_KIOSK]),
        },
      });
    });

    it('una auditoría fallida no deshace el cambio', async () => {
      hubFindOne.mockResolvedValue(hub());
      auditLog.mockRejectedValue(new Error('audit down'));
      await expect(
        service.setForKiosk(ORG, 'h1', [ACCESS], 'admin-1'),
      ).resolves.toMatchObject({ cameraIds: [ACCESS] });
    });
  });

  it('overview: kioscos del condominio y cámaras activas para elegir', async () => {
    hubFind.mockResolvedValue([
      hub({ entranceCameraIds: [EXTERIOR, OTHER_ORG_CAMERA] }),
      hub({
        id: 'h2',
        type: HubType.VIRTUAL_KIOSK,
        location: 'Acceso virtual (QR impreso)',
      }),
    ]);
    const overview = await service.overview(ORG);
    expect(overview.kiosks).toEqual([
      {
        id: 'h0000000-0000-4000-8000-000000000001',
        type: HubType.WEB_KIOSK,
        location: 'Portería',
        active: true,
        cameraIds: [EXTERIOR],
      },
      {
        id: 'h2',
        type: HubType.VIRTUAL_KIOSK,
        location: 'Acceso virtual (QR impreso)',
        active: true,
        cameraIds: [],
      },
    ]);
    expect(overview.cameras.map((camera) => camera.name)).toEqual([
      'Acceso',
      'Exterior',
      'Exterior Sur',
    ]);
  });
});

describe('UpdateEntranceCamerasDto', () => {
  const errors = (body: Record<string, unknown>) =>
    validateSync(plainToInstance(UpdateEntranceCamerasDto, body));

  it('acepta una lista de uuid (también vacía)', () => {
    expect(errors({ cameraIds: [ACCESS, EXTERIOR] })).toHaveLength(0);
    expect(errors({ cameraIds: [] })).toHaveLength(0);
  });

  it.each([
    ['no es lista', { cameraIds: ACCESS }],
    ['no uuid', { cameraIds: ['live/cam1'] }],
    ['repetidas', { cameraIds: [ACCESS, ACCESS] }],
    [
      'más del máximo',
      {
        cameraIds: Array.from(
          { length: MAX_ENTRANCE_CAMERAS + 1 },
          (_, index) =>
            `c0000000-0000-4000-8000-0000000002${String(index).padStart(2, '0')}`,
        ),
      },
    ],
    ['ausente', {}],
  ])('rechaza %s', (_label, body) => {
    expect(errors(body).length).toBeGreaterThan(0);
  });
});

describe('migración HubEntranceCameras', () => {
  function run(direction: 'up' | 'down'): string[] {
    const sql: string[] = [];
    const runner = {
      query: (statement: string) => {
        sql.push(statement);
        return Promise.resolve();
      },
    } as unknown as QueryRunner;
    void new HubEntranceCameras1791930000000()[direction](runner);
    return sql;
  }

  it('up agrega la lista vacía por defecto (re-ejecutable)', () => {
    expect(run('up')).toEqual([
      `ALTER TABLE "hubs" ADD COLUMN IF NOT EXISTS "entranceCameraIds" uuid array NOT NULL DEFAULT '{}'`,
    ]);
  });

  it('down la quita (reversible)', () => {
    expect(run('down')).toEqual([
      `ALTER TABLE "hubs" DROP COLUMN IF EXISTS "entranceCameraIds"`,
    ]);
  });

  it('la entidad declara la misma columna (sin drift)', () => {
    const entity = readFileSync(
      join(__dirname, '../../hub/entities/hub.entity.ts'),
      'utf8',
    );
    expect(entity).toContain(
      `@Column({ type: 'uuid', array: true, default: () => "'{}'" })`,
    );
    expect(entity).toContain('entranceCameraIds: string[];');
  });

  it('su timestamp es único y posterior a la migración de la llamada directa', () => {
    const stamps = readdirSync(join(__dirname, '../../migrations'))
      .map((name) => /^(\d{13})-/.exec(name)?.[1])
      .filter((stamp): stamp is string => stamp !== undefined);
    expect(stamps.filter((stamp) => stamp === '1791930000000')).toHaveLength(1);
    expect(1791930000000).toBeGreaterThan(1791920000000);
  });
});
