import { ConflictException } from '@nestjs/common';
import type { AnonymizationTarget, UsersService } from '../users/users.service';
import { createMediaServiceKit } from '../test-utils/media-service.fake';
import { DisabledUserAnonymizer } from './disabled-user-anonymizer.service';

const USER_ID = '2d7f8f57-4b8c-4b75-9f38-7dab5a5e2c03';
const PHOTO_KEY = `users/${USER_ID}/profile/00000000-0000-4000-8000-0000000000aa.jpg`;
const LEGACY_URL =
  'https://res.cloudinary.com/demo/image/upload/v1/profile-pictures/a.jpg';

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
  let kit: ReturnType<typeof createMediaServiceKit>;
  let anonymizer: DisabledUserAnonymizer;

  beforeEach(() => {
    findAnonymizationTarget = jest.fn().mockResolvedValue(target());
    anonymizeDisabledUser = jest.fn().mockResolvedValue(undefined);
    kit = createMediaServiceKit();
    kit.seed(PHOTO_KEY);
    anonymizer = new DisabledUserAnonymizer(
      {
        findAnonymizationTarget,
        anonymizeDisabledUser,
      } as unknown as UsersService,
      kit.media,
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
