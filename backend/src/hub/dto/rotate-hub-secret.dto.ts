import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsOptional } from 'class-validator';

/** Body (opcional) de `POST /hubs/:hubId/rotate-secret`. */
export class RotateHubSecretDto {
  @ApiPropertyOptional({
    description:
      'Confirmación explícita para rotar el secret de un módulo ESP32 sellado (accessType vehicular|pedestrian). El módulo solo puede cambiar su secret por consola serial: si no se reconfigura, queda huérfano (ni siquiera puede bajar un OTA). Sin esto, responde 409.',
  })
  @IsOptional()
  @IsBoolean()
  confirmSealedModule?: boolean;
}
