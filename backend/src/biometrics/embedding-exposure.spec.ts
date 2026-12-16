import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';

const SRC = join(__dirname, '..');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      return name === 'migrations' ? [] : sourceFiles(path);
    }
    return path.endsWith('.ts') && !path.endsWith('.spec.ts') ? [path] : [];
  });
}

const rel = (path: string) => relative(SRC, path).split('\\').join('/');

/**
 * Los vectores del rostro SOLO salen del backend por `GET
 * /workers/face-gallery` (`face-gallery.controller.ts` + `face-gallery.service.ts`).
 * Estos tests recorren el código y fallan si otro archivo toca el vector o si
 * un controlador lo menciona: obligan a revisar a mano cualquier camino nuevo.
 */
describe('arquitectura: el vector del rostro no sale por ningún otro camino', () => {
  /** Archivos de producción autorizados a mencionar `embedding`, con su motivo. */
  const ALLOWED_EMBEDDING_FILES = new Set([
    // Entidad (columna `select: false`).
    'biometrics/entities/face-enrollment.entity.ts',
    // Registro y comparación interna (nunca devuelve el vector).
    'biometrics/biometrics.repository.ts',
    'biometrics/biometrics.service.ts',
    'biometrics/biometrics.constants.ts',
    'biometrics/biometric-purge.ts',
    'biometrics/face-similarity.ts',
    // Aprendizaje desde confirmaciones y galería degradada: el vector entra del
    // manager y se guarda; nunca se devuelve.
    'biometrics/face-camera-learning.repository.ts',
    'biometrics/face-camera-learning.service.ts',
    // Compuerta de identidad: compara vectores en memoria (función pura), no los devuelve.
    'biometrics/face-camera-identity-gate.ts',
    // TTL de los vectores aprendidos: solo ANULA el vector (SET embedding = NULL).
    'privacy/retention-sql.ts',
    'biometrics/face-derived.repository.ts',
    'biometrics/face-derived.service.ts',
    // Galería del worker: el ÚNICO camino de salida.
    'biometrics/face-gallery.service.ts',
    'biometrics/face-identification.repository.ts',
    // Duplicados: compara dentro del servicio, devuelve ids y similitud.
    'biometrics/face-review.repository.ts',
    'biometrics/face-duplicates.ts',
    // Análisis del manager (entra al backend).
    'workers/face-analysis.ts',
    'workers/worker-notifier.service.ts',
    // Exportación: solo comenta que NO lo incluye.
    'privacy/data-export.service.ts',
    // Instantáneas de auditoría: solo comenta que NO lo incluye.
    'audit/audit-snapshots.ts',
    'test-utils/face-fixtures.ts',
  ]);

  const files = sourceFiles(SRC);

  it('ningún controlador menciona el vector (embedding), salvo comentarios del endpoint de la galería', () => {
    const offenders = files
      .filter((file) => file.endsWith('.controller.ts'))
      .filter((file) => /embedding/i.test(readFileSync(file, 'utf8')))
      .map(rel);

    expect(offenders).toEqual([]);
  });

  it('solo los archivos autorizados mencionan `embedding` (si falla: ¿es un camino nuevo de salida del vector?)', () => {
    const mentioning = files
      .filter((file) => /embedding/i.test(readFileSync(file, 'utf8')))
      .map(rel)
      .filter((file) => !ALLOWED_EMBEDDING_FILES.has(file));

    expect(mentioning).toEqual([]);
  });

  it('la galería es el único endpoint que devuelve vectores: ruta GET /workers/face-gallery con llave de servicio con permiso face:gallery y auditada solo con metadatos (sin capturar la respuesta)', () => {
    const controller = readFileSync(
      join(SRC, 'biometrics/face-gallery.controller.ts'),
      'utf8',
    );

    expect(controller).toContain("@Get('face-gallery')");
    expect(controller).toContain('@UseGuards(ServiceApiKeyGuard)');
    expect(controller).toContain("@Header('Cache-Control', 'no-store')");
    expect(controller).toContain('requireServiceKeyFaceGallery');
    expect(controller).toContain('requireServiceKeyOrganizationId');
    // Se audita, pero NUNCA se captura la respuesta (lleva los vectores).
    expect(controller).toContain('@Auditable(');
    expect(controller).toContain('captureResponse: false');
    expect(controller).not.toContain('captureResponse: true');
  });

  it('el módulo de pasos peatonales no lee la tabla de identificaciones (solo la escribe vía el recorder)', () => {
    const offenders = files
      .filter((file) => rel(file).startsWith('pedestrian-passages/'))
      .filter((file) =>
        /face_identifications|FaceIdentification(?!Recorder|Module)/.test(
          readFileSync(file, 'utf8'),
        ),
      )
      .map(rel);

    expect(offenders).toEqual([]);
  });

  it('solo los archivos de biometría y privacidad tocan `face_identifications`', () => {
    const allowed = (file: string) =>
      file.startsWith('biometrics/') ||
      file.startsWith('privacy/') ||
      file.startsWith('migrations/');
    const offenders = files
      .filter((file) =>
        readFileSync(file, 'utf8').includes('face_identifications'),
      )
      .map(rel)
      .filter((file) => !allowed(file));

    expect(offenders).toEqual([]);
  });
});
