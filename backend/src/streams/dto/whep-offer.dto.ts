import { ApiProperty } from '@nestjs/swagger';
import {
  IsString,
  IsNotEmpty,
  IsIn,
  IsOptional,
  MaxLength,
} from 'class-validator';

/** Calidad del stream: `main` (HD, el mount) o `sub` (sub-stream, `<mount>__sub`). */
export const STREAM_QUALITIES = ['main', 'sub'] as const;
export type StreamQuality = (typeof STREAM_QUALITIES)[number];

export class WhepOfferDto {
  @ApiProperty({
    description:
      "Identificador o ruta de la cámara (mountPath) o su UUID. Ej: 'live/cam1' o '56cf34a5-...'.",
    example: 'live/cam1',
  })
  @IsString({ message: 'El mountPath debe ser una cadena de texto' })
  @IsNotEmpty({ message: 'El mountPath es obligatorio' })
  @MaxLength(256, {
    message: 'El mountPath no puede exceder los 256 caracteres',
  })
  cameraMount: string;
  @ApiProperty({
    description: 'Oferta SDP como cadena (application/sdp)',
  })
  @IsString({ message: 'La oferta SDP debe ser una cadena de texto' })
  @IsNotEmpty({ message: 'La oferta SDP es obligatoria' })
  // SDP puede ser grande; pero limitamos a 200_000 chars por seguridad
  @MaxLength(200000, {
    message: 'La oferta SDP no puede exceder los 200,000 caracteres',
  })
  offer: string;

  @ApiProperty({
    description:
      "Calidad pedida. 'sub' usa el sub-stream si la cámara lo tiene y, si no, cae a 'main' sin error. La respuesta indica la calidad realmente servida.",
    enum: STREAM_QUALITIES,
    default: 'main',
    required: false,
  })
  @IsOptional()
  @IsIn(STREAM_QUALITIES, {
    message: "La calidad debe ser 'main' o 'sub'",
  })
  quality?: StreamQuality;
}
