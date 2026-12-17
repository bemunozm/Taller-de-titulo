import { act } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DirectCallResidentEvent } from '@/helpers/directCall'
import { makeIntercomCall } from '@/test/notificationFixtures'
import { renderWithProviders } from '@/test/renderWithProviders'
import type { NotificationItem } from '@/types/notifications'
import { residentDirectCall } from '@/services/residentDirectCall'
import { ResidentDirectCallHost } from './ResidentDirectCallHost'

vi.mock('@/lib/axios', () => ({ default: { post: vi.fn(), get: vi.fn() } }))

const pending = vi.hoisted(() => ({ items: [] as NotificationItem[] }))
vi.mock('@/hooks/useNotifications', () => ({ usePendingResponses: () => ({ items: pending.items }) }))

const socket = vi.hoisted(() => ({ handlers: new Set<(event: DirectCallResidentEvent) => void>() }))
vi.mock('@/services/WebSocketService', () => ({
  webSocketService: {
    onDirectCall: (handler: (event: DirectCallResidentEvent) => void) => {
      socket.handlers.add(handler)
      return () => socket.handlers.delete(handler)
    },
  },
}))

const future = () => new Date(Date.now() + 10 * 60_000).toISOString()

beforeEach(() => {
  pending.items = []
  socket.handlers.clear()
  Object.defineProperty(navigator, 'vibrate', { configurable: true, value: vi.fn(() => true) })
})

afterEach(() => {
  Reflect.deleteProperty(navigator, 'vibrate')
})

describe('ResidentDirectCallHost', () => {
  it('vibra una sola vez cuando llega "La visita pide hablar contigo"; los demás avisos no vibran', () => {
    pending.items = [makeIntercomCall({ id: 'n-1', expiresAt: future() })]
    const { rerender } = renderWithProviders(<ResidentDirectCallHost />)
    expect(navigator.vibrate).not.toHaveBeenCalled()

    pending.items = [...pending.items, makeIntercomCall({ id: 'n-2', expiresAt: future() }, { visitorWantsToTalk: true })]
    rerender(<ResidentDirectCallHost />)
    expect(navigator.vibrate).toHaveBeenCalledTimes(1)

    rerender(<ResidentDirectCallHost />)
    expect(navigator.vibrate).toHaveBeenCalledTimes(1)
  })

  it('reenvía concierge:direct_call al store de la llamada', () => {
    const handleEvent = vi.spyOn(residentDirectCall, 'handleEvent')
    renderWithProviders(<ResidentDirectCallHost />)
    const event: DirectCallResidentEvent = { sessionId: 's', callId: 'c', phase: 'ended', answeredByYou: true, cause: 'visitor_hangup' }
    act(() => socket.handlers.forEach((handler) => handler(event)))
    expect(handleEvent).toHaveBeenCalledWith(event)
  })

  it('deja un <audio playsInline> para la voz de la visita', () => {
    const { container } = renderWithProviders(<ResidentDirectCallHost />)
    const audio = container.querySelector('audio')
    expect(audio).not.toBeNull()
    expect(audio?.hasAttribute('playsinline')).toBe(true)
  })
})
