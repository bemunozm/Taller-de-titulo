import { redactPersonalData } from '../common/privacy/pii-redaction';
import {
  cameraGuardianToggleAuditSnapshot,
  cameraGuardianZonesAuditSnapshot,
  cameraLprSettingsAuditSnapshot,
  cameraLprToggleAuditSnapshot,
  cameraPassageLineAuditSnapshot,
  cameraGuardianFaceAuditSnapshot,
  hubChangesAuditSnapshot,
} from './audit-snapshots';

const SOURCE_URL = 'rtsp://admin:s3cret@10.0.0.5/stream';

/** La cámara cargada de la BD (con la URL cifrada y listas grandes). */
const entity = {
  id: 'cam-1',
  name: 'Portón 1',
  organizationId: 'org-1',
  encryptedSourceUrl: SOURCE_URL,
  active: true,
  enableLpr: false,
  enableGuardian: true,
  guardianZones: [
    {
      type: 'loitering',
      loiterSeconds: 30,
      points: [
        { x: 0.1, y: 0.1 },
        { x: 0.9, y: 0.1 },
        { x: 0.5, y: 0.9 },
      ],
    },
    { type: 'intrusion', points: [{ x: 0, y: 0 }] },
  ],
  guardianPassageLine: {
    from: { x: 0.3, y: 0.6 },
    to: { x: 0.7, y: 0.6 },
    exitSide: 'left',
  },
  lprSettings: {
    action: 'register',
    direction: 'both',
    detectorImgsz: 1920,
    sampleFps: 4,
    confirmReads: 2,
    plateRotationDeg: 5,
    emitOn: 'lineCrossing',
    zone: [[{ x: 0.1, y: 0.1 }], [{ x: 0.2, y: 0.2 }]],
    directionLine: {
      from: { x: 0.1, y: 0.5 },
      to: { x: 0.9, y: 0.5 },
      exitSide: 'right',
    },
    crop: { minWidth: 40, maxWidth: null, minRatio: 1.5, maxRatio: 6 },
  },
};

