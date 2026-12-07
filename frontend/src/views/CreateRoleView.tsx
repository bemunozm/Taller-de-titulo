import { useNavigate } from 'react-router-dom'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'react-toastify'
import { createRole } from '@/api/RoleAPI'
import type { RoleFormData } from '@/types/index'
import { RoleForm } from '@/components/roles/RoleForm'
import { ModuleHeader } from '@/components/settings/ModuleHeader'

export function CreateRoleView() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()

  const createMutation = useMutation({
    mutationFn: createRole,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['roles'] })
      toast.success('Rol creado exitosamente')
      navigate('/settings/roles')
    },
    onError: (error: Error) => {
      toast.error(error.message || 'Error al crear el rol')
    },
  })

  const handleSubmit = (data: RoleFormData) => {
    createMutation.mutate(data)
  }

  return (
    <div className="max-w-4xl">
      {/* Header */}
      <ModuleHeader
        title="Nuevo rol"
        subtitle="Define un nuevo rol y asigna los permisos correspondientes"
        parent={{ label: 'Roles y permisos', to: '/settings/roles' }}
      />

      {/* Form */}
      <div className="bg-white dark:bg-zinc-900 rounded-lg border border-zinc-200 dark:border-zinc-800 p-6">
        <RoleForm
          onSubmit={handleSubmit}
          isSubmitting={createMutation.isPending}
        />
      </div>
    </div>
  )
}
