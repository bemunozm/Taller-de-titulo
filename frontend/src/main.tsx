import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import Router from './router'
import './index.css'
import {
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query'
import 'react-toastify/dist/ReactToastify.css';
import { ThemeProvider } from '@/components/ThemeProvider'
import { ThemedToastContainer } from '@/components/ThemedToastContainer'

const queryClient = new QueryClient()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ThemeProvider>
      <QueryClientProvider client={queryClient}>
        <Router />
        <ThemedToastContainer />
      </QueryClientProvider>
    </ThemeProvider>
  </StrictMode>,
)
// If you want to start measuring performance in your app, pass a function
