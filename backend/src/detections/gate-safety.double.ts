/* eslint-disable @typescript-eslint/no-unsafe-member-access -- inspección de mock.calls en tests */
import type { GateSafetyService } from '../gate-safety/gate-safety.service';

/** Doble de `GateSafetyService` para los specs de detecciones. */
export interface GateSafetyDouble {
  openWhenClear: jest.Mock;
  status: jest.Mock;
  statusForHuman: jest.Mock;
}

/**
 * Sin interlock configurado: `openWhenClear` abre en el acto (la rama de
 * siempre), así los specs existentes ven el mismo `sendDoorOpen` síncrono.
 */
export function createGateSafetyDouble(): GateSafetyDouble {
  return {
    // Sin estado informado por defecto: los specs previos no ven campos nuevos.
    status: jest.fn().mockResolvedValue(undefined),
    statusForHuman: jest.fn().mockResolvedValue(undefined),
    openWhenClear: jest.fn(
      (_organizationId: string | null, open: () => string) => {
        open();
        return Promise.resolve('opened');
      },
    ),
  };
}

export function asGateSafetyService(
  double: GateSafetyDouble,
): GateSafetyService {
  return double as unknown as GateSafetyService;
}

/**
 * Doble del UPDATE atómico que agrega el sufijo del interlock al `reason`
 * (`createQueryBuilder().update().set().where().setParameters().execute()`).
 */
export interface ReasonQbDouble {
  qb: Record<
    'update' | 'set' | 'where' | 'andWhere' | 'setParameters' | 'execute',
    jest.Mock
  >;
  /** Sufijos pedidos, en orden. */
  suffixes: () => string[];
}

export function createReasonQbDouble(): ReasonQbDouble {
  const qb = {
    update: jest.fn(),
    set: jest.fn(),
    where: jest.fn(),
    andWhere: jest.fn(),
    setParameters: jest.fn(),
    execute: jest.fn().mockResolvedValue({ affected: 1 }),
  };
  for (const key of [
    'update',
    'set',
    'where',
    'andWhere',
    'setParameters',
  ] as const) {
    qb[key].mockReturnValue(qb);
  }
  return {
    qb,
    suffixes: () =>
      qb.setParameters.mock.calls.map(
        (call) => (call[0] as { suffix: string }).suffix,
      ),
  };
}
