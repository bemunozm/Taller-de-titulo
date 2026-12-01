import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'node:crypto';
import { createReadStream, type ReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';

/** Directorio (env) con los binarios de firmware de los módulos ESP32. */
export const HUB_FIRMWARE_DIR_ENV = 'HUB_FIRMWARE_DIR';

/** Nombre permitido de un binario: `gate-module-<semver>.bin` (sin separadores de ruta). */
export const HUB_FIRMWARE_FILE_PATTERN =
  /^gate-module-\d{1,6}\.\d{1,6}\.\d{1,6}\.bin$/;

/** Versión permitida para ordenar un OTA (semver estricto `X.Y.Z`). */
export const HUB_FIRMWARE_VERSION_PATTERN = /^\d{1,6}\.\d{1,6}\.\d{1,6}$/;

/** Binario de firmware resuelto y verificado. */
export interface HubFirmwareInfo {
  file: string;
  path: string;
  size: number;
  sha256: string;
}

interface CachedDigest {
  mtimeMs: number;
  size: number;
  sha256: string;
}

export function firmwareFileForVersion(version: string): string {
  return `gate-module-${version}.bin`;
}

/**
 * Resuelve los binarios de firmware OTA desde `HUB_FIRMWARE_DIR`. El nombre
 * solo puede ser `gate-module-X.Y.Z.bin` (regex estricta: no hay forma de
 * salir del directorio). El sha256 se calcula al leer y se cachea por
 * `mtime` + tamaño.
 */
@Injectable()
export class HubFirmwareService {
  private readonly logger = new Logger(HubFirmwareService.name);
  private readonly digests = new Map<string, CachedDigest>();

  constructor(private readonly config: ConfigService) {}

  /** @returns el firmware, o `null` si no hay directorio, el nombre es inválido o no existe. */
  async resolve(file: string): Promise<HubFirmwareInfo | null> {
    if (!HUB_FIRMWARE_FILE_PATTERN.test(file)) {
      return null;
    }
    const dir = this.config.get<string>(HUB_FIRMWARE_DIR_ENV);
    if (!dir) {
      return null;
    }
    const path = join(dir, file);
    try {
      const stats = await stat(path);
      if (!stats.isFile()) {
        return null;
      }
      const cached = this.digests.get(path);
      if (
        cached &&
        cached.mtimeMs === stats.mtimeMs &&
        cached.size === stats.size
      ) {
        return { file, path, size: stats.size, sha256: cached.sha256 };
      }
      const sha256 = await sha256OfFile(path);
      this.digests.set(path, {
        mtimeMs: stats.mtimeMs,
        size: stats.size,
        sha256,
      });
      return { file, path, size: stats.size, sha256 };
    } catch (error) {
      if (isNotFound(error)) {
        return null;
      }
      this.logger.error(
        `No se pudo leer el firmware ${file}: ${error instanceof Error ? error.message : String(error)}`,
      );
      throw error;
    }
  }

  open(info: HubFirmwareInfo): ReadStream {
    return createReadStream(info.path);
  }
}

function isNotFound(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error.code === 'ENOENT' || error.code === 'ENOTDIR')
  );
}

function sha256OfFile(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    createReadStream(path)
      .on('error', reject)
      .on('data', (chunk) => hash.update(chunk))
      .on('end', () => resolve(hash.digest('hex')));
  });
}
