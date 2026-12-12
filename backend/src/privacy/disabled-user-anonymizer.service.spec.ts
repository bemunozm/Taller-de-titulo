import { ConflictException } from '@nestjs/common';
import type { AnonymizationTarget, UsersService } from '../users/users.service';
import type { MailService } from '../mail/mail.service';
import { createMediaServiceKit } from '../test-utils/media-service.fake';
import { DisabledUserAnonymizer } from './disabled-user-anonymizer.service';

const USER_ID = '2d7f8f57-4b8c-4b75-9f38-7dab5a5e2c03';
const PHOTO_KEY = `users/${USER_ID}/profile/00000000-0000-4000-8000-0000000000aa.jpg`;
const LEGACY_URL =
  'https://res.cloudinary.com/demo/image/upload/v1/profile-pictures/a.jpg';

const flushNotice = (): Promise<void> =>
  new Promise((resolve) => setImmediate(resolve));

function target(overrides: Partial<AnonymizationTarget> = {}) {
  return {
    id: USER_ID,
    disabled: true,
    anonymizedAt: null,
    profilePictureKey: PHOTO_KEY,
    profilePicture: null,
    image: null,
    ...overrides,
  } satisfies AnonymizationTarget;
}

describe('DisabledUserAnonymizer (R2)', () => {
  let findAnonymizationTarget: jest.Mock;
  let anonymizeDisabledUser: jest.Mock;
  let findErasureNoticeRecipient: jest.Mock;
  let accountDataErased: jest.Mock;
  let kit: ReturnType<typeof createMediaServiceKit>;
  let anonymizer: DisabledUserAnonymizer;

  beforeEach(() => {
    findAnonymizationTarget = jest.fn().mockResolvedValue(target());
    anonymizeDisabledUser = jest.fn().mockResolvedValue('anonymized');
    findErasureNoticeRecipient = jest
      .fn()
      .mockResolvedValue({ email: 'ana@example.com', name: 'Ana Rojas' });
    accountDataErased = jest.fn().mockResolvedValue(undefined);
    kit = createMediaServiceKit();
    kit.seed(PHOTO_KEY);
    anonymizer = new DisabledUserAnonymizer(
      {
        findAnonymizationTarget,
        anonymizeDisabledUser,
        findErasureNoticeRecipient,
      } as unknown as UsersService,
      kit.media,
      { accountDataErased } as unknown as MailService,
    );
  });

  it('borra el objeto de la foto en R2 y después anonimiza sin conservar la clave', async () => {
    await expect(anonymizer.anonymize(USER_ID)).resolves.toEqual({
      alreadyAnonymized: false,
      picturesDeleted: 1,
      picturePending: false,
    });

    expect(kit.driver.objects.has(PHOTO_KEY)).toBe(false);
    expect(anonymizeDisabledUser).toHaveBeenCalledWith(USER_ID, {
      keepPictures: false,
      expectedKey: PHOTO_KEY,
    });
  });

  it('R2 falla: anonimiza igual pero conserva la clave para reintentar', async () => {
    kit.driver.failDeleteOf.add(PHOTO_KEY);

    await expect(anonymizer.anonymize(USER_ID)).resolves.toEqual({
      alreadyAnonymized: false,
      picturesDeleted: 0,
      picturePending: true,
    });

    expect(kit.driver.objects.has(PHOTO_KEY)).toBe(true);
    expect(anonymizeDisabledUser).toHaveBeenCalledWith(USER_ID, {
      keepPictures: true,
      expectedKey: PHOTO_KEY,
    });
  });

  it('solo URLs legacy (Cloudinary): no hay nada que borrar en R2, solo se limpian', async () => {
    findAnonymizationTarget.mockResolvedValueOnce(
      target({ profilePictureKey: null, profilePicture: LEGACY_URL }),
    );
    const deleteMany = jest.spyOn(kit.driver, 'deleteMany');

    await expect(anonymizer.anonymize(USER_ID)).resolves.toEqual({
      alreadyAnonymized: false,
      picturesDeleted: 0,
      picturePending: false,
    });

    expect(deleteMany).not.toHaveBeenCalled();
    expect(anonymizeDisabledUser).toHaveBeenCalledWith(USER_ID, {
      keepPictures: false,
      expectedKey: null,
    });
  });

  it('carrera con el traspaso: la foto se movió a R2 entre la lectura (solo legacy) y la baja -> no se anonimiza esa ronda, se relee y se borra el objeto nuevo', async () => {
    const NEW_KEY = `users/${USER_ID}/profile/00000000-0000-4000-8000-0000000000bb.jpg`;
    kit.seed(NEW_KEY);
    findAnonymizationTarget
      .mockResolvedValueOnce(
        target({ profilePictureKey: null, profilePicture: LEGACY_URL }),
      )
      .mockResolvedValueOnce(target({ profilePictureKey: NEW_KEY }));
    // 1.ª ronda: bajo el lock la clave ya es otra -> no anonimiza.
    anonymizeDisabledUser.mockResolvedValueOnce('key-changed');
    anonymizeDisabledUser.mockResolvedValueOnce('anonymized');

    await expect(anonymizer.anonymize(USER_ID)).resolves.toEqual({
      alreadyAnonymized: false,
      picturesDeleted: 1,
      picturePending: false,
    });

    expect(anonymizeDisabledUser).toHaveBeenNthCalledWith(1, USER_ID, {
      keepPictures: false,
      expectedKey: null,
    });
    expect(anonymizeDisabledUser).toHaveBeenNthCalledWith(2, USER_ID, {
      keepPictures: false,
      expectedKey: NEW_KEY,
    });
    expect(kit.driver.objects.has(NEW_KEY)).toBe(false);
  });

  it('si la clave sigue cambiando, tras las rondas queda pendiente (la retención lo reintenta)', async () => {
    anonymizeDisabledUser.mockResolvedValue('key-changed');

    const result = await anonymizer.anonymize(USER_ID);

    expect(anonymizeDisabledUser).toHaveBeenCalledTimes(3);
    expect(result.picturePending).toBe(true);
  });

  describe('aviso por correo de datos eliminados', () => {
    it('avisa a la dirección que la cuenta tenía ANTES de anonimizar, y solo después de confirmarlo', async () => {
      await anonymizer.anonymize(USER_ID);

      await flushNotice();
      expect(accountDataErased).toHaveBeenCalledWith(
        { email: 'ana@example.com', name: 'Ana Rojas' },
        { photosPending: false },
      );
      expect(
        findErasureNoticeRecipient.mock.invocationCallOrder[0],
      ).toBeLessThan(anonymizeDisabledUser.mock.invocationCallOrder[0]);
      expect(anonymizeDisabledUser.mock.invocationCallOrder[0]).toBeLessThan(
        accountDataErased.mock.invocationCallOrder[0],
      );
    });

    it('si la anonimización falla (409 cuenta activa), no se envía nada', async () => {
      anonymizeDisabledUser.mockRejectedValueOnce(
        new ConflictException('deshabilitada'),
      );

      await expect(anonymizer.anonymize(USER_ID)).rejects.toBeInstanceOf(
        ConflictException,
      );

      expect(accountDataErased).not.toHaveBeenCalled();
    });

    it('si la clave de la foto sigue cambiando (no se anonimizó), no se envía nada', async () => {
      anonymizeDisabledUser.mockResolvedValue('key-changed');

      await anonymizer.anonymize(USER_ID);

      expect(accountDataErased).not.toHaveBeenCalled();
    });

    it('una cuenta que ya estaba anonimizada no recibe el correo otra vez (idempotente)', async () => {
      findAnonymizationTarget.mockResolvedValue(
        target({ anonymizedAt: new Date() }),
      );
      findErasureNoticeRecipient.mockResolvedValue(null);
      anonymizeDisabledUser.mockResolvedValue('already-anonymized');

      await anonymizer.anonymize(USER_ID);
      await flushNotice();

      expect(accountDataErased).not.toHaveBeenCalled();
    });

    it('doble anonimización simultánea: solo la llamada que hizo la transición avisa (una sola notificación)', async () => {
      // Las dos leyeron el destinatario ANTES de que alguna anonimizara; la
      // base de datos (bajo el lock de la fila) deja que solo una haga la transición.
      anonymizeDisabledUser
        .mockResolvedValueOnce('anonymized')
        .mockResolvedValueOnce('already-anonymized');

      await Promise.all([
        anonymizer.anonymize(USER_ID),
        anonymizer.anonymize(USER_ID),
      ]);
      await flushNotice();

      expect(accountDataErased).toHaveBeenCalledTimes(1);
    });

    it('con la foto pendiente de borrar en R2 lo informa para que el correo no afirme que se eliminó', async () => {
      kit.driver.failDeleteOf.add(PHOTO_KEY);

      await anonymizer.anonymize(USER_ID);
      await flushNotice();

      expect(accountDataErased).toHaveBeenCalledWith(
        { email: 'ana@example.com', name: 'Ana Rojas' },
        { photosPending: true },
      );
    });

    it('por defecto el aviso va en segundo plano: no demora el resultado', async () => {
      let finish: () => void = () => undefined;
      accountDataErased.mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            finish = resolve;
          }),
      );

      await expect(anonymizer.anonymize(USER_ID)).resolves.toMatchObject({
        alreadyAnonymized: false,
      });

      finish();
    });

    it('con awaitNotice (barrido de retención) espera cada aviso antes de seguir: salen en secuencia', async () => {
      const order: string[] = [];
      accountDataErased.mockImplementation(async () => {
        order.push('aviso:inicio');
        await flushNotice();
        order.push('aviso:fin');
      });

      await anonymizer.anonymize(USER_ID, { awaitNotice: true });
      order.push('anonymize:terminó');

      expect(order).toEqual(['aviso:inicio', 'aviso:fin', 'anonymize:terminó']);
    });

    it('con awaitNotice, un correo que falla no rompe la anonimización ni el barrido', async () => {
      accountDataErased.mockRejectedValue(new Error('smtp down'));

      await expect(
        anonymizer.anonymize(USER_ID, { awaitNotice: true }),
      ).resolves.toMatchObject({ alreadyAnonymized: false });
    });
  });

  it('cuenta activa: no toca R2 y el 409 de UsersService se propaga', async () => {
    findAnonymizationTarget.mockResolvedValueOnce(target({ disabled: false }));
    anonymizeDisabledUser.mockRejectedValueOnce(
      new ConflictException('deshabilitada'),
    );

    await expect(anonymizer.anonymize(USER_ID)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(kit.driver.objects.has(PHOTO_KEY)).toBe(true);
  });

  it('cuenta ya anonimizada (reintento de la foto): lo informa', async () => {
    findAnonymizationTarget.mockResolvedValueOnce(
      target({ anonymizedAt: new Date('2026-09-01T00:00:00Z') }),
    );

    await expect(anonymizer.anonymize(USER_ID)).resolves.toMatchObject({
      alreadyAnonymized: true,
      picturesDeleted: 1,
    });
  });

  it('sin foto: nada pendiente', async () => {
    findAnonymizationTarget.mockResolvedValueOnce(
      target({ profilePictureKey: null }),
    );

    await expect(anonymizer.anonymize(USER_ID)).resolves.toMatchObject({
      picturePending: false,
      picturesDeleted: 0,
    });
  });
});
