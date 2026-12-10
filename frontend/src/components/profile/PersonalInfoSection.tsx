import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { toast } from 'react-toastify';
import PhoneInput from 'react-phone-number-input';
import 'react-phone-number-input/style.css';
import { updateProfile } from '@/api/AuthAPI';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Field, Label } from '@/components/ui/Fieldset';
import { ProfilePhotoField } from '@/components/profile/ProfilePhotoField';
import type { User } from '@/types/index';
import { getDuplicateUserFieldsFromError } from '@/helpers/userDisplay';

const updateProfileSchema = z.object({
  name: z.string().min(2, 'El nombre debe tener al menos 2 caracteres').max(128),
  phone: z.string().min(10, 'Ingrese un número válido').optional(),
  age: z.number().int().min(1).max(150).optional(),
});

type UpdateProfileFormData = z.infer<typeof updateProfileSchema>;

interface PersonalInfoSectionProps {
  user: User;
}

export function PersonalInfoSection({ user }: PersonalInfoSectionProps) {
  const queryClient = useQueryClient();
  const [isEditing, setIsEditing] = useState(false);
  const [phoneValue, setPhoneValue] = useState(user.phone || '');

  const {
    register,
    handleSubmit,
    formState: { errors },
    reset,
    setError,
  } = useForm<UpdateProfileFormData>({
    resolver: zodResolver(updateProfileSchema),
    defaultValues: {
      name: user.name,
      phone: user.phone || '',
      age: user.age || undefined,
    },
  });

  const mutation = useMutation({
    mutationFn: updateProfile,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['currentUser'] });
      toast.success('Perfil actualizado exitosamente');
      setIsEditing(false);
    },
    onError: (error: Error) => {
      // 409: el teléfono ya lo usa otro usuario (el único campo único editable aquí).
      if (getDuplicateUserFieldsFromError(error).includes('phone')) {
        setError('phone', { type: 'duplicate', message: error.message });
      }
      toast.error(error.message || 'Error al actualizar el perfil');
    },
  });

  const onSubmit = (data: UpdateProfileFormData) => {
    mutation.mutate({
      ...data,
      phone: phoneValue || undefined,
    });
  };

  const handleCancel = () => {
    reset();
    setPhoneValue(user.phone || '');
    setIsEditing(false);
  };

  return (
    <div className="space-y-6">
      <ProfilePhotoField user={user} />

      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-lg font-semibold text-zinc-900 dark:text-zinc-100">
            Información Personal
          </h3>
          <p className="text-sm text-zinc-600 dark:text-zinc-400">
            Actualiza tu información personal y de contacto
          </p>
        </div>
        {!isEditing && (
          <Button outline onClick={() => setIsEditing(true)}>
            Editar
          </Button>
        )}
      </div>

      <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
        {/* RUT (No editable) */}
        <Field>
          <Label>RUT</Label>
          <Input value={user.rut ?? ''} disabled />
          <p className="text-xs text-zinc-500 mt-1">
            El RUT no puede ser modificado
          </p>
        </Field>

        {/* Nombre */}
        <Field>
          <Label>Nombre Completo *</Label>
          <Input
            {...register('name')}
            disabled={!isEditing}
            invalid={!!errors.name}
          />
          {errors.name && (
            <p className="text-sm text-red-600 mt-1">{errors.name.message}</p>
          )}
        </Field>

        {/* Email (No editable) */}
        <Field>
          <Label>Email</Label>
          <Input value={user.email} disabled />
          <p className="text-xs text-zinc-500 mt-1">
            El email no puede ser modificado
          </p>
        </Field>

        {/* Teléfono */}
        <Field>
          <Label>Teléfono</Label>
          <PhoneInput
            value={phoneValue}
            onChange={(value) => setPhoneValue(value || '')}
            defaultCountry="CL"
            disabled={!isEditing}
            placeholder="Ingrese el número de teléfono"
            international={true}
            withCountryCallingCode={true}
            countryCallingCodeEditable={false}
            inputComponent={Input}
            className="mt-1"
          />
          {errors.phone && (
            <p className="text-sm text-red-600 mt-1">{errors.phone.message}</p>
          )}
        </Field>

        {/* Edad */}
        <Field>
          <Label>Edad</Label>
          <Input
            type="number"
            {...register('age', { valueAsNumber: true })}
            disabled={!isEditing}
            invalid={!!errors.age}
          />
          {errors.age && (
            <p className="text-sm text-red-600 mt-1">{errors.age.message}</p>
          )}
        </Field>

        {isEditing && (
          <div className="flex justify-end gap-3 pt-4 border-t border-zinc-200 dark:border-zinc-700">
            <Button type="button" plain onClick={handleCancel}>
              Cancelar
            </Button>
            <Button type="submit" color="indigo" disabled={mutation.isPending}>
              {mutation.isPending ? 'Guardando...' : 'Guardar Cambios'}
            </Button>
          </div>
        )}
      </form>
    </div>
  );
}
