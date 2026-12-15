import type { AuditService } from '../audit/audit.service';
import { AuditAction, AuditModule } from '../audit/entities/audit-log.entity';
import {
  HOUSEHOLD_INVITATION_EXPIRATION_CRON_JOB,
  HouseholdInvitationExpirationService,
} from './household-invitation-expiration.service';
import type { HouseholdInvitationsService } from './household-invitations.service';

describe('HouseholdInvitationExpirationService', () => {
  let expireStale: jest.Mock;
  let log: jest.Mock;
  let service: HouseholdInvitationExpirationService;

  beforeEach(() => {
    expireStale = jest.fn().mockResolvedValue([]);
    log = jest.fn().mockResolvedValue(undefined);
    service = new HouseholdInvitationExpirationService(
      { expireStale } as unknown as HouseholdInvitationsService,
      { log } as unknown as AuditService,
    );
  });

  it('el cron tiene nombre propio (scheduled-jobs.boot.spec.ts lo exige)', () => {
    expect(HOUSEHOLD_INVITATION_EXPIRATION_CRON_JOB).toBe(
      'household-invitations.expire',
    );
  });

  it('cada solicitud vencida queda en la auditoría sin actor (la hace el sistema) y con el condominio', async () => {
    expireStale.mockResolvedValue([
      {
        id: 'inv-1',
        organizationId: 'org-1',
        familyId: 'fam-1',
        requestedById: 'head-1',
        name: 'Pedro',
      },
    ]);

    await service.expireStaleInvitations();

    expect(log).toHaveBeenCalledTimes(1);
    const [[entry]] = log.mock.calls as [[Record<string, unknown>]];
    expect(entry).toMatchObject({
      module: AuditModule.FAMILIES,
      action: AuditAction.INVITATION_EXPIRE,
      entityType: 'HouseholdInvitation',
      entityId: 'inv-1',
      organizationId: 'org-1',
      newValue: {
        id: 'inv-1',
        familyId: 'fam-1',
        requestedById: 'head-1',
        status: 'expired',
      },
    });
    expect(entry.userId).toBeUndefined();
    // Sin el nombre del invitado en la bitácora.
    expect(JSON.stringify(entry)).not.toContain('Pedro');
  });

  it('sin vencidas no audita', async () => {
    await service.expireStaleInvitations();

    expect(log).not.toHaveBeenCalled();
  });

  it('un fallo del barrido no lanza (queda en el log)', async () => {
    expireStale.mockRejectedValue(new Error('db down'));

    await expect(service.expireStaleInvitations()).resolves.toBeUndefined();
  });

  it('un fallo al auditar una no impide auditar las demás', async () => {
    expireStale.mockResolvedValue([
      {
        id: 'a',
        organizationId: 'o',
        familyId: 'f',
        requestedById: null,
        name: null,
      },
      {
        id: 'b',
        organizationId: 'o',
        familyId: 'f',
        requestedById: null,
        name: null,
      },
    ]);
    log.mockRejectedValueOnce(new Error('audit down'));

    await service.expireStaleInvitations();

    expect(log).toHaveBeenCalledTimes(2);
  });
});
