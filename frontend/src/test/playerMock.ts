import { vi } from 'vitest'

/** Control del reproductor falso: qué estado informa al montarse y el espía de "Reintentar". */
export const playerMock = {
  status: 'live' as string,
  retry: vi.fn(),
}
