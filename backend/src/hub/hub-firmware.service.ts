import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, type KeyObject } from 'node:crypto';
import { createReadStream, type ReadStream } from 'node:fs';
import { lstat, open, realpath, type FileHandle } from 'node:fs/promises';
import type { Stats } from 'node:fs';
import { join, sep } from 'node:path';
import {
  HUB_FIRMWARE_PUBLIC_KEYS_ENV,
  HUB_OTA_SIGNATURE_FILE_MAX_BYTES,
  parseFirmwarePublicKeys,
  parseOtaSignature,
  verifyOtaSignature,
} from './hub-firmware-signature';

/** Directorio (env) con los binarios de firmware de los módulos ESP32. */
export const HUB_FIRMWARE_DIR_ENV = 'HUB_FIRMWARE_DIR';

/** Nombre permitido de un binario: `gate-module-<semver>.bin` (sin separadores de ruta). */
export const HUB_FIRMWARE_FILE_PATTERN =
  /^gate-module-\d{1,6}\.\d{1,6}\.\d{1,6}\.bin$/;

/** Versión permitida para ordenar un OTA (semver estricto `X.Y.Z`). */
export const HUB_FIRMWARE_VERSION_PATTERN = /^\d{1,6}\.\d{1,6}\.\d{1,6}$/;

/**
 * Tamaño del binario admitido: los slots OTA del firmware miden 0x1E0000
 * (1.966.080 bytes); uno mayor no cabe y uno menor a 100 KiB no es un firmware
 * real.
 */
export const HUB_FIRMWARE_MAX_BYTES = 0x1e0000;
export const HUB_FIRMWARE_MIN_BYTES = 100 * 1024;

/** Binario de firmware resuelto y verificado. */
export interface HubFirmwareInfo {
  file: string;
  path: string;
  size: number;
  sha256: string;
}

/** Resultado de leer el `.sig` que acompaña a un binario. */
export type HubFirmwareSignatureResult =
  | { status: 'ok'; signature: string }
  | { status: 'missing' }
  | { status: 'invalid' };

/**
 * Preparación de una orden OTA: binario + firma, y si la firma se verificó
 * contra las claves públicas del servidor (`verified: false` = no hay claves
 * configuradas: solo se validó el formato).
 */
