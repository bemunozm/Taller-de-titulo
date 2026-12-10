import {
  UserGroupIcon,
  HomeIcon,
  UserIcon,
  UserPlusIcon,
} from '@heroicons/react/24/outline';
import { HouseholdInvitationsList } from '@/components/onboarding/HouseholdInvitationsList';
import { SECONDARY_BUTTON } from '@/components/visits/visitButtonStyles';
import { describeHouseholdSize } from '@/helpers/familyInvite';
import { visibleUserEmail } from '@/helpers/userDisplay';
import type { HouseholdInvitation } from '@/types/household';

// Sin users.update (el Residente) cada miembro llega como { id, name } (P5).
interface FamilyMember {
  id: string;
  name: string;
  email?: string | null;
  rut?: string | null;
  /** Cuenta aún sin activar (la persona no eligió su contraseña). */
  status?: 'active' | 'pending' | 'disabled' | 'anonymized';
  isHead?: boolean;
}

interface MyFamilyCardProps {
  family?: {
    id: string;
    name: string;
    description?: string | null;
    unit?: {
      id: string;
      identifier: string;
      block?: string | null;
      number: string;
      floor?: number | null;
      type?: string | null;
    } | null;
    active: boolean;
  } | null;
  members?: FamilyMember[];
  /** Titular del hogar: se marca en la lista de miembros. */
  headUserId?: string | null;
  /** Solo el titular recibe la acción; abre el formulario de invitación. */
  onInvite?: () => void;
  /** Lo que el servidor cuenta contra el tope (miembros vigentes + solicitudes pendientes). */
  currentMembers?: number;
  /** `null` o ausente: sin tope conocido. */
  maxMembers?: number | null;
  /** Solicitudes del titular (para el resto llega vacío). */
  invitations?: ReadonlyArray<HouseholdInvitation>;
  /** El titular puede cancelar sus solicitudes pendientes. */
  canCancelInvitations?: boolean;
}

