import { ForbiddenException, Logger } from '@nestjs/common';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { hashPassword } from '../../auth/utils/auth.util';
import { ConciergeAuthGuard } from '../../digital-concierge/guards/concierge-auth.guard';
import { channelForHubType } from '../../agent/agent-channel';
import { AllowAccessModules } from '../decorators/allow-access-modules.decorator';
import { ALLOW_ACCESS_MODULES_KEY } from '../decorators/allow-access-modules.decorator';
import { Hub, HubType } from '../entities/hub.entity';
import { HubFirmwareController } from '../hub-firmware.controller';
import { HubAuthFailureLimiter } from '../hub-auth-failure-limiter';
import { HubCredentialCache } from '../hub-credential-cache';
import { HubAuthGuard } from './hub-auth.guard';

/**
 * S1: la credencial de un módulo de acceso (ESP32 vehicular|pedestrian) solo
 * sirve en las rutas con `@AllowAccessModules()`; en las demás, 403.
 */
describe('HubAuthGuard — credencial de módulo de acceso (lista blanca)', () => {
  const SECRET = 'secret-del-modulo';
  let guard: HubAuthGuard;
  let secretHash: string;
  let config: unknown;
  let type: HubType;
  let cache: HubCredentialCache;
  let limiter: HubAuthFailureLimiter;

  class PlainController {
    handler(): void {}
  }
  @AllowAccessModules()
  class AllowedController {
    handler(): void {}
  }
  class MethodAllowedController {
    @AllowAccessModules()
    handler(): void {}
  }

  function ctxFor(
    controller: new () => object,
    headers: Record<string, string> = {
      'x-hub-id': 'hub-X',
      'x-hub-secret': SECRET,
    },
  ): ExecutionContext {
    const request = { headers, ip: '203.0.113.9' };
    return {
      switchToHttp: () => ({ getRequest: () => request }),
      getHandler: () =>
        (controller.prototype as { handler: () => void }).handler,
      getClass: () => controller,
    } as unknown as ExecutionContext;
  }

  beforeAll(async () => {
    secretHash = await hashPassword(SECRET);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  });

  beforeEach(async () => {
    type = HubType.PHYSICAL_HUB;
    config = { accessType: 'vehicular' };
    const moduleRef = await Test.createTestingModule({
      providers: [
        HubAuthGuard,
        HubAuthFailureLimiter,
        HubCredentialCache,
        Reflector,
        {
          provide: getRepositoryToken(Hub),
          useValue: {
            findOne: jest.fn(() =>
              Promise.resolve({
                hubId: 'hub-X',
                type,
                organizationId: 'org-1',
                secretHash,
                active: true,
                config,
              } as Hub),
            ),
          },
        },
      ],
    }).compile();
    guard = moduleRef.get(HubAuthGuard);
    cache = moduleRef.get(HubCredentialCache);
    limiter = moduleRef.get(HubAuthFailureLimiter);
  });

  afterEach(() => {
    cache.onModuleDestroy();
    limiter.onModuleDestroy();
  });

  it.each(['vehicular', 'pedestrian'])(
    'módulo %s en una ruta SIN @AllowAccessModules: 403 (fail-closed)',
    async (accessType) => {
      config = { accessType };

      await expect(guard.canActivate(ctxFor(PlainController))).rejects.toThrow(
        ForbiddenException,
      );
    },
  );

  it('también 403 cuando la credencial ya está en el caché', async () => {
    await expect(guard.canActivate(ctxFor(AllowedController))).resolves.toBe(
      true,
    );

    await expect(guard.canActivate(ctxFor(PlainController))).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('con @AllowAccessModules (en la clase o en el método): pasa', async () => {
    await expect(guard.canActivate(ctxFor(AllowedController))).resolves.toBe(
      true,
    );
    await expect(
      guard.canActivate(ctxFor(MethodAllowedController)),
    ).resolves.toBe(true);
  });

  it.each([
    [
      'citófono con accessType all',
      { accessType: 'all' },
      HubType.PHYSICAL_HUB,
    ],
    ['kiosko web sin accessType', null, HubType.WEB_KIOSK],
  ])(
    '%s: no cambia (pasa en rutas sin decorador)',
    async (_c, cfg, hubType) => {
      config = cfg;
      type = hubType;

      await expect(guard.canActivate(ctxFor(PlainController))).resolves.toBe(
        true,
      );
    },
  );

  it('ConciergeAuthGuard (rutas de citófono) compone HubAuthGuard: el módulo recibe 403', async () => {
    const concierge = new ConciergeAuthGuard(
      guard,
      { canActivate: jest.fn() } as never,
      { canActivate: jest.fn() } as never,
    );

    await expect(
      concierge.canActivate(ctxFor(PlainController)),
    ).rejects.toThrow(ForbiddenException);
  });

  describe('lista blanca: solo el controlador de firmware está marcado', () => {
    /** Archivos de `src` (no specs) que usan `@AllowAccessModules`. */
    function filesUsingDecorator(dir: string): string[] {
      return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) {
          return filesUsingDecorator(path);
        }
        return /\.ts$/.test(entry.name) &&
          !/\.spec\.ts$/.test(entry.name) &&
          !entry.name.endsWith('allow-access-modules.decorator.ts') &&
          readFileSync(path, 'utf8')
            .split(/\r?\n/)
            .some((line) => line.trim().startsWith('@AllowAccessModules('))
          ? [entry.name]
          : [];
      });
    }

    it('HubFirmwareController sí', () => {
      expect(
        Reflect.getMetadata(ALLOW_ACCESS_MODULES_KEY, HubFirmwareController),
      ).toBe(true);
    });

    it('ninguna otra ruta (citófono, kiosko, units/ai-enabled, agente...) lo usa: una ruta nueva queda denegada', () => {
      expect(filesUsingDecorator(join(__dirname, '..', '..'))).toEqual([
        'hub-firmware.controller.ts',
      ]);
    });
  });

  describe('canal del agente', () => {
    it('un módulo de acceso obtiene el canal "unknown" (sin tools)', () => {
      expect(channelForHubType(HubType.PHYSICAL_HUB, 'vehicular')).toBe(
        'unknown',
      );
      expect(channelForHubType(HubType.PHYSICAL_HUB, 'pedestrian')).toBe(
        'unknown',
      );
    });

    it('citófono (all o sin accessType) y kiosko no cambian', () => {
      expect(channelForHubType(HubType.PHYSICAL_HUB, 'all')).toBe(
        'physical-hub',
      );
      expect(channelForHubType(HubType.PHYSICAL_HUB)).toBe('physical-hub');
      expect(channelForHubType(HubType.WEB_KIOSK)).toBe('web-kiosk');
    });

    it('el kiosco virtual obtiene su propio canal "virtual-kiosk" (mismas tools que el kiosko web, nunca abrir_acceso)', () => {
      expect(channelForHubType(HubType.VIRTUAL_KIOSK)).toBe('virtual-kiosk');
    });

    it('un módulo de acceso sigue sin canal aunque su tipo fuera virtual-kiosk', () => {
      expect(channelForHubType(HubType.VIRTUAL_KIOSK, 'vehicular')).toBe(
        'unknown',
      );
    });
  });
});
