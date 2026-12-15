/**
 * Usuario de la sesión de better-auth (`customSession`) tal como sale al
 * cliente: SIN la clave de la foto en R2 ni la URL legacy (Cloudinary) y con
 * `hasProfilePicture`. La imagen se pide a `GET /users/:id/profile-picture`.
 */
export function publicSessionUser<T extends object>(
  user: T,
  hasProfilePicture: boolean,
): Omit<T, 'profilePictureKey' | 'profilePicture' | 'image'> & {
  hasProfilePicture: boolean;
} {
  const copy = { ...user } as Record<string, unknown>;
  delete copy.profilePictureKey;
  delete copy.profilePicture;
  delete copy.image;
  return { ...copy, hasProfilePicture } as Omit<
    T,
    'profilePictureKey' | 'profilePicture' | 'image'
  > & { hasProfilePicture: boolean };
}
