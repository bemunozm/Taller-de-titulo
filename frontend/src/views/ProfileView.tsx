import { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { 
  UserCircleIcon, 
  KeyIcon, 
  BellIcon,
  ShieldCheckIcon,
  ChevronRightIcon,
  DocumentArrowDownIcon,
  ViewfinderCircleIcon,
} from '@heroicons/react/24/outline';
import { FaceProfileSection } from '@/components/biometrics/FaceProfileSection';
import { PROFILE_FACE_HASH } from '@/helpers/faceProfile';
import { isFaceEnrollmentOffered } from '@/helpers/biometrics';
import { POLICY_UPDATE_PATH, isPolicyBlocking } from '@/helpers/homePath';
import { useAuth } from '@/hooks/useAuth';
import { useBiometricState } from '@/hooks/useBiometrics';
import { usePermissions } from '@/hooks/usePermissions';
import { Heading, Subheading } from '@/components/ui/Heading';
import { ProfileAvatar } from '@/components/profile/ProfileAvatar';
import { getUser } from '@/api/AuthAPI';
import { PersonalInfoSection } from '@/components/profile/PersonalInfoSection';
import { SecuritySection } from '@/components/profile/SecuritySection';
import { NotificationsProfileSection } from '@/components/notification-settings/NotificationsProfileSection';
import { AccountInfoSection } from '@/components/profile/AccountInfoSection';
import { PrivacyDataSection } from '@/components/profile/PrivacyDataSection';
import type { UserWithFamily } from '@/types/index';
import { PROFILE_PRIVACY_HASH } from '@/helpers/privacyPolicy';

type ActiveSection = 'personal' | 'security' | 'notifications' | 'account' | 'privacy' | 'face';

export default function ProfileView() {
  // `/my-profile#privacidad` (enlace de la política) abre directo "Privacidad y mis datos".
  const { hash } = useLocation();
  const [activeSection, setActiveSection] = useState<ActiveSection>(() =>
    hash === PROFILE_PRIVACY_HASH ? 'privacy' : hash === PROFILE_FACE_HASH ? 'face' : 'personal',
  );
  // Entrar por `/my-profile#reconocimiento` lleva la sección a la vista y el foco a su título (solo esa vez).
  const [arrivedByFaceHash, setArrivedByFaceHash] = useState(hash === PROFILE_FACE_HASH);
  // Solo quien puede registrar su propio rostro consulta el estado (igual que Inicio).
  const { hasPermission } = usePermissions();
  const biometrics = useBiometricState(hasPermission('biometrics.manage-own'));
  // Un residente que no aceptó la política vigente solo puede ver sus datos y el registro de su rostro.
  const { data: sessionUser } = useAuth();
  const restricted = isPolicyBlocking(sessionUser);

  const { data: user, isLoading } = useQuery<UserWithFamily>({
    queryKey: ['currentUser'],
    queryFn: getUser,
  });

  if (isLoading) {
    return (
      <div className="flex items-center justify-center min-h-[400px]">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-indigo-600" />
        <span className="ml-3 text-zinc-600 dark:text-zinc-400">
          Cargando perfil...
        </span>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="text-center py-12">
        <p className="text-zinc-600 dark:text-zinc-400">
          No se pudo cargar la información del perfil
        </p>
      </div>
    );
  }

  // La sección se ofrece si el registro del rostro está disponible, o si ya hay una autorización (para poder
  // revocarla aunque el condominio apague la función). Con el enlace directo no parpadea mientras carga.
  const faceVisible =
    biometrics.data?.consent != null || isFaceEnrollmentOffered(biometrics.data) || (biometrics.isLoading && activeSection === 'face');
  // El enlace directo a una sección que no está disponible lo dice, en vez de caer en silencio en otra.
  const faceUnavailable = activeSection === 'face' && !faceVisible;
  // En el modo restringido solo existen "Privacidad y mis datos" y "Reconocimiento en el acceso".
  const sectionAllowed = (id: ActiveSection) => !restricted || id === 'privacy' || id === 'face';
  const shownSection: ActiveSection = sectionAllowed(activeSection) ? activeSection : 'privacy';

  const allSections = [
    {
      id: 'personal' as ActiveSection,
      name: 'Información Personal',
      icon: UserCircleIcon,
      description: 'Datos personales y de contacto',
    },
    {
      id: 'security' as ActiveSection,
      name: 'Seguridad',
      icon: KeyIcon,
      description: 'Contraseña y opciones de seguridad',
    },
    {
      id: 'notifications' as ActiveSection,
      name: 'Avisos',
      icon: BellIcon,
      description: 'Qué te avisan y dónde los recibes',
    },
    {
      id: 'account' as ActiveSection,
      name: 'Información de Cuenta',
      icon: ShieldCheckIcon,
      description: 'Roles, permisos y estado de cuenta',
    },
    {
      id: 'privacy' as ActiveSection,
      name: 'Privacidad y mis datos',
      icon: DocumentArrowDownIcon,
      description: 'Descarga tus datos y ejerce tus derechos',
    },
    ...(faceVisible
      ? [
          {
            id: 'face' as ActiveSection,
            name: 'Reconocimiento en el acceso',
            icon: ViewfinderCircleIcon,
            description: 'Tu registro de rostro y su autorización',
          },
        ]
      : []),
  ];
  const sections = allSections.filter((section) => sectionAllowed(section.id));

  return (
    <div className="max-w-4xl">
      {/* Header */}
      <header className="mb-8">
        <div className="flex items-center gap-4 mb-3">
          <ProfileAvatar
            user={user}
            className="size-16 bg-indigo-600 text-white dark:bg-indigo-500 ring-4 ring-indigo-100 dark:ring-indigo-900"
          />
          <div>
            <Heading>{user.name}</Heading>
            <Subheading>{user.email}</Subheading>
          </div>
        </div>
      </header>

      {restricted && (
        <p
          role="status"
          className="mb-6 flex flex-wrap items-center gap-x-2 rounded-lg bg-surface-2 px-4 py-2 text-sm text-fg"
        >
          Para usar el resto de Vigilia, acepta la política de privacidad.
          <Link
            to={POLICY_UPDATE_PATH}
            className="inline-flex min-h-11 items-center font-semibold text-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            Volver a la política
          </Link>
        </p>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-4 gap-6">
        {/* Sidebar Navigation */}
        <div className="lg:col-span-1">
          <nav className="space-y-1">
            {sections.map((section) => {
              const Icon = section.icon;
              const isActive = shownSection === section.id;
              
              return (
                <button
                  key={section.id}
                  onClick={() => {
                    setActiveSection(section.id);
                    setArrivedByFaceHash(false);
                  }}
                  className={`
                    w-full flex items-center gap-3 px-4 py-3 rounded-lg text-left transition-colors
                    ${isActive 
                      ? 'bg-indigo-50 dark:bg-indigo-900/20 text-indigo-600 dark:text-indigo-400' 
                      : 'text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800'
                    }
                  `}
                >
                  <Icon className="w-5 h-5 flex-shrink-0" />
                  <div className="flex-1 min-w-0">
                    <div className="font-medium text-sm">{section.name}</div>
                    <div className="text-xs text-zinc-500 dark:text-zinc-400 truncate">
                      {section.description}
                    </div>
                  </div>
                  {isActive && <ChevronRightIcon className="w-4 h-4 flex-shrink-0" />}
                </button>
              );
            })}
          </nav>
        </div>

        {/* Content Area */}
        <div className="lg:col-span-3">
          {/* La sección del rostro usa las superficies del rediseño, para no chocar con el fondo en oscuro. */}
          <div
            className={
              shownSection === 'face'
                ? 'bg-surface rounded-lg border border-border p-4 sm:p-6'
                : 'bg-white dark:bg-zinc-800 rounded-lg border border-zinc-200 dark:border-zinc-700 p-6'
            }
          >
            {shownSection === 'personal' && <PersonalInfoSection user={user} />}
            {shownSection === 'security' && <SecuritySection />}
            {shownSection === 'notifications' && <NotificationsProfileSection />}
            {shownSection === 'account' && <AccountInfoSection user={user} />}
            {shownSection === 'privacy' && <PrivacyDataSection />}
            {shownSection === 'face' &&
              (faceUnavailable ? (
                <p role="status" className="text-[15px] leading-relaxed text-fg-muted">
                  El registro de tu rostro no está disponible para tu cuenta por ahora. Si ya autorizaste antes, podrás revocarlo cuando vuelva a estar disponible.
                </p>
              ) : (
                <FaceProfileSection autoFocus={arrivedByFaceHash} />
              ))}
          </div>
        </div>
      </div>
    </div>
  );
}