export type HubOtaPreparation =
  | { status: 'not_found' }
  | { status: 'size_invalid' }
  | { status: 'signature_missing' }
  | { status: 'signature_malformed' }
  | { status: 'signature_rejected' }
  | {
      status: 'ok';
      info: HubFirmwareInfo;
      signature: string;
      verified: boolean;
    };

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
  private publicKeysCache: {
    raw: string | undefined;
    keys: KeyObject[];
  } | null = null;

  constructor(private readonly config: ConfigService) {}

  /**
   * Binario + firma de una versión, listo para `hub:ota`. Si hay claves
   * públicas (`HUB_FIRMWARE_PUBLIC_KEYS`) la firma debe verificar contra
   * alguna: se evita mandar al módulo un OTA que va a rechazar. Sin claves,
   * solo se valida el formato y queda un warning.
   */
  async prepareOta(version: string): Promise<HubOtaPreparation> {
    const info = await this.resolve(firmwareFileForVersion(version));
    if (!info) {
      return { status: 'not_found' };
    }
    if (
      info.size > HUB_FIRMWARE_MAX_BYTES ||
      info.size < HUB_FIRMWARE_MIN_BYTES
    ) {
      return { status: 'size_invalid' };
    }
    const result = await this.readSignature(info);
    if (result.status === 'missing') {
      return { status: 'signature_missing' };
    }
    if (result.status === 'invalid') {
      return { status: 'signature_malformed' };
    }

    const keys = this.publicKeys();
    if (keys.length === 0) {
      this.logger.warn(
        `OTA ${version} sin verificar la firma: ${HUB_FIRMWARE_PUBLIC_KEYS_ENV} no está definida (solo se validó el formato). Defínela en producción.`,
      );
      return {
        status: 'ok',
        info,
        signature: result.signature,
        verified: false,
      };
    }
    if (!verifyOtaSignature(keys, version, info.sha256, result.signature)) {
      return { status: 'signature_rejected' };
    }
    return {
      status: 'ok',
      info,
      signature: result.signature,
      verified: true,
    };
  }

  /** Claves públicas configuradas (parseadas una vez por valor de la env). */
  private publicKeys(): KeyObject[] {
    const raw = this.config.get<string>(HUB_FIRMWARE_PUBLIC_KEYS_ENV);
    const cached = this.publicKeysCache;
    if (cached && cached.raw === raw) {
      return cached.keys;
    }
    const keys = parseFirmwarePublicKeys(raw);
    this.publicKeysCache = { raw, keys };
    return keys;
  }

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
      const stats = await this.regularFileInside(dir, path);
      if (!stats) {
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

  /**
   * Para la descarga: igual que `resolve` pero con los MISMOS límites de
   * tamaño que `prepareOta` (100 KiB a 0x1E0000): un binario fuera de rango no
   * es un firmware que el módulo pueda instalar.
   */
  async resolveForDownload(file: string): Promise<HubFirmwareInfo | null> {
    const info = await this.resolve(file);
    if (
      !info ||
      info.size > HUB_FIRMWARE_MAX_BYTES ||
      info.size < HUB_FIRMWARE_MIN_BYTES
    ) {
      return null;
    }
    return info;
  }

  /**
   * `Stats` del archivo si es un archivo REGULAR (`lstat`: un symlink, un
   * directorio o cualquier otra cosa se rechaza) y su ruta real queda dentro
   * del directorio de firmware (`realpath`). `null` si no existe o no cumple.
   */
  private async regularFileInside(
    dir: string,
    path: string,
  ): Promise<Stats | null> {
    let stats: Stats;
    try {
      stats = await lstat(path);
    } catch (error) {
      if (isNotFound(error)) {
        return null;
      }
      throw error;
    }
    if (!stats.isFile()) {
      this.logger.warn(
        `Firmware ${path} rechazado: no es un archivo regular (¿symlink?)`,
      );
      return null;
    }
    const [realRoot, realFile] = await Promise.all([
      realpath(dir),
      realpath(path),
    ]);
    if (!realFile.startsWith(realRoot + sep)) {
      this.logger.warn(`Firmware ${path} rechazado: queda fuera de ${dir}`);
      return null;
    }
    return stats;
  }

  /**
   * Lee `<binario>.sig` (una línea con el base64 de la firma ECDSA P-256 DER).
   * Solo lo consume la orden OTA: la descarga del binario no lo sirve (su
   * nombre no cumple `HUB_FIRMWARE_FILE_PATTERN`).
   */
  async readSignature(
    info: HubFirmwareInfo,
  ): Promise<HubFirmwareSignatureResult> {
    const dir = this.config.get<string>(HUB_FIRMWARE_DIR_ENV);
    const sigPath = `${info.path}.sig`;
    const sigStats = dir ? await this.regularFileInside(dir, sigPath) : null;
    if (!sigStats) {
      // Inexistente, symlink o fuera del directorio: no hay firma utilizable.
      return { status: 'missing' };
    }
    let handle: FileHandle;
    try {
      handle = await open(sigPath, 'r');
    } catch (error) {
      if (isNotFound(error)) {
        return { status: 'missing' };
      }
      this.logger.error(
        `No se pudo leer la firma de ${info.file}: ${error instanceof Error ? error.message : String(error)}`,
      );
      throw error;
    }
    try {
      const buffer = Buffer.alloc(HUB_OTA_SIGNATURE_FILE_MAX_BYTES + 1);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      if (bytesRead > HUB_OTA_SIGNATURE_FILE_MAX_BYTES) {
        return { status: 'invalid' };
      }
      const signature = parseOtaSignature(
        buffer.subarray(0, bytesRead).toString('utf8'),
      );
      return signature ? { status: 'ok', signature } : { status: 'invalid' };
    } finally {
      await handle.close();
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
