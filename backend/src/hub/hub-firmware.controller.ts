import {
  Controller,
  Get,
  NotFoundException,
  Param,
  Res,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { HubAuthGuard } from './guards/hub-auth.guard';
import { HubFirmwareService } from './hub-firmware.service';

/**
 * Descarga de firmware OTA por el propio hub (módulos ESP32). Credenciales de
 * MÁQUINA (`HubAuthGuard`: X-Hub-Id / X-Hub-Secret), no sesión humana: por eso
 * vive aparte de `HubController`. La ruta `hubs/firmware/:file` tiene un
 * segmento más que `GET hubs/:hubId`, así que no se solapan.
 */
@ApiTags('Hubs (Fase 1)')
@UseGuards(HubAuthGuard)
@Controller('hubs/firmware')
export class HubFirmwareController {
  constructor(private readonly firmware: HubFirmwareService) {}

  @Get(':file')
  @ApiOperation({
    summary: 'Descargar un binario de firmware OTA (credenciales del hub)',
  })
  @ApiResponse({
    status: 200,
    description: 'Binario (X-Firmware-Sha256 en el header)',
  })
  @ApiResponse({
    status: 404,
    description: 'Archivo inexistente o nombre inválido',
  })
  async download(
    @Param('file') file: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const info = await this.firmware.resolve(file);
    if (!info) {
      throw new NotFoundException('Firmware no encontrado');
    }
    res.setHeader('X-Firmware-Sha256', info.sha256);
    return new StreamableFile(this.firmware.open(info), {
      type: 'application/octet-stream',
      length: info.size,
    });
  }
}
