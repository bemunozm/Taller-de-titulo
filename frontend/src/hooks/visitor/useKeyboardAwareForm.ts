import { useEffect, type RefObject } from 'react'

/** Variable CSS con el alto que el teclado del sistema le quita a la página; el marco la suma a su margen inferior. */
export const KEYBOARD_INSET_VAR = '--visitor-kb'

const BREATHING_ROOM_PX = 16

/**
 * Mantiene a la vista el formulario (campo y botón) cuando el teclado del sistema se abre. En iOS el teclado
 * no achica la página, solo el área visible (`visualViewport`): sin ayuda, el botón queda debajo del teclado.
 * Se le da a la página el alto del teclado como margen inferior (para que haya por dónde desplazar) y, mientras
 * el campo tiene el foco, se desplaza lo justo para que el borde inferior del formulario quede visible.
 */
export function useKeyboardAwareForm(formRef: RefObject<HTMLElement | null>, inputRef: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const viewport = window.visualViewport
    if (!viewport) return undefined
    const root = document.documentElement

    const update = () => {
      const inset = Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop)
      root.style.setProperty(KEYBOARD_INSET_VAR, `${Math.round(inset)}px`)
      const form = formRef.current
      if (!form || document.activeElement !== inputRef.current) return
      const visibleBottom = viewport.offsetTop + viewport.height
      const overflow = form.getBoundingClientRect().bottom + BREATHING_ROOM_PX - visibleBottom
      // Si no cabe todo, el campo manda: nunca se sube tanto que su borde superior salga del área visible.
      const input = inputRef.current
      const room = input ? input.getBoundingClientRect().top - viewport.offsetTop - BREATHING_ROOM_PX / 2 : overflow
      const scroll = Math.min(overflow, Math.max(0, room))
      if (scroll > 0) window.scrollBy({ top: scroll })
    }

    const input = inputRef.current
    // El teclado termina de abrirse un instante después del foco.
    let timer: ReturnType<typeof setTimeout> | undefined
    const onFocus = () => {
      timer = setTimeout(update, 300)
    }
    viewport.addEventListener('resize', update)
    viewport.addEventListener('scroll', update)
    input?.addEventListener('focus', onFocus)
    update()
    return () => {
      viewport.removeEventListener('resize', update)
      viewport.removeEventListener('scroll', update)
      input?.removeEventListener('focus', onFocus)
      if (timer !== undefined) clearTimeout(timer)
      root.style.removeProperty(KEYBOARD_INSET_VAR)
    }
  }, [formRef, inputRef])
}
