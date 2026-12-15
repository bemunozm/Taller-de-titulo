import {
  ConflictException,
  ValidationPipe,
  type INestApplication,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { ThrottlerModule } from '@nestjs/throttler';
import { getRepositoryToken } from '@nestjs/typeorm';
import { AuthService as BetterAuthService } from '@thallesp/nestjs-better-auth';
import type { Server as HttpServer } from 'node:http';
import request from 'supertest';
import type { DataSource } from 'typeorm';
import { AuditService } from '../../audit/audit.service';
import { AuditInterceptor } from '../../audit/interceptors/audit.interceptor';
import { AuthGuard } from '../../auth/auth.guard';
import { AuthorizationGuard } from '../../auth/guards/authorization.guard';
import { OrganizationMembershipService } from '../../organization-membership/organization-membership.service';
import { User } from '../../users/entities/user.entity';
import { VehicleActivityService } from '../../vehicles/vehicle-activity.service';
import { VehiclesController } from '../../vehicles/vehicles.controller';
import { VehiclesService } from '../../vehicles/vehicles.service';
import { VisitRecentChecksService } from '../../visits/visit-recent-checks.service';
import { VisitsController } from '../../visits/visits.controller';
import { VisitsService } from '../../visits/visits.service';
import { THROTTLER_MODULE_OPTIONS } from '../rate-limit/rate-limit.policies';
import { TenantInterceptor } from '../tenant/tenant.interceptor';
import {
  IDEMPOTENT_RECORD_DELETED_MESSAGE,
  INVALID_IDEMPOTENCY_KEY_MESSAGE,
} from './idempotency';

const ORG = '11111111-1111-4111-8111-111111111111';
const KEY = '3f2b8c1e-5d4a-4e7b-9a60-1c2d3e4f5a6b';

const USER = {
  id: 'residente',
  roles: [
    {
      name: 'Rol de prueba',
      permissions: [{ name: 'visits.create' }, { name: 'vehicles.create' }],
    },
  ],
  family: null,
};

/**
 * `POST /visits` y `POST /vehicles` con `Idempotency-Key` por HTTP: guards,
 * validación y auditoría REALES; los servicios, simulados (su lógica de
 * repetición tiene sus propias pruebas).
 */
describe('Creación idempotente por HTTP (cabecera Idempotency-Key)', () => {
  let app: INestApplication | undefined;
  let createVisit: jest.Mock;
  let createVehicle: jest.Mock;
  let auditLog: jest.Mock;

  const visitBody = {
    type: 'pedestrian',
    visitorName: 'Juan Pérez',
    hostId: '123e4567-e89b-42d3-a456-426614174000',
    validFrom: '2026-12-20T10:00:00.000Z',
    validUntil: '2026-12-20T12:00:00.000Z',
  };

  beforeEach(async () => {
    createVisit = jest.fn().mockResolvedValue({
      entity: { id: 'visit-1', visitorName: 'Juan Pérez' },
      replayed: false,
    });
    createVehicle = jest.fn().mockResolvedValue({
      entity: { id: 'veh-1', plate: 'ABCD12', ownerId: null, owner: null },
      replayed: false,
    });
    auditLog = jest.fn().mockResolvedValue(undefined);
    const dataSource = {
      query: jest.fn((sql: string) =>
        Promise.resolve(
          sql.includes('FROM member') ? [{ organizationId: ORG }] : [],
        ),
      ),
    } as unknown as DataSource;

    const moduleRef = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot(THROTTLER_MODULE_OPTIONS)],
      controllers: [VisitsController, VehiclesController],
      providers: [
        AuthGuard,
        AuthorizationGuard,
        {
          provide: VisitsService,
          useValue: { createForActorIdempotent: createVisit },
        },
        { provide: VisitRecentChecksService, useValue: {} },
        {
          provide: VehiclesService,
          useValue: { createIdempotent: createVehicle },
        },
        { provide: VehicleActivityService, useValue: {} },
        { provide: AuditService, useValue: { log: auditLog } },
        {
          provide: OrganizationMembershipService,
          useValue: {
            getOrganizationIdForUser: jest.fn().mockResolvedValue(ORG),
          },
        },
        {
          provide: getRepositoryToken(User),
          useValue: { findOne: () => Promise.resolve(USER) },
        },
        {
          provide: BetterAuthService,
          useValue: {
            api: {
              getSession: () => Promise.resolve({ user: { id: USER.id } }),
            },
          },
        },
      ],
    }).compile();

    app = moduleRef.createNestApplication({ logger: false });
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    app.useGlobalInterceptors(
      new TenantInterceptor(dataSource),
      new AuditInterceptor(
        app.get(Reflector),
        app.get(AuditService),
        app.get(OrganizationMembershipService),
      ),
    );
    await app.init();
  });

  afterEach(async () => {
    await app?.close();
  });

  function server(): HttpServer {
    if (!app) throw new Error('La app de prueba no se inició');
    return app.getHttpServer() as HttpServer;
  }

  /** La auditoría se registra sin esperar la respuesta: deja correr la cola. */
  const flushAudit = (): Promise<void> =>
    new Promise((resolve) => setTimeout(resolve, 20));

  describe.each([
    {
      label: 'POST /visits',
      path: '/api/v1/visits',
      body: visitBody,
      service: () => createVisit,
      created: { id: 'visit-1' },
    },
    {
      label: 'POST /vehicles',
      path: '/api/v1/vehicles',
      body: { plate: 'ABCD12' },
      service: () => createVehicle,
      created: { id: 'veh-1' },
    },
  ])('$label', ({ path, body, service, created }) => {
    const post = () =>
      request(server()).post(path).set('Cookie', 'session=residente');

    it('con la cabecera: pasa la clave y el autor al servicio y responde 201', async () => {
      const response = await post().set('Idempotency-Key', KEY).send(body);

      expect(response.status).toBe(201);
      expect(response.body).toMatchObject(created);
      // Visitas recibe la clave suelta; vehículos, `{ key, actorId }`.
      const call = JSON.stringify(service().mock.calls[0]);
      expect(call).toContain(KEY);
      expect(call).toContain('residente');
    });

    it('la repetición responde el mismo 201 y NO se audita como creación nueva', async () => {
      service().mockResolvedValue({
        entity: { ...created, id: created.id },
        replayed: true,
      });

      const response = await post().set('Idempotency-Key', KEY).send(body);
      await flushAudit();

      expect(response.status).toBe(201);
      expect(auditLog).not.toHaveBeenCalled();
    });

    it('la creación nueva sí se audita', async () => {
      await post().set('Idempotency-Key', KEY).send(body).expect(201);
      await flushAudit();

      expect(auditLog).toHaveBeenCalledTimes(1);
    });

    it('sin la cabecera: el servicio recibe clave nula y se audita igual que antes', async () => {
      await post().send(body).expect(201);
      await flushAudit();

      const call = service().mock.calls[0] as unknown[];
      expect(call).toContain(null);
      expect(JSON.stringify(call)).not.toContain(KEY);
      expect(auditLog).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['no es un UUID', 'no-es-uuid'],
      ['vacía', ''],
      ['UUID con basura', `${KEY}-x`],
    ])(
      'clave inválida (%s) -> 400 en español, sin llegar al servicio',
      async (_l, value) => {
        const response = await post().set('Idempotency-Key', value).send(body);

        expect(response.status).toBe(400);
        expect(response.body).toMatchObject({
          message: INVALID_IDEMPOTENCY_KEY_MESSAGE,
        });
        expect(service()).not.toHaveBeenCalled();
      },
    );

    it('el 409 de "registro eliminado" llega tal cual', async () => {
      service().mockRejectedValue(
        new ConflictException(IDEMPOTENT_RECORD_DELETED_MESSAGE),
      );

      const response = await post().set('Idempotency-Key', KEY).send(body);

      expect(response.status).toBe(409);
      expect(response.body).toMatchObject({
        message: IDEMPOTENT_RECORD_DELETED_MESSAGE,
      });
    });
  });
});
