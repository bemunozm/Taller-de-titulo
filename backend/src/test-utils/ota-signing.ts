import { generateKeyPairSync, sign } from 'node:crypto';
import { buildOtaSigningMessage } from '../hub/hub-firmware-signature';

/**
 * Par de claves P-256 EFÍMERO para tests de OTA firmado: la clave pública en
 * hex de 130 caracteres (como `HUB_FIRMWARE_PUBLIC_KEYS`) y una función que
 * firma el manifiesto como lo haría el fabricante del firmware.
 */
export function ephemeralOtaKey(): {
  publicKeyHex: string;
  signManifest: (version: string, sha256: string) => string;
} {
  const { publicKey, privateKey } = generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
  });
  const jwk = publicKey.export({ format: 'jwk' });
  const publicKeyHex = `04${Buffer.from(jwk.x ?? '', 'base64url').toString('hex')}${Buffer.from(jwk.y ?? '', 'base64url').toString('hex')}`;
  return {
    publicKeyHex,
    signManifest: (version, sha256) =>
      sign('sha256', buildOtaSigningMessage(version, sha256), {
        key: privateKey,
        dsaEncoding: 'der',
      }).toString('base64'),
  };
}
