const EXTENSIONS: Readonly<Record<string, string>> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
}

/** Nombre de archivo para descargar `blob`: base + extensión según su tipo (JPEG si no se reconoce). */
export function imageFilename(baseName: string, blob: Blob): string {
  return `${baseName}.${EXTENSIONS[blob.type] ?? 'jpg'}`
}
