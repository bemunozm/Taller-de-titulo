import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import 'react-toastify/dist/ReactToastify.css'
import Router from './router'
import { ThemedToastContainer } from '@/components/ThemedToastContainer'

const queryClient = new QueryClient()

/** La app completa (sesión humana, kiosko fijo, administración). Se carga aparte de la página del visitante. */
export function AppRoot() {
  return (
    <QueryClientProvider client={queryClient}>
      <Router />
      <ThemedToastContainer />
    </QueryClientProvider>
  )
}
