import { ephemeralOtaKey } from '../test-utils/ota-signing';
import {
  buildOtaSigningMessage,
  firmwarePublicKeysIssue,
  HUB_OTA_SIGNATURE_MAX_DER_BYTES,
  parseFirmwarePublicKeys,
  parseOtaSignature,
  verifyOtaSignature,
} from './hub-firmware-signature';

const SHA = 'ab'.repeat(32);

describe('buildOtaSigningMessage', () => {
  it('es "vigilia-gate-ota-v1\\n<version>\\n<sha256 minúsculas>" en ASCII, sin salto final', () => {
    expect(buildOtaSigningMessage('1.2.3', SHA.toUpperCase()).toString()).toBe(
      `vigilia-gate-ota-v1\n1.2.3\n${SHA}`,
    );
  });
});

describe('parseOtaSignature', () => {
  const { signManifest } = ephemeralOtaKey();

  it('acepta una firma real (con o sin salto de línea final)', () => {
    const signature = signManifest('1.2.3', SHA);

    expect(parseOtaSignature(signature)).toBe(signature);
    expect(parseOtaSignature(`${signature}\n`)).toBe(signature);
    expect(parseOtaSignature(`  ${signature}\r\n`)).toBe(signature);
  });

  it.each([
    ['vacía', ''],
    ['solo espacios', '  \n'],
    ['no es base64', 'esto no es base64!!'],
    ['base64 url-safe', '-_-_-_-_'],
    ['varias líneas', 'MEUCIQ==\nMEUCIQ=='],
    ['demasiado corta', 'MAA='],
    ['no es una SEQUENCE DER', Buffer.alloc(70, 1).toString('base64')],
    [
      'más de 72 bytes',
      Buffer.concat([
        Buffer.from([0x30, 0x4f]),
        Buffer.alloc(HUB_OTA_SIGNATURE_MAX_DER_BYTES - 1, 1),
      ]).toString('base64'),
    ],
    [
      'largo DER incoherente',
      Buffer.concat([Buffer.from([0x30, 0x10]), Buffer.alloc(68, 1)]).toString(
        'base64',
      ),
    ],
  ])('rechaza una firma %s', (_case, raw) => {
    expect(parseOtaSignature(raw)).toBeNull();
  });
});

describe('claves públicas', () => {
  it('firmwarePublicKeysIssue: válida, mal formada y punto fuera de la curva', () => {
    const { publicKeyHex } = ephemeralOtaKey();

    expect(firmwarePublicKeysIssue(publicKeyHex)).toBeNull();
    expect(
      firmwarePublicKeysIssue(`${publicKeyHex}, ${publicKeyHex}`),
    ).toBeNull();
    expect(firmwarePublicKeysIssue('1234')).toMatch(/130 caracteres/);
    expect(firmwarePublicKeysIssue(`${publicKeyHex},`)).toMatch(/vacío/);
    expect(firmwarePublicKeysIssue(`04${'ab'.repeat(64)}`)).toMatch(/curva/);
  });

  it('parseFirmwarePublicKeys: sin valor -> sin claves', () => {
    expect(parseFirmwarePublicKeys(undefined)).toEqual([]);
    expect(parseFirmwarePublicKeys('  ')).toEqual([]);
  });
});

describe('verifyOtaSignature', () => {
  it('verifica la firma del manifiesto contra cualquiera de las claves', () => {
    const a = ephemeralOtaKey();
    const b = ephemeralOtaKey();
    const keys = parseFirmwarePublicKeys(`${a.publicKeyHex},${b.publicKeyHex}`);

    expect(
      verifyOtaSignature(keys, '1.2.3', SHA, a.signManifest('1.2.3', SHA)),
    ).toBe(true);
    expect(
      verifyOtaSignature(keys, '1.2.3', SHA, b.signManifest('1.2.3', SHA)),
    ).toBe(true);
  });

  it('rechaza una firma de otra versión, de otro hash o de otra clave', () => {
    const a = ephemeralOtaKey();
    const stranger = ephemeralOtaKey();
    const keys = parseFirmwarePublicKeys(a.publicKeyHex);
    const signature = a.signManifest('1.2.3', SHA);

    expect(verifyOtaSignature(keys, '1.2.4', SHA, signature)).toBe(false);
    expect(verifyOtaSignature(keys, '1.2.3', 'cd'.repeat(32), signature)).toBe(
      false,
    );
    expect(
      verifyOtaSignature(
        keys,
        '1.2.3',
        SHA,
        stranger.signManifest('1.2.3', SHA),
      ),
    ).toBe(false);
  });

  it('una firma basura no lanza: devuelve false', () => {
    const keys = parseFirmwarePublicKeys(ephemeralOtaKey().publicKeyHex);

    expect(verifyOtaSignature(keys, '1.2.3', SHA, 'AAAA')).toBe(false);
  });
});
