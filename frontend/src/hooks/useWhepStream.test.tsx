import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import type { RefObject } from 'react'
import { FakePeerConnection, installWebRtcStubs } from '@/test/webrtcStubs'
import {
  WHEP_RETRY_BASE_DELAY_MS,
  WHEP_RETRY_JITTER_MIN,
  WHEP_RETRY_JITTER_SPAN,
  useWhepStream,
  withRetryJitter,
} from './useWhepStream'

const postMock = vi.hoisted(() => vi.fn())
vi.mock('@/lib/axios', () => ({ default: { post: postMock } }))

const flush = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms))
const videoRef: RefObject<HTMLVideoElement | null> = { current: null }

beforeEach(() => {
  vi.useFakeTimers()
  installWebRtcStubs()
  postMock.mockResolvedValue({ data: { answer: 'answer-sdp' } })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('withRetryJitter', () => {
  it('mantiene el retardo dentro de [0,75x, 1,25x]', () => {
    expect(withRetryJitter(1000, () => 0)).toBe(1000 * WHEP_RETRY_JITTER_MIN)
    expect(withRetryJitter(1000, () => 0.5)).toBe(1000)
    expect(withRetryJitter(1000, () => 0.999999)).toBeLessThan(1000 * (WHEP_RETRY_JITTER_MIN + WHEP_RETRY_JITTER_SPAN))
    expect(withRetryJitter(1000, () => 0.999999)).toBeGreaterThan(1240)
  })
})

describe('useWhepStream: jitter del backoff', () => {
  it('el primer reintento espera 0,75x con random=0 y 1,25x con random→1', async () => {
    postMock.mockRejectedValue(new Error('boom'))
    const low = renderHook(() => useWhepStream({ cameraId: 'a', enabled: true, videoRef, random: () => 0 }))
    await flush()
    expect(postMock).toHaveBeenCalledTimes(1)

    const lowDelay = WHEP_RETRY_BASE_DELAY_MS * WHEP_RETRY_JITTER_MIN
    await flush(lowDelay - 1)
    expect(postMock).toHaveBeenCalledTimes(1)
    await flush(1)
    expect(postMock).toHaveBeenCalledTimes(2)
    low.unmount()

    postMock.mockClear()
    const high = renderHook(() => useWhepStream({ cameraId: 'b', enabled: true, videoRef, random: () => 0.999999 }))
    await flush()
    expect(postMock).toHaveBeenCalledTimes(1)

    await flush(WHEP_RETRY_BASE_DELAY_MS * 1.25 - 5)
    expect(postMock).toHaveBeenCalledTimes(1)
    await flush(5)
    expect(postMock).toHaveBeenCalledTimes(2)
    high.unmount()
  })
})

describe('useWhepStream: retardo inicial', () => {
  it('pospone la negociación hasta cumplir startDelayMs', async () => {
    const { result } = renderHook(() => useWhepStream({ cameraId: 'a', enabled: true, videoRef, startDelayMs: 600 }))
    await flush(599)

    expect(FakePeerConnection.instances).toHaveLength(0)
    expect(postMock).not.toHaveBeenCalled()
    expect(result.current.status).toBe('connecting')

    await flush(1)
    expect(FakePeerConnection.instances).toHaveLength(1)
    expect(postMock).toHaveBeenCalledTimes(1)
  })

  it('se cancela limpio al desmontar antes de que venza', async () => {
    const { unmount } = renderHook(() => useWhepStream({ cameraId: 'a', enabled: true, videoRef, startDelayMs: 600 }))
    await flush(300)
    unmount()
    await flush(2000)

    expect(FakePeerConnection.instances).toHaveLength(0)
    expect(postMock).not.toHaveBeenCalled()
  })

  it('no retrasa "Reintentar" ni la reanudación tras una pausa', async () => {
    const { result, rerender } = renderHook(
      ({ enabled }) => useWhepStream({ cameraId: 'a', enabled, videoRef, startDelayMs: 600 }),
      { initialProps: { enabled: true } },
    )
    await flush(600)
    expect(postMock).toHaveBeenCalledTimes(1)

    rerender({ enabled: false })
    await flush()
    rerender({ enabled: true })
    await flush()
    expect(postMock).toHaveBeenCalledTimes(2)

    act(() => result.current.retry())
    await flush()
    expect(postMock).toHaveBeenCalledTimes(3)
  })

  it('sin startDelayMs conecta de inmediato', async () => {
    renderHook(() => useWhepStream({ cameraId: 'a', enabled: true, videoRef }))
    await flush()
    expect(postMock).toHaveBeenCalledTimes(1)
  })
})

describe('useWhepStream: calidad', () => {
  it('con "sub" el POST lleva quality: "sub"', async () => {
    renderHook(() => useWhepStream({ cameraId: 'a', enabled: true, videoRef, quality: 'sub' }))
    await flush()

    expect(postMock).toHaveBeenCalledTimes(1)
    expect(postMock.mock.calls[0][1]).toEqual({ offer: 'offer-sdp', cameraMount: 'a', quality: 'sub' })
  })

  it('con "main" o sin la prop el cuerpo es el de siempre, sin la clave quality', async () => {
    renderHook(() => useWhepStream({ cameraId: 'a', enabled: true, videoRef, quality: 'main' }))
    await flush()
    renderHook(() => useWhepStream({ cameraId: 'b', enabled: true, videoRef }))
    await flush()

    expect(postMock).toHaveBeenCalledTimes(2)
    expect(postMock.mock.calls[0][1]).toEqual({ offer: 'offer-sdp', cameraMount: 'a' })
    expect(postMock.mock.calls[1][1]).toEqual({ offer: 'offer-sdp', cameraMount: 'b' })
    expect(Object.keys(postMock.mock.calls[0][1])).not.toContain('quality')
    expect(Object.keys(postMock.mock.calls[1][1])).not.toContain('quality')
  })

  it('expone la calidad servida y trata una respuesta sin quality como "main"', async () => {
    postMock.mockResolvedValueOnce({ data: { answer: 'answer-sdp', quality: 'sub' } })
    const sub = renderHook(() => useWhepStream({ cameraId: 'a', enabled: true, videoRef, quality: 'sub' }))
    await flush()
    expect(sub.result.current.servedQuality).toBe('sub')
    sub.unmount()

    const legacy = renderHook(() => useWhepStream({ cameraId: 'b', enabled: true, videoRef, quality: 'sub' }))
    await flush()
    expect(legacy.result.current.servedQuality).toBe('main')
  })

  it('si el backend cae a "main" aunque se pidiera "sub", lo informa', async () => {
    postMock.mockResolvedValueOnce({ data: { answer: 'answer-sdp', quality: 'main' } })
    const { result } = renderHook(() => useWhepStream({ cameraId: 'a', enabled: true, videoRef, quality: 'sub' }))
    await flush()

    expect(result.current.servedQuality).toBe('main')
  })

  it('al cambiar la calidad cierra la conexión anterior y negocia otra con la nueva', async () => {
    postMock.mockResolvedValueOnce({ data: { answer: 'answer-sdp', quality: 'sub' } })
    const { result, rerender } = renderHook(
      ({ quality }: { quality: 'main' | 'sub' }) => useWhepStream({ cameraId: 'a', enabled: true, videoRef, quality }),
      { initialProps: { quality: 'sub' as 'main' | 'sub' } },
    )
    await flush()
    const first = FakePeerConnection.last
    expect(first.closed).toBe(false)
    expect(result.current.servedQuality).toBe('sub')

    rerender({ quality: 'main' })
    await flush()

    expect(first.closed).toBe(true)
    expect(FakePeerConnection.instances).toHaveLength(2)
    expect(FakePeerConnection.last.closed).toBe(false)
    expect(postMock).toHaveBeenCalledTimes(2)
    expect(postMock.mock.calls[1][1]).toEqual({ offer: 'offer-sdp', cameraMount: 'a' })
    expect(result.current.servedQuality).toBe('main')
  })

  it('cambiar la calidad no escalona de nuevo con startDelayMs y no deja conexiones vivas al desmontar', async () => {
    const { rerender, unmount } = renderHook(
      ({ quality }: { quality: 'main' | 'sub' }) =>
        useWhepStream({ cameraId: 'a', enabled: true, videoRef, quality, startDelayMs: 600 }),
      { initialProps: { quality: 'sub' as 'main' | 'sub' } },
    )
    await flush(600)
    rerender({ quality: 'main' })
    await flush()
    expect(postMock).toHaveBeenCalledTimes(2)

    unmount()
    await flush(5000)
    expect(FakePeerConnection.instances.every((instance) => instance.closed)).toBe(true)
    expect(postMock).toHaveBeenCalledTimes(2)
  })
})
