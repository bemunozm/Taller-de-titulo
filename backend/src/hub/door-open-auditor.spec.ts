/* eslint-disable @typescript-eslint/no-unsafe-member-access -- inspección de mock.calls en tests */
import { Logger } from '@nestjs/common';
import { AuditAction, AuditModule } from '../audit/entities/audit-log.entity';
import type { AuditService } from '../audit/audit.service';
import { DoorOpenAuditor } from './door-open-auditor';
import { HubEventAuditor } from './hub-event-auditor';

describe('DoorOpenAuditor', () => {
  let log: jest.Mock;
  let auditor: DoorOpenAuditor;
  let warn: jest.SpyInstance;

  beforeEach(() => {
    log = jest.fn().mockResolvedValue({});
    auditor = new DoorOpenAuditor({ log } as unknown as AuditService);
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  });

  afterEach(() => {
    warn.mockRestore();
  });

  const flush = () => new Promise((resolve) => setImmediate(resolve));

  const entry = {
    source: 'lpr' as const,
    accessType: 'vehicular' as const,
    organizationId: 'org-1',
    modules: 2,
    commandId: 'cmd-1',
    detectionId: 'det-1',
    plate: 'ABCD12',
  };

  it('escribe la fila: CREATE / DIGITAL_CONCIERGE / DoorOpenCommand con el commandId como entityId', async () => {
    auditor.record(entry);
    await flush();

    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toMatchObject({
      module: AuditModule.DIGITAL_CONCIERGE,
      action: AuditAction.CREATE,
      organizationId: 'org-1',
      entityId: 'cmd-1',
      entityType: 'DoorOpenCommand',
      newValue: {
        source: 'lpr',
        accessType: 'vehicular',
        delivered: true,
        modules: 2,
        commandId: 'cmd-1',
        detectionId: 'det-1',
      },
    });
  });

  it('recordHold: fila DoorOpenHold por detección, patente enmascarada, sin lanzar si la BD falla', async () => {
    auditor.recordHold({
      event: 'cancelled-timeout',
      organizationId: 'org-1',
      detectionId: 'det-1',
      plate: 'ABCD12',
      heldMs: 30000,
    });
    await flush();

    expect(log).toHaveBeenCalledTimes(1);
    const call = log.mock.calls[0][0] as {
      newValue: unknown;
      description: string;
    };
    expect(call).toMatchObject({
      module: AuditModule.DIGITAL_CONCIERGE,
      action: AuditAction.CREATE,
      organizationId: 'org-1',
      entityId: 'det-1',
      entityType: 'DoorOpenHold',
      newValue: {
        event: 'cancelled-timeout',
        source: 'lpr',
        accessType: 'vehicular',
        heldMs: 30000,
      },
    });
    expect(JSON.stringify(call.newValue)).not.toContain('ABCD12');
    expect(call.description).toContain('apertura cancelada');

    log.mockRejectedValue(new Error('BD'));
    expect(() =>
      auditor.recordHold({
        event: 'held',
        organizationId: 'org-1',
        detectionId: 'det-2',
      }),
    ).not.toThrow();
    await flush();
    expect(warn).toHaveBeenCalled();
  });

  it('enmascara la patente: la patente en claro nunca llega a audit_logs', async () => {
    auditor.record(entry);
    await flush();

    const written = JSON.stringify(log.mock.calls[0][0]);
    expect(written).not.toContain('ABCD12');
    expect(written).toContain('AB**12');
  });

  it('sin módulos conectados queda delivered=false', async () => {
    auditor.record({ ...entry, modules: 0 });
    await flush();

    expect(log.mock.calls[0][0]).toMatchObject({
      newValue: { delivered: false, modules: 0 },
    });
  });

  it('nunca lanza ni rechaza aunque AuditService falle (solo un warn)', async () => {
    log.mockRejectedValue(new Error('BD caída'));

    expect(() => auditor.record(entry)).not.toThrow();
    await flush();

    expect(
      warn.mock.calls.some(([m]) => String(m).includes('No se pudo auditar')),
    ).toBe(true);
  });

  it('record es síncrono: no espera a la escritura', () => {
    log.mockReturnValue(new Promise(() => undefined));

    expect(auditor.record(entry)).toBeUndefined();
  });
});

describe('HubEventAuditor', () => {
  it('escribe el desplazamiento y el rechazo de orden, y nunca lanza si falla', async () => {
    const log = jest.fn().mockResolvedValue({});
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    const auditor = new HubEventAuditor({ log } as unknown as AuditService);

    auditor.recordDisplacement('gate-A', 'org-1', 3, 10);
    auditor.recordDoorOpenRejected(
      'gate-A',
      'org-1',
      'cmd-1',
      'vehicular',
      'clock_unsynced',
    );
    await new Promise((resolve) => setImmediate(resolve));

    expect(log.mock.calls[0][0]).toMatchObject({
      entityType: 'HubDisplacement',
      newValue: { hubId: 'gate-A', displacements: 3, windowMinutes: 10 },
    });
    expect(log.mock.calls[1][0]).toMatchObject({
      entityType: 'DoorOpenRejected',
      entityId: 'cmd-1',
      newValue: { executed: false, reason: 'clock_unsynced' },
    });

    log.mockRejectedValue(new Error('BD'));
    expect(() =>
      auditor.recordDisplacement('gate-A', null, 3, 10),
    ).not.toThrow();
    await new Promise((resolve) => setImmediate(resolve));
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});
