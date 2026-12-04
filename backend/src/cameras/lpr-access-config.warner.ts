import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Camera } from './entities/camera.entity';
import { isRegisterOnly } from './lpr-settings';

/** Cuántas cámaras se nombran como máximo en el aviso. */
const MAX_LISTED = 20;

/**
 * Aviso al arrancar (sin migración, por decisión): desde el cambio fail-closed,
 * una cámara con LPR habilitado que no tenga `lprSettings.action = 'access'`
 * EXPLÍCITO solo registra y nunca abre el portón. Al desplegar sobre datos
 * existentes conviene saber cuáles cámaras quedaron así por defecto. Una línea,
 * con el conteo y hasta 20 nombres/ids de cámara (nada personal). Nunca
 * bloquea el arranque.
 */
@Injectable()
export class LprAccessConfigWarner implements OnApplicationBootstrap {
  private readonly logger = new Logger(LprAccessConfigWarner.name);

  constructor(
    @InjectRepository(Camera)
    private readonly cameraRepository: Repository<Camera>,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.warnAboutRegisterOnlyCameras();
  }

  /** @returns cuántas cámaras con LPR solo registran (`null` si falló la consulta). */
  async warnAboutRegisterOnlyCameras(): Promise<number | null> {
    try {
      const cameras = await this.cameraRepository.find({
        where: { enableLpr: true },
        select: { id: true, name: true, lprSettings: true },
      });
      const registerOnly = cameras.filter((camera) =>
        isRegisterOnly(camera.lprSettings),
      );
      if (registerOnly.length > 0) {
        const listed = registerOnly
          .slice(0, MAX_LISTED)
          .map((camera) => `${camera.name} (${camera.id})`)
          .join(', ');
        const more =
          registerOnly.length > MAX_LISTED
            ? ` y ${registerOnly.length - MAX_LISTED} más`
            : '';
        this.logger.warn(
          `${registerOnly.length} cámara(s) con LPR sin lprSettings.action='access' explícito: solo registran y NO abren el portón. ` +
            `Marca a propósito las que deben abrir (PATCH /cameras/:id/lpr-settings { action: 'access' }): ${listed}${more}`,
        );
      }
      return registerOnly.length;
    } catch (error) {
      this.logger.error(
        'No se pudo revisar la configuración de acceso de las cámaras LPR',
        error instanceof Error ? error.stack : String(error),
      );
      return null;
    }
  }
}
