import { ApiProperty } from '@nestjs/swagger';
import { IsString, Matches } from 'class-validator';
import { HUB_FIRMWARE_VERSION_PATTERN } from '../hub-firmware.service';

/** Body de `POST /hubs/:hubId/ota`. */
export class HubOtaDto {
  @ApiProperty({
    description:
      'Versión del firmware a instalar (semver X.Y.Z); debe existir gate-module-<version>.bin en HUB_FIRMWARE_DIR',
    example: '1.2.0',
  })
  @IsString()
  @Matches(HUB_FIRMWARE_VERSION_PATTERN, {
    message: 'version debe tener el formato X.Y.Z (semver)',
  })
  version: string;
}
