import type { MediaService } from '../storage/media.service';

/** Doble de `MediaService` para los specs de detecciones (sin R2 ni BD). */
export type MediaDouble = {
  [K in
    | 'storeImage'
    | 'readImage'
    | 'resolveImage'
    | 'deleteImage'
    | 'deleteImages']: jest.Mock;
};

export function createMediaDouble(): MediaDouble {
  return {
    storeImage: jest.fn().mockResolvedValue('stored'),
    readImage: jest.fn().mockResolvedValue(null),
    resolveImage: jest.fn().mockResolvedValue(null),
    deleteImage: jest.fn().mockResolvedValue(true),
    deleteImages: jest.fn().mockResolvedValue({ deleted: [], failed: [] }),
  };
}

export function asMediaService(double: MediaDouble): MediaService {
  return double as unknown as MediaService;
}
