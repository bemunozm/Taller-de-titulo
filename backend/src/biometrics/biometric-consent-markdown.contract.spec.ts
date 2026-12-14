import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  BIOMETRIC_CONSENT_TEXT,
  BIOMETRIC_CONSENT_TEXT_VERSION,
} from './biometric-consent-version';
import {
  CONSENT_PLACEHOLDER_SUBSTITUTIONS,
  CONSENT_TOKEN_VALUES,
  convertAcceptedSectionToPlainText,
  extractAcceptedSection,
  findPlaceholders,
  findTokens,
} from './consent-markdown';

/**
 * La página pública (frontend/src/legal/documents/05-...md) y el texto que el
 * backend hace firmar NO pueden divergir: este test convierte la sección
 * "Texto que acepta la persona" y exige igualdad con `BIOMETRIC_CONSENT_TEXT`
 * (salvo las sustituciones de marcadores documentadas).
 */
const DOC_PATH = resolve(
  __dirname,
  '../../../frontend/src/legal/documents/05-autorizacion-tratamiento-biometrico.md',
);

describe('texto del consentimiento biométrico vs documento legal 05', () => {
  it('el documento existe en el repo', () => {
    expect(existsSync(DOC_PATH)).toBe(true);
  });

  const markdown = readFileSync(DOC_PATH, 'utf8');

  it('la versión del encabezado del documento es la vigente del backend', () => {
    const match = /\*\*Versión (\d+\.\d+)/.exec(markdown);
    expect(match?.[1]).toBe(BIOMETRIC_CONSENT_TEXT_VERSION);
  });

  it('la sección aceptada convertida es EXACTAMENTE BIOMETRIC_CONSENT_TEXT', () => {
    expect(convertAcceptedSectionToPlainText(markdown)).toBe(
      BIOMETRIC_CONSENT_TEXT,
    );
  });

  it('excluye las casillas y las notas de revisión legal', () => {
    expect(BIOMETRIC_CONSENT_TEXT).not.toContain('Casillas');
    expect(BIOMETRIC_CONSENT_TEXT).not.toContain('Nota para revisión legal');
    expect(BIOMETRIC_CONSENT_TEXT).not.toContain('Autorizo y continúo');
  });

  it('cada marcador de la sección tiene su sustitución (si se agrega uno, falla)', () => {
    const section = extractAcceptedSection(markdown);
    const placeholders = findPlaceholders(section);
    expect(placeholders.length).toBeGreaterThan(0);
    const covered = CONSENT_PLACEHOLDER_SUBSTITUTIONS.map(
      ([from]) => from,
    ).join('\n');
    for (const placeholder of placeholders) {
      expect(covered).toContain(placeholder);
    }
  });

  it('las sustituciones no se vuelven obsoletas: cada frase original sigue en el documento', () => {
    const plain = extractAcceptedSection(markdown).replace(/\*\*/g, '');
    for (const [from] of CONSENT_PLACEHOLDER_SUBSTITUTIONS) {
      expect(plain).toContain(from);
    }
  });

  it('los tokens {{...}} del documento valen lo que dice el texto firmado (los defaults de la retención)', () => {
    expect(CONSENT_TOKEN_VALUES).toEqual({
      'retention.images': '30',
      'retention.faceInactive': '365',
      'retention.faceConsentEvidence': '365',
      rightsResponseDays: '30',
    });
    for (const token of findTokens(extractAcceptedSection(markdown))) {
      expect(CONSENT_TOKEN_VALUES[token.slice(2, -2)]).toBeDefined();
    }
  });

  describe('convertAcceptedSectionToPlainText', () => {
    const doc = [
      '# Doc',
      '## Texto que acepta la persona',
      '',
      '**Título**',
      '',
      '**1. Uno.** Con *énfasis*.',
      '',
      '- **A:** primero',
      '  - anidado',
      '- segundo',
      '',
      '> **Nota para revisión legal:** fuera',
      '',
      '### Casillas',
      '- [ ] fuera',
    ].join('\n');

    it('título, párrafos, énfasis fuera y listas como • en un solo bloque', () => {
      expect(convertAcceptedSectionToPlainText(doc)).toBe(
        [
          'Título',
          '',
          '1. Uno. Con énfasis.',
          '',
          '• A: primero\n• anidado\n• segundo',
        ].join('\n'),
      );
    });

    it('falla si queda un marcador sin sustitución', () => {
      expect(() =>
        convertAcceptedSectionToPlainText(
          '## Texto que acepta la persona\n\nHola [[NUEVO_CAMPO]]\n',
        ),
      ).toThrow('NUEVO_CAMPO');
    });

    it('falla si no existe la sección', () => {
      expect(() => convertAcceptedSectionToPlainText('# nada')).toThrow();
    });
  });
});
