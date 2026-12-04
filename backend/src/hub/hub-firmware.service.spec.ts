import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { createHash } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ephemeralOtaKey } from '../test-utils/ota-signing';
import {
  HUB_FIRMWARE_MAX_BYTES,
  HUB_FIRMWARE_MIN_BYTES,
  HubFirmwareService,
} from './hub-firmware.service';

describe('HubFirmwareService.prepareOta (firma del OTA)', () => {
  const VERSION = '1.2.0';
  const FILE = `gate-module-${VERSION}.bin`;
  const BINARY = Buffer.alloc(HUB_FIRMWARE_MIN_BYTES + 1, 7);
  const SHA = createHash('sha256').update(BINARY).digest('hex');

  let dir: string;
  let publicKeys: string | undefined;
  let warn: jest.SpyInstance;
  let service: HubFirmwareService;

  beforeEach(() => {
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    dir = mkdtempSync(join(tmpdir(), 'hub-fw-sig-'));
    writeFileSync(join(dir, FILE), BINARY);
    publicKeys = undefined;
    const config = {
      get: (key: string): string | undefined => {
        if (key === 'HUB_FIRMWARE_DIR') {
          return dir;
        }
        return key === 'HUB_FIRMWARE_PUBLIC_KEYS' ? publicKeys : undefined;
      },
    } as unknown as ConfigService;
    service = new HubFirmwareService(config);
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    jest.restoreAllMocks();
  });

  function writeSig(content: string, version = VERSION): void {
    writeFileSync(join(dir, `gate-module-${version}.bin.sig`), content);
  }

  it('firma válida contra la clave configurada: ok y verificada', async () => {
    const key = ephemeralOtaKey();
    publicKeys = key.publicKeyHex;
    const signature = key.signManifest(VERSION, SHA);
    writeSig(`${signature}\n`);

    const prepared = await service.prepareOta(VERSION);

    expect(prepared).toMatchObject({
      status: 'ok',
      signature,
      verified: true,
    });
    expect(prepared.status === 'ok' && prepared.info.sha256).toBe(SHA);
  });

  it('acepta cualquiera de varias claves configuradas', async () => {
    const other = ephemeralOtaKey();
    const key = ephemeralOtaKey();
    publicKeys = `${other.publicKeyHex}, ${key.publicKeyHex}`;
    writeSig(key.signManifest(VERSION, SHA));

    await expect(service.prepareOta(VERSION)).resolves.toMatchObject({
      status: 'ok',
      verified: true,
    });
  });

  it('firma inválida (de otra clave): signature_rejected', async () => {
    publicKeys = ephemeralOtaKey().publicKeyHex;
    writeSig(ephemeralOtaKey().signManifest(VERSION, SHA));

    await expect(service.prepareOta(VERSION)).resolves.toEqual({
      status: 'signature_rejected',
    });
  });

  it('firma de OTRA versión: signature_rejected', async () => {
    const key = ephemeralOtaKey();
    publicKeys = key.publicKeyHex;
    writeSig(key.signManifest('1.1.0', SHA));

    await expect(service.prepareOta(VERSION)).resolves.toEqual({
      status: 'signature_rejected',
    });
  });

  it('firma de otro contenido (sha256 distinto): signature_rejected', async () => {
    const key = ephemeralOtaKey();
    publicKeys = key.publicKeyHex;
    writeSig(key.signManifest(VERSION, 'cd'.repeat(32)));

    await expect(service.prepareOta(VERSION)).resolves.toEqual({
      status: 'signature_rejected',
    });
  });

  it('sin archivo .sig: signature_missing', async () => {
    publicKeys = ephemeralOtaKey().publicKeyHex;

    await expect(service.prepareOta(VERSION)).resolves.toEqual({
      status: 'signature_missing',
    });
  });

  it.each([
    ['vacío', ''],
    ['no es base64', 'no-es-base64!!'],
    ['no es DER', Buffer.alloc(70, 9).toString('base64')],
    ['demasiado grande', 'A'.repeat(5000)],
  ])('.sig %s: signature_malformed', async (_case, content) => {
    writeSig(content);

    await expect(service.prepareOta(VERSION)).resolves.toEqual({
      status: 'signature_malformed',
    });
  });

  it('sin claves configuradas: valida solo el formato, deja un warning y no verifica', async () => {
    const signature = ephemeralOtaKey().signManifest(VERSION, SHA);
    writeSig(signature);

    const prepared = await service.prepareOta(VERSION);

    expect(prepared).toMatchObject({ status: 'ok', verified: false });
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('HUB_FIRMWARE_PUBLIC_KEYS'),
    );
  });

  it('tamaño: menos de 100 KiB o más que el slot OTA (0x1E0000) -> size_invalid', async () => {
    const key = ephemeralOtaKey();
    publicKeys = key.publicKeyHex;
    writeFileSync(
      join(dir, 'gate-module-1.0.0.bin'),
      Buffer.alloc(HUB_FIRMWARE_MIN_BYTES - 1),
    );
    writeFileSync(
      join(dir, 'gate-module-3.0.0.bin'),
      Buffer.alloc(HUB_FIRMWARE_MAX_BYTES + 1),
    );
    writeFileSync(
      join(dir, 'gate-module-2.0.0.bin'),
      Buffer.alloc(HUB_FIRMWARE_MAX_BYTES),
    );
    expect(HUB_FIRMWARE_MAX_BYTES).toBe(1_966_080);

    await expect(service.prepareOta('1.0.0')).resolves.toEqual({
      status: 'size_invalid',
    });
    await expect(service.prepareOta('3.0.0')).resolves.toEqual({
      status: 'size_invalid',
    });
    // El tope exacto cabe (aquí falla después, por la firma que falta).
    await expect(service.prepareOta('2.0.0')).resolves.toEqual({
      status: 'signature_missing',
    });
  });

  it('binario inexistente: not_found', async () => {
    await expect(service.prepareOta('9.9.9')).resolves.toEqual({
      status: 'not_found',
    });
  });

  it('la firma NO se sirve por la descarga: el .sig no pasa el patrón de nombre', async () => {
    writeSig(ephemeralOtaKey().signManifest(VERSION, SHA));

    await expect(service.resolve(`${FILE}.sig`)).resolves.toBeNull();
  });
});

