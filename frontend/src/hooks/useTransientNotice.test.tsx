import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useTransientNotice } from './useTransientNotice'

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('useTransientNotice', () => {
  it('muestra el mensaje y se va solo', () => {
    const { result } = renderHook(() => useTransientNotice(6000))
    act(() => result.current.show({ text: 'Eliminaste un aviso', actionLabel: 'Deshacer' }))
    expect(result.current.notice).toMatchObject({ text: 'Eliminaste un aviso', actionLabel: 'Deshacer' })
    act(() => {
      vi.advanceTimersByTime(6001)
    })
    expect(result.current.notice).toBeNull()
  })

  it('un mensaje nuevo reinicia el tiempo del anterior', () => {
    const { result } = renderHook(() => useTransientNotice(6000))
    act(() => result.current.show({ text: 'Uno' }))
    act(() => {
      vi.advanceTimersByTime(4000)
    })
    act(() => result.current.show({ text: 'Dos' }))
    act(() => {
      vi.advanceTimersByTime(4000)
    })
    expect(result.current.notice?.text).toBe('Dos')
  })

  it('se puede quitar a mano y al desmontar no deja temporizadores', () => {
    const { result, unmount } = renderHook(() => useTransientNotice())
    act(() => result.current.show({ text: 'Uno' }))
    act(() => result.current.clear())
    expect(result.current.notice).toBeNull()
    act(() => result.current.show({ text: 'Dos' }))
    unmount()
    expect(vi.getTimerCount()).toBe(0)
  })
})
