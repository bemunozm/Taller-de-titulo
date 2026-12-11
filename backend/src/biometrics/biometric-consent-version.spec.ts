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
  '1.1': 'b9d97fe59d8fc7a194244dc21c450b45b8411a07c0665ae31deaa09f5517534c',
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

  it('dice la verdad de la identificación en sombra: se compara, solo lo ve la administración, no decide nada y no guarda a quién se parecía quien no es reconocido', () => {
    const text = BIOMETRIC_CONSENT_TEXT;
    expect(text).toContain(
      'se compara con el de las personas que cruzan el acceso peatonal',
    );
    expect(text).toContain('solo lo ve la administración');
    expect(text).toContain('no lo ven los conserjes ni otros residentes');
    expect(text).toContain(
      'no abre puertas ni portones ni decide nada por sí solo',
    );
    expect(text).toContain('Un administrador puede confirmar a mano');
    expect(text).toContain('no se guarda a qué residente se parecía');
    expect(text).toContain('junto con la foto del paso');
    // Ya no es verdad que el rostro solo se registre.
    expect(text).not.toContain('todavía no se usa para reconocerme');
  });

  it('1.1 dice lo que la 1.0 callaba: soporte, duplicados, plazo real, bitácora, borrado al revocar y servidores', () => {
    const text = BIOMETRIC_CONSENT_TEXT;
    expect(BIOMETRIC_CONSENT_TEXT_VERSION).toBe('1.1');
    expect(text).toContain('por razones de soporte');
    expect(text).toContain('equipo que opera la plataforma');
    expect(text).toContain('detectar registros duplicados');
    expect(text).toContain(
      'plazo de conservación de imágenes de mi condominio',
    );
    expect(text).toContain(
      'bitácora de auditoría de quién la hizo, sin mi identidad',
    );
    expect(text).toContain('se borran los resultados asociados a mí');
    expect(text).toContain('fuera de Chile, en la Unión Europea');
  });

  it('no afirma lo que no es cierto: se revoca desde Mi perfil y la caducidad es por actividad registrada', () => {
    const text = BIOMETRIC_CONSENT_TEXT;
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
