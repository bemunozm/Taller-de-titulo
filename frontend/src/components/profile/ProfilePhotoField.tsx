import { CameraIcon, PhotoIcon, TrashIcon } from '@heroicons/react/24/outline'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { useId } from 'react'
import { toast } from 'react-toastify'
import { deleteProfilePicture, uploadProfilePicture } from '@/api/AuthAPI'
import { CameraCapture } from '@/components/media/CameraCapture'
import { ProfileAvatar } from '@/components/profile/ProfileAvatar'
import { Button } from '@/components/ui/Button'
import { DANGER_TEXT_BUTTON, SECONDARY_BUTTON } from '@/components/visits/visitButtonStyles'
import { mediaQueryKey, profilePicturePath } from '@/helpers/mediaPaths'
import { useCameraCapture } from '@/hooks/useCameraCapture'

const ALLOWED_TYPES = ['image/jpeg', 'image/png', 'image/jpg', 'image/webp']
const MAX_SIZE_BYTES = 5 * 1024 * 1024

interface ProfilePhotoFieldProps {
  user: { id: string; name: string; hasProfilePicture?: boolean | null }
  /**
   * `row`: avatar a la izquierda (Mi perfil). `centered`: avatar grande arriba. `compact`: fila con botones del
   * rediseño (asistente de bienvenida).
   */
  layout?: 'row' | 'centered' | 'compact'
  /** Id del input de archivo; por defecto el de Mi perfil. */
  inputId?: string
}

/**
 * Foto de perfil: elegir un archivo, sacarla con la cámara o quitarla. Es la misma pieza en Mi perfil y
 * en la configuración inicial, con los mismos endpoints y validaciones.
 */
