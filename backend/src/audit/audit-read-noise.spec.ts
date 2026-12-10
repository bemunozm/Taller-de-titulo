import { CamerasController } from '../cameras/cameras.controller';
import { DetectionsController } from '../detections/detections.controller';
import { PedestrianPassagesController } from '../pedestrian-passages/pedestrian-passages.controller';
import { StreamsController } from '../streams/streams.controller';
import {
  AUDITABLE_KEY,
  type AuditableOptions,
} from './decorators/auditable.decorator';
import { AuditAction } from './entities/audit-log.entity';

function auditableOf(
  controller: { prototype: object },
  method: string,
): AuditableOptions | undefined {
  const handler = (controller.prototype as Record<string, unknown>)[method];
  return Reflect.getMetadata(AUDITABLE_KEY, handler as object) as
    | AuditableOptions
    | undefined;
}

/**
 * Menos ruido en la bitácora: Trazabilidad sondea listas, totales y pendientes
 * cada 15 s; esas consultas ya no se auditan. Las lecturas sensibles sí.
 *
 * `listAttempts` es la excepción matizada: sin término de búsqueda no deja
 * rastro (sondeo), pero una BÚSQUEDA por patente sí, desde el handler y con la
 * patente enmascarada (ver `AuditSearchRecorder` y `detections-search-audit.spec.ts`),
 * así que no lleva `@Auditable`.
 */
describe('auditoría de lecturas de detecciones y cámaras', () => {
  it.each([
    'listDetections',
    'listAttempts',
    'attemptStats',
    'listPendingDetections',
  ])('%s (sondeo/listado) NO se audita', (method) => {
    expect(auditableOf(DetectionsController, method)).toBeUndefined();
  });

  it.each([
    [
      DetectionsController,
      'getPlateCrop',
      'Consulta del recorte de una patente',
    ],
    [
      DetectionsController,
      'getPlateFrame',
      'Consulta del cuadro completo de una detección',
    ],
    [DetectionsController, 'getAttempt', 'Consulta de un intento de acceso'],
    [
      PedestrianPassagesController,
      'getPassageFace',
      'Consulta del recorte del rostro de un paso peatonal',
    ],
    [CamerasController, 'getSource', 'URL de origen de la cámara consultada'],
  ] as const)(
    '%s.%s (lectura sensible) SIGUE auditada',
    (controller, method, description) => {
      expect(auditableOf(controller, method)).toMatchObject({
        action: AuditAction.READ,
        description,
      });
    },
  );

  it('la visualización de una cámara (WHEP) sigue auditada', () => {
    const audited = Object.getOwnPropertyNames(StreamsController.prototype)
      .map((name) => auditableOf(StreamsController, name))
      .filter((options): options is AuditableOptions => options !== undefined);

    expect(audited).toHaveLength(1);
    expect(audited[0]).toMatchObject({
      action: AuditAction.READ,
      entityType: 'Stream',
    });
  });

  it('las acciones sobre una detección (responder, revisar anomalía) siguen auditadas', () => {
    expect(
      auditableOf(DetectionsController, 'respondToPendingDetection'),
    ).toMatchObject({ action: AuditAction.UPDATE });
  });
});