describe('instantáneas acotadas de cámara', () => {
  it('lectura de patentes: entidad y respuesta tienen la misma forma', () => {
    const response = { id: 'cam-1', name: 'Portón 1', enableLpr: true };
    expect(cameraLprToggleAuditSnapshot(entity)).toEqual({
      id: 'cam-1',
      name: 'Portón 1',
      enableLpr: false,
    });
    expect(Object.keys(cameraLprToggleAuditSnapshot(response) ?? {})).toEqual(
      Object.keys(cameraLprToggleAuditSnapshot(entity) ?? {}),
    );
  });

  it('Guardián: solo id, nombre y bandera', () => {
    expect(cameraGuardianToggleAuditSnapshot(entity)).toEqual({
      id: 'cam-1',
      name: 'Portón 1',
      enableGuardian: true,
    });
  });

  it('zonas: cantidad y tipos ordenados, sin puntos', () => {
    const snapshot = cameraGuardianZonesAuditSnapshot(entity);
    expect(snapshot).toEqual({
      id: 'cam-1',
      name: 'Portón 1',
      zoneCount: 2,
      zoneTypes: ['intrusion', 'loitering'],
    });
    // La respuesta del endpoint (`{ id, name, guardianZones }`) da lo mismo.
    expect(
      cameraGuardianZonesAuditSnapshot({
        id: 'cam-1',
        name: 'Portón 1',
        guardianZones: entity.guardianZones,
      }),
    ).toEqual(snapshot);
    expect(JSON.stringify(snapshot)).not.toContain('0.9');
  });

  it('zonas: sin zonas (null) es cero; formato legacy (solo puntos) es intrusion; sin dato se omite', () => {
    expect(
      cameraGuardianZonesAuditSnapshot({
        id: 'c',
        name: 'n',
        guardianZones: null,
      }),
    ).toMatchObject({ zoneCount: 0, zoneTypes: [] });
    expect(
      cameraGuardianZonesAuditSnapshot({
        id: 'c',
        name: 'n',
        guardianZones: [[{ x: 0, y: 0 }]],
      }),
    ).toMatchObject({ zoneCount: 1, zoneTypes: ['intrusion'] });
    expect(cameraGuardianZonesAuditSnapshot({ id: 'c', name: 'n' })).toEqual({
      id: 'c',
      name: 'n',
    });
  });

  it('línea de paso: si hay y de qué lado sale; null = sin línea', () => {
    expect(cameraPassageLineAuditSnapshot(entity)).toEqual({
      id: 'cam-1',
      name: 'Portón 1',
      hasPassageLine: true,
      passageLineExitSide: 'left',
    });
    expect(
      cameraPassageLineAuditSnapshot({
        id: 'cam-1',
        name: 'Portón 1',
        guardianPassageLine: null,
      }),
    ).toEqual({
      id: 'cam-1',
      name: 'Portón 1',
      hasPassageLine: false,
      passageLineExitSide: null,
    });
  });

  it('módulo de rostro: solo el nivel', () => {
    expect(
      cameraGuardianFaceAuditSnapshot({
        ...entity,
        guardianFaceMode: 'bestshot',
        sourceUrl: SOURCE_URL,
      }),
    ).toEqual({ id: 'cam-1', name: 'Portón 1', guardianFaceMode: 'bestshot' });
    expect(
      cameraGuardianFaceAuditSnapshot({
        id: 'cam-1',
        name: 'Portón 1',
        guardianFaceMode: 'off',
      }),
    ).toEqual({ id: 'cam-1', name: 'Portón 1', guardianFaceMode: 'off' });
  });

  it('ajustes LPR: escalares, resumen de zona y línea; sin listas de puntos', () => {
    const snapshot = cameraLprSettingsAuditSnapshot(entity);
    expect(snapshot).toEqual({
      id: 'cam-1',
      name: 'Portón 1',
      enableLpr: false,
      lprSettings: {
        action: 'register',
        direction: 'both',
        detectorImgsz: 1920,
        sampleFps: 4,
        confirmReads: 2,
        plateRotationDeg: 5,
        emitOn: 'lineCrossing',
        zoneCount: 2,
        hasDirectionLine: true,
        directionLineExitSide: 'right',
        crop: { minWidth: 40, maxWidth: null, minRatio: 1.5, maxRatio: 6 },
      },
    });
    // null = defaults del worker (el body `{}` resetea los ajustes).
    expect(
      cameraLprSettingsAuditSnapshot({ id: 'c', name: 'n', lprSettings: null }),
    ).toMatchObject({ lprSettings: null });
  });

  it('nunca incluyen la URL de origen ni credenciales, tampoco tras la redacción', () => {
    for (const snapshot of [
      cameraLprToggleAuditSnapshot,
      cameraGuardianToggleAuditSnapshot,
      cameraGuardianZonesAuditSnapshot,
      cameraPassageLineAuditSnapshot,
      cameraGuardianFaceAuditSnapshot,
      cameraLprSettingsAuditSnapshot,
    ]) {
      const result = snapshot({ ...entity, sourceUrl: SOURCE_URL });
      expect(JSON.stringify(result)).not.toContain('rtsp://');
      expect(JSON.stringify(result)).not.toContain('s3cret');
      // El nombre de la cámara (catálogo) sobrevive a la redacción.
      expect(redactPersonalData(result, { catalogRoot: true })).toMatchObject({
        name: 'Portón 1',
      });
    }
  });

  it('devuelven null si no es un objeto', () => {
    for (const snapshot of [
      cameraLprToggleAuditSnapshot,
      cameraGuardianToggleAuditSnapshot,
      cameraGuardianZonesAuditSnapshot,
      cameraPassageLineAuditSnapshot,
      cameraGuardianFaceAuditSnapshot,
      cameraLprSettingsAuditSnapshot,
    ]) {
      expect(snapshot(undefined)).toBeNull();
      expect(snapshot([])).toBeNull();
    }
  });
});

describe('hubChangesAuditSnapshot', () => {
  const hub = {
    hubId: 'hub-001',
    location: 'Portón',
    active: true,
    type: 'physical_hub',
    secretHash: 'hash-secreto',
    config: { accessType: 'vehicular' },
  };

  it('toma solo los campos enviados, bajo la misma forma { hubId, changes }', () => {
    expect(hubChangesAuditSnapshot(['active', 'location'])(hub)).toEqual({
      hubId: 'hub-001',
      changes: { active: true, location: 'Portón' },
    });
  });

  it('jamás toma el secret aunque llegue como clave', () => {
    const snapshot = hubChangesAuditSnapshot([
      'secretHash',
      'hubSecret',
      'active',
    ])({ ...hub, hubSecret: 'plano' });
    expect(snapshot).toEqual({ hubId: 'hub-001', changes: { active: true } });
  });

  it('null si no hay objeto', () => {
    expect(hubChangesAuditSnapshot(['active'])(null)).toBeNull();
  });
});
