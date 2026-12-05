import { ToastContainer } from 'react-toastify'
import { useTheme } from '@/hooks/useTheme'

/** ToastContainer que sigue al tema resuelto (claro/oscuro). */
export function ThemedToastContainer() {
  const { resolvedTheme } = useTheme()

  return (
    <ToastContainer
      position="bottom-right"
      autoClose={5000}
      hideProgressBar={false}
      closeOnClick
      draggable
      pauseOnHover
      theme={resolvedTheme}
    />
  )
}
