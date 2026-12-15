import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react-swc'
import tailwindcss from '@tailwindcss/vite'
import { fileURLToPath } from 'url'
import type { Plugin } from 'vite'
import { neutralizeMediapipeTelemetryPlugin } from './build/neutralizeMediapipeTelemetry'
import { legalPartiesWarningPlugin, stripLegalNotesPlugin } from './build/legalDocuments'

/**
 * Identifica cada build: define `__APP_VERSION__` en el bundle y emite `version.json` con el mismo id.
 * La app abierta lo compara con el archivo desplegado para saber que hay una versión nueva.
 * Solo en build: en dev y en tests la constante no existe y el chequeo queda inerte.
 */
function appVersionPlugin(): Plugin {
  const version = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
  return {
    name: 'vigilia-app-version',
    apply: 'build',
    config: () => ({ define: { __APP_VERSION__: JSON.stringify(version) } }),
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'version.json', source: JSON.stringify({ version }) })
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [stripLegalNotesPlugin(), react(), tailwindcss(), appVersionPlugin(), neutralizeMediapipeTelemetryPlugin(), legalPartiesWarningPlugin()],
  resolve: {
        alias: {
          // Se define un alias para el directorio src
          // Esto permite importar archivos desde src sin necesidad de especificar la ruta completa
          // Ejemplo: import {DashboardView} from '@/views/DashboardView'
          '@': fileURLToPath(new URL('./src', import.meta.url))
        }
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.{test,spec}.{ts,tsx}', 'build/**/*.test.ts'],
    // Sin procesar CSS en los tests, salvo el texto crudo de index.css: un test
    // de la política verifica qué fuentes externas carga (P7.F).
    css: { include: [/index\.css\?raw$/] },
    restoreMocks: true,
    // Los formularios de cámara y usuario rozan los 5 s por defecto bajo la carga de la suite completa.
    testTimeout: 15_000,
  },
})
