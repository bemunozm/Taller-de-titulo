/** Altura y texto de un botón del pie según dónde esté: compacto en el panel, alto y ancho en la barra del celular. */
export function actionSize(layout: 'panel' | 'bar'): string {
  return layout === 'bar' ? 'min-h-12 flex-1 text-sm' : 'min-h-[38px] px-3.5 text-[13px] pointer-coarse:min-h-11'
}
