import { ConfigService } from '@nestjs/config';
import { getDataSourceToken, getRepositoryToken } from '@nestjs/typeorm';
import { AuthService as BetterAuthService } from '@thallesp/nestjs-better-auth';
import {
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AuthService } from './auth.service';
import { UsersService } from '../users/users.service';
import { User } from '../users/entities/user.entity';
import { StorageService } from '../storage/storage.service';
import { MailService } from '../mail/mail.service';
import { AccountAttemptsService } from './account-attempts.service';
import { InMemoryAccountAttempts } from '../test-utils/in-memory-account-attempts';
import { MediaService } from '../storage/media.service';
import { MemoryStorageDriver } from '../storage/memory-storage.driver';
import { createMockRepository } from '../test-utils/mock-repository';
import { detectImageType } from './utils/image-signature.util';

// better-auth es ESM puro: el spec de AuthService ya lo importa vía el mock de
// moduleNameMapper (better-auth/api).

const USER_ID = '6f1d2c3b-4a5e-4f60-8a7b-9c0d1e2f3a4b';
const JPEG = Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
  Buffer.alloc(32, 1),
]);
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(32, 2),
]);
const WEBP = Buffer.concat([
  Buffer.from('RIFF', 'latin1'),
  Buffer.from([0x20, 0, 0, 0]),
  Buffer.from('WEBP', 'latin1'),
  Buffer.alloc(16, 3),
]);

function file(buffer: Buffer, mimetype: string): Express.Multer.File {
  return { buffer, mimetype, size: buffer.length } as Express.Multer.File;
}

