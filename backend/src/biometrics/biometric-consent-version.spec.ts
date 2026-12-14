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
  // '1.0' nadie la aceptó (la función nunca se encendió en ningún ambiente);
  // se conserva su hash. Estos hashes NO se tocan: un cambio de texto = versión nueva.
  '1.0': '49e5509840cb27ccfd16a0cba2baf5960c6f0e5f558fc30b3ec0721b341836cc',
  // '1.1' la aceptaron usuarios reales.
  '1.1': 'b9d97fe59d8fc7a194244dc21c450b45b8411a07c0665ae31deaa09f5517534c',
  // '2.0' (Ley 21.719): sale del documento legal 05 del frontend.
  '2.0': '033a8ee7257a1a09f1b812791231f119778a086a344368c78939727992b2bcf1',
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

  it('la versión vigente es la 2.0', () => {
    expect(BIOMETRIC_CONSENT_TEXT_VERSION).toBe('2.0');
  });

  it('dice lo que la persona debe saber antes de firmar', () => {
    const text = BIOMETRIC_CONSENT_TEXT.toLowerCase();
    for (const fragment of [
      'mi propio rostro',
      'es voluntario',
      'no abre puertas ni portones',
      'revocarla cuando quiera',
      'se borran de inmediato',
      'mayor de 18',
      'dato sensible (biométrico)',
    ]) {
      expect(text).toContain(fragment);
    }
  });

  it('dice la verdad de la identificación en sombra: modo de prueba, no decide nada, solo lo ve la administración y no guarda a quién se parecía quien no es reconocido', () => {
    const text = BIOMETRIC_CONSENT_TEXT;
    expect(text).toContain('Reconocerme en el acceso, en modo de prueba');
    expect(text).toContain(
      'el resultado no abre puertas ni portones, no avisa a nadie y no decide nada sobre mí',
    );
    expect(text).toContain('Un administrador puede confirmar a mano');
    expect(text).toContain('no queda a qué residente se parecía');
    expect(text).toContain('junto con la foto del paso');
    expect(text).toContain(
      'Los conserjes, los guardias y los demás residentes no ven nada de esto',
    );
  });

  it('2.0 dice quién trata los datos, la detección de duplicados, el soporte, los servidores en la UE y los derechos', () => {
    const text = BIOMETRIC_CONSENT_TEXT;
    expect(text).toContain('1. Quién trata mis datos.');
    expect(text).toContain('Responsable:');
    expect(text).toContain('Encargado:');
    expect(text).toContain('Detectar registros duplicados');
    expect(text).toContain('el soporte del encargado');
    expect(text).toContain('netcup GmbH en Alemania (Unión Europea)');
    expect(text).toContain('Agencia de Protección de Datos Personales');
  });

  it('no deja marcadores [[...]] ni énfasis de markdown sin resolver', () => {
    expect(BIOMETRIC_CONSENT_TEXT).not.toMatch(/\[\[|\]\]|\*\*/);
  });

  it('no afirma lo que no es cierto: se revoca desde Mi perfil y la caducidad es por actividad registrada', () => {
    const text = BIOMETRIC_CONSENT_TEXT;
    expect(text).toContain('Mi perfil → Reconocimiento en el acceso');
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
