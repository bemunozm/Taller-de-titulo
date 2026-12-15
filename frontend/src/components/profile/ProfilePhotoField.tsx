import { CameraIcon, PhotoIcon } from '@heroicons/react/24/outline'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { useId } from 'react'
import { toast } from 'react-toastify'
import { deleteProfilePicture, uploadProfilePicture } from '@/api/AuthAPI'
import { CameraCapture } from '@/components/media/CameraCapture'
import { ProfileAvatar } from '@/components/profile/ProfileAvatar'
import { ConfirmInlineButton } from '@/components/ui/ConfirmInlineButton'
import { SECONDARY_BUTTON } from '@/components/visits/visitButtonStyles'
import { mediaQueryKey, profilePicturePath } from '@/helpers/mediaPaths'
import { useCameraCapture } from '@/hooks/useCameraCapture'

const ALLOWED_TYPES = ['image/jpeg', 'image/png', 'image/jpg', 'image/webp']
const MAX_SIZE_BYTES = 5 * 1024 * 1024

/** "Quitar" en reposo: texto de peligro y sin borde. Al pedir confirmar pasa a ámbar ("Sí, quitar"). */
const REMOVE_BUTTON = 'border-transparent! bg-transparent! text-danger! pointer-fine:hover:bg-surface-2!'

interface ProfilePhotoFieldProps {
  user: { id: string; name: string; hasProfilePicture?: boolean | null }
  /**
   * `row`: avatar a la izquierda con sus acciones (Mi perfil). `compact`: fila más angosta para el asistente de
   * bienvenida. Misma lógica en ambas.
   */
  layout?: 'row' | 'compact'
  /** Id del input de archivo; por defecto el de Mi perfil. */
  inputId?: string
}

/**
 * Foto de perfil: elegir un archivo, sacarla con la cámara o quitarla (con confirmación en el mismo botón). Es la
 * misma pieza en Mi perfil y en la configuración inicial, con los mismos endpoints y validaciones.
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

  const busy = uploadMutation.isPending || deleteMutation.isPending
  const compact = layout === 'compact'

  const avatar = (
    <div className="relative shrink-0">
      <ProfileAvatar
        user={user}
        alt="Foto de perfil"
        className={clsx('bg-selected text-accent ring-0', compact ? 'size-20' : 'size-16')}
      />
      {uploadMutation.isPending && (
        <div className="absolute inset-0 flex items-center justify-center rounded-full bg-black/50">
          <div className="size-7 animate-spin rounded-full border-b-2 border-white" />
        </div>
      )}
    </div>
  )

  const actions = (
    <div className="flex flex-wrap items-center gap-2">
      <button type="button" disabled={busy} onClick={handleButtonClick} className={clsx(SECONDARY_BUTTON, 'px-3.5')}>
        <PhotoIcon aria-hidden="true" className="size-4" />
        {uploadMutation.isPending ? 'Subiendo…' : compact ? 'Subir' : 'Cambiar foto'}
      </button>
      <button type="button" disabled={busy} onClick={camera.open} className={clsx(SECONDARY_BUTTON, 'px-3.5')}>
        <CameraIcon aria-hidden="true" className="size-4" />
        Tomar foto
      </button>
      {user.hasProfilePicture === true && (
        <ConfirmInlineButton
          confirmLabel="Sí, quitar"
          armedTone="warning"
          busy={deleteMutation.isPending}
          busyLabel="Quitando…"
          disabled={uploadMutation.isPending}
          onConfirm={() => deleteMutation.mutate()}
          className={clsx('min-h-11 rounded-xl px-3 text-sm', REMOVE_BUTTON)}
        >
          Quitar
        </ConfirmInlineButton>
      )}
    </div>
  )

  const input = (
    <>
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
    </>
  )

  if (compact) {
    return (
      <div className="flex items-center gap-4">
        {avatar}
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          {input}
          {actions}
          <p id={hintId} className="text-xs leading-snug text-fg-muted">
            JPG, PNG o WEBP, hasta 5 MB. Es opcional.
          </p>
        </div>
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex min-w-0 items-center gap-4">
        {avatar}
        <div className="flex min-w-0 flex-col gap-0.5">
          <p className="text-[15px] font-semibold text-fg">Foto de perfil</p>
          <p id={hintId} className="text-xs text-fg-muted">
            JPG, PNG o WebP, de hasta 5 MB.
          </p>
        </div>
      </div>
      {input}
      {actions}
    </div>
  )
}
