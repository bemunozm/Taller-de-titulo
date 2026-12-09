import { readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';
import {
  AUDIT_ENTITY_TYPES,
  AUDIT_KINDS,
  EMITTED_AUDIT_ACTIONS,
  EMITTED_AUDIT_MODULES,
  GATE_ENTITY_TYPES,
  SESSION_ACTIONS,
  buildAuditCatalog,
} from './audit-catalog';
import { AuditAction, AuditModule } from './entities/audit-log.entity';

const SRC = join(__dirname, '..');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      return name === 'migrations' ? [] : sourceFiles(path);
    }
    return path.endsWith('.ts') && !path.endsWith('.spec.ts') ? [path] : [];
  });
}

/** Valores `<Enum>.X` que algún código de producción escribe. */
function usedValues(enumName: string): Set<string> {
  const pattern = new RegExp(`${enumName}\\.([A-Z_]+)`, 'g');
  const used = new Set<string>();
  for (const file of sourceFiles(SRC)) {
    if (
      file.endsWith('audit-catalog.ts') ||
      file.endsWith('audit-log.entity.ts')
    ) {
      continue;
    }
    for (const match of readFileSync(file, 'utf8').matchAll(pattern)) {
      used.add(match[1]);
    }
  }
  return used;
}

describe('catálogo de la bitácora', () => {
  it('las acciones con emisor son EXACTAMENTE las que el código usa (si falla, actualiza audit-catalog.ts)', () => {
    expect([...usedValues('AuditAction')].sort()).toEqual(
      [...EMITTED_AUDIT_ACTIONS].map(String).sort(),
    );
  });

  it('los módulos con emisor son EXACTAMENTE los que el código usa', () => {
    expect([...usedValues('AuditModule')].sort()).toEqual(
      [...EMITTED_AUDIT_MODULES].map(String).sort(),
    );
  });

  it('buildAuditCatalog marca emitted en cada valor del enum (nada se borra)', () => {
    const catalog = buildAuditCatalog();

    expect(catalog.actions.map((entry) => entry.action)).toEqual(
      Object.values(AuditAction),
    );
    expect(catalog.modules.map((entry) => entry.module)).toEqual(
      Object.values(AuditModule),
    );
    expect(
      catalog.actions.filter((entry) => !entry.emitted).map((e) => e.action),
    ).toEqual(
      expect.arrayContaining([
        AuditAction.VEHICLE_REGISTER,
        AuditAction.VISIT_APPROVE,
        AuditAction.ROLE_ASSIGN,
      ]),
    );
    expect(
      catalog.modules.filter((entry) => !entry.emitted).map((e) => e.module),
    ).toEqual([AuditModule.NOTIFICATIONS, AuditModule.MEDIAMTX]);
  });

  it('agrupaciones: all, changes, gate, sessions y privacy', () => {
    expect([...AUDIT_KINDS]).toEqual([
      'all',
      'changes',
      'gate',
      'sessions',
      'privacy',
    ]);
    expect(GATE_ENTITY_TYPES).toEqual(
      expect.arrayContaining([
        'ManualAccessOpen',
        'DoorOpenCommand',
        'DoorOpenHold',
      ]),
    );
    expect(SESSION_ACTIONS).toEqual(
      expect.arrayContaining([
        AuditAction.LOGIN,
        AuditAction.LOGOUT,
        AuditAction.LOGIN_FAILED,
        AuditAction.PASSWORD_CHANGE,
        AuditAction.PASSWORD_RESET,
      ]),
    );
    for (const type of GATE_ENTITY_TYPES) {
      expect(AUDIT_ENTITY_TYPES).toContain(type);
    }
  });
});
