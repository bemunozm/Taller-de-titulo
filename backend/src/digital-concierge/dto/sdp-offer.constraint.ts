import {
  ValidatorConstraint,
  type ValidatorConstraintInterface,
} from 'class-validator';

/** Tope del SDP offer en bytes (ver `live-voice.dto.ts`). */
const MAX_BYTES = 32 * 1024;

/**
 * SDP offer de WebRTC: texto de hasta 32 KB (en bytes UTF-8) con una sección
 * de audio (`m=audio`). Sin sección de audio OpenAI responde 400
 * `invalid_offer`; se corta antes de llamarla.
 */
@ValidatorConstraint({ name: 'sdpOffer', async: false })
export class SdpOfferConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    return (
      typeof value === 'string' &&
      value.length > 0 &&
      Buffer.byteLength(value, 'utf8') <= MAX_BYTES &&
      /^m=audio /m.test(value)
    );
  }

  defaultMessage(): string {
    return 'sdpOffer debe ser un SDP de hasta 32 KB con una sección m=audio';
  }
}
