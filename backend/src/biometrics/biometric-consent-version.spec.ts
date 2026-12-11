import {
  BIOMETRIC_CONSENT_TEXT,
  BIOMETRIC_CONSENT_TEXT_SHA256,
  BIOMETRIC_CONSENT_TEXT_VERSION,
  consentTextSha256,
} from './biometric-consent-version';

/**
 * Hash del texto de CADA versión publicada. Cambiar el texto sin subir la
 * versión rompe este test; al subirla se AGREGA una entrada (las anteriores no
 * se tocan: quienes aceptaron esa versión firmaron ese texto).
 */
const PUBLISHED_TEXT_HASHES: Readonly<Record<string, string>> = {
  '1.0': '1b20706494773fa94e2318bfdb61c93df8a51f62e410df529d90d3d3b4f83250',
};

describe('texto del consentimiento biométrico', () => {
  it('el hash del texto vigente es el publicado para su versión', () => {
    const published = PUBLISHED_TEXT_HASHES[BIOMETRIC_CONSENT_TEXT_VERSION];
    expect(published).toBeDefined();
    expect(consentTextSha256(BIOMETRIC_CONSENT_TEXT)).toBe(published);
    expect(BIOMETRIC_CONSENT_TEXT_SHA256).toBe(published);
  });

  it('cambiar el texto cambia el hash (sin subir la versión el test anterior falla)', () => {
    expect(consentTextSha256(`${BIOMETRIC_CONSENT_TEXT} `)).not.toBe(
      BIOMETRIC_CONSENT_TEXT_SHA256,
    );
  });

  it('dice lo que la persona debe saber antes de firmar', () => {
    const text = BIOMETRIC_CONSENT_TEXT.toLowerCase();
    for (const fragment of [
      'mi propio rostro',
      'voluntaria',
      'no abre puertas',
      'revocar',
      'se borran',
      'mayor de 18',
    ]) {
      expect(text).toContain(fragment);
    }
  });
});
