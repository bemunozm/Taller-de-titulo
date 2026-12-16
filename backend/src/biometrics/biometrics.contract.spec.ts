import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AuditAction, AuditModule } from '../audit/entities/audit-log.entity';
import {
  BIOMETRICS_MANAGE_OWN_PERMISSION,
  BIOMETRICS_MANAGE_PERMISSION,
  BIOMETRICS_REVIEW_PERMISSION,
  DEFAULT_PERMISSIONS,
} from '../common/constants/default-permissions.constant';
import { DEFAULT_ROLES } from '../common/constants/default-roles.constant';
import { RATE_LIMIT_POLICIES } from '../common/rate-limit/rate-limit.policies';
import { RETENTION_PERIODS } from '../config/env.validation';
import { SET_BASED_SWEEPS } from '../privacy/retention-sql';
import { faceEnrollmentKey } from '../storage/object-keys';
import { BIOMETRIC_CONSENT_TEXT_VERSION } from './biometric-consent-version';
import { FACE_GALLERY_MAX_PEOPLE } from './face-identification.constants';
import {
  ALIGNED_CROP_MAX_BYTES,
  EMBEDDING_BYTES,
  EMBEDDING_DIMENSIONS,
  ENROLLMENT_MAX_UPLOAD_BYTES,
  ENROLLMENT_POSES,
  ENROLLMENT_SOURCES,
  EMBED_ALIGNED_MAX_CROPS,
  FACE_GALLERY_MAX_VECTORS,
  FACE_POSES,
  FACE_BUSY_CODE,
  FACE_IN_PROGRESS_CODE,
  FACE_REJECTION_REASONS,
  FACE_SAME_PERSON_MIN_SIMILARITY,
  FRONT_REQUIRED_CODE,
  MANAGER_REJECTION_REASONS,
  MAX_CAMERA_CONFIRMED_PER_PERSON,
  MAX_CAMERA_LEARN_SHOTS_PER_CONFIRMATION,
  MAX_DERIVED_PER_PERSON,
  MAX_ENROLLMENTS,
  MAX_VECTORS_PER_PERSON,
  MIN_ENROLLMENT_AGE,
  MIN_POSES,
  REJECTION_BURST_THRESHOLD,
  REJECTION_BURST_WINDOW_HOURS,
  REQUIRED_POSES,
  REVOKE_REASONS,
} from './biometrics.constants';

/**
 * Fija el código contra `contracts/biometrics.json` (fuente de verdad
 * compartida con el frontend y el servidor de visión): si el contrato cambia,
 * o el código se desvía de él, este spec falla.
 */
interface Endpoint {
  method: string;
  path: string;
  permission: string;
  rateLimit: string;
}

interface BiometricsContract {
  constants: {
    poses: string[];
    requiredPoses: string[];
    minPoses: number;
    maxEnrollments: number;
    consentTextVersion: string;
    minAdultAge: number;
    upload: { maxBytes: number };
    embedding: { dimensions: number; bytes: number };
    alignedCrop: { maxBytes: number };
    sources: string[];
    enrollmentPoses: string[];
    cameraLearning: {
      maxActivePerPerson: number;
      maxShotsPerConfirmation: number;
      maxDerivedPerPerson: number;
      embedAlignedMaxCrops: number;
    };
    galleryVectorLimits: {
      maxVectorsPerPerson: number;
      maxVectorsTotal: number;
      perSource: Record<string, number>;
    };
    revokeReasons: string[];
    rejectionReasons: string[];
    managerRejectionReasons: string[];
    sameFace: { minSimilarity: number };
    rejectionBurst: { threshold: number; windowHours: number };
    managerImageLimits: { maxSidePx: number; maxPixels: number };
    poseThresholds: Record<string, number>;
    poseFormula: string;
  };
  endpoints: Record<string, Endpoint | string>;
  permissions: Record<string, string>;
  rateLimits: Record<string, { limit: number; windowMinutes: number }>;
  audit: { module: string; actions: string[] };
  config: { env: Record<string, string> };
  state: { fields: Record<string, string> };
  managerChannel: { request: { url: string; body: Record<string, string> } };
  storage: { key: string };
}

