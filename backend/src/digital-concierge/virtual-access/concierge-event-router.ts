import { Injectable } from '@nestjs/common';
import { HubGateway, type VisitorResponsePayload } from '../../hub/hub.gateway';
import type { LiveVoiceEvent } from '../dto/live-voice.dto';
import { VisitorGateway, type VisitorEventTarget } from './visitor.gateway';

/** A device of the condominium (fixed kiosk or physical hub) on the `/hub` socket. */
export interface HubEventTarget {
  kind: 'hub';
  hubId: string | null;
  organizationId: string | null;
}

/** Owner of a concierge call: who receives its real-time events. */
export type ConciergeEventTarget = HubEventTarget | VisitorEventTarget;

/** What the router needs from a `ConciergeSession` to find its owner. */
export interface ConciergeSessionOwner {
  sessionId: string;
  hubId: string | null;
  organizationId: string | null;
  visitorId?: string | null;
}

/**
 * Owner of a session: a visitor's phone when the session carries a
 * `visitorId`, the device that started it otherwise.
 */
export function conciergeEventTargetOf(
  session: Pick<
    ConciergeSessionOwner,
    'hubId' | 'organizationId' | 'visitorId'
  >,
): ConciergeEventTarget {
  if (session.visitorId && session.hubId) {
    return {
      kind: 'visitor',
      hubId: session.hubId,
      visitorId: session.visitorId,
      organizationId: session.organizationId,
    };
  }
  return {
    kind: 'hub',
    hubId: session.hubId,
    organizationId: session.organizationId,
  };
}

/**
 * Delivers the events of a concierge call to its owner and to nobody else:
 *  - `hub`: the `/hub` socket of the device, through `HubGateway` exactly as
 *    before (same arguments: the fixed kiosk path does not change);
 *  - `visitor`: the `/visitor` room of that phone, through `VisitorGateway`.
 * A visitor call never reaches `/hub` and a device call never reaches
 * `/visitor`. Singleton, no request-scoped dependencies.
 */
@Injectable()
export class ConciergeEventRouter {
  constructor(
    private readonly hubGateway: HubGateway,
    private readonly visitorGateway: VisitorGateway,
  ) {}

  /** `concierge:voice_event`. @returns `true` if it was delivered. */
  sendVoiceEvent(target: ConciergeEventTarget, event: LiveVoiceEvent): boolean {
    if (target.kind === 'visitor') {
      return this.visitorGateway.sendVoiceEvent(target, event);
    }
    return this.hubGateway.sendVoiceEvent(
      { hubId: target.hubId, organizationId: target.organizationId },
      event,
    );
  }

  /** `visitor:response:<sessionId>`. @returns `true` if it was delivered. */
  sendVisitorResponse<T extends ConciergeSessionOwner>(
    session: T,
    payload: Omit<VisitorResponsePayload, 'sessionId'>,
  ): boolean {
    const target = conciergeEventTargetOf(session);
    if (target.kind === 'visitor') {
      return this.visitorGateway.sendVisitorResponse(
        target,
        session.sessionId,
        payload,
      );
    }
    // Same object the callers passed before: `HubGateway` reads `sessionId`,
    // `hubId` and `organizationId` from it.
    return this.hubGateway.sendVisitorResponse(session, payload);
  }
}
