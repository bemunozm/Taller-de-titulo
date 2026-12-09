/**
 * Aserción de regresión: la respuesta (ya serializada como lo haría HTTP,
 * `JSON.stringify`) NO contiene una clave de objeto de R2 (`org/…`,
 * `users/…/profile/…`), un base64 de imagen (`/9j/…`), una ruta de frame ni una
 * URL de Cloudinary, y ningún campo de imagen/clave por nombre.
 */
const KEY_PATTERNS: readonly RegExp[] = [
  /org\/[0-9a-f-]{8,}\/(anomalies|pedestrian-passages|plates)\//i,
  /users\/[^"/]+\/profile\//i,
  /\/9j\/[A-Za-z0-9+/=]{4,}/,
  /res\.cloudinary\.com/i,
];

const FORBIDDEN_FIELDS = [
  'snapshotKey',
  'faceKey',
  'face_jpeg_b64',
  'plateCropKey',
  'fullFrameKey',
  'profilePictureKey',
  'snapshotJpegB64',
  'snapshot_jpeg_b64',
  'full_frame_jpeg_b64',
  'full_frame_path',
  'fullFramePath',
] as const;

export function expectNoMediaLeak(value: unknown): void {
  const json = JSON.stringify(value) ?? '';
  for (const pattern of KEY_PATTERNS) {
    expect(json).not.toMatch(pattern);
  }
  for (const field of FORBIDDEN_FIELDS) {
    expect(json).not.toContain(`"${field}"`);
  }
}
