import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeNotification } from '@/test/notificationFixtures'
import { NOTIFICATION_TOAST_MS, showNotificationToast } from './notificationToast'

const toastMock = vi.hoisted(() => vi.fn())
vi.mock('react-toastify', () => ({ toast: toastMock }))

beforeEach(() => {
  toastMock.mockClear()
})

describe('showNotificationToast', () => {
  it('muestra el aviso 5 segundos, con un id estable y sin colores fijos', () => {
    const item = makeNotification({ id: 'n-7' })
    showNotificationToast(item, vi.fn())
    const [, options] = toastMock.mock.calls[0] as [unknown, Record<string, unknown> & { style: Record<string, string> }]
    expect(options).toMatchObject({ toastId: 'notification-n-7', autoClose: NOTIFICATION_TOAST_MS, closeOnClick: true })
    expect(options.style.color).toBe('var(--c-brand-fg)')
    expect(JSON.stringify(options.style)).not.toMatch(/#[0-9a-f]{3,8}/i)
  })

  it('al tocarlo abre ese aviso', () => {
    const onOpen = vi.fn()
    const item = makeNotification({ id: 'n-8' })
    showNotificationToast(item, onOpen)
    const [, options] = toastMock.mock.calls[0] as [unknown, { onClick: () => void }]
    options.onClick()
    expect(onOpen).toHaveBeenCalledWith(item)
  })
})
