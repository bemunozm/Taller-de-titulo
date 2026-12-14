import { join } from 'path';
import { DataSource } from 'typeorm';
import { Visit } from '../../visits/entities/visit.entity';
import { Vehicle } from '../../vehicles/entities/vehicle.entity';

/**
 * Las columnas `idempotency*` son `select: false` (no viajan en las
 * respuestas). La repetición lee la huella pidiéndola de forma explícita: se
 * comprueba el SQL real de TypeORM, sin base de datos.
 */
describe('columnas idempotency* (select: false)', () => {
  let dataSource: DataSource;

  beforeAll(async () => {
    dataSource = new DataSource({
      type: 'postgres',
      entities: [join(__dirname, '..', '..', '**', '*.entity.ts')],
    });
    await (
      dataSource as unknown as { buildMetadatas(): Promise<void> }
    ).buildMetadatas();
  });

  const selectList = (sql: string): string =>
    sql.slice(0, sql.indexOf(' FROM '));

  it.each([
    ['visits', Visit, 'visit'],
    ['vehicles', Vehicle, 'vehicle'],
  ] as const)(
    '%s: una lectura normal no incluye clave, autor ni huella',
    (_name, entity, alias) => {
      const sql = dataSource
        .getRepository(entity)
        .createQueryBuilder(alias)
        .setFindOptions({ where: { id: 'x' } })
        .getQuery();

      expect(selectList(sql)).not.toContain('idempotency');
    },
  );

  it.each([
    ['visits', Visit, 'visit'],
    ['vehicles', Vehicle, 'vehicle'],
  ] as const)(
    '%s: la consulta de repetición sí selecciona la huella (y nada más de idempotencia)',
    (_name, entity, alias) => {
      const sql = dataSource
        .getRepository(entity)
        .createQueryBuilder(alias)
        .setFindOptions({
          where: { id: 'x' },
          select: { id: true, createdAt: true, idempotencyBodyHash: true },
        })
        .getQuery();

      const list = selectList(sql);
      expect(list).toContain('"idempotencyBodyHash"');
      expect(list).not.toContain('"idempotencyKey"');
      expect(list).not.toContain('"idempotencyActorId"');
    },
  );
});
