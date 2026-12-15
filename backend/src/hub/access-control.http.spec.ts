import {
  type ExecutionContext,
  type INestApplication,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { ThrottlerModule } from '@nestjs/throttler';
import { getRepositoryToken } from '@nestjs/typeorm';
import request from 'supertest';
import type { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AuditService } from '../audit/audit.service';
import { AuditModule } from '../audit/entities/audit-log.entity';
import { AuditInterceptor } from '../audit/interceptors/audit.interceptor';
import { AuthGuard } from '../auth/auth.guard';
import {
  DEFAULT_PERMISSIONS,
  MANUAL_OPEN_PERMISSION,
} from '../common/constants/default-permissions.constant';
import { DEFAULT_ROLES } from '../common/constants/default-roles.constant';
import { THROTTLER_MODULE_OPTIONS } from '../common/rate-limit/rate-limit.policies';
import { ConfigService } from '@nestjs/config';
import { TenantContextService } from '../common/tenant/tenant-context.service';
import type { TenantContext } from '../common/tenant/tenant-context.types';
import { OrganizationMembershipService } from '../organization-membership/organization-membership.service';
import { User } from '../users/entities/user.entity';
import { AccessControlController } from './access-control.controller';
import {
  GATE_SAFETY_LOOKUP_WAIT_MS,
  GateSafetyService,
} from '../gate-safety/gate-safety.service';
import { HubGateway } from './hub.gateway';
import { NotificationsService } from '../notifications/notifications.service';
import { anyString } from '../test-utils/matchers';

const FRONTEND_URL = 'https://app.vigilia.test';
const ORG_A = '0b5d6d35-2f6a-4f53-9d16-5b8f3e3c0a01';
const ORG_B = '1c6e7e46-3a7b-4a64-8e27-6c9a4f4d1b02';

interface TestActor {
  id: string;
  permissions: string[];
  tenantContext: TenantContext;
}

const ACTORS: Record<string, TestActor> = {
  conserje: {
    id: 'conserje-a',
    permissions: [MANUAL_OPEN_PERMISSION],
    tenantContext: { organizationId: ORG_A, isSuperAdmin: false },
  },
  otro: {
    id: 'conserje-b',
    permissions: [MANUAL_OPEN_PERMISSION],
    tenantContext: { organizationId: ORG_A, isSuperAdmin: false },
  },
  residente: {
    id: 'residente-a',
    permissions: [MANUAL_OPEN_PERMISSION],
    tenantContext: { organizationId: ORG_A, isSuperAdmin: false },
  },
  // Rol que sigue SIN access.manual-open (p. ej. Seguridad): caso negativo.
  sinPermiso: {
    id: 'seguridad-a',
    permissions: ['visits.read'],
    tenantContext: { organizationId: ORG_A, isSuperAdmin: false },
  },
  superadmin: {
    id: 'root',
    permissions: [MANUAL_OPEN_PERMISSION],
    tenantContext: { organizationId: null, isSuperAdmin: true },
  },
};

/**
 * `POST /api/v1/access/manual-open` por HTTP, con `AuthorizationGuard`,
 * `ValidationPipe`, throttler, `TenantContextService` y `AuditInterceptor`
 * REALES (la sesión se reemplaza por un doble que lee `x-test-actor`; el
 * gateway, por un doble).
 */
describe('POST /access/manual-open', () => {
  let app: INestApplication<App>;
  let sendDoorOpen: jest.Mock;
  let auditLog: jest.Mock;
  let gateStatus: jest.Mock;
  let dataSourceQuery: jest.Mock;
  let notify: jest.Mock;

  const fakeAuthGuard = {
    canActivate(context: ExecutionContext): boolean {
      const req = context.switchToHttp().getRequest<{
        headers: Record<string, string | undefined>;
        user?: unknown;
        tenantContext?: TenantContext;
      }>();
      const actor = ACTORS[req.headers['x-test-actor'] ?? ''];
      if (!actor) {
        throw new UnauthorizedException();
      }
      req.user = {
        id: actor.id,
        name: `Nombre ${actor.id}`,
        roles: [
          {
            name: 'Rol',
            permissions: actor.permissions.map((name) => ({ name })),
          },
        ],
        family: null,
      };
      req.tenantContext = actor.tenantContext;
      return true;
    },
  };

  beforeEach(async () => {
    sendDoorOpen = jest.fn().mockReturnValue(1);
    notify = jest.fn().mockResolvedValue([]);
    gateStatus = jest.fn().mockResolvedValue('clear');
    auditLog = jest.fn().mockResolvedValue(undefined);
    // `organizationExists`: ORG_A y ORG_B existen; cualquier otro, no.
    dataSourceQuery = jest.fn((_sql: string, params: string[]) =>
      Promise.resolve([ORG_A, ORG_B].includes(params[0]) ? [{ ok: 1 }] : []),
    );

    const moduleRef = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot(THROTTLER_MODULE_OPTIONS)],
      controllers: [AccessControlController],
      providers: [
        TenantContextService,
        {
          provide: ConfigService,
          useValue: {
            get: (key: string): string | undefined =>
              key === 'FRONTEND_URL' ? FRONTEND_URL : undefined,
          },
        },
        { provide: DataSource, useValue: { query: dataSourceQuery } },
        { provide: HubGateway, useValue: { sendDoorOpen } },
        { provide: NotificationsService, useValue: { notify } },
        {
          provide: GateSafetyService,
          useValue: { statusForHuman: gateStatus },
        },
        { provide: getRepositoryToken(User), useValue: {} },
        { provide: AuditService, useValue: { log: auditLog } },
        {
          provide: OrganizationMembershipService,
          useValue: { getOrganizationIdForUser: jest.fn() },
        },
        { provide: APP_INTERCEPTOR, useClass: AuditInterceptor },
      ],
    })
      .overrideGuard(AuthGuard)
      .useValue(fakeAuthGuard)
      .compile();

    const expressApp =
      moduleRef.createNestApplication<NestExpressApplication>();
    expressApp.setGlobalPrefix('api/v1');
    expressApp.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await expressApp.init();
    app = expressApp;
  });

  afterEach(async () => {
    await app?.close();
  });

  function open(actor: string | null, body: Record<string, unknown>) {
    const req = request(app.getHttpServer())
      .post('/api/v1/access/manual-open')
      .set('Origin', FRONTEND_URL);
    return (actor ? req.set('x-test-actor', actor) : req).send(body);
  }

  async function auditEntries(): Promise<unknown[]> {
    await new Promise((resolve) => setImmediate(resolve));
    return auditLog.mock.calls.map(([entry]: [unknown]) => entry);
  }

  describe('anti-CSRF (JSON + Origin)', () => {
    const post = () =>
      request(app.getHttpServer())
        .post('/api/v1/access/manual-open')
        .set('x-test-actor', 'conserje');

    it('formulario urlencoded desde otro subdominio con la cookie: 415 y no abre', async () => {
      const response = await post()
        .set('Origin', 'https://evil.vigilia.test')
        .type('form')
        .send('type=vehicular');

      expect(response.status).toBe(415);
      expect(sendDoorOpen).not.toHaveBeenCalled();
    });

    it('text/plain: 415', async () => {
      const response = await post()
        .set('Origin', FRONTEND_URL)
        .set('Content-Type', 'text/plain')
        .send('{"type":"vehicular"}');

      expect(response.status).toBe(415);
      expect(sendDoorOpen).not.toHaveBeenCalled();
    });

    it('JSON sin Origin: 403', async () => {
      const response = await post().send({ type: 'vehicular' });

      expect(response.status).toBe(403);
      expect(sendDoorOpen).not.toHaveBeenCalled();
    });

    it.each([
      'https://evil.vigilia.test',
      'http://app.vigilia.test',
      'null',
      'https://app.vigilia.test.evil.com',
    ])('JSON con Origin %s: 403', async (origin) => {
      const response = await post()
        .set('Origin', origin)
        .send({ type: 'vehicular' });

      expect(response.status).toBe(403);
      expect(sendDoorOpen).not.toHaveBeenCalled();
    });

    it('JSON con charset y el Origin del frontend: pasa', async () => {
      const response = await post()
        .set('Origin', FRONTEND_URL)
        .set('Content-Type', 'application/json; charset=utf-8')
        .send(JSON.stringify({ type: 'vehicular' }));

      expect(response.status).toBe(200);
    });
  });

  it('sin sesión: 401 y no abre nada', async () => {
    expect((await open(null, { type: 'vehicular' })).status).toBe(401);
    expect(sendDoorOpen).not.toHaveBeenCalled();
  });

  it('sin access.manual-open (p. ej. Seguridad): 403 y no abre nada', async () => {
    expect((await open('sinPermiso', { type: 'pedestrian' })).status).toBe(403);
    expect(sendDoorOpen).not.toHaveBeenCalled();
  });

  it('residente con access.manual-open: abre en SU condominio y queda auditado a su nombre', async () => {
    const response = await open('residente', { type: 'pedestrian' });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ delivered: true, modules: 1 });
    expect(sendDoorOpen).toHaveBeenCalledWith(
      { hubId: null, organizationId: ORG_A },
      { type: 'pedestrian', commandId: anyString() },
    );
    expect(await auditEntries()).toEqual([
      expect.objectContaining({
        userId: 'residente-a',
        organizationId: ORG_A,
        entityType: 'ManualAccessOpen',
      }),
    ]);
  });

  it('residente con el organizationId de OTRO condominio: 403 y no abre', async () => {
    const response = await open('residente', {
      type: 'vehicular',
      organizationId: ORG_B,
    });

    expect(response.status).toBe(403);
    expect(sendDoorOpen).not.toHaveBeenCalled();
  });

  it('con permiso: usa el condominio de la sesión y responde delivered=true', async () => {
    const response = await open('conserje', { type: 'vehicular' });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      delivered: true,
      modules: 1,
      gateSafety: 'clear',
    });
    expect(sendDoorOpen).toHaveBeenCalledWith(
      { hubId: null, organizationId: ORG_A },
      { type: 'vehicular', commandId: anyString() },
    );
  });

  it('usuario normal con un organizationId DISTINTO al suyo: 403 (no se ignora en silencio) y no abre', async () => {
    const response = await open('conserje', {
      type: 'vehicular',
      organizationId: ORG_B,
    });

    expect(response.status).toBe(403);
    expect(sendDoorOpen).not.toHaveBeenCalled();
  });

  it('usuario normal con SU propio organizationId: se acepta (redundante, inofensivo)', async () => {
    const response = await open('conserje', {
      type: 'vehicular',
      organizationId: ORG_A,
    });

    expect(response.status).toBe(200);
    expect(sendDoorOpen).toHaveBeenCalledWith(
      { hubId: null, organizationId: ORG_A },
      expect.objectContaining({ type: 'vehicular' }),
    );
  });

  it('organizationId que no es un UUID: 400', async () => {
    const response = await open('superadmin', {
      type: 'vehicular',
      organizationId: 'no-es-uuid',
    });

    expect(response.status).toBe(400);
    expect(sendDoorOpen).not.toHaveBeenCalled();
  });

  describe('aviso a administración (gate.manual-open)', () => {
    /** El aviso sale sin esperar la respuesta: se da un turno al event loop. */
    async function flush(): Promise<void> {
      await new Promise((resolve) => setImmediate(resolve));
    }

    it('avisa quién abrió y qué acceso, a administración del condominio y sin avisarle al autor', async () => {
      const response = await open('conserje', { type: 'vehicular' });
      await flush();

      expect(response.status).toBe(200);
      expect(notify).toHaveBeenCalledTimes(1);
      const [input] = notify.mock.calls[0] as [
        {
          eventKey: string;
          recipients: { organizationId: string; excludeUserIds: string[] };
          message: string;
          data: Record<string, unknown>;
          dedupe: { key: string; windowSeconds: number };
        },
      ];
      expect(input.eventKey).toBe('gate.manual-open');
      expect(input.recipients).toEqual({
        organizationId: ORG_A,
        excludeUserIds: ['conserje-a'],
      });
      expect(input.message).toContain('Nombre conserje-a');
      expect(input.message).toContain('portón vehicular');
      expect(input.data).toEqual({
        accessType: 'vehicular',
        userId: 'conserje-a',
        commandId: anyString(),
      });
      expect(input.dedupe.key).toBe('manual-open:conserje-a:vehicular');
    });

    it('la puerta peatonal se nombra como tal', async () => {
      await open('conserje', { type: 'pedestrian' });
      await flush();

      expect(
        (notify.mock.calls[0] as [{ message: string }])[0].message,
      ).toContain('puerta peatonal');
    });

    it('super-admin: avisa al condominio donde abrió', async () => {
      await open('superadmin', { type: 'vehicular', organizationId: ORG_B });
      await flush();

      const [input] = notify.mock.calls[0] as [
        { recipients: { organizationId: string; excludeUserIds: string[] } },
      ];
      expect(input.recipients).toEqual({
        organizationId: ORG_B,
        excludeUserIds: ['root'],
      });
    });

    it('si ningún módulo recibió la orden no se abrió nada: no se avisa', async () => {
      sendDoorOpen.mockReturnValue(0);

      await open('conserje', { type: 'vehicular' });
      await flush();

      expect(notify).not.toHaveBeenCalled();
    });

    it('rechazos (sin permiso, otro condominio, cuerpo inválido) no avisan', async () => {
      await open('sinPermiso', { type: 'vehicular' });
      await open('conserje', { type: 'vehicular', organizationId: ORG_B });
      await open('conserje', { type: 'garage' });
      await flush();

      expect(notify).not.toHaveBeenCalled();
    });

    it('un fallo del aviso no rompe la apertura: 200 y la orden ya salió', async () => {
      notify.mockRejectedValue(new Error('cae el aviso'));

      const response = await open('conserje', { type: 'vehicular' });
      await flush();

      expect(response.status).toBe(200);
      expect(response.body).toMatchObject({ delivered: true });
      expect(sendDoorOpen).toHaveBeenCalledTimes(1);
    });
  });

  it('ningún módulo conectado: 200 con delivered=false', async () => {
    sendDoorOpen.mockReturnValue(0);

    const response = await open('conserje', { type: 'pedestrian' });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ delivered: false, modules: 0 });
  });

  it('super-admin sin organizationId: 400 con un mensaje claro, no abre ningún acceso', async () => {
    const response = await open('superadmin', { type: 'vehicular' });

    expect(response.status).toBe(400);
    expect(JSON.stringify(response.body)).toContain('organizationId');
    expect(sendDoorOpen).not.toHaveBeenCalled();
  });

  it('super-admin con organizationId de un condominio que existe: abre en ESE condominio', async () => {
    const response = await open('superadmin', {
      type: 'pedestrian',
      organizationId: ORG_B,
    });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ delivered: true, modules: 1 });
    expect(sendDoorOpen).toHaveBeenCalledWith(
      { hubId: null, organizationId: ORG_B },
      { type: 'pedestrian', commandId: anyString() },
    );
  });

  it('super-admin con un condominio inexistente: 400 y no abre', async () => {
    const response = await open('superadmin', {
      type: 'pedestrian',
      organizationId: '9b9b9b9b-9b9b-4b9b-8b9b-9b9b9b9b9b9b',
    });

    expect(response.status).toBe(400);
    expect(sendDoorOpen).not.toHaveBeenCalled();
  });

  it('auditoría del super-admin: queda con el condominio EFECTIVO y el commandId', async () => {
    await open('superadmin', { type: 'vehicular', organizationId: ORG_B });

    const entries = await auditEntries();
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      userId: 'root',
      organizationId: ORG_B,
      newValue: {
        type: 'vehicular',
        delivered: true,
        modules: 1,
        commandId: (
          sendDoorOpen.mock.calls[0] as [unknown, { commandId: string }]
        )[1].commandId,
      },
    });
  });

  it.each([
    [{}],
    [{ type: 'garage' }],
    [{ type: 1 }],
    [{ type: 'vehicular', extra: 'x' }],
  ])('400 con el cuerpo %p', async (body) => {
    expect((await open('conserje', body)).status).toBe(400);
    expect(sendDoorOpen).not.toHaveBeenCalled();
  });

  it('auditoría: usuario, condominio, tipo y resultado', async () => {
    await open('conserje', { type: 'pedestrian' });

    const entries = await auditEntries();
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      module: AuditModule.DIGITAL_CONCIERGE,
      entityType: 'ManualAccessOpen',
      userId: 'conserje-a',
      organizationId: ORG_A,
      newValue: {
        type: 'pedestrian',
        delivered: true,
        modules: 1,
        commandId: anyString(),
      },
    });
  });

  describe('interlock del portón: la apertura manual NUNCA espera', () => {
    it.each(['occupied', 'no-signal', 'clear', 'not-configured'])(
      'vehicular con estado %s: abre de inmediato, lo devuelve y lo audita',
      async (status) => {
        gateStatus.mockResolvedValue(status);

        const res = await open('conserje', { type: 'vehicular' });

        expect(res.status).toBe(200);
        expect(sendDoorOpen).toHaveBeenCalledTimes(1);
        expect(res.body).toEqual({
          delivered: true,
          modules: 1,
          gateSafety: status,
        });
        expect(gateStatus).toHaveBeenCalledWith(ORG_A);
        const entries = await auditEntries();
        expect(entries[0]).toMatchObject({
          newValue: { type: 'vehicular', gateSafety: status },
        });
      },
    );

    it('un estado que no responde nunca NO retrasa la apertura: sale dentro del tope y el campo no aparece', async () => {
      gateStatus.mockImplementation(() =>
        new GateSafetyService(
          {
            find: () => new Promise(() => undefined),
            findOne: jest.fn(),
          } as unknown as ConstructorParameters<typeof GateSafetyService>[0],
          { get: () => undefined } as unknown as ConfigService,
        ).statusForHuman(ORG_A),
      );

      const started = Date.now();
      const res = await open('conserje', { type: 'vehicular' });

      expect(Date.now() - started).toBeLessThan(GATE_SAFETY_LOOKUP_WAIT_MS);
      expect(res.status).toBe(200);
      expect(sendDoorOpen).toHaveBeenCalledTimes(1);
      expect(res.body).toEqual({ delivered: true, modules: 1 });
    });

    it('peatonal: no consulta el interlock y la respuesta no cambia', async () => {
      const res = await open('conserje', { type: 'pedestrian' });

      expect(res.body).toEqual({ delivered: true, modules: 1 });
      expect(gateStatus).not.toHaveBeenCalled();
    });

    it('si el estado no está disponible, abre igual y la respuesta no trae el campo', async () => {
      gateStatus.mockResolvedValue(undefined);

      const res = await open('conserje', { type: 'vehicular' });

      expect(res.status).toBe(200);
      expect(sendDoorOpen).toHaveBeenCalledTimes(1);
      expect(res.body).toEqual({ delivered: true, modules: 1 });
    });
  });

  it('rate limit: 6 por minuto por usuario; el 7 responde 429 y no abre', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 7; i++) {
      statuses.push((await open('conserje', { type: 'vehicular' })).status);
    }

    expect(statuses.slice(0, 6).every((status) => status === 200)).toBe(true);
    expect(statuses[6]).toBe(429);
    expect(sendDoorOpen).toHaveBeenCalledTimes(6);
  });

  it('el límite es por usuario: otro usuario no lo comparte', async () => {
    for (let i = 0; i < 6; i++) {
      await open('conserje', { type: 'vehicular' });
    }

    expect((await open('conserje', { type: 'vehicular' })).status).toBe(429);
    expect((await open('otro', { type: 'vehicular' })).status).toBe(200);
  });
});

describe('catálogo de permisos: access.manual-open', () => {
  it('existe en el catálogo sembrado', () => {
    expect(
      DEFAULT_PERMISSIONS.filter((p) => p.name === MANUAL_OPEN_PERMISSION),
    ).toHaveLength(1);
  });

  it('lo tienen Administrador, Conserje y Residente (Super Admin recibe todos); el resto no', () => {
    const holders = DEFAULT_ROLES.filter((role) =>
      role.permissions.includes(MANUAL_OPEN_PERMISSION),
    ).map((role) => role.name);

    expect(holders.sort()).toEqual(['Administrador', 'Conserje', 'Residente']);
  });

  it('el Residente ve cámaras y streams pero no las gestiona', () => {
    const residente =
      DEFAULT_ROLES.find((role) => role.name === 'Residente')?.permissions ??
      [];

    expect(residente).toEqual(
      expect.arrayContaining([
        'cameras.read',
        'cameras.view-stream',
        'streams.read',
      ]),
    );
    for (const forbidden of [
      'cameras.create',
      'cameras.update',
      'cameras.delete',
      'cameras.enable-ia',
      'streams.create',
      'streams.delete',
    ]) {
      expect(residente).not.toContain(forbidden);
    }
  });
});
