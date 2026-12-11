import { RETENTION_PERIODS } from '../config/env.validation';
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
  // '1.0' se corrigió SIN subir la versión porque nadie la había aceptado (la
  // función nunca se encendió en ningún ambiente). Desde el primer despliegue con
  // la función encendida este hash NO se toca: un cambio de texto = versión nueva.
  '1.0': '2757822ca52160ab2d74a5cf8afc897e64f5fb461a2a764cc360a50a6223b0e1',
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

  it('no afirma lo que no es cierto: hoy solo se registra, se revoca desde Mi perfil y la caducidad es por actividad registrada', () => {
    const text = BIOMETRIC_CONSENT_TEXT;
    expect(text).toContain('hoy mi rostro solo se registra');
    expect(text).toContain('se habilitará más adelante');
    expect(text).toContain('desde Mi perfil, en Reconocimiento en el acceso');
    expect(text).toContain('sin actividad registrada');
    // La pantalla del asistente de bienvenida no puede revocar.
    expect(text).not.toContain('esta misma pantalla');
    // No promete que el código del rostro sea irreversible.
    expect(text).not.toContain('no se puede convertir');
  });

  it('el plazo de inactividad que dice el texto es el default de la retención', () => {
    expect(
      RETENTION_PERIODS.RETENTION_BIOMETRICS_INACTIVE_DAYS.defaultDays,
    ).toBe(365);
    expect(BIOMETRIC_CONSENT_TEXT).toContain('365 días');
  });
});
