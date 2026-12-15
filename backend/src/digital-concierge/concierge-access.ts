import { VisitType } from '../visits/entities/visit.entity';
import type { DoorAccessType } from '../hub/hub-access-type';
import type { ConciergeSession } from './entities/concierge-session.entity';

/**
 * Which access a concierge request opens when the resident approves it
 * (every channel: fixed kiosk, printed QR, physical intercom). ONE rule, here:
 *
 *  - vehicular (gate) if the visitor said they come by vehicle
 *    (`arrivesByVehicle === true`, even if the plate they gave was rejected by
 *    format) or a valid plate was saved;
 *  - pedestrian (door) otherwise, including when it is unknown.
 *
 * The request (`Visit.type`) is created with this type and the approval opens
 * the access of that type (`DigitalConciergeService.emitDoorOpen`), so
 * traceability, LPR and the opening always agree.
 */
export function conciergeVisitType(
  session: Pick<ConciergeSession, 'vehiclePlate' | 'arrivesByVehicle'>,
): VisitType {
  return session.arrivesByVehicle === true || Boolean(session.vehiclePlate)
    ? VisitType.VEHICULAR
    : VisitType.PEDESTRIAN;
}

/** Access a visit of this type opens: the gate for vehicular, the door otherwise. */
export function accessForVisitType(
  type: VisitType | null | undefined,
): DoorAccessType {
  return type === VisitType.VEHICULAR ? 'vehicular' : 'pedestrian';
}
