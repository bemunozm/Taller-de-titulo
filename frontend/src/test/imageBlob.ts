/** Blob de imagen de prueba: lo que devolvería `fetchImageBlob` al pedir una foto. */
export function imageBlob(type = 'image/jpeg'): Blob {
  return new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], { type })
}
