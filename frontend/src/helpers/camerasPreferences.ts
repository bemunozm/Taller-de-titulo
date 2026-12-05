export type CamerasViewMode = 'single' | 'mosaic'

export const CAMERAS_STORAGE_KEYS = {
  mode: 'cameras_view_mode',
  search: 'cameras_search',
} as const

function readItem(key: string): string | null {
  try {
    return window.localStorage.getItem(key)
  } catch {
    return null
  }
}

function writeItem(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value)
  } catch {
    // Almacenamiento bloqueado o lleno: la preferencia simplemente no se recuerda.
  }
}

export function readViewMode(): CamerasViewMode {
  const saved = readItem(CAMERAS_STORAGE_KEYS.mode)
  return saved === 'mosaic' ? 'mosaic' : 'single'
}

export function writeViewMode(mode: CamerasViewMode): void {
  writeItem(CAMERAS_STORAGE_KEYS.mode, mode)
}

export function readSearch(): string {
  return readItem(CAMERAS_STORAGE_KEYS.search) ?? ''
}

export function writeSearch(query: string): void {
  writeItem(CAMERAS_STORAGE_KEYS.search, query)
}
