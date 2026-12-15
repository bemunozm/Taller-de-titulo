import { ApiProperty } from '@nestjs/swagger';
import { Expose } from 'class-transformer';
import { IsIn, IsString } from 'class-validator';
import { STREAM_QUALITIES, type StreamQuality } from './whep-offer.dto';

export class WhepAnswerDto {
  @ApiProperty({
    description: 'Respuesta SDP enviada por el gateway de medios (MediaMTX)',
  })
  @Expose()
  @IsString({ message: 'La respuesta debe ser una cadena de texto' })
  answer: string;

  @ApiProperty({
    description:
      'Calidad realmente servida (puede ser main aunque se pidiera sub)',
    enum: STREAM_QUALITIES,
  })
  @Expose()
  @IsIn(STREAM_QUALITIES)
  quality: StreamQuality;
}
