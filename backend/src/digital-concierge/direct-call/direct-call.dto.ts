import { ApiProperty } from '@nestjs/swagger';
import { IsString, IsUUID, Validate } from 'class-validator';
import {
  ValidatorConstraint,
  type ValidatorConstraintInterface,
} from 'class-validator';

/** Maximum size of a WHIP/WHEP offer of the direct call (same as the voice). */
export const MAX_DIRECT_CALL_SDP_BYTES = 32 * 1024;

/**
 * Offer of the direct call: UTF-8 text up to 32 KB with exactly what an audio
 * call needs: at least one `m=audio` section and NO video or data sections
 * (the call is audio only; the camera of the access is out of scope).
 */
@ValidatorConstraint({ name: 'directCallSdpOffer', async: false })
export class DirectCallSdpOfferConstraint
  implements ValidatorConstraintInterface
{
  validate(value: unknown): boolean {
    return (
      typeof value === 'string' &&
      value.length > 0 &&
      Buffer.byteLength(value, 'utf8') <= MAX_DIRECT_CALL_SDP_BYTES &&
      value.startsWith('v=0') &&
      /^m=audio /m.test(value) &&
      !/^m=(?!audio )/m.test(value)
    );
  }

  defaultMessage(): string {
    return 'offer debe ser un SDP de hasta 32 KB solo con audio (m=audio)';
  }
}

/** Body of `POST .../direct-call/whip` and `.../direct-call/whep`. */
export class DirectCallSignalingDto {
  @ApiProperty({
    description: 'Id de la llamada directa (lo entrega el evento ringing)',
    format: 'uuid',
  })
  @IsUUID('4')
  callId: string;

  @ApiProperty({
    description:
      'Oferta SDP del navegador (application/sdp), solo audio, hasta 32 KB, con los candidatos ICE ya reunidos (sin trickle)',
  })
  @IsString()
  @Validate(DirectCallSdpOfferConstraint)
  offer: string;
}

/** Answer of WHIP/WHEP. */
export class DirectCallSignalingResponseDto {
  @ApiProperty({ description: 'Respuesta SDP de MediaMTX' })
  answer: string;
}
