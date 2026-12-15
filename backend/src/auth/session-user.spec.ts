import { publicSessionUser } from './session-user';

describe('publicSessionUser', () => {
  it('quita la clave de R2, la URL legacy y image; agrega hasProfilePicture', () => {
    const result = publicSessionUser(
      {
        id: 'u1',
        name: 'Ana',
        image: 'https://res.cloudinary.com/x/y.jpg',
        profilePicture: 'https://res.cloudinary.com/x/y.jpg',
        profilePictureKey: 'users/u1/profile/k.jpg',
      },
      true,
    );

    expect(result).toEqual({ id: 'u1', name: 'Ana', hasProfilePicture: true });
    expect(JSON.stringify(result)).not.toMatch(/cloudinary|users\/u1\/profile/);
  });

  it('no muta el original', () => {
    const user = { id: 'u1', profilePictureKey: 'k' };
    publicSessionUser(user, false);
    expect(user.profilePictureKey).toBe('k');
  });
});
