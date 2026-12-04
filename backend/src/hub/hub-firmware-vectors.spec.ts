import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  parseFirmwarePublicKeys,
  parseOtaSignature,
  verifyOtaSignature,
} from './hub-firmware-signature';

/**
 * Vector compartido con el firmware: si el formato del mensaje firmado deriva
 * entre `edge/gate-module` y `hub-firmware-signature.ts`, estos tests se
 * rompen. Solo LEE los archivos del firmware.
 */
const GATE_MODULE_DIR = join(
  __dirname,
  '..',
  '..',
  '..',
  'edge',
  'gate-module',
);

interface OtaTestVector {
  publicKeyHex: string;
  version: string;
  sha256: string;
  message: string;
  signature: string;
}

function readVector(): OtaTestVector {
  return JSON.parse(
    readFileSync(
      join(GATE_MODULE_DIR, 'tools', 'ota-test-vector.json'),
      'utf8',
    ),
  ) as OtaTestVector;
}

/** Vector del autotest de arranque del firmware (`ota_selftest_vector.h`), legible desde Node. */
function readSelftestVector(): {
  publicKeyHex: string;
  version: string;
  sha256: string;
  valid: string;
  invalid: string;
} {
  const header = readFileSync(
    join(GATE_MODULE_DIR, 'ota_selftest_vector.h'),
    'utf8',
  );
  const bytes = /SELFTEST_PUBKEY\[65\] = \{([^}]*)\}/.exec(header)?.[1] ?? '';
  const publicKeyHex = [...bytes.matchAll(/0x([0-9a-fA-F]{2})/g)]
    .map((m) => m[1])
    .join('');
  const text = (name: string): string =>
    new RegExp(`${name}\\[\\] = "([^"]*)"`).exec(header)?.[1] ?? '';
  return {
    publicKeyHex,
    version: text('SELFTEST_VERSION'),
    sha256: text('SELFTEST_SHA256'),
    valid: text('SELFTEST_SIGNATURE_VALID'),
    invalid: text('SELFTEST_SIGNATURE_INVALID'),
  };
}

describe('vector de firma compartido con el firmware (tools/ota-test-vector.json)', () => {
  const vector = readVector();
  const keys = parseFirmwarePublicKeys(vector.publicKeyHex);

  it('el mensaje del vector tiene el formato que arma el backend', () => {
    expect(vector.message).toBe(
      `vigilia-gate-ota-v1\n${vector.version}\n${vector.sha256}`,
    );
  });

  it('el backend acepta la firma del vector con su clave pública', () => {
    expect(parseOtaSignature(vector.signature)).toBe(vector.signature);
    expect(
      verifyOtaSignature(keys, vector.version, vector.sha256, vector.signature),
    ).toBe(true);
  });

  it('rechaza una versión alterada', () => {
    expect(
      verifyOtaSignature(keys, '1.1.1', vector.sha256, vector.signature),
    ).toBe(false);
  });

  it('rechaza un sha256 alterado', () => {
    const altered = `${vector.sha256.slice(0, -1)}0`;

    expect(
      verifyOtaSignature(keys, vector.version, altered, vector.signature),
    ).toBe(false);
  });
});

describe('vector del autotest de arranque del firmware (ota_selftest_vector.h)', () => {
  const vector = readSelftestVector();
  const keys = parseFirmwarePublicKeys(vector.publicKeyHex);

  it('se pudo leer completo', () => {
    expect(vector.publicKeyHex).toHaveLength(130);
    expect(vector.version).not.toBe('');
    expect(vector.sha256).toHaveLength(64);
  });

  it('la firma válida verifica y la firma "inválida" (otro digest) se rechaza', () => {
    expect(
      verifyOtaSignature(keys, vector.version, vector.sha256, vector.valid),
    ).toBe(true);
    expect(
      verifyOtaSignature(keys, vector.version, vector.sha256, vector.invalid),
    ).toBe(false);
  });

  it('una versión o un sha256 alterados no verifican', () => {
    expect(verifyOtaSignature(keys, '0.0.2', vector.sha256, vector.valid)).toBe(
      false,
    );
    expect(
      verifyOtaSignature(keys, vector.version, 'ff'.repeat(32), vector.valid),
    ).toBe(false);
  });
});
