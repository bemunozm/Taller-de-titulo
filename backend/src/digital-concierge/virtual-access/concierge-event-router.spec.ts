import type { HubGateway } from '../../hub/hub.gateway';
import type { LiveVoiceEvent } from '../dto/live-voice.dto';
import {
  ConciergeEventRouter,
  conciergeEventTargetOf,
} from './concierge-event-router';
import type { VisitorGateway } from './visitor.gateway';

/**
 * Typed destination of the call events: a device on `/hub` or a visitor's
 * phone on `/visitor`, never both. The fixed kiosk path keeps the exact
 * arguments `HubGateway` received before the router existed.
 */
describe('ConciergeEventRouter', () => {
  const ORG = '11111111-1111-4111-8111-111111111111';
  const EVENT: LiveVoiceEvent = {
    type: 'call_ended',
    sessionId: 'session-1',
    reason: 'closed',
  };

  let hubGateway: { sendVoiceEvent: jest.Mock; sendVisitorResponse: jest.Mock };
  let visitorGateway: {
    sendVoiceEvent: jest.Mock;
    sendVisitorResponse: jest.Mock;
  };
  let router: ConciergeEventRouter;

  beforeEach(() => {
    hubGateway = {
      sendVoiceEvent: jest.fn().mockReturnValue(true),
      sendVisitorResponse: jest.fn().mockReturnValue(true),
    };
    visitorGateway = {
      sendVoiceEvent: jest.fn().mockReturnValue(true),
      sendVisitorResponse: jest.fn().mockReturnValue(true),
    };
    router = new ConciergeEventRouter(
      hubGateway as unknown as HubGateway,
      visitorGateway as unknown as VisitorGateway,
    );
  });

  describe('conciergeEventTargetOf', () => {
    it('sesión de dispositivo (sin visitorId) -> hub', () => {
      expect(
        conciergeEventTargetOf({ hubId: 'kiosk-1', organizationId: ORG }),
      ).toEqual({ kind: 'hub', hubId: 'kiosk-1', organizationId: ORG });
      expect(
        conciergeEventTargetOf({
          hubId: 'kiosk-1',
          organizationId: ORG,
          visitorId: null,
        }),
      ).toEqual({ kind: 'hub', hubId: 'kiosk-1', organizationId: ORG });
    });

    it('sesión de visitante -> visitor (hub + visitorId)', () => {
      expect(
        conciergeEventTargetOf({
          hubId: 'vk-1',
          organizationId: ORG,
          visitorId: 'visitor-A',
        }),
      ).toEqual({
        kind: 'visitor',
        hubId: 'vk-1',
        visitorId: 'visitor-A',
        organizationId: ORG,
      });
    });

    it('visitorId sin hub -> hub sin dueño (no se entrega a nadie)', () => {
      expect(
        conciergeEventTargetOf({
          hubId: null,
          organizationId: ORG,
          visitorId: 'visitor-A',
        }),
      ).toEqual({ kind: 'hub', hubId: null, organizationId: ORG });
    });
  });

  describe('concierge:voice_event', () => {
    it('destino hub: HubGateway con { hubId, organizationId } y nada a /visitor', () => {
      const delivered = router.sendVoiceEvent(
        { kind: 'hub', hubId: 'kiosk-1', organizationId: ORG },
        EVENT,
      );

      expect(delivered).toBe(true);
      expect(hubGateway.sendVoiceEvent).toHaveBeenCalledWith(
        { hubId: 'kiosk-1', organizationId: ORG },
        EVENT,
      );
      expect(visitorGateway.sendVoiceEvent).not.toHaveBeenCalled();
    });

    it('destino visitante: VisitorGateway con el destino completo y nada a /hub', () => {
      hubGateway.sendVoiceEvent.mockReturnValue(true);
      visitorGateway.sendVoiceEvent.mockReturnValue(false);
      const target = {
        kind: 'visitor' as const,
        hubId: 'vk-1',
        visitorId: 'visitor-A',
        organizationId: ORG,
      };

      const delivered = router.sendVoiceEvent(target, EVENT);

      expect(delivered).toBe(false);
      expect(visitorGateway.sendVoiceEvent).toHaveBeenCalledWith(target, EVENT);
      expect(hubGateway.sendVoiceEvent).not.toHaveBeenCalled();
    });
  });

  describe('visitor:response:<sessionId>', () => {
    const payload = {
      approved: true,
      entryRegistered: true,
      timestamp: new Date(),
    };

    it('sesión de dispositivo: HubGateway recibe el MISMO objeto de sesión que antes', () => {
      const session = {
        sessionId: 'session-1',
        hubId: 'kiosk-1',
        organizationId: ORG,
        visitorId: null,
        status: 'active',
      };

      router.sendVisitorResponse(session, payload);

      expect(hubGateway.sendVisitorResponse).toHaveBeenCalledTimes(1);
      const [forwarded] = hubGateway.sendVisitorResponse.mock
        .calls as unknown[][];
      expect(forwarded[0]).toBe(session);
      expect(forwarded[1]).toBe(payload);
      expect(visitorGateway.sendVisitorResponse).not.toHaveBeenCalled();
    });

    it('sesión de visitante: solo a /visitor, al dueño (hub + visitorId)', () => {
      router.sendVisitorResponse(
        {
          sessionId: 'session-2',
          hubId: 'vk-1',
          organizationId: ORG,
          visitorId: 'visitor-A',
        },
        payload,
      );

      expect(visitorGateway.sendVisitorResponse).toHaveBeenCalledWith(
        {
          kind: 'visitor',
          hubId: 'vk-1',
          visitorId: 'visitor-A',
          organizationId: ORG,
        },
        'session-2',
        payload,
      );
      expect(hubGateway.sendVisitorResponse).not.toHaveBeenCalled();
    });
  });
});
