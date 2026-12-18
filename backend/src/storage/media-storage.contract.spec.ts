import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { LARGE_BODY_ROUTES } from '../common/http/body-limits';
import {
  anomalySnapshotKey,
  faceEnrollmentKey,
  isObjectKey,
  pedestrianPassageFaceKey,
  pedestrianPassageSnapshotKey,
  plateCropKey,
  plateFrameKey,
  vehicleCrossingFrameKey,
  vehicleCrossingSnapshotKey,
  profilePictureKey,
} from './object-keys';
import { MAX_IMAGE_B64_LENGTH } from './jpeg-image';
import { R2_ENV_NAMES } from './storage.config';

/**
 * Fija el código contra `contracts/media-storage.json` (fuente de verdad
 * compartida con el worker y el frontend): si el contrato cambia, o el código
 * se desvía de él, este spec falla.
 */
interface MediaStorageContract {
  objectKeys: Record<string, string>;
  columns: Record<string, string[] | string>;
  ingest: { imageRules: string };
  read: {
    anomaly: { flag: string; endpoint: string };
    pedestrianPassage: { flag: string; endpoint: string };
    pedestrianPassageFace: { flag: string; endpoint: string };
    plateDetection: { flags: string[]; endpoints: string[] };
    profilePicture: { flag: string; endpoint: string };
    faceEnrollment: { endpoint: string };
  };
  config: { env: string[] };
}

const SRC = join(__dirname, '..');
const contract = JSON.parse(
  readFileSync(
    join(__dirname, '..', '..', '..', 'contracts', 'media-storage.json'),
    'utf8',
  ),
) as MediaStorageContract;

function source(relative: string): string {
  return readFileSync(join(SRC, relative), 'utf8');
}

const UUID = '0b5d6d35-2f6a-4f53-9d16-5b8f3e3c0a01';
const AT = new Date('2026-12-04T10:00:00Z');

/** `org/{organizationId}/...{uuid}.jpg` -> regex que acepta la clave real. */
function templateToRegex(template: string): RegExp {
  const pattern = template
    .replace(/[.]/g, '[.]')
    .replace(/\{(organizationId|userId|uuid)\}/g, '[0-9a-f-]{36}')
    .replace(/\{yyyy\}/g, '[0-9]{4}')
    .replace(/\{(mm|dd)\}/g, '[0-9]{2}')
    .replace(/\{ext\}/g, '(jpg|png|webp)');
  return new RegExp(`^${pattern}$`);
}

