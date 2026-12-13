import { readFileSync } from 'fs';
import { join } from 'path';
import { PATH_METADATA, METHOD_METADATA } from '@nestjs/common/constants';
import { RequestMethod } from '@nestjs/common';
import { AuditAction } from '../audit/entities/audit-log.entity';
import {
  DEFAULT_THROTTLER_NAME,
  RATE_LIMIT_POLICIES,
} from '../common/rate-limit/rate-limit.policies';
import { maskEmailForNotice } from '../mail/templates/format';
import { VERIFICATION_LINK_TTL_HOURS } from '../mail/templates/account-emails';
import { PENDING_EMAIL_CHANGES_TABLE } from './entities/pending-email-change.entity';
import { AuthController } from './auth.controller';
import {
  EMAIL_CHANGE_REQUEST_ATTEMPTS,
  WRONG_PASSWORD_ATTEMPTS,
  WRONG_PASSWORD_LOCKED_MESSAGE,
} from './account-attempts.constants';
import { ACCOUNT_ATTEMPTS_TABLE } from './entities/account-attempt.entity';
import {
  EMAIL_CHANGE_CANCELLED_MESSAGE,
  EMAIL_CHANGE_CONFIRMED_MESSAGE,
  EMAIL_CHANGE_CONFIRM_PATH,
  EMAIL_CHANGE_INVALID_LINK_MESSAGE,
  EMAIL_CHANGE_LINK_TTL_HOURS,
  EMAIL_CHANGE_NOTHING_TO_CANCEL_MESSAGE,
  EMAIL_CHANGE_NO_PASSWORD_MESSAGE,
  EMAIL_CHANGE_REQUESTED_MESSAGE,
  EMAIL_CHANGE_REQUESTS_PER_WINDOW,
  EMAIL_CHANGE_SAME_EMAIL_MESSAGE,
  EMAIL_CHANGE_SESSIONS_FAILED_MESSAGE,
  EMAIL_CHANGE_TOO_MANY_REQUESTS_MESSAGE,
  EMAIL_CHANGE_WRONG_PASSWORD_MESSAGE,
  OWN_EMAIL_CHANGE_VIA_PROFILE_MESSAGE,
} from './email-change.constants';

interface EmailChangeContract {
  constants: {
    linkTtlHours: number;
    confirmFrontendPath: string;
    maskedEmailFormat: string;
    requestLimits: Record<string, string>;
  };
  messages: Record<string, string>;
  endpoints: Record<
    string,
    { endpoint: string; rateLimit: string; status: number }
  >;
  auditActions: string[];
  storage: {
    table: string;
    migration: string;
    attemptsTable: string;
    attemptsMigration: string;
  };
}

const ROOT = join(__dirname, '..', '..', '..');
const contract = JSON.parse(
  readFileSync(join(ROOT, 'contracts', 'account-email-change.json'), 'utf8'),
) as EmailChangeContract;

const METHOD_NAMES: Record<number, string> = {
  [RequestMethod.GET]: 'GET',
  [RequestMethod.POST]: 'POST',
  [RequestMethod.DELETE]: 'DELETE',
};

/** `GET /auth/email-change` -> ruta y método declarados en el controller. */
function routeOf(method: string): string {
  const handler = (
    AuthController.prototype as unknown as Record<string, () => unknown>
  )[method];
  const path = Reflect.getMetadata(PATH_METADATA, handler) as string;
  const verb = Reflect.getMetadata(METHOD_METADATA, handler) as number;
  return `${METHOD_NAMES[verb]} /auth/${path}`;
}

/**
 * Fija el código contra `contracts/account-email-change.json` (fuente de
 * verdad del frontend): si el contrato o el código cambian, esta prueba falla.
 */
