import { HubController } from './hub.controller';
import type { HubsService } from './hub.service';
import type { CreateHubDto } from './dto/create-hub.dto';
import { HubType } from './entities/hub.entity';

/** Lo que `HubController` deja en `req.auditNewValue` para `AuditInterceptor`: nunca un secreto. */
describe('HubController: auditoría de los endpoints de gestión (S4)', () => {
  const KNOWN =
    'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90';
  let service: Record<
    'provision' | 'pushOta' | 'update' | 'rotateSecret',
    jest.Mock
  >;
  let controller: HubController;
  let req: { auditNewValue?: unknown };

  beforeEach(() => {
    service = {
      provision: jest.fn(),
      pushOta: jest.fn(),
      update: jest.fn(),
      rotateSecret: jest.fn(),
    };
    controller = new HubController(service as unknown as HubsService);
    req = {};
  });

  it('crear con secreto provisto: { hubId, type, accessType, secretProvided: true } y sin el secreto', async () => {
    service.provision.mockResolvedValue({
      hub: { type: HubType.PHYSICAL_HUB, accessType: 'vehicular' },
    });

    const result = await controller.provision(
      { hubId: 'gate-A', hubSecret: KNOWN } as CreateHubDto,
      req,
    );

    expect(req.auditNewValue).toEqual({
      hubId: 'gate-A',
      type: HubType.PHYSICAL_HUB,
      accessType: 'vehicular',
      secretProvided: true,
    });
    expect(JSON.stringify(req.auditNewValue)).not.toContain(KNOWN);
    expect(JSON.stringify(result)).not.toContain(KNOWN);
  });

  it('crear sin secreto (generado): secretProvided false y sin el secreto generado', async () => {
    service.provision.mockResolvedValue({
      hub: { type: HubType.WEB_KIOSK },
      secret: 'generado-en-claro',
    });

    await controller.provision({ hubId: 'k-1' } as CreateHubDto, req);

    expect(req.auditNewValue).toMatchObject({
      hubId: 'k-1',
      secretProvided: false,
    });
    expect(JSON.stringify(req.auditNewValue)).not.toContain(
      'generado-en-claro',
    );
  });

  it('OTA: { hubId, version, sha256, signatureVerified } y la respuesta es el payload', async () => {
    const payload = {
      version: '1.2.0',
      file: 'f',
      sha256: 'ab'.repeat(32),
      size: 1,
      signature: 'sig',
    };
    service.pushOta.mockResolvedValue({ payload, signatureVerified: true });

    const result = await controller.pushOta(
      'gate-A',
      { version: '1.2.0' },
      req,
    );

    expect(req.auditNewValue).toEqual({
      hubId: 'gate-A',
      version: '1.2.0',
      sha256: payload.sha256,
      signatureVerified: true,
    });
    expect(result).toBe(payload);
  });

  it('rotar secret: { hubId, forcedSealedModule } sin el secreto nuevo', async () => {
    service.rotateSecret.mockResolvedValue({
      hub: {},
      secret: 'nuevo-secreto',
      forcedSealedModule: true,
    });

    const result = await controller.rotateSecret(
      'gate-A',
      { confirmSealedModule: true },
      req,
    );

    expect(req.auditNewValue).toEqual({
      hubId: 'gate-A',
      forcedSealedModule: true,
    });
    expect(JSON.stringify(req.auditNewValue)).not.toContain('nuevo-secreto');
    expect(result).toEqual({ hub: {}, secret: 'nuevo-secreto' });
  });

  it('actualizar: deja los cambios enviados (sin secretos) y queda auditado', async () => {
    service.update.mockResolvedValue({ hubId: 'gate-A' });

    await controller.update(
      'gate-A',
      { active: false, accessType: 'pedestrian' },
      req,
    );

    expect(req.auditNewValue).toEqual({
      hubId: 'gate-A',
      changes: { active: false, accessType: 'pedestrian' },
    });
  });
});
