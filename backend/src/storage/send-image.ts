import { NotFoundException, StreamableFile } from '@nestjs/common';
import type { Response } from 'express';
import type { MediaImage } from './media.service';

/**
 * Cabecera de caché de toda imagen servida: privada y SIN caché. Con `max-age`
 * el navegador serviría la foto a otro usuario que inicie sesión en el mismo
 * equipo (PC compartido) o tras una revocación/supresión, sin consultar al
 * backend. El frontend guarda el Blob en memoria.
 */
export const IMAGE_CACHE_CONTROL = 'private, no-store';

/**
 * Respuesta HTTP de una imagen (contrato `read`): bytes en streaming con su
 * `Content-Type`, `Cache-Control: private, no-store` y
 * `X-Content-Type-Options: nosniff`. Se usa con `@Res({ passthrough: true })`.
 * `image === null` -> 404 con el MISMO mensaje que un recurso ajeno o
 * inexistente (no revela cuál de los casos fue).
 */
export function imageResponse(
  res: Pick<Response, 'set' | 'once'>,
  image: MediaImage | null,
  notFoundMessage: string,
): StreamableFile {
  if (!image) {
    throw new NotFoundException(notFoundMessage);
  }
  res.set({
    'Cache-Control': IMAGE_CACHE_CONTROL,
    'X-Content-Type-Options': 'nosniff',
  });
  // Nest hace `stream.pipe(res)`, que NO destruye el origen si el cliente corta
  // la descarga: el stream de R2 (un socket del pool del SDK) quedaría ocupado.
  res.once('close', () => {
    if (!image.stream.destroyed) image.stream.destroy();
  });
  return new StreamableFile(image.stream, {
    type: image.contentType,
    disposition: 'inline',
    ...(image.contentLength !== null ? { length: image.contentLength } : {}),
  });
}