describe('AuthService — foto de perfil en R2', () => {
  let service: AuthService;
  let driver: MemoryStorageDriver;
  let user: Partial<User>;
  /** `UsersService.replaceProfilePictureKey`: UPDATE condicionado a la clave leída. */
  const update = jest.fn();
  const findOne = jest.fn();
  const outboxDeleteBuilder = {
    delete: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    execute: jest.fn().mockResolvedValue({ affected: 0 }),
  };
  const outbox = { createQueryBuilder: jest.fn(() => outboxDeleteBuilder) };

  beforeEach(async () => {
    jest.clearAllMocks();
    driver = new MemoryStorageDriver();
    const storage = new StorageService(driver);
    const media = new MediaService(storage, outbox as never);
    user = { id: USER_ID, profilePictureKey: null, profilePicture: null };
    findOne.mockImplementation(() => Promise.resolve(user));
    update.mockImplementation(
      (_id: string, expected: string | null, next: string | null) => {
        if ((user.profilePictureKey ?? null) !== expected) {
          return Promise.resolve(false);
        }
        user.profilePictureKey = next;
        user.profilePicture = null;
        return Promise.resolve(true);
      },
    );
    const moduleRef = await Test.createTestingModule({
      providers: [
        AuthService,
        {
          provide: UsersService,
          useValue: { findOne, replaceProfilePictureKey: update },
        },
        { provide: StorageService, useValue: storage },
        { provide: MailService, useValue: {} },
        { provide: MediaService, useValue: media },
        { provide: ConfigService, useValue: { get: jest.fn() } },
        {
          provide: AccountAttemptsService,
          useValue: new InMemoryAccountAttempts(),
        },
        { provide: BetterAuthService, useValue: { api: {} } },
        {
          provide: getRepositoryToken(User),
          useValue: createMockRepository<User>(),
        },
        { provide: getDataSourceToken(), useValue: { query: jest.fn() } },
      ],
    }).compile();
    service = moduleRef.get(AuthService);
  });

  describe('detectImageType', () => {
    it('reconoce JPEG, PNG y WebP por firma; el resto es null', () => {
      expect(detectImageType(JPEG)?.contentType).toBe('image/jpeg');
      expect(detectImageType(PNG)?.contentType).toBe('image/png');
      expect(detectImageType(WEBP)?.contentType).toBe('image/webp');
      expect(detectImageType(Buffer.from('<svg xmlns=""/>'))).toBeNull();
      expect(detectImageType(Buffer.from('GIF89a......'))).toBeNull();
      expect(detectImageType(Buffer.alloc(0))).toBeNull();
    });
  });

  describe('uploadProfilePicture', () => {
    it('sube a R2 con la clave users/{id}/profile/{uuid}.jpg, guarda la clave y anula la URL legacy', async () => {
      user.profilePicture = 'https://res.cloudinary.com/x/old.jpg';
      const result = await service.uploadProfilePicture(
        USER_ID,
        file(JPEG, 'image/jpeg'),
      );

      expect(result).toEqual({ hasProfilePicture: true });
      expect(JSON.stringify(result)).not.toMatch(/users\/|cloudinary/);
      const [key] = [...driver.objects.keys()];
      expect(key).toMatch(
        new RegExp(`^users/${USER_ID}/profile/[0-9a-f-]{36}\\.jpg$`),
      );
      expect(driver.objects.get(key)?.contentType).toBe('image/jpeg');
      // UPDATE condicionado a la clave leída (ninguna) y con legacy anulada.
      expect(update).toHaveBeenCalledWith(USER_ID, null, key);
      expect(user.profilePicture).toBeNull();
    });

    it('PNG y WebP usan su extensión y content-type', async () => {
      await service.uploadProfilePicture(USER_ID, file(PNG, 'image/png'));
      const png = user.profilePictureKey as string;
      expect(png.endsWith('.png')).toBe(true);
      expect(driver.objects.get(png)?.contentType).toBe('image/png');
      await service.uploadProfilePicture(USER_ID, file(WEBP, 'image/webp'));
      const webp = user.profilePictureKey as string;
      expect(webp.endsWith('.webp')).toBe(true);
      expect(driver.objects.get(webp)?.contentType).toBe('image/webp');
    });

    it('acepta image/jpg como alias de image/jpeg', async () => {
      await expect(
        service.uploadProfilePicture(USER_ID, file(JPEG, 'image/jpg')),
      ).resolves.toEqual({ hasProfilePicture: true });
    });

    it.each([
      ['mimetype mentiroso (PNG declarado JPEG)', PNG, 'image/jpeg'],
      [
        'SVG con mimetype de imagen',
        Buffer.from('<svg onload="x()"/>'),
        'image/png',
      ],
      ['HTML disfrazado', Buffer.from('<html><script>'), 'image/jpeg'],
      ['mimetype no permitido', JPEG, 'image/gif'],
    ])(
      '%s -> 400 sin subir ni tocar al usuario',
      async (_name, bytes, mime) => {
        await expect(
          service.uploadProfilePicture(USER_ID, file(bytes, mime)),
        ).rejects.toBeInstanceOf(BadRequestException);
        expect(driver.objects.size).toBe(0);
        expect(update).not.toHaveBeenCalled();
      },
    );

    it('sin archivo -> 400; sobre 5 MB -> 400', async () => {
      await expect(
        service.uploadProfilePicture(USER_ID, undefined as never),
      ).rejects.toBeInstanceOf(BadRequestException);
      const big = Buffer.concat([JPEG, Buffer.alloc(5 * 1024 * 1024)]);
      await expect(
        service.uploadProfilePicture(USER_ID, file(big, 'image/jpeg')),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(driver.objects.size).toBe(0);
    });

    it('reemplazar borra el objeto anterior', async () => {
      await service.uploadProfilePicture(USER_ID, file(JPEG, 'image/jpeg'));
      const first = user.profilePictureKey as string;
      await service.uploadProfilePicture(USER_ID, file(PNG, 'image/png'));
      const second = user.profilePictureKey as string;

      expect(second).not.toBe(first);
      expect(driver.objects.has(first)).toBe(false);
      expect(driver.objects.has(second)).toBe(true);
    });

    it('si el borrado de la anterior falla, conserva la nueva y responde ok', async () => {
      await service.uploadProfilePicture(USER_ID, file(JPEG, 'image/jpeg'));
      const first = user.profilePictureKey as string;
      driver.failDeleteOf.add(first);

      await expect(
        service.uploadProfilePicture(USER_ID, file(PNG, 'image/png')),
      ).resolves.toEqual({ hasProfilePicture: true });
      expect(driver.objects.has(user.profilePictureKey as string)).toBe(true);
    });

    it('R2 caído -> 503 y el usuario no cambia', async () => {
      user.profilePictureKey = 'users/previo/profile/x.jpg';
      driver.failing = true;

      await expect(
        service.uploadProfilePicture(USER_ID, file(JPEG, 'image/jpeg')),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(update).not.toHaveBeenCalled();
      expect(user.profilePictureKey).toBe('users/previo/profile/x.jpg');
    });

    it('si falla guardar el usuario, el objeto nuevo se borra (sin huérfano)', async () => {
      update.mockRejectedValueOnce(new Error('db'));
      await expect(
        service.uploadProfilePicture(USER_ID, file(JPEG, 'image/jpeg')),
      ).rejects.toThrow();
      expect(driver.objects.size).toBe(0);
    });
  });

  describe('carreras de la foto de perfil', () => {
    it('doble clic: dos subidas leen la MISMA clave anterior; gana una y el objeto de la otra se borra (sin huérfano)', async () => {
      await service.uploadProfilePicture(USER_ID, file(JPEG, 'image/jpeg'));
      const previous = user.profilePictureKey as string;
      // Ambas leen `previous` antes de que cualquiera escriba.
      const snapshot = { ...user };
      findOne.mockImplementation(() => Promise.resolve({ ...snapshot }));

      const [a, b] = await Promise.all([
        service.uploadProfilePicture(USER_ID, file(PNG, 'image/png')),
        service.uploadProfilePicture(USER_ID, file(WEBP, 'image/webp')),
      ]);

      expect(a).toEqual({ hasProfilePicture: true });
      expect(b).toEqual({ hasProfilePicture: true });
      // Quedan exactamente el objeto referenciado: ni la anterior ni el perdedor.
      expect([...driver.objects.keys()]).toEqual([user.profilePictureKey]);
      expect(driver.objects.has(previous)).toBe(false);
    });

    it('si el UPDATE condicionado no afecta filas, borra el objeto nuevo y responde con el estado actual', async () => {
      update.mockResolvedValueOnce(false);
      findOne
        .mockResolvedValueOnce({ ...user }) // lectura inicial
        .mockResolvedValueOnce({
          ...user,
          profilePictureKey: 'users/otra/x.jpg',
        }); // estado actual

      await expect(
        service.uploadProfilePicture(USER_ID, file(JPEG, 'image/jpeg')),
      ).resolves.toEqual({ hasProfilePicture: true });
      expect(driver.objects.size).toBe(0);
    });

    it('borrar vs subir: si una subida cambió la clave mientras se borraba la vieja, la foto nueva NO se limpia', async () => {
      await service.uploadProfilePicture(USER_ID, file(JPEG, 'image/jpeg'));
      const old = user.profilePictureKey as string;
      // La BD devuelve una copia: lo que cambie después no muta lo ya leído.
      findOne.mockImplementation(() => Promise.resolve({ ...user }));
      jest.spyOn(driver, 'delete').mockImplementation(async (k) => {
        await (MemoryStorageDriver.prototype.delete.call(
          driver,
          k,
        ) as Promise<void>);
        // Mientras se borra la vieja, otra subida ya cambió la clave.
        user.profilePictureKey = 'users/nueva/profile/z.png';
      });

      await service.deleteProfilePicture(USER_ID);

      expect(driver.objects.has(old)).toBe(false);
      expect(user.profilePictureKey).toBe('users/nueva/profile/z.png');
    });
  });

  describe('deleteProfilePicture', () => {
    it('borra el objeto y limpia clave y legacy', async () => {
      await service.uploadProfilePicture(USER_ID, file(JPEG, 'image/jpeg'));
      const key = user.profilePictureKey as string;

      await expect(service.deleteProfilePicture(USER_ID)).resolves.toBe(
        'Foto de perfil eliminada exitosamente',
      );
      expect(driver.objects.has(key)).toBe(false);
      expect(user.profilePictureKey).toBeNull();
      expect(user.profilePicture).toBeNull();
    });

    it('si el borrado remoto falla -> 503 y CONSERVA la referencia', async () => {
      await service.uploadProfilePicture(USER_ID, file(JPEG, 'image/jpeg'));
      const key = user.profilePictureKey as string;
      driver.failDeleteOf.add(key);
      update.mockClear();

      await expect(
        service.deleteProfilePicture(USER_ID),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(update).not.toHaveBeenCalled();
      expect(user.profilePictureKey).toBe(key);
      expect(driver.objects.has(key)).toBe(true);
    });

    it('foto solo legacy (URL de Cloudinary): se anula sin tocar R2', async () => {
      user.profilePicture = 'https://res.cloudinary.com/x/old.jpg';
      await service.deleteProfilePicture(USER_ID);
      expect(user.profilePicture).toBeNull();
    });

    it('sin foto -> 400', async () => {
      await expect(
        service.deleteProfilePicture(USER_ID),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });
});
