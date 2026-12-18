import {
  anomalySnapshotKey,
  isObjectKey,
  pedestrianPassageFaceKey,
  pedestrianPassageSnapshotKey,
  plateCropKey,
  plateFrameKey,
  profilePictureKey,
  vehicleCrossingFrameKey,
  vehicleCrossingSnapshotKey,
} from './object-keys';

const ORG = '0b5d6d35-2f6a-4f53-9d16-5b8f3e3c0a01';
const USER = '2d7f8f57-4b8c-4b75-9f38-7dab5a5e2c03';
const UUID = '11111111-2222-4333-8444-555555555555';
const AT = new Date('2026-12-04T23:59:59.999Z');
const uuid = () => UUID;

describe('claves de objeto (contracts/media-storage.json -> objectKeys)', () => {
  it('siguen exactamente el formato del contrato', () => {
    expect(anomalySnapshotKey(ORG, AT, uuid)).toBe(
      `org/${ORG}/anomalies/2026/12/04/${UUID}.jpg`,
    );
    expect(pedestrianPassageSnapshotKey(ORG, AT, uuid)).toBe(
      `org/${ORG}/pedestrian-passages/2026/12/04/${UUID}.jpg`,
    );
    expect(plateCropKey(ORG, AT, uuid)).toBe(
      `org/${ORG}/plates/2026/12/04/${UUID}-crop.jpg`,
    );
    expect(plateFrameKey(ORG, AT, uuid)).toBe(
      `org/${ORG}/plates/2026/12/04/${UUID}-frame.jpg`,
    );
    expect(vehicleCrossingSnapshotKey(ORG, AT, uuid)).toBe(
      `org/${ORG}/crossings/2026/12/04/${UUID}-vehicle.jpg`,
    );
    expect(vehicleCrossingFrameKey(ORG, AT, uuid)).toBe(
      `org/${ORG}/crossings/2026/12/04/${UUID}-frame.jpg`,
    );
    expect(profilePictureKey(USER, 'webp', uuid)).toBe(
      `users/${USER}/profile/${UUID}.webp`,
    );
  });

  it('la fecha es la UTC del evento (no la local)', () => {
    const lateNight = new Date('2026-01-01T00:30:00.000Z');
    expect(anomalySnapshotKey(ORG, lateNight, uuid)).toContain('/2026/01/01/');
  });

  it('son opacas: solo ids, fecha y un UUID aleatorio (sin patente ni nombre)', () => {
    const keys = [
      anomalySnapshotKey(ORG, AT),
      pedestrianPassageSnapshotKey(ORG, AT),
      pedestrianPassageFaceKey(ORG, AT),
      plateCropKey(ORG, AT),
      plateFrameKey(ORG, AT),
      vehicleCrossingSnapshotKey(ORG, AT),
      vehicleCrossingFrameKey(ORG, AT),
      profilePictureKey(USER, 'jpg'),
    ];
    for (const key of keys) {
      expect(isObjectKey(key)).toBe(true);
      expect(key).toMatch(/^[a-z0-9/_.-]+$/);
    }
    expect(new Set(keys).size).toBe(keys.length);
    // Dos claves del mismo evento no se repiten (UUID aleatorio).
    expect(plateCropKey(ORG, AT)).not.toBe(plateCropKey(ORG, AT));
  });

  it('rechaza ids que no son UUID (no se cuela una patente ni un path)', () => {
    expect(() => plateCropKey('ABCD12', AT)).toThrow('UUID');
    expect(() => anomalySnapshotKey('../etc', AT)).toThrow('UUID');
    expect(() => profilePictureKey('x', 'jpg')).toThrow('UUID');
  });

  it('el recorte del rostro del paso cuelga del prefijo de pasos con sufijo -face y es una clave válida', () => {
    const uuid = () => UUID;
    const key = pedestrianPassageFaceKey(ORG, AT, uuid);
    expect(key).toBe(
      `org/${ORG}/pedestrian-passages/2026/12/04/${UUID}-face.jpg`,
    );
    expect(isObjectKey(key)).toBe(true);
    // Solo el prefijo de pasos admite -face.
    expect(
      isObjectKey(`org/${ORG}/anomalies/2026/12/04/${UUID}-face.jpg`),
    ).toBe(false);
    expect(() => pedestrianPassageFaceKey('x', AT)).toThrow('UUID');
  });

  it('isObjectKey rechaza lo que no es una clave del sistema', () => {
    expect(isObjectKey('../../etc/passwd')).toBe(false);
    expect(isObjectKey(`org/${ORG}/plates/2026/12/04/${UUID}.png`)).toBe(false);
    expect(isObjectKey(`org/${ORG}/other/2026/12/04/${UUID}.jpg`)).toBe(false);
    expect(isObjectKey(null)).toBe(false);
    expect(isObjectKey('a'.repeat(600))).toBe(false);
  });
});
