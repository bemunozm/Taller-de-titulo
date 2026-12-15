import type { ConfigService } from '@nestjs/config';
import { HttpException } from '@nestjs/common';
import { FaceAnalysisLimiter } from './face-analysis-limiter';

function limiter(max?: string): FaceAnalysisLimiter {
  return new FaceAnalysisLimiter({
    get: (name: string) =>
      name === 'FACE_ANALYSIS_MAX_CONCURRENT' ? max : undefined,
  } as unknown as ConfigService);
}

function codeOf(error: unknown): unknown {
  return error instanceof HttpException
    ? (error.getResponse() as { code?: unknown }).code
    : undefined;
}

describe('FaceAnalysisLimiter', () => {
  it('un solo registro en curso por persona: el segundo es 429 FACE_IN_PROGRESS', () => {
    const l = limiter();
    const release = l.acquireUser('u1');
    let caught: unknown;
    try {
      l.acquireUser('u1');
    } catch (error) {
      caught = error;
    }
    expect((caught as HttpException).getStatus()).toBe(429);
    expect(codeOf(caught)).toBe('FACE_IN_PROGRESS');
    // Otra persona no se ve afectada.
    expect(() => l.acquireUser('u2')()).not.toThrow();
    release();
    expect(() => l.acquireUser('u1')()).not.toThrow();
  });

  it('liberar dos veces no libera un cupo ajeno', () => {
    const l = limiter('1');
    const release = l.acquireGlobal();
    release();
    const second = l.acquireGlobal();
    release(); // el viejo ya estaba liberado: no debe abrir cupo
    expect(() => l.acquireGlobal()).toThrow(HttpException);
    second();
  });

  it('tope global (default 2): el tercero es 429 FACE_BUSY y al liberar vuelve a haber cupo', () => {
    const l = limiter();
    expect(l.maxConcurrent).toBe(2);
    const r1 = l.acquireGlobal();
    const r2 = l.acquireGlobal();
    let caught: unknown;
    try {
      l.acquireGlobal();
    } catch (error) {
      caught = error;
    }
    expect((caught as HttpException).getStatus()).toBe(429);
    expect(codeOf(caught)).toBe('FACE_BUSY');
    r1();
    expect(() => l.acquireGlobal()).not.toThrow();
    r2();
  });

  it('FACE_ANALYSIS_MAX_CONCURRENT configura el tope; un valor inválido cae al default', () => {
    expect(limiter('5').maxConcurrent).toBe(5);
    expect(limiter('0').maxConcurrent).toBe(2);
    expect(limiter('abc').maxConcurrent).toBe(2);
  });
});
