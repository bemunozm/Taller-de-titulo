import { type ExecutionContext, ForbiddenException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Repository } from 'typeorm';
import { AgentController } from '../../agent/agent.controller';
import { PendingActionsController } from '../../agent/pending-actions.controller';
import { Hub, HubType } from '../../hub/entities/hub.entity';
import { ConciergeDeviceController } from '../concierge-device.controller';
import { ConciergeResponseController } from '../concierge-response.controller';
import { DigitalConciergeController } from '../digital-concierge.controller';
import { DirectCallController } from '../direct-call/direct-call.controller';
import { ConciergeAuthGuard } from '../guards/concierge-auth.guard';
import { KioskQrController } from '../kiosk-qr.controller';
import { LiveVoiceController } from '../live-voice.controller';
import { ALLOW_VISITOR_SESSIONS_KEY } from './allow-visitor-sessions.decorator';
import { VirtualAccessController } from './virtual-access.controller';
import { VirtualHubStateCache } from './virtual-hub-state-cache';
import { VisitorSessionController } from './visitor-session.controller';
import { VisitorSessionGuard } from './visitor-session.guard';
import { VisitorSessionFailureLimiter } from './visitor-session-failure-limiter';
import { VisitorSessionTokens } from './visitor-session-tokens';

// `AgentController` arrastra el AI SDK (ESM-only): solo se leen sus metadatos.
jest.mock('ai', () => ({ tool: jest.fn(), ToolLoopAgent: jest.fn() }));
jest.mock('@ai-sdk/openai', () => ({ createOpenAI: jest.fn() }));

type Constructor = new (...args: never[]) => object;

/**
 * "Denegar por defecto" del kiosco virtual: una sesión de visitante (la
 * obtiene cualquiera que vea el afiche) solo puede usar las rutas marcadas con
 * `@AllowVisitorSessions()`. Este spec recorre los controladores del conserje y
 * del agente y confirma, con el `VisitorSessionGuard` REAL, que cualquier otra
 * ruta responde 403, y que una ruta nueva que acepte `ConciergeAuthGuard` obliga
 * a actualizar esta lista.
 */
