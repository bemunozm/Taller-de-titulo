import type { ConfigService } from '@nestjs/config';
import {
  compareConsentVersions,
  faceCameraLearningMinConsentVersion,
  faceCameraLearningMinSimilarity,
  isFaceCameraLearningEnabled,
} from './face-enrollment-flag';

const config = (values: Record<string, string | undefined>) =>
  ({ get: (name: string) => values[name] }) as unknown as ConfigService;

describe('interruptores del aprendizaje de cámara', () => {
  it('FACE_CAMERA_LEARNING_ENABLED es false por defecto (decisión legal pendiente)', () => {
    expect(isFaceCameraLearningEnabled(config({}))).toBe(false);
    expect(
      isFaceCameraLearningEnabled(config({ FACE_CAMERA_LEARNING_ENABLED: '' })),
    ).toBe(false);
    expect(
      isFaceCameraLearningEnabled(
        config({ FACE_CAMERA_LEARNING_ENABLED: 'true' }),
      ),
    ).toBe(true);
  });

  it('la versión mínima del consentimiento es 2.0 salvo configuración', () => {
    expect(faceCameraLearningMinConsentVersion(config({}))).toBe('2.0');
    expect(
      faceCameraLearningMinConsentVersion(
        config({ FACE_CAMERA_LEARNING_MIN_CONSENT_VERSION: ' 2.1 ' }),
      ),
    ).toBe('2.1');
  });

  it('la similitud mínima es 0.30 por defecto y cae al default si el valor es inválido', () => {
    expect(faceCameraLearningMinSimilarity(config({}))).toBe(0.3);
    expect(
      faceCameraLearningMinSimilarity(
        config({ FACE_CAMERA_LEARNING_MIN_SIMILARITY: '0.45' }),
      ),
    ).toBe(0.45);
    for (const bad of ['x', '2', '-1']) {
      expect(
        faceCameraLearningMinSimilarity(
          config({ FACE_CAMERA_LEARNING_MIN_SIMILARITY: bad }),
        ),
      ).toBe(0.3);
    }
  });

  it('compareConsentVersions compara numéricamente por partes', () => {
    expect(compareConsentVersions('2.0', '2.0')).toBe(0);
    expect(compareConsentVersions('2.1', '2.0')).toBeGreaterThan(0);
    expect(compareConsentVersions('2.10', '2.9')).toBeGreaterThan(0);
    expect(compareConsentVersions('1.1', '2.0')).toBeLessThan(0);
    expect(compareConsentVersions('2', '2.0')).toBe(0);
  });
});