describe('HubFirmwareService: archivos regulares dentro del directorio (S4)', () => {
  const VERSION = '1.2.0';
  const FILE = `gate-module-${VERSION}.bin`;
  let dir: string;
  let outside: string;
  let warn: jest.SpyInstance;
  let service: HubFirmwareService;

  /** Crea un symlink; en Windows sin permiso devuelve `false` (el test se omite). */
  function trySymlink(target: string, path: string): boolean {
    try {
      symlinkSync(target, path);
      return true;
    } catch {
      return false;
    }
  }

  beforeEach(() => {
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    dir = mkdtempSync(join(tmpdir(), 'hub-fw-dir-'));
    outside = mkdtempSync(join(tmpdir(), 'hub-fw-out-'));
    service = new HubFirmwareService({
      get: (key: string): string | undefined =>
        key === 'HUB_FIRMWARE_DIR' ? dir : undefined,
    } as unknown as ConfigService);
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
    warn.mockRestore();
  });

  it('un binario regular dentro del directorio se resuelve', async () => {
    writeFileSync(join(dir, FILE), Buffer.alloc(HUB_FIRMWARE_MIN_BYTES + 1));

    await expect(service.resolve(FILE)).resolves.toMatchObject({ file: FILE });
  });

  it('un symlink al .bin (aunque apunte a un archivo válido de fuera) se rechaza', async () => {
    const real = join(outside, 'real.bin');
    writeFileSync(real, Buffer.alloc(HUB_FIRMWARE_MIN_BYTES + 1));
    if (!trySymlink(real, join(dir, FILE))) {
      return; // sin permiso para crear symlinks en este entorno
    }

    await expect(service.resolve(FILE)).resolves.toBeNull();
    expect(warn).toHaveBeenCalled();
  });

  it('un directorio con nombre de binario se rechaza', async () => {
    mkdirSync(join(dir, FILE));

    await expect(service.resolve(FILE)).resolves.toBeNull();
  });

  it('un symlink en el .sig se trata como firma inexistente', async () => {
    const key = ephemeralOtaKey();
    const binary = Buffer.alloc(HUB_FIRMWARE_MIN_BYTES + 1, 5);
    writeFileSync(join(dir, FILE), binary);
    const sha = createHash('sha256').update(binary).digest('hex');
    const realSig = join(outside, 'sig.txt');
    writeFileSync(realSig, key.signManifest(VERSION, sha));
    if (!trySymlink(realSig, join(dir, `${FILE}.sig`))) {
      return;
    }

    await expect(service.prepareOta(VERSION)).resolves.toEqual({
      status: 'signature_missing',
    });
  });

  it('resolveForDownload aplica los mismos límites de tamaño que prepareOta', async () => {
    writeFileSync(
      join(dir, 'gate-module-0.0.1.bin'),
      Buffer.alloc(HUB_FIRMWARE_MIN_BYTES - 1),
    );
    writeFileSync(
      join(dir, 'gate-module-0.0.2.bin'),
      Buffer.alloc(HUB_FIRMWARE_MIN_BYTES),
    );
    writeFileSync(
      join(dir, 'gate-module-0.0.3.bin'),
      Buffer.alloc(HUB_FIRMWARE_MAX_BYTES + 1),
    );

    await expect(
      service.resolveForDownload('gate-module-0.0.1.bin'),
    ).resolves.toBeNull();
    await expect(
      service.resolveForDownload('gate-module-0.0.2.bin'),
    ).resolves.not.toBeNull();
    await expect(
      service.resolveForDownload('gate-module-0.0.3.bin'),
    ).resolves.toBeNull();
  });
});