const ROOT = join(__dirname, '..', '..', '..');
const contract = JSON.parse(
  readFileSync(join(ROOT, 'contracts', 'biometrics.json'), 'utf8'),
) as BiometricsContract;
const controllerSource = readFileSync(
  join(__dirname, 'biometrics.controller.ts'),
  'utf8',
);

const endpoints = Object.entries(contract.endpoints).filter(
  (entry): entry is [string, Endpoint] => typeof entry[1] !== 'string',
);

describe('contracts/biometrics.json', () => {
  it('las constantes del contrato son las del código', () => {
    expect(contract.constants.poses).toEqual([...FACE_POSES]);
    expect(contract.constants.requiredPoses).toEqual([...REQUIRED_POSES]);
    expect(contract.constants.minPoses).toBe(MIN_POSES);
    expect(contract.constants.maxEnrollments).toBe(MAX_ENROLLMENTS);
    expect(contract.constants.consentTextVersion).toBe(
      BIOMETRIC_CONSENT_TEXT_VERSION,
    );
    expect(contract.constants.minAdultAge).toBe(MIN_ENROLLMENT_AGE);
    expect(contract.constants.upload.maxBytes).toBe(
      ENROLLMENT_MAX_UPLOAD_BYTES,
    );
    expect(contract.constants.embedding).toMatchObject({
      dimensions: EMBEDDING_DIMENSIONS,
      bytes: EMBEDDING_BYTES,
    });
    expect(contract.constants.alignedCrop.maxBytes).toBe(
      ALIGNED_CROP_MAX_BYTES,
    );
    expect(contract.constants.sources).toEqual([...ENROLLMENT_SOURCES]);
    expect(contract.constants.enrollmentPoses).toEqual([...ENROLLMENT_POSES]);
    // Las poses que se piden y se muestran siguen siendo las 5 del registro propio.
    expect(ENROLLMENT_POSES).toEqual([...FACE_POSES, 'camera']);
    expect(contract.constants.cameraLearning).toEqual({
      maxActivePerPerson: MAX_CAMERA_CONFIRMED_PER_PERSON,
      maxShotsPerConfirmation: MAX_CAMERA_LEARN_SHOTS_PER_CONFIRMATION,
      maxDerivedPerPerson: MAX_DERIVED_PER_PERSON,
      embedAlignedMaxCrops: EMBED_ALIGNED_MAX_CROPS,
    });
    expect(contract.constants.galleryVectorLimits).toEqual({
      maxVectorsPerPerson: MAX_VECTORS_PER_PERSON,
      maxVectorsTotal: FACE_GALLERY_MAX_VECTORS,
      perSource: {
        selfie: MAX_ENROLLMENTS,
        camera_confirmed: MAX_CAMERA_CONFIRMED_PER_PERSON,
        selfie_derived: MAX_DERIVED_PER_PERSON,
      },
    });
    expect(contract.constants.revokeReasons).toEqual([...REVOKE_REASONS]);
    expect(contract.constants.rejectionReasons).toEqual([
      ...FACE_REJECTION_REASONS,
    ]);
    expect(contract.constants.managerRejectionReasons).toEqual([
      ...MANAGER_REJECTION_REASONS,
    ]);
    expect(FACE_REJECTION_REASONS).toContain('different_person');
    expect(MANAGER_REJECTION_REASONS).not.toContain('different_person');
    expect(contract.constants.sameFace.minSimilarity).toBe(
      FACE_SAME_PERSON_MIN_SIMILARITY,
    );
    expect(contract.constants.rejectionBurst).toEqual({
      threshold: REJECTION_BURST_THRESHOLD,
      windowHours: REJECTION_BURST_WINDOW_HOURS,
      auditAction: 'FACE_ENROLL_REJECTED_BURST',
      note: expect.any(String) as string,
    });
  });

  it('el contrato lleva los umbrales de pose y el 422 documenta yaw y pitch', () => {
    expect(Object.keys(contract.constants.poseThresholds).sort()).toEqual(
      [
        'sideMinYaw',
        'sideMaxYaw',
        'sideMaxPitch',
        'upMaxPitch',
        'downMinPitch',
        'verticalMaxPitch',
        'pitchReferenceRatio',
      ].sort(),
    );
    expect(contract.constants.poseThresholds).toEqual({
      sideMinYaw: 0.2,
      sideMaxYaw: 0.85,
      sideMaxPitch: 0.6,
      upMaxPitch: -0.25,
      downMinPitch: 0.45,
      verticalMaxPitch: 1.5,
      pitchReferenceRatio: 0.98,
    });
    for (const value of Object.values(contract.constants.poseThresholds)) {
      expect(Number.isFinite(value)).toBe(true);
    }
    expect(contract.constants.poseFormula).toEqual(expect.any(String));
    const enroll = contract.endpoints.enroll as unknown as {
      rejection: string;
    };
    expect(enroll.rejection).toContain('yaw: number | null');
    expect(enroll.rejection).toContain('pitch: number | null');
  });

  it('el contrato documenta clientYaw/clientPitch como opcionales y solo de log', () => {
    const enroll = contract.endpoints.enroll as unknown as {
      body: Record<string, string>;
      calibration: string;
    };
    expect(enroll.body.clientYaw).toContain('opcional');
    expect(enroll.body.clientPitch).toContain('opcional');
    expect(enroll.calibration).toContain('[FACE-POSE]');
    expect(enroll.calibration).toContain('no se persisten');
  });

  it('el contrato documenta los códigos nuevos y los campos del estado', () => {
    const text = JSON.stringify(contract);
    for (const code of [
      FRONT_REQUIRED_CODE,
      FACE_BUSY_CODE,
      FACE_IN_PROGRESS_CODE,
    ]) {
      expect(text).toContain(code);
    }
    expect(Object.keys(contract.state.fields)).toContain('consentText');
    expect(contract.state.fields.adultDeclarationRequired).toContain('SIEMPRE');
  });

  describe('contrato cruzado con el servidor de visión (lpr/, solo lectura)', () => {
    const lprSettings = readFileSync(join(ROOT, 'lpr', 'settings.py'), 'utf8');
    const lprRequest = readFileSync(
      join(ROOT, 'lpr', 'face', 'enroll_request.py'),
      'utf8',
    );

    it('el tope de la foto del manager (default) no es menor que el del backend', () => {
      const match =
        /LPR_FACE_ENROLL_MAX_IMAGE_BYTES:\s*int\s*=\s*Field\(\s*([0-9_]+)/.exec(
          lprSettings,
        );
      expect(match).not.toBeNull();
      const managerDefault = Number((match?.[1] ?? '0').replace(/_/g, ''));
      expect(managerDefault).toBeGreaterThanOrEqual(
        ENROLLMENT_MAX_UPLOAD_BYTES,
      );
    });

    it('el tope de dimensiones del contrato es el del manager', () => {
      const side = /^MAX_SIDE_PX\s*=\s*([0-9_]+)/m.exec(lprRequest);
      const pixels = /^MAX_PIXELS\s*=\s*([0-9_]+)/m.exec(lprRequest);
      expect(side).not.toBeNull();
      expect(pixels).not.toBeNull();
      expect(contract.constants.managerImageLimits.maxSidePx).toBe(
        Number((side?.[1] ?? '').replace(/_/g, '')),
      );
      expect(contract.constants.managerImageLimits.maxPixels).toBe(
        Number((pixels?.[1] ?? '').replace(/_/g, '')),
      );
    });
  });

  it('un handler solo puede pedir omitir la auditoría si declara allowSkip', () => {
    // Cada handler que fija `request.auditSkip` lleva `allowSkip: true` en su @Auditable.
    const handlers = controllerSource
      .split(/\n {2}@(?=Get|Post|Delete)/)
      .slice(1);
    const skipping = handlers.filter((block) =>
      block.includes('request.auditSkip = true'),
    );
    expect(skipping.length).toBeGreaterThanOrEqual(4);
    for (const block of skipping) {
      expect(block).toContain('allowSkip: true');
    }
  });

  it('los requeridos están entre las poses y alcanzan el mínimo', () => {
    for (const pose of REQUIRED_POSES) {
      expect(FACE_POSES).toContain(pose);
    }
    expect(MIN_POSES).toBeGreaterThanOrEqual(REQUIRED_POSES.length);
    expect(MIN_POSES).toBeLessThanOrEqual(FACE_POSES.length);
    expect(MAX_ENROLLMENTS).toBeGreaterThanOrEqual(FACE_POSES.length);
  });

  it.each(endpoints)(
    '%s existe en el controlador con su método, ruta y política',
    (_name, endpoint) => {
      const route = endpoint.path.replace('/biometrics/', '');
      const method =
        endpoint.method[0] + endpoint.method.slice(1).toLowerCase();
      const at = controllerSource.indexOf(`@${method}('${route}')`);
      expect(at).toBeGreaterThan(-1);
      // Decoradores del handler: desde su @Método hasta la firma del método.
      const signature = /\n {2}(async )?[a-zA-Z]+\(/.exec(
        controllerSource.slice(at),
      );
      expect(signature).not.toBeNull();
      const block = controllerSource.slice(at, at + (signature?.index ?? 0));
      expect(block).toContain(`@RateLimit('${endpoint.rateLimit}')`);
      const constant =
        endpoint.permission === BIOMETRICS_MANAGE_OWN_PERMISSION
          ? 'BIOMETRICS_MANAGE_OWN_PERMISSION'
          : 'BIOMETRICS_MANAGE_PERMISSION';
      expect(block).toContain(`@RequirePermissions(${constant})`);
      expect(Object.keys(RATE_LIMIT_POLICIES)).toContain(endpoint.rateLimit);
    },
  );

  it('los permisos de cada endpoint son los del contrato y existen y se siembran', () => {
    const names = DEFAULT_PERMISSIONS.map((permission) => permission.name);
    expect(Object.keys(contract.permissions)).toEqual([
      BIOMETRICS_MANAGE_OWN_PERMISSION,
      BIOMETRICS_MANAGE_PERMISSION,
      BIOMETRICS_REVIEW_PERMISSION,
    ]);
    for (const [, endpoint] of endpoints) {
      expect(names).toContain(endpoint.permission);
    }
  });

  it('las rutas `me` van declaradas ANTES de las que llevan parámetro (users)', () => {
    const lastMe = controllerSource.lastIndexOf("('me");
    const firstUsers = controllerSource.indexOf("('users");
    expect(lastMe).toBeGreaterThan(-1);
    expect(firstUsers).toBeGreaterThan(lastMe);
  });

  it('quién tiene cada permiso: manage-own en Residente, Administrador y Desarrollador; manage solo en Administrador', () => {
    const holders = (permission: string) =>
      DEFAULT_ROLES.filter((role) => role.permissions.includes(permission)).map(
        (role) => role.name,
      );
    expect(holders(BIOMETRICS_MANAGE_OWN_PERMISSION).sort()).toEqual([
      'Administrador',
      'Desarrollador',
      'Residente',
    ]);
    expect(holders(BIOMETRICS_MANAGE_PERMISSION)).toEqual(['Administrador']);
  });

  it('las políticas de rate limit del contrato son las del código', () => {
    for (const [name, policy] of Object.entries(contract.rateLimits)) {
      const code =
        RATE_LIMIT_POLICIES[name as keyof typeof RATE_LIMIT_POLICIES];
      expect(code).toBeDefined();
      expect(code.limit).toBe(policy.limit);
      expect(code.ttl).toBe(policy.windowMinutes * 60_000);
    }
  });

  it('la auditoría usa el módulo y las acciones del contrato', () => {
    expect(AuditModule[contract.audit.module as keyof typeof AuditModule]).toBe(
      contract.audit.module,
    );
    for (const action of contract.audit.actions) {
      expect(AuditAction[action as keyof typeof AuditAction]).toBe(action);
    }
  });

  it('las variables de entorno del contrato están documentadas y pasadas con default al contenedor', () => {
    const backendExample = readFileSync(
      join(ROOT, 'backend', '.env.example'),
      'utf8',
    );
    const deployExample = readFileSync(
      join(ROOT, 'deploy', '.env.example'),
      'utf8',
    );
    const compose = readFileSync(
      join(ROOT, 'deploy', 'docker-compose.prod.yml'),
      'utf8',
    );
    const validation = readFileSync(
      join(ROOT, 'backend', 'src', 'config', 'env.validation.ts'),
      'utf8',
    );
    for (const name of [
      'FACE_ENROLLMENT_ENABLED',
      'WORKER_FACE_TIMEOUT_MS',
      'FACE_ANALYSIS_MAX_CONCURRENT',
    ]) {
      expect(Object.keys(contract.config.env)).toContain(name);
      expect(backendExample).toMatch(new RegExp(`^#? ?${name}=`, 'm'));
      expect(deployExample).toMatch(new RegExp(`^#? ?${name}=`, 'm'));
      // Con default (`:-`): ninguna es obligatoria; sin estar listada no llega al contenedor.
      expect(compose).toMatch(new RegExp(`${name}: \\$\\{${name}:-[^}]+\\}`));
      expect(compose).not.toMatch(new RegExp(`${name}: \\$\\{${name}:\\?`));
      expect(validation).toContain(`${name}:`);
    }
  });

  it('el plazo de conservación por inactividad está en el contrato, el ejemplo, el despliegue y la validación', () => {
    const name = 'RETENTION_BIOMETRICS_INACTIVE_DAYS';
    expect(Object.keys(contract.config.env)).toContain(name);
    for (const file of [
      join(ROOT, 'backend', '.env.example'),
      join(ROOT, 'deploy', '.env.example'),
    ]) {
      expect(readFileSync(file, 'utf8')).toMatch(
        new RegExp(`^#? ?${name}=`, 'm'),
      );
    }
    expect(
      readFileSync(join(ROOT, 'deploy', 'docker-compose.prod.yml'), 'utf8'),
    ).toMatch(new RegExp(`${name}: \\$\\{${name}:-365\\}`));
    expect(
      readFileSync(
        join(ROOT, 'backend', 'src', 'config', 'env.validation.ts'),
        'utf8',
      ),
    ).toContain(`${name}: { defaultDays: 365`);
  });

  it('el plazo de la evidencia del consentimiento revocado está en el contrato, los ejemplos, el despliegue, la validación (mínimo 0) y la retención', () => {
    const name = 'RETENTION_BIOMETRIC_EVIDENCE_DAYS';
    expect(Object.keys(contract.config.env)).toContain(name);
    for (const file of [
      join(ROOT, 'backend', '.env.example'),
      join(ROOT, 'deploy', '.env.example'),
    ]) {
      expect(readFileSync(file, 'utf8')).toMatch(
        new RegExp(`^#? ?${name}=365`, 'm'),
      );
    }
    expect(
      readFileSync(join(ROOT, 'deploy', 'docker-compose.prod.yml'), 'utf8'),
    ).toMatch(new RegExp(`${name}: \\$\\{${name}:-365\\}`));
    expect(RETENTION_PERIODS[name]).toEqual({
      defaultDays: 365,
      maxDays: 1825,
      minDays: 0,
    });
    const sweep = SET_BASED_SWEEPS.find(
      (entry) => entry.category === 'biometricConsentEvidence',
    );
    expect(sweep?.period).toBe(name);
    expect(sweep?.where).toContain('"revokedAt" IS NOT NULL');
    expect(contract.config.env[name]).toContain('0..1825');
  });

  it('la lista de administración y la revocación del contrato: forma de la fila y organizationId del super-administrador', () => {
    const list = contract.endpoints.adminList as Endpoint & {
      rowShape: Record<string, string>;
    };
    expect(Object.keys(list.rowShape)).toEqual([
      'userId',
      'name',
      'organization',
      'unit',
      'family',
      'consentGrantedAt',
      'activePoses',
      'enrolled',
    ]);
    const revoke = contract.endpoints.adminRevoke as Endpoint & {
      query: Record<string, string>;
      body: Record<string, string>;
    };
    expect(Object.keys(revoke.query)).toEqual(['organizationId']);
    expect(Object.keys(revoke.body)).toEqual(['reason', 'organizationId']);
    expect(controllerSource).toContain('AdminRevokeBiometricConsentQueryDto');
  });

  it('el contrato explica las versiones del texto: la 1.0 nadie la aceptó, la 1.1 sí y la 2.0 las hace re-aceptar', () => {
    const constants = contract.constants as unknown as Record<string, string>;
    expect(constants.consentTextNote).toContain('nunca fue aceptada por nadie');
    expect(constants.consentTextNote).toContain('Union Europea');
    expect(constants.consentTextNote).toContain(
      'La 1.1 la aceptaron usuarios reales',
    );
    expect(constants.consentTextNote).toContain('Ley 21.719');
  });

  it('el canal al manager: URL, cuerpo y tope del recorte del contrato', () => {
    const notifier = readFileSync(
      join(__dirname, '..', 'workers', 'worker-notifier.service.ts'),
      'utf8',
    );
    expect(contract.managerChannel.request.url).toBe(
      '{WORKER_MANAGER_URL}/face/analyze',
    );
    expect(notifier).toContain('/face/analyze');
    expect(Object.keys(contract.managerChannel.request.body)).toEqual([
      'image_b64',
      'expected_pose',
    ]);
    expect(notifier).toContain('image_b64');
    expect(notifier).toContain('expected_pose');
  });

  it('la clave del recorte sigue la plantilla del contrato (bajo users/)', () => {
    expect(
      contract.storage.key.startsWith('users/{userId}/face/{uuid}.jpg'),
    ).toBe(true);
    expect(faceEnrollmentKey('0b5d6d35-2f6a-4f53-9d16-5b8f3e3c0a01')).toMatch(
      /^users\/0b5d6d35-2f6a-4f53-9d16-5b8f3e3c0a01\/face\/[0-9a-f-]{36}\.jpg$/,
    );
  });
});

/**
 * Sección `shadow` del contrato (entrega 3.C): identificación facial en
 * sombra. Fija el código contra el contrato y lo que NO debe existir.
 */
describe('contracts/biometrics.json: shadow (identificación en sombra)', () => {
  interface ShadowContract {
    shadow: {
      minimization: string;
      gallery: {
        path: string;
        rateLimit: string;
        limits: {
          maxPeople: number;
          maxVectorsPerPerson: number;
          maxVectorsTotal: number;
        };
      };
      review: Record<
        string,
        { method: string; path: string; rateLimit: string }
      > & {
        description: string;
      };
      dataModel: Record<string, string>;
    };
    permissions: Record<string, string>;
    privacyHooks: Record<string, string>;
    audit: { actions: string[] };
  }
  const shadowContract = JSON.parse(
    readFileSync(join(__dirname, '../../../contracts/biometrics.json'), 'utf8'),
  ) as ShadowContract;
  const read = (file: string) => readFileSync(join(__dirname, file), 'utf8');

  it('el permiso biometrics.review existe, se siembra y solo lo tiene el Administrador', () => {
    expect(DEFAULT_PERMISSIONS.map((p) => p.name)).toContain(
      BIOMETRICS_REVIEW_PERMISSION,
    );
    expect(Object.keys(shadowContract.permissions)).toContain(
      BIOMETRICS_REVIEW_PERMISSION,
    );
    expect(
      DEFAULT_ROLES.filter((role) =>
        role.permissions.includes(BIOMETRICS_REVIEW_PERMISSION),
      ).map((role) => role.name),
    ).toEqual(['Administrador']);
  });

  it('el Administrador por defecto tiene los permisos de imagen que exige revisar (detections.read y condominium.view-all)', () => {
    const admin = DEFAULT_ROLES.find((role) => role.name === 'Administrador');
    expect(admin?.permissions).toEqual(
      expect.arrayContaining(['detections.read', 'condominium.view-all']),
    );
    expect(admin?.permissions).toContain(BIOMETRICS_REVIEW_PERMISSION);
  });

  it.each([
    'passages',
    'proposal',
    'people',
    'reviewPassage',
    'metrics',
    'duplicates',
    'shot',
    'cameraVectors',
    'retractAllCameraVectors',
    'retractOneCameraVector',
  ])(
    'la ruta de revisión %s: ruta, permiso y rate limit del contrato son los del código',
    (key) => {
      const endpoint = shadowContract.shadow.review[key];
      const controller = read('face-review.controller.ts');
      const route = endpoint.path.replace('/biometrics/review/', '');
      const decorator = `@${endpoint.method[0]}${endpoint.method.slice(1).toLowerCase()}('${route.replace(
        'passages/:passageId',
        'passages/:passageId',
      )}')`;
      expect(controller).toContain(decorator);
      expect(controller).toContain(`@RateLimit('${endpoint.rateLimit}')`);
      expect(Object.keys(RATE_LIMIT_POLICIES)).toContain(endpoint.rateLimit);
    },
  );

  it('toda la revisión exige biometrics.review (nada sin permiso)', () => {
    const controller = read('face-review.controller.ts');
    const handlers = controller.match(/@(Get|Put|Delete)\(/g) ?? [];
    // 10: passages, metrics, duplicates, people, proposal, shot, el PUT y las
    // 3 rutas de vectores de cámara (listar, retirar todos, retirar uno).
    const guarded =
      controller.match(
        /@RequirePermissions\(BIOMETRICS_REVIEW_PERMISSION\)/g,
      ) ?? [];
    expect(handlers).toHaveLength(10);
    expect(guarded).toHaveLength(10);
  });

  it('revisión a ciegas: las columnas del contrato existen en la entidad y la migración', () => {
    const entity = read('entities/face-identification.entity.ts');
    const migration = readFileSync(
      join(__dirname, '../migrations/1791840000000-FaceReviewBlind.ts'),
      'utf8',
    );
    const model = shadowContract.shadow.dataModel.face_identifications;
    for (const column of ['proposalSeenAt', 'proposalSeen']) {
      expect(model).toContain(column);
      expect(entity).toContain(`${column}:`);
      expect(migration).toContain(`"${column}"`);
    }
  });

  it('las rutas fijas de revisión van antes de la que lleva parámetro', () => {
    const controller = read('face-review.controller.ts');
    expect(controller.indexOf("@Get('passages')")).toBeLessThan(
      controller.indexOf("@Put('passages/:passageId')"),
    );
  });

  it('la galería: ruta, límites y política del contrato son los del código', () => {
    const { gallery } = shadowContract.shadow;
    expect(read('face-gallery.controller.ts')).toContain(
      `@Get('face-gallery')`,
    );
    expect(gallery.path).toBe('/workers/face-gallery');
    expect(gallery.rateLimit).toBe('face-gallery-read');
    expect(gallery.limits).toMatchObject({
      maxPeople: FACE_GALLERY_MAX_PEOPLE,
      maxVectorsPerPerson: MAX_VECTORS_PER_PERSON,
      maxVectorsTotal: FACE_GALLERY_MAX_VECTORS,
    });
  });

  it('minimización: no existe columna ni campo de candidato en ningún lado', () => {
    const entity = read('entities/face-identification.entity.ts');
    expect(entity).not.toMatch(/candidateUserId\s*:/);
    expect(shadowContract.shadow.dataModel.face_identifications).toContain(
      'NO hay candidateUserId',
    );
    expect(shadowContract.shadow.minimization).toContain(
      'no tiene columna de candidato',
    );
    const migration = readFileSync(
      join(
        __dirname,
        '../migrations/1791790000000-FaceShadowIdentification.ts',
      ),
      'utf8',
    );
    expect(migration).not.toMatch(/"candidateUserId"\s+uuid/);
  });

  it('la auditoría y la retención del contrato existen en el código', () => {
    expect(shadowContract.audit.actions).toContain(
      'FACE_IDENTIFICATION_REVIEW',
    );
    expect(AuditAction.FACE_IDENTIFICATION_REVIEW).toBe(
      'FACE_IDENTIFICATION_REVIEW',
    );
    const sweep = SET_BASED_SWEEPS.find(
      (s) => s.category === 'faceIdentifications',
    );
    expect(sweep).toMatchObject({
      action: 'delete',
      period: 'RETENTION_IMAGES_DAYS',
      table: 'face_identifications',
    });
    expect(shadowContract.privacyHooks.faceIdentifications).toContain(
      'RETENTION_IMAGES_DAYS',
    );
  });

  it('el texto del consentimiento vigente es la 2.0', () => {
    expect(BIOMETRIC_CONSENT_TEXT_VERSION).toBe('2.0');
  });
});
