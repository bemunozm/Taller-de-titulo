import { NotFoundException } from '@nestjs/common';
import {
  captureNewValue,
  captureOldValue,
  type AuditCaptureRequest,
} from './audit-capture';
import { cameraAuditSnapshot } from './audit-snapshots';

describe('captureOldValue / captureNewValue', () => {
  it('deja la instantánea en request.oldValue / request.auditNewValue', async () => {
    const request: AuditCaptureRequest = {};

    await captureOldValue(
      request,
      () => Promise.resolve({ id: 'c1', name: 'Antes', secret: 'x' }),
      cameraAuditSnapshot,
    );
    await captureNewValue(
      request,
      () => Promise.resolve({ id: 'c1', name: 'Después' }),
      cameraAuditSnapshot,
    );

    expect(request.oldValue).toEqual({ id: 'c1', name: 'Antes' });
    expect(request.auditNewValue).toEqual({ id: 'c1', name: 'Después' });
  });

  it('si la carga falla (404, BD) NO lanza: la operación real responde el error', async () => {
    const request: AuditCaptureRequest = {};

    await expect(
      captureOldValue(
        request,
        () => Promise.reject(new NotFoundException('no existe')),
        cameraAuditSnapshot,
      ),
    ).resolves.toBeUndefined();
    await expect(
      captureNewValue(
        request,
        () => Promise.reject(new Error('conexión caída')),
        cameraAuditSnapshot,
      ),
    ).resolves.toBeUndefined();

    expect(request).toEqual({});
  });

  it('si la instantánea no aplica (null) deja el valor sin fijar', async () => {
    const request: AuditCaptureRequest = {};

    await captureOldValue(
      request,
      () => Promise.resolve(null),
      cameraAuditSnapshot,
    );

    expect(request.oldValue).toBeUndefined();
  });
});