export function ProfilePhotoField({ user, layout = 'row', inputId = 'profile-picture-input' }: ProfilePhotoFieldProps) {
  const queryClient = useQueryClient()
  const hintId = useId()

  // La URL de la foto es la misma aunque cambie su contenido: se invalida la imagen
  // en caché y se recarga la sesión (el flag `hasProfilePicture` y el avatar del menú).
  const refreshProfilePicture = () => {
    const path = profilePicturePath({ id: user.id, hasProfilePicture: true })
    if (path) {
      void queryClient.invalidateQueries({ queryKey: mediaQueryKey(path) })
    }
    void queryClient.invalidateQueries({ queryKey: ['currentUser'] })
    void queryClient.invalidateQueries({ queryKey: ['user'] })
  }

  const uploadMutation = useMutation({
    mutationFn: uploadProfilePicture,
    onSuccess: () => {
      refreshProfilePicture()
      toast.success('Foto de perfil actualizada exitosamente')
    },
    onError: (error: Error) => {
      toast.error(error.message || 'Error al subir la imagen')
    },
  })

  const deleteMutation = useMutation({
    mutationFn: deleteProfilePicture,
    onSuccess: () => {
      // Al volver `hasProfilePicture` a `false` el avatar deja de pedir la imagen (no se
      // invalida la copia en caché: refrescarla daría un 404). Una foto nueva la invalida.
      void queryClient.invalidateQueries({ queryKey: ['currentUser'] })
      void queryClient.invalidateQueries({ queryKey: ['user'] })
      toast.success('Foto de perfil eliminada exitosamente')
    },
    onError: (error: Error) => {
      toast.error(error.message || 'Error al eliminar la imagen')
    },
  })

  const processImage = (file: File) => {
    if (!ALLOWED_TYPES.includes(file.type)) {
      toast.error('Solo se permiten imágenes JPG, PNG o WEBP')
      return
    }
    if (file.size > MAX_SIZE_BYTES) {
      toast.error('La imagen no puede exceder los 5MB')
      return
    }
    uploadMutation.mutate(file)
  }

  const camera = useCameraCapture({ onCapture: processImage })

  const handleImageChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    if (file) processImage(file)
    // Permite elegir de nuevo el mismo archivo si falló.
    event.target.value = ''
  }

  const handleButtonClick = () => {
    document.getElementById(inputId)?.click()
  }

  const handleDeletePhoto = () => {
    if (confirm('¿Estás seguro de que quieres eliminar tu foto de perfil?')) {
      deleteMutation.mutate()
    }
  }

  const busy = uploadMutation.isPending || deleteMutation.isPending
  const centered = layout === 'centered'

  // Presentación del asistente: avatar al lado y acciones en el estilo del rediseño. Misma lógica de arriba.
  if (layout === 'compact') {
    return (
      <div className="flex items-center gap-4">
        <div className="relative shrink-0">
          <ProfileAvatar user={user} alt="Foto de perfil" className="size-20 bg-selected text-accent ring-0" />
          {uploadMutation.isPending && (
            <div className="absolute inset-0 flex items-center justify-center rounded-full bg-black/50">
              <div className="size-7 animate-spin rounded-full border-b-2 border-white" />
            </div>
          )}
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <CameraCapture camera={camera} title="Tomar foto" />
          <input
            id={inputId}
            type="file"
            accept="image/jpeg,image/png,image/jpg,image/webp"
            onChange={handleImageChange}
            className="hidden"
            disabled={uploadMutation.isPending}
            aria-describedby={hintId}
          />
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={busy} onClick={camera.open} className={clsx(SECONDARY_BUTTON, 'px-3.5')}>
              <CameraIcon aria-hidden="true" className="size-4" />
              Tomar foto
            </button>
            <button type="button" disabled={busy} onClick={handleButtonClick} className={clsx(SECONDARY_BUTTON, 'px-3.5')}>
              <PhotoIcon aria-hidden="true" className="size-4" />
              {uploadMutation.isPending ? 'Subiendo...' : 'Subir'}
            </button>
            {user.hasProfilePicture === true && (
              <button type="button" disabled={busy} onClick={handleDeletePhoto} className={clsx(DANGER_TEXT_BUTTON, 'px-3')}>
                <TrashIcon aria-hidden="true" className="size-4" />
                {deleteMutation.isPending ? 'Quitando...' : 'Quitar'}
              </button>
            )}
          </div>
          <p id={hintId} className="text-xs leading-snug text-fg-muted">
            JPG, PNG o WEBP, hasta 5 MB. Es opcional.
          </p>
        </div>
      </div>
    )
  }

  return (
    <div
      className={clsx(
        'flex gap-6',
        centered ? 'flex-col items-center text-center' : 'items-center border-b border-zinc-200 pb-6 dark:border-zinc-700',
      )}
    >
      <div className="relative">
        <ProfileAvatar
          user={user}
          alt="Foto de perfil"
          className={clsx(
            'bg-zinc-100 text-zinc-400 ring-4 ring-zinc-100 dark:bg-zinc-800 dark:ring-zinc-800',
            centered ? 'size-28' : 'size-24',
          )}
        />
        {uploadMutation.isPending && (
          <div className="absolute inset-0 flex items-center justify-center rounded-full bg-black bg-opacity-50">
            <div className="h-8 w-8 animate-spin rounded-full border-b-2 border-white"></div>
          </div>
        )}
      </div>
      <div className={clsx(!centered && 'flex-1')}>
        <h4 className="mb-2 text-sm font-medium text-zinc-900 dark:text-zinc-100">Foto de Perfil</h4>
        <p id={hintId} className="mb-3 text-xs text-zinc-600 dark:text-zinc-400">
          Sube una imagen JPG, PNG o WEBP. Máximo 5MB.
        </p>

        <CameraCapture camera={camera} title="Capturar Foto" />

        <div className={clsx('flex flex-wrap gap-2', centered && 'justify-center')}>
          <input
            id={inputId}
            type="file"
            accept="image/jpeg,image/png,image/jpg,image/webp"
            onChange={handleImageChange}
            className="hidden"
            disabled={uploadMutation.isPending}
            aria-describedby={hintId}
          />
          <Button type="button" outline disabled={busy} onClick={handleButtonClick}>
            {uploadMutation.isPending ? 'Subiendo...' : 'Cambiar Foto'}
          </Button>
          <Button type="button" outline disabled={busy} onClick={camera.open}>
            <CameraIcon className="mr-1 h-4 w-4" />
            Capturar Foto
          </Button>
          {user.hasProfilePicture === true && (
            <Button type="button" color="red" disabled={busy} onClick={handleDeletePhoto}>
              <TrashIcon className="mr-1 h-4 w-4" />
              {deleteMutation.isPending ? 'Eliminando...' : 'Quitar Foto'}
            </Button>
          )}
        </div>
      </div>
    </div>
  )
}
