import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
import { notificationPanel, responseDialog, useIsResponseHeld, useOpenResponseId } from './responseDialogStore'

beforeEach(() => {
  responseDialog.reset()
  notificationPanel.setOpen(false)
})

describe('responseDialog', () => {
  it('abre un aviso y lo cierra', () => {
    const { result } = renderHook(() => useOpenResponseId())
    expect(result.current).toBeNull()
    act(() => responseDialog.open('a'))
    expect(result.current).toBe('a')
    act(() => responseDialog.close())
    expect(result.current).toBeNull()
  })

  it('un aviso retenido no se cierra solo y deja de estarlo al cerrar', () => {
    const { result } = renderHook(() => useIsResponseHeld('a'))
    act(() => {
      responseDialog.open('a')
      responseDialog.hold('a')
    })
    expect(result.current).toBe(true)
    act(() => responseDialog.close())
    expect(result.current).toBe(false)
  })

  it('abrir el que ya está abierto no cambia nada', () => {
    const { result } = renderHook(() => useOpenResponseId())
    act(() => responseDialog.open('a'))
    act(() => responseDialog.open('a'))
    expect(result.current).toBe('a')
  })

  it('el panel de avisos recuerda si está abierto', () => {
    expect(notificationPanel.isOpen()).toBe(false)
    notificationPanel.setOpen(true)
    expect(notificationPanel.isOpen()).toBe(true)
  })
})