describe('Sesión de visitante: denegar por defecto', () => {
  const ORG = '11111111-1111-4111-8111-111111111111';
  const HUB_ID = `vk-${ORG}`;
  const ACCESS_TOKEN = 'AbCdEfGhIjKlMnOpQrStUv';

  /** Controladores cuyo guard de clase es `ConciergeAuthGuard` (acepta hub, humano y visitante). */
  const CONCIERGE_TRANSPORT_CONTROLLERS: Constructor[] = [
    DigitalConciergeController,
    AgentController,
    KioskQrController,
    LiveVoiceController,
    DirectCallController,
  ];
  /** Controladores que NUNCA pasan por `ConciergeAuthGuard`: el header del visitante ni se lee. */
  const OTHER_CONTROLLERS: Constructor[] = [
    ConciergeResponseController,
    ConciergeDeviceController,
    PendingActionsController,
    VirtualAccessController,
    VisitorSessionController,
  ];

  const tokens = new VisitorSessionTokens(
    new ConfigService({ BETTER_AUTH_SECRET: 'x'.repeat(48) }),
  );
  const hub = {
    hubId: HUB_ID,
    type: HubType.VIRTUAL_KIOSK,
    organizationId: ORG,
    active: true,
    publicAccessToken: ACCESS_TOKEN,
  } as Hub;
  const guard = new VisitorSessionGuard(
    { findOne: () => Promise.resolve(hub) } as unknown as Repository<Hub>,
    tokens,
    new VirtualHubStateCache(),
    new Reflector(),
    new VisitorSessionFailureLimiter(),
  );

  interface RouteHandler {
    label: string;
    controller: Constructor;
    handler: (...args: never[]) => unknown;
  }

  function routesOf(controller: Constructor): RouteHandler[] {
    const prototype = controller.prototype as Record<string, unknown>;
    return Object.getOwnPropertyNames(prototype).flatMap((name) => {
      const handler = prototype[name];
      if (
        name === 'constructor' ||
        typeof handler !== 'function' ||
        Reflect.getMetadata('path', handler) === undefined
      ) {
        return [];
      }
      return [
        {
          label: `${controller.name}.${name}`,
          controller,
          handler: handler as RouteHandler['handler'],
        },
      ];
    });
  }

  function classGuards(controller: Constructor): unknown[] {
    return (Reflect.getMetadata('__guards__', controller) as unknown[]) ?? [];
  }

  function contextFor(route: RouteHandler): ExecutionContext {
    const request = {
      headers: {
        'x-visitor-token': tokens.issue({
          hubId: HUB_ID,
          organizationId: ORG,
          accessToken: ACCESS_TOKEN,
        }).token,
      },
    };
    return {
      switchToHttp: () => ({ getRequest: () => request }),
      getHandler: () => route.handler,
      getClass: () => route.controller,
    } as unknown as ExecutionContext;
  }

  /**
   * The ONLY routes a visitor session may use: the code redeem, the voice call
   * (start and end of ITS call), the status poll of ITS call and, in the
   * direct call with a resident, hang up and the WHIP/WHEP of ITS side (never
   * taking the call: that is the resident's). Everything else (legacy Realtime
   * routes, agent config, tools, agent chat...) is 403.
   */
  const VISITOR_ROUTES = [
    'DigitalConciergeController.getSessionStatus',
    'DirectCallController.end',
    'DirectCallController.whep',
    'DirectCallController.whip',
    'KioskQrController.redeem',
    'LiveVoiceController.createSession',
    'LiveVoiceController.endSession',
  ];

  const transportRoutes = CONCIERGE_TRANSPORT_CONTROLLERS.flatMap(routesOf);

  it('encuentra rutas en cada controlador del conserje (el recorrido no está vacío)', () => {
    for (const controller of [
      ...CONCIERGE_TRANSPORT_CONTROLLERS,
      ...OTHER_CONTROLLERS,
    ]) {
      expect(routesOf(controller).length).toBeGreaterThan(0);
    }
  });

  it('SOLO el canje, la llamada de voz (crear y terminar) y su status están marcadas con @AllowVisitorSessions (en toda la app)', () => {
    const marked = [...CONCIERGE_TRANSPORT_CONTROLLERS, ...OTHER_CONTROLLERS]
      .flatMap(routesOf)
      .filter(
        (route) =>
          Reflect.getMetadata(ALLOW_VISITOR_SESSIONS_KEY, route.handler) ===
          true,
      )
      .map((route) => route.label)
      .sort();

    expect(marked).toEqual(VISITOR_ROUTES);
  });

  it('ninguna clase está marcada (la marca solo vale por método)', () => {
    for (const controller of [
      ...CONCIERGE_TRANSPORT_CONTROLLERS,
      ...OTHER_CONTROLLERS,
    ]) {
      expect(
        Reflect.getMetadata(ALLOW_VISITOR_SESSIONS_KEY, controller),
      ).toBeUndefined();
    }
  });

  it.each(transportRoutes.map((route) => [route.label, route] as const))(
    '%s con sesión de visitante válida',
    async (label, route) => {
      const allowed = VISITOR_ROUTES.includes(label);
      const result = guard.canActivate(contextFor(route));

      if (allowed) {
        await expect(result).resolves.toBe(true);
      } else {
        await expect(result).rejects.toThrow(ForbiddenException);
      }
    },
  );

  it('las rutas legacy de voz Realtime, agent-config, execute-tool, contexto y chat siguen cerradas (403)', async () => {
    const closed = [
      'DigitalConciergeController.startSession',
      'DigitalConciergeController.getAgentConfig',
      'DigitalConciergeController.executeTool',
      'DigitalConciergeController.endSession',
      'DigitalConciergeController.getHouseContext',
      'AgentController.chat',
      // Taking the direct call is the resident's (human session) only.
      'DirectCallController.start',
    ];
    for (const label of closed) {
      const route = transportRoutes.find((r) => r.label === label);
      expect(route).toBeDefined();
      if (route) {
        await expect(guard.canActivate(contextFor(route))).rejects.toThrow(
          ForbiddenException,
        );
      }
    }
  });

  it('las rutas de los controladores con ConciergeAuthGuard de clase delegan en el guard real', () => {
    for (const controller of CONCIERGE_TRANSPORT_CONTROLLERS) {
      expect(classGuards(controller)).toContain(ConciergeAuthGuard);
    }
  });

  it('el resto de los controladores del conserje no usan ConciergeAuthGuard ni VisitorSessionGuard', () => {
    for (const controller of OTHER_CONTROLLERS) {
      const guards = classGuards(controller);
      expect(guards).not.toContain(ConciergeAuthGuard);
      expect(guards).not.toContain(VisitorSessionGuard);
      for (const route of routesOf(controller)) {
        const methodGuards =
          (Reflect.getMetadata('__guards__', route.handler) as unknown[]) ?? [];
        expect(methodGuards).not.toContain(ConciergeAuthGuard);
        expect(methodGuards).not.toContain(VisitorSessionGuard);
      }
    }
  });

  it('lista cerrada: todo *.controller.ts de src que use ConciergeAuthGuard está en este recorrido', () => {
    const srcDir = join(__dirname, '..', '..');
    const files: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(path);
        } else if (
          entry.name.endsWith('.controller.ts') &&
          /@UseGuards\([^)]*ConciergeAuthGuard/.test(readFileSync(path, 'utf8'))
        ) {
          files.push(entry.name);
        }
      }
    };
    walk(srcDir);

    expect(files.sort()).toEqual(
      [
        'agent.controller.ts',
        'digital-concierge.controller.ts',
        'direct-call.controller.ts',
        'kiosk-qr.controller.ts',
        'live-voice.controller.ts',
      ].sort(),
    );
  });
});
