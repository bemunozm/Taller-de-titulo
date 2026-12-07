import { existsSync, readFileSync } from 'fs';
import { dirname, join } from 'path';
import { hasGateSafetyZone } from './guardian-zones';

/** `contracts/guardian-zones.cases.json`: mismo contrato que prueba el worker (lpr/tests). */
interface Case {
  name: string;
  guardianZones: unknown;
  gateSafety: boolean;
}

function findContractFile(): string {
  let dir = __dirname;
  for (;;) {
    const candidate = join(dir, 'contracts', 'guardian-zones.cases.json');
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) {
      throw new Error('No se encontró contracts/guardian-zones.cases.json');
    }
    dir = parent;
  }
}

const { cases } = JSON.parse(readFileSync(findContractFile(), 'utf8')) as {
  cases: Case[];
};

describe('hasGateSafetyZone: contrato compartido con el worker', () => {
  it.each(cases.map((c) => [c.name, c] as const))('%s', (_name, c) => {
    expect(hasGateSafetyZone(c.guardianZones)).toBe(c.gateSafety);
  });
});
