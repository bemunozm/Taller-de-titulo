import { ForbiddenException } from '@nestjs/common';
import type { HubGateway } from '../../hub/hub.gateway';
import { VIRTUAL_CALL_MAX_CONCURRENT_PER_HUB } from '../virtual-access/virtual-call-limits';
import type { VisitorGateway } from '../virtual-access/visitor.gateway';
import {
  type LiveCall,
  liveCallDeviceKey,
  LiveCallRegistry,
} from './live-call.registry';
import { ResidentDecisionBus } from './resident-decision.bus';

/**
 * Device keys of the live call registry: `hubId` for a fixed kiosk (as
 * before) and `hubId:visitorId` for a visitor's phone, with the cap of
 * simultaneous visitor calls per condominium.
 */
describe('LiveCallRegistry: cupos por celular (kiosco virtual)', () => {
  const VK = 'vk-11111111-1111-4111-8111-111111111111';
  const OTHER_VK = 'vk-22222222-2222-4222-8222-222222222222';

  let registry: LiveCallRegistry;
  let hubRevoked: (hubId: string) => void;
  let visitorRevoked: (hubId: string) => void;
  let unsubscribeHub: jest.Mock;
  let unsubscribeVisitor: jest.Mock;

  function makeCall(
    sessionId: string,
    hubId: string,
    visitorId: string | null,
  ): LiveCall & { handleDeviceRevoked: jest.Mock } {
    const handleDeviceRevoked = jest.fn();
    return {
      conciergeSessionId: sessionId,
      hubId,
      visitorId,
      deviceKey: liveCallDeviceKey(hubId, visitorId),
      terminated: false,
      owner: {
        handleDeviceRevoked,
        handleResidentDecision: jest.fn(),
        shutdownCall: jest.fn().mockResolvedValue(undefined),
      },
      handleDeviceRevoked,
    } as unknown as LiveCall & { handleDeviceRevoked: jest.Mock };
  }

  beforeEach(() => {
    unsubscribeHub = jest.fn();
    unsubscribeVisitor = jest.fn();
    registry = new LiveCallRegistry(
      new ResidentDecisionBus(),
      {
        onHubRevoked: jest.fn((listener: (hubId: string) => void) => {
          hubRevoked = listener;
          return unsubscribeHub;
        }),
      } as unknown as HubGateway,
      {
        onHubRevoked: jest.fn((listener: (hubId: string) => void) => {
          visitorRevoked = listener;
          return unsubscribeVisitor;
        }),
      } as unknown as VisitorGateway,
    );
    registry.onModuleInit();
  });

  it('liveCallDeviceKey: hubId para un kiosko fijo, hubId:visitorId para un visitante', () => {
    expect(liveCallDeviceKey('kiosk-1')).toBe('kiosk-1');
    expect(liveCallDeviceKey('kiosk-1', null)).toBe('kiosk-1');
    expect(liveCallDeviceKey(VK, 'visitor-A')).toBe(`${VK}:visitor-A`);
  });

  it('una llamada por celular: el mismo visitante no reserva dos veces', () => {
    expect(registry.reserveVisitor(VK, 'visitor-A')).toBe('ok');
    expect(registry.reserveVisitor(VK, 'visitor-A')).toBe('device-busy');
    expect(registry.visitorCallCount(VK)).toBe(1);
  });

  it(`máximo ${VIRTUAL_CALL_MAX_CONCURRENT_PER_HUB} llamadas de visitantes por condominio: la siguiente es line-busy`, () => {
    for (let i = 0; i < VIRTUAL_CALL_MAX_CONCURRENT_PER_HUB; i++) {
      expect(registry.reserveVisitor(VK, `visitor-${i}`)).toBe('ok');
    }

    expect(registry.reserveVisitor(VK, 'visitor-extra')).toBe('line-busy');
    expect(registry.visitorCallCount(VK)).toBe(
      VIRTUAL_CALL_MAX_CONCURRENT_PER_HUB,
    );
  });

  it('el tope es por condominio: otro condominio tiene sus propios cupos', () => {
    for (let i = 0; i < VIRTUAL_CALL_MAX_CONCURRENT_PER_HUB; i++) {
      registry.reserveVisitor(VK, `visitor-${i}`);
    }

    expect(registry.reserveVisitor(OTHER_VK, 'visitor-0')).toBe('ok');
  });

  it('los kioskos fijos no consumen ni bloquean los cupos de visitantes, y viceversa', () => {
    expect(registry.reserveDevice('kiosk-1')).toBe(true);
    expect(registry.reserveDevice('kiosk-2')).toBe(true);
    expect(registry.reserveDevice('kiosk-3')).toBe(true);
    expect(registry.visitorCallCount(VK)).toBe(0);

    expect(registry.reserveVisitor(VK, 'visitor-A')).toBe('ok');
    expect(registry.reserveVisitor(VK, 'visitor-B')).toBe('ok');
    // The fixed kiosk path is unchanged: one call per hub, visitor slots aside.
    expect(registry.reserveDevice('kiosk-1')).toBe(false);
    expect(registry.reserveDevice('kiosk-4')).toBe(true);
  });

  it('liberar la reserva devuelve el cupo del celular y el de la línea', () => {
    registry.reserveVisitor(VK, 'visitor-A');
    registry.reserveVisitor(VK, 'visitor-B');

    registry.releaseDevice(liveCallDeviceKey(VK, 'visitor-A'));

    expect(registry.visitorCallCount(VK)).toBe(1);
    expect(registry.reserveVisitor(VK, 'visitor-C')).toBe('ok');
    expect(registry.reserveVisitor(VK, 'visitor-A')).toBe('line-busy');
  });

  it('una llamada registrada ocupa el cupo hasta que se saca del registro', () => {
    registry.reserveVisitor(VK, 'visitor-A');
    const call = makeCall('session-A', VK, 'visitor-A');
    registry.register(call);

    // `releaseDevice` only frees an empty reservation, never a live call.
    registry.releaseDevice(call.deviceKey);
    expect(registry.reserveVisitor(VK, 'visitor-A')).toBe('device-busy');

    registry.unregister(call);

    expect(registry.reservedSlots).toBe(0);
    expect(registry.size).toBe(0);
    expect(registry.reserveVisitor(VK, 'visitor-A')).toBe('ok');
  });

  it('unregister de una llamada vieja no libera el cupo de la llamada nueva del mismo celular', () => {
    registry.reserveVisitor(VK, 'visitor-A');
    const first = makeCall('session-1', VK, 'visitor-A');
    registry.register(first);
    registry.unregister(first);
    registry.reserveVisitor(VK, 'visitor-A');
    const second = makeCall('session-2', VK, 'visitor-A');
    registry.register(second);

    registry.unregister(first);

    expect(registry.has('session-2')).toBe(true);
    expect(registry.reserveVisitor(VK, 'visitor-A')).toBe('device-busy');
  });

  describe('revocación del afiche (rotar o deshabilitar)', () => {
    it('corta TODAS las llamadas de visitantes de ese hub y ninguna de otro', () => {
      const a = makeCall('session-A', VK, 'visitor-A');
      const b = makeCall('session-B', VK, 'visitor-B');
      const other = makeCall('session-C', OTHER_VK, 'visitor-A');
      const kiosk = makeCall('session-K', 'kiosk-1', null);
      for (const call of [a, b, other]) {
        registry.reserveVisitor(call.hubId, call.visitorId ?? '');
        registry.register(call);
      }
      registry.reserveDevice('kiosk-1');
      registry.register(kiosk);

      visitorRevoked(VK);

      expect(a.handleDeviceRevoked).toHaveBeenCalledTimes(1);
      expect(b.handleDeviceRevoked).toHaveBeenCalledTimes(1);
      expect(other.handleDeviceRevoked).not.toHaveBeenCalled();
      expect(kiosk.handleDeviceRevoked).not.toHaveBeenCalled();
    });

    it('una reserva aún vacía queda marcada: la llamada no llega a engancharse y el cupo se libera', () => {
      registry.reserveVisitor(VK, 'visitor-A');
      const key = liveCallDeviceKey(VK, 'visitor-A');

      visitorRevoked(VK);

      expect(() => registry.assertNotRevoked(key)).toThrow(ForbiddenException);
      expect(registry.reservedSlots).toBe(0);
      // The mark does not leak into the next call of that phone.
      expect(registry.reserveVisitor(VK, 'visitor-A')).toBe('ok');
      expect(() => registry.assertNotRevoked(key)).not.toThrow();
    });

    it('revocar un kiosko fijo sigue cortando solo SU llamada (sin cambio)', () => {
      const kiosk1 = makeCall('session-1', 'kiosk-1', null);
      const kiosk10 = makeCall('session-10', 'kiosk-10', null);
      const visitor = makeCall('session-V', VK, 'visitor-A');
      registry.reserveDevice('kiosk-1');
      registry.register(kiosk1);
      registry.reserveDevice('kiosk-10');
      registry.register(kiosk10);
      registry.reserveVisitor(VK, 'visitor-A');
      registry.register(visitor);

      hubRevoked('kiosk-1');

      expect(kiosk1.handleDeviceRevoked).toHaveBeenCalledTimes(1);
      expect(kiosk10.handleDeviceRevoked).not.toHaveBeenCalled();
      expect(visitor.handleDeviceRevoked).not.toHaveBeenCalled();
    });

    it('un listener que falla en una llamada no impide cortar las demás', () => {
      const a = makeCall('session-A', VK, 'visitor-A');
      const b = makeCall('session-B', VK, 'visitor-B');
      a.handleDeviceRevoked.mockImplementation(() => {
        throw new Error('boom');
      });
      for (const call of [a, b]) {
        registry.reserveVisitor(VK, call.visitorId ?? '');
        registry.register(call);
      }

      expect(() => visitorRevoked(VK)).not.toThrow();
      expect(b.handleDeviceRevoked).toHaveBeenCalledTimes(1);
    });
  });

  it('al destruir el módulo cancela las dos suscripciones de revocación', async () => {
    await registry.onModuleDestroy();

    expect(unsubscribeHub).toHaveBeenCalledTimes(1);
    expect(unsubscribeVisitor).toHaveBeenCalledTimes(1);
  });
});