describe('contracts/media-storage.json', () => {
  it('las claves de objeto generadas siguen las plantillas del contrato', () => {
    const cases: Array<[string, string]> = [
      [contract.objectKeys.anomaly, anomalySnapshotKey(UUID, AT)],
      [
        contract.objectKeys.pedestrianPassage,
        pedestrianPassageSnapshotKey(UUID, AT),
      ],
      [
        contract.objectKeys.pedestrianPassageFace,
        pedestrianPassageFaceKey(UUID, AT),
      ],
      [contract.objectKeys.plateCrop, plateCropKey(UUID, AT)],
      [contract.objectKeys.plateFrame, plateFrameKey(UUID, AT)],
      [
        contract.objectKeys.vehicleCrossingSnapshot,
        vehicleCrossingSnapshotKey(UUID, AT),
      ],
      [
        contract.objectKeys.vehicleCrossingFrame,
        vehicleCrossingFrameKey(UUID, AT),
      ],
      [contract.objectKeys.profilePicture, profilePictureKey(UUID, 'png')],
      [contract.objectKeys.faceEnrollment, faceEnrollmentKey(UUID)],
    ];
    for (const [template, key] of cases) {
      expect(key).toMatch(templateToRegex(template));
    }
  });

  it('las variables de entorno de R2 son exactamente las del contrato', () => {
    expect([...R2_ENV_NAMES]).toEqual(contract.config.env);
  });

  it('el tope de imagen del contrato es el del código', () => {
    const cap = /([\d.]+) caracteres/.exec(contract.ingest.imageRules)?.[1];
    expect(Number(cap?.replace(/\./g, ''))).toBe(MAX_IMAGE_B64_LENGTH);
  });

  it('la ingesta de pasos usa el body de 4 MB del contrato', () => {
    const route = LARGE_BODY_ROUTES.find(
      (r) => r.path === '/api/v1/pedestrian-passages',
    );
    expect(route?.limit).toBe('4mb');
  });

  it('las columnas del contrato existen en las entidades', () => {
    const entities: Record<string, string> = {
      anomaly_events: 'anomalies/entities/anomaly-event.entity.ts',
      pedestrian_passages:
        'pedestrian-passages/entities/pedestrian-passage.entity.ts',
      plate_detections: 'detections/entities/plate-detection.entity.ts',
      user: 'users/entities/user.entity.ts',
      face_enrollments: 'biometrics/entities/face-enrollment.entity.ts',
    };
    for (const [table, file] of Object.entries(entities)) {
      const columns = contract.columns[table] as string[];
      for (const column of columns) {
        expect(source(file)).toContain(`${column}: string | null;`);
      }
    }
  });

  it('cada endpoint de imagen del contrato existe en su controlador', () => {
    const controllers: Record<string, string> = {
      anomalies: 'anomalies/anomalies.controller.ts',
      'pedestrian-passages':
        'pedestrian-passages/pedestrian-passages.controller.ts',
      detections: 'detections/detections.controller.ts',
      users: 'users/users.controller.ts',
    };
    const endpoints = [
      contract.read.anomaly.endpoint,
      contract.read.pedestrianPassage.endpoint,
      contract.read.pedestrianPassageFace.endpoint,
      ...contract.read.plateDetection.endpoints,
      contract.read.profilePicture.endpoint,
    ];
    expect(endpoints).toHaveLength(6);
    for (const endpoint of endpoints) {
      const [method, path] = endpoint.split(' ');
      const [, prefix, ...rest] = path.split('/');
      const code = source(controllers[prefix]);
      expect(code).toContain(`@Controller('${prefix}')`);
      expect(code).toContain(
        `@${method[0]}${method.slice(1).toLowerCase()}('${rest.join('/')}')`,
      );
    }
  });

  it('el recorte del rostro del residente vive bajo users/ (sin borrado automático a 120 días) y su endpoint existe', () => {
    const key = faceEnrollmentKey(UUID);
    expect(key.startsWith('users/')).toBe(true);
    expect(isObjectKey(key)).toBe(true);
    expect(isObjectKey(`org/${UUID}/face/${UUID}.jpg`)).toBe(false);

    const [method, path] = contract.read.faceEnrollment.endpoint.split(' ');
    const [, prefix, ...rest] = path.split('/');
    const code = source('biometrics/biometrics.controller.ts');
    expect(code).toContain(`@Controller('${prefix}')`);
    expect(code).toContain(
      `@${method[0]}${method.slice(1).toLowerCase()}('${rest.join('/')}')`,
    );
  });

  it('los flags del contrato están en el código que arma cada respuesta', () => {
    expect(source('anomalies/anomalies.service.ts')).toContain(
      contract.read.anomaly.flag,
    );
    expect(
      source('pedestrian-passages/pedestrian-passages.service.ts'),
    ).toContain(contract.read.pedestrianPassage.flag);
    expect(
      source('pedestrian-passages/pedestrian-passages.service.ts'),
    ).toContain(contract.read.pedestrianPassageFace.flag);
    for (const flag of contract.read.plateDetection.flags) {
      expect(source('detections/detection-view.ts')).toContain(flag);
      expect(source('detections/vehicle-passages.service.ts')).toContain(flag);
    }
    expect(source('users/entities/user.entity.ts')).toContain(
      contract.read.profilePicture.flag,
    );
  });
});
