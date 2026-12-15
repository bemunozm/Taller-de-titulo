import type { ProfilePictureExtension } from '../storage/object-keys';

/** Token de inyección del descargador de fotos de perfil legacy. */
export const PROFILE_IMAGE_DOWNLOADER = Symbol('PROFILE_IMAGE_DOWNLOADER');

/** Resultado de una descarga. */
export type ProfileDownload =
  | { kind: 'ok'; bytes: Buffer; extension: ProfilePictureExtension }
  /** No hay nada que descargar (404/410, host no permitido, no es imagen): no se reintenta. */
  | { kind: 'permanent'; reason: string }
  /** Falla pasajera (red, 5xx, timeout): se reintenta en un ciclo posterior. */
  | { kind: 'transient'; reason: string };

export interface ProfileImageDownloader {
  download(url: string): Promise<ProfileDownload>;
}

/** Tope de la foto de perfil (igual que el de subida: 5 MB). */
export const MAX_PROFILE_DOWNLOAD_BYTES = 5 * 1024 * 1024;
export const PROFILE_DOWNLOAD_TIMEOUT_MS = 10_000;

/** Extensión según la FIRMA real del archivo (no el content-type declarado). */
export function detectImageExtension(
  bytes: Buffer,
): ProfilePictureExtension | null {
  if (
    bytes.length >= 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  ) {
    return 'jpg';
  }
  if (
    bytes.length >= 8 &&
    bytes
      .subarray(0, 8)
      .equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  ) {
    return 'png';
  }
  if (
    bytes.length >= 12 &&
    bytes.subarray(0, 4).toString('latin1') === 'RIFF' &&
    bytes.subarray(8, 12).toString('latin1') === 'WEBP'
  ) {
    return 'webp';
  }
  return null;
}

/**
 * Anti-SSRF: solo `https://` y solo `res.cloudinary.com` (de ahí salieron las
 * fotos; la BD guardaba la URL que devolvió Cloudinary). Cualquier otro host
 * (IP, localhost, red interna) se rechaza sin conectarse.
 */
export function isAllowedLegacyProfileUrl(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  return (
    url.protocol === 'https:' &&
    url.hostname === 'res.cloudinary.com' &&
    url.port === '' &&
    url.username === '' &&
    url.password === ''
  );
}

/**
 * Descarga por HTTPS (sin SDK de Cloudinary) con plazo, sin seguir redirecciones
 * y con tope de tamaño leído en streaming. Valida el tipo real por firma.
 */
export class HttpsProfileImageDownloader implements ProfileImageDownloader {
  constructor(private readonly fetchFn: typeof fetch = fetch) {}

  async download(url: string): Promise<ProfileDownload> {
    if (!isAllowedLegacyProfileUrl(url)) {
      return { kind: 'permanent', reason: 'host no permitido' };
    }
    let response: Response;
    try {
      response = await this.fetchFn(url, {
        redirect: 'error',
        signal: AbortSignal.timeout(PROFILE_DOWNLOAD_TIMEOUT_MS),
      });
    } catch (error) {
      return { kind: 'transient', reason: errorName(error) };
    }
    if (response.status === 404 || response.status === 410) {
      return { kind: 'permanent', reason: `HTTP ${response.status}` };
    }
    if (!response.ok || !response.body) {
      return { kind: 'transient', reason: `HTTP ${response.status}` };
    }
    const declared = Number(response.headers.get('content-length') ?? 0);
    if (declared > MAX_PROFILE_DOWNLOAD_BYTES) {
      return { kind: 'permanent', reason: 'supera el tope de tamaño' };
    }
    const chunks: Buffer[] = [];
    let total = 0;
    try {
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        total += chunk.length;
        if (total > MAX_PROFILE_DOWNLOAD_BYTES) {
          return { kind: 'permanent', reason: 'supera el tope de tamaño' };
        }
        chunks.push(Buffer.from(chunk));
      }
    } catch (error) {
      return { kind: 'transient', reason: errorName(error) };
    }
    const bytes = Buffer.concat(chunks);
    const extension = detectImageExtension(bytes);
    if (!extension) {
      return { kind: 'permanent', reason: 'no es una imagen JPEG/PNG/WebP' };
    }
    return { kind: 'ok', bytes, extension };
  }
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : 'error';
}