describe('contracts/account-email-change.json', () => {
  it('los mensajes del contrato son EXACTAMENTE los del código', () => {
    expect(contract.messages).toEqual({
      requested: EMAIL_CHANGE_REQUESTED_MESSAGE,
      confirmed: EMAIL_CHANGE_CONFIRMED_MESSAGE,
      confirmedSessionsNotClosed: `${EMAIL_CHANGE_CONFIRMED_MESSAGE} ${EMAIL_CHANGE_SESSIONS_FAILED_MESSAGE}`,
      cancelled: EMAIL_CHANGE_CANCELLED_MESSAGE,
      nothingToCancel: EMAIL_CHANGE_NOTHING_TO_CANCEL_MESSAGE,
      passwordLocked: WRONG_PASSWORD_LOCKED_MESSAGE,
      wrongPassword: EMAIL_CHANGE_WRONG_PASSWORD_MESSAGE,
      noPassword: EMAIL_CHANGE_NO_PASSWORD_MESSAGE,
      sameEmail: EMAIL_CHANGE_SAME_EMAIL_MESSAGE,
      tooManyRequests: EMAIL_CHANGE_TOO_MANY_REQUESTS_MESSAGE,
      invalidLink: EMAIL_CHANGE_INVALID_LINK_MESSAGE,
      useEmailChangeRoute: OWN_EMAIL_CHANGE_VIA_PROFILE_MESSAGE,
    });
  });

  it('las rutas, el método y la política de tasa de cada endpoint son los del controller', () => {
    const expected: Array<[string, string, keyof typeof RATE_LIMIT_POLICIES]> =
      [
        ['request', 'requestEmailChange', 'auth-password'],
        ['pending', 'getPendingEmailChange', 'auth-email-change-pending'],
        ['cancel', 'cancelEmailChange', 'auth-email-change-pending'],
        ['confirm', 'confirmEmailChange', 'auth-email-change-confirm'],
      ];
    expect(Object.keys(contract.endpoints)).toEqual(
      expected.map(([name]) => name),
    );
    for (const [name, method, policy] of expected) {
      const entry = contract.endpoints[name];
      expect(entry.endpoint).toBe(routeOf(method));
      expect(entry.status).toBe(200);
      expect(entry.rateLimit.startsWith(policy)).toBe(true);
      const handler = (
        AuthController.prototype as unknown as Record<string, () => unknown>
      )[method];
      expect(
        Reflect.getMetadata(
          `THROTTLER:LIMIT${DEFAULT_THROTTLER_NAME}`,
          handler,
        ),
      ).toBe(RATE_LIMIT_POLICIES[policy].limit);
    }
  });

  it('constantes: vigencia del enlace, ruta del frontend, tope por hora y tabla', () => {
    expect(contract.constants.linkTtlHours).toBe(VERIFICATION_LINK_TTL_HOURS);
    expect(contract.constants.linkTtlHours).toBe(EMAIL_CHANGE_LINK_TTL_HOURS);
    expect(contract.constants.confirmFrontendPath).toBe(
      EMAIL_CHANGE_CONFIRM_PATH,
    );
    expect(contract.constants.requestLimits.perHour).toContain(
      `${EMAIL_CHANGE_REQUESTS_PER_WINDOW} cambios`,
    );
    expect(contract.storage.table).toBe(PENDING_EMAIL_CHANGES_TABLE);
    expect(contract.storage.attemptsTable).toBe(ACCOUNT_ATTEMPTS_TABLE);
    expect(
      readFileSync(
        join(
          ROOT,
          'backend',
          'src',
          contract.storage.attemptsMigration.replace('backend/src/', ''),
        ),
        'utf8',
      ),
    ).toContain(`"${ACCOUNT_ATTEMPTS_TABLE}"`);
    // Los topes del contrato son los del código (5 en 15 min; 3 por hora).
    expect(contract.constants.requestLimits.wrongPassword).toContain(
      `${WRONG_PASSWORD_ATTEMPTS.limit} contrasenas incorrectas en ${WRONG_PASSWORD_ATTEMPTS.windowMs / 60000} minutos`,
    );
    expect(EMAIL_CHANGE_REQUEST_ATTEMPTS.limit).toBe(3);
    expect(
      readFileSync(
        join(
          ROOT,
          'backend',
          'src',
          contract.storage.migration.replace('backend/src/', ''),
        ),
        'utf8',
      ),
    ).toContain(`"${PENDING_EMAIL_CHANGES_TABLE}"`);
  });

  it('la dirección enmascarada del ejemplo es la que arma maskEmailForNotice', () => {
    expect(contract.constants.maskedEmailFormat).toContain(
      maskEmailForNotice('nuevo@example.com'),
    );
  });

  it('las acciones de auditoría del contrato son las del enum', () => {
    expect(contract.auditActions).toEqual([
      AuditAction.EMAIL_CHANGE_REQUEST,
      AuditAction.EMAIL_CHANGE_CONFIRM,
      AuditAction.EMAIL_CHANGE_CANCEL,
    ]);
  });
});
