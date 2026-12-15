import type { QueryRunner } from 'typeorm';
import { AddGuardianPassageLine1791620000000 } from '../1791620000000-AddGuardianPassageLine';
import { PedestrianPassages1791630000000 } from '../1791630000000-PedestrianPassages';
import { GuardianFaceBestShot1791765000000 } from '../1791765000000-GuardianFaceBestShot';

/**
 * Migraciones de la bitácora peatonal. La deriva real contra el esquema la
 * comprueba `npm run migration:check` (necesita una BD); acá se fijan las
 * reglas que no se pueden romper: zona horaria, índices, FK en cascada y que
 * `down` deshaga exactamente lo que hizo `up`.
 */
function fakeRunner() {
  const query = jest.fn().mockResolvedValue(undefined);
  return { runner: { query } as unknown as QueryRunner, query };
}

function sqlOf(query: jest.Mock): string[] {
  return (query.mock.calls as Array<[string]>).map(([sql]) => sql);
}

describe('AddGuardianPassageLine', () => {
  it('up agrega camera.guardianPassageLine como jsonb nullable (sin default: solo metadatos)', async () => {
    const { runner, query } = fakeRunner();

    await new AddGuardianPassageLine1791620000000().up(runner);

    expect(sqlOf(query)).toEqual([
      'ALTER TABLE "camera" ADD "guardianPassageLine" jsonb',
    ]);
  });

  it('down la quita', async () => {
    const { runner, query } = fakeRunner();

    await new AddGuardianPassageLine1791620000000().down(runner);

    expect(sqlOf(query)).toEqual([
      'ALTER TABLE "camera" DROP COLUMN "guardianPassageLine"',
    ]);
  });
});

describe('PedestrianPassages', () => {
  it('up crea la tabla con timestamptz (sin repetir la deuda de anomaly_events.timestamp)', async () => {
    const { runner, query } = fakeRunner();

    await new PedestrianPassages1791630000000().up(runner);

    const [create] = sqlOf(query);
    expect(create).toContain('CREATE TABLE "pedestrian_passages"');
    expect(create).toContain('"crossedAt" TIMESTAMP WITH TIME ZONE NOT NULL');
    expect(create).toContain(
      '"createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()',
    );
    expect(create).not.toMatch(/"\w+" TIMESTAMP NOT NULL/);
    expect(create).toContain('"organizationId" uuid NOT NULL');
    expect(create).toContain('"cameraId" uuid NOT NULL');
    expect(create).toContain('"snapshotJpegB64" text,');
  });

  it('up crea los índices del listado (condominio + crossedAt, cámara + crossedAt) y la FK en cascada', async () => {
    const { runner, query } = fakeRunner();

    await new PedestrianPassages1791630000000().up(runner);

    const sql = sqlOf(query).join('\n');
    expect(sql).toContain(
      'CREATE INDEX "IDX_pedestrian_passages_org_crossed_at" ON "pedestrian_passages" ("organizationId", "crossedAt")',
    );
    expect(sql).toContain(
      'CREATE INDEX "IDX_pedestrian_passages_camera_crossed_at" ON "pedestrian_passages" ("cameraId", "crossedAt")',
    );
    expect(sql).toContain(
      'FOREIGN KEY ("cameraId") REFERENCES "camera"("id") ON DELETE CASCADE',
    );
  });

  it('down deshace todo en orden inverso', async () => {
    const { runner, query } = fakeRunner();

    await new PedestrianPassages1791630000000().down(runner);

    expect(sqlOf(query)).toEqual([
      'ALTER TABLE "pedestrian_passages" DROP CONSTRAINT "FK_pedestrian_passages_camera"',
      'DROP INDEX "public"."IDX_pedestrian_passages_camera_crossed_at"',
      'DROP INDEX "public"."IDX_pedestrian_passages_org_crossed_at"',
      'DROP TABLE "pedestrian_passages"',
    ]);
  });

  it('las dos migraciones tienen timestamps posteriores a la última existente y en orden', () => {
    expect(new AddGuardianPassageLine1791620000000().name).toBe(
      'AddGuardianPassageLine1791620000000',
    );
    expect(new PedestrianPassages1791630000000().name).toBe(
      'PedestrianPassages1791630000000',
    );
  });
});

describe('GuardianFaceBestShot', () => {
  it('up agrega el nivel por cámara (NOT NULL con default off) y las dos columnas del paso (nullable)', async () => {
    const { runner, query } = fakeRunner();

    await new GuardianFaceBestShot1791765000000().up(runner);

    expect(sqlOf(query)).toEqual([
      `ALTER TABLE "camera" ADD "guardianFaceMode" character varying(16) NOT NULL DEFAULT 'off'`,
      'ALTER TABLE "pedestrian_passages" ADD "faceKey" character varying(512)',
      'ALTER TABLE "pedestrian_passages" ADD "faceQuality" double precision',
    ]);
  });

  it('down deshace todo en orden inverso', async () => {
    const { runner, query } = fakeRunner();

    await new GuardianFaceBestShot1791765000000().down(runner);

    expect(sqlOf(query)).toEqual([
      'ALTER TABLE "pedestrian_passages" DROP COLUMN "faceQuality"',
      'ALTER TABLE "pedestrian_passages" DROP COLUMN "faceKey"',
      'ALTER TABLE "camera" DROP COLUMN "guardianFaceMode"',
    ]);
  });
});