export function MyFamilyCard({
  family,
  members,
  headUserId,
  onInvite,
  currentMembers,
  maxMembers = null,
  invitations = [],
  canCancelInvitations = false,
}: MyFamilyCardProps) {
  const pendingRequests = invitations.filter((invitation) => invitation.status === 'pending').length;
  if (!family) {
    return (
      <div className="bg-white dark:bg-zinc-900 rounded-lg border border-zinc-200 dark:border-zinc-800 p-6 w-full h-full flex flex-col">
        <div className="flex items-center gap-3 mb-4">
          <UserGroupIcon className="h-6 w-6 text-purple-600 dark:text-purple-400" />
          <h3 className="text-lg font-semibold text-zinc-900 dark:text-zinc-100">
            Mi Familia
          </h3>
        </div>
        <div className="text-center py-8 flex-1 flex flex-col items-center justify-center">
          <UserGroupIcon className="h-12 w-12 text-zinc-300 dark:text-zinc-700 mx-auto mb-3" />
          <p className="text-sm text-zinc-600 dark:text-zinc-400">
            No estás asignado a ninguna familia
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="bg-white dark:bg-zinc-900 rounded-lg border border-zinc-200 dark:border-zinc-800 p-6 w-full h-full flex flex-col">
      <div className="flex items-center gap-3 mb-4">
        <UserGroupIcon className="h-6 w-6 text-purple-600 dark:text-purple-400" />
        <h3 className="text-lg font-semibold text-zinc-900 dark:text-zinc-100">
          Mi Familia
        </h3>
      </div>

      <div className="space-y-4 flex-1 flex flex-col">
        {/* Nombre de la Familia */}
        <div>
          <p className="text-2xl font-bold text-zinc-900 dark:text-zinc-100">
            {family.name}
          </p>
          {family.description && (
            <p className="text-sm text-zinc-600 dark:text-zinc-400 mt-1">
              {family.description}
            </p>
          )}
        </div>

        {/* Detalles */}
        <div className="space-y-3 pt-3 border-t border-zinc-200 dark:border-zinc-800">
          {family.unit && (
            <div className="flex items-center gap-3">
              <div className="p-2 bg-blue-100 dark:bg-blue-500/10 rounded-lg">
                <HomeIcon className="h-5 w-5 text-blue-600 dark:text-blue-400" />
              </div>
              <div>
                <p className="text-xs text-zinc-500 dark:text-zinc-400">Unidad</p>
                <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
                  {family.unit.identifier}
                </p>
                {family.unit.type && (
                  <p className="text-xs text-zinc-500 dark:text-zinc-400">
                    {family.unit.type}
                    {family.unit.floor !== null && family.unit.floor !== undefined && (
                      <> · Piso {family.unit.floor < 0 ? `S${Math.abs(family.unit.floor)}` : family.unit.floor}</>
                    )}
                  </p>
                )}
              </div>
            </div>
          )}

          {/* Estado */}
          <div className="flex items-center gap-2">
            <div className={`w-2 h-2 rounded-full ${family.active ? 'bg-green-500' : 'bg-zinc-400'}`}></div>
            <p className="text-sm text-zinc-600 dark:text-zinc-400">
              {family.active ? 'Familia activa' : 'Familia inactiva'}
            </p>
          </div>
        </div>

        {/* Miembros de la Familia */}
        {members && members.length > 0 && (
          <div className="pt-3 border-t border-zinc-200 dark:border-zinc-800 flex-1 flex flex-col min-h-0">
            <div className="flex items-center gap-2 mb-3">
              <UserIcon className="h-4 w-4 text-zinc-500 dark:text-zinc-400" />
              <p className="text-sm font-medium text-zinc-700 dark:text-zinc-300">
                Miembros ({members.length})
              </p>
              {currentMembers !== undefined ? (
                <p className="ml-auto text-xs text-zinc-500 dark:text-zinc-400">
                  {describeHouseholdSize(currentMembers, maxMembers)}
                  {pendingRequests > 0 ? ', con solicitudes' : ''}
                </p>
              ) : null}
            </div>
            <div className="space-y-2 overflow-y-auto flex-1">
              {members.map((member) => (
                <div 
                  key={member.id}
                  className="flex items-center gap-3 p-2 rounded-lg bg-zinc-50 dark:bg-zinc-800/50"
                >
                  <div className="w-8 h-8 rounded-full bg-purple-100 dark:bg-purple-500/10 flex items-center justify-center flex-shrink-0">
                    <span className="text-sm font-medium text-purple-600 dark:text-purple-400">
                      {member.name.charAt(0).toUpperCase()}
                    </span>
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100 truncate">
                        {member.name}
                      </p>
                      {member.isHead === true || member.id === headUserId ? (
                        <span className="shrink-0 rounded-full bg-selected px-2 py-0.5 text-[11px] leading-4 font-semibold text-accent">
                          Titular
                        </span>
                      ) : null}
                      {member.status === 'pending' ? (
                        <span className="shrink-0 rounded-full bg-warning/15 px-2 py-0.5 text-[11px] leading-4 font-semibold text-warning">
                          Falta activar
                        </span>
                      ) : null}
                    </div>
                    {/* El email marcador de una cuenta anonimizada no se muestra. */}
                    {visibleUserEmail(member.email) ? (
                      <p className="text-xs text-zinc-500 dark:text-zinc-400 truncate">
                        {visibleUserEmail(member.email)}
                      </p>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {invitations.length > 0 ? (
          <div className="pt-3 border-t border-zinc-200 dark:border-zinc-800">
            <HouseholdInvitationsList invitations={invitations} canCancel={canCancelInvitations} compact />
          </div>
        ) : null}

        {onInvite ? (
          <button type="button" onClick={onInvite} className={`${SECONDARY_BUTTON} w-full`}>
            <UserPlusIcon aria-hidden="true" className="size-4" />
            Invitar a un familiar
          </button>
        ) : null}

        {/* Información adicional */}
        <div className="pt-3 border-t border-zinc-200 dark:border-zinc-800 mt-auto">
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            Para actualizar información de tu familia, contacta al administrador.
          </p>
        </div>
      </div>
    </div>
  );
}
