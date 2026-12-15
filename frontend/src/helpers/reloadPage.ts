/**
 * Recarga la pestaña. Aislada en su propio módulo porque `window.location.reload` no se puede
 * reemplazar en jsdom: los tests mockean este módulo en vez de la ventana.
 */
export function reloadPage(): void {
  window.location.reload()
}
