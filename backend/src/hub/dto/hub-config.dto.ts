import { ApiProperty } from '@nestjs/swagger';
import { IsInt, Max, Min } from 'class-validator';

/** Rango admitido de la duración del pulso del relé (ms). */
export const HUB_PULSE_MS_MIN = 100;
export const HUB_PULSE_MS_MAX = 1000;

/** Body de `POST /hubs/:hubId/config`. */
export class HubConfigDto {
  @ApiProperty({
    description: 'Duración del pulso del relé del módulo, en milisegundos',
    minimum: HUB_PULSE_MS_MIN,
    maximum: HUB_PULSE_MS_MAX,
    example: 500,
  })
  @IsInt()
  @Min(HUB_PULSE_MS_MIN)
  @Max(HUB_PULSE_MS_MAX)
  pulseMs: number;
}
