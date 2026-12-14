import { useEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import {
  ArrowRightStartOnRectangleIcon,
  ChatBubbleLeftEllipsisIcon,
  ChevronLeftIcon,
  ShieldCheckIcon,
  SunIcon,
  DocumentTextIcon,
  ScaleIcon,
} from '@heroicons/react/24/outline'
import { getUser } from '@/api/AuthAPI'
import { FaceProfileSection } from '@/components/biometrics/FaceProfileSection'
import { useFeedbackPanel } from '@/components/feedback/feedbackPanelContext'
import { ListSkeleton, LoadError } from '@/components/onboarding/OnboardingParts'
import { NotificationsProfileSection } from '@/components/notification-settings/NotificationsProfileSection'
import { PersonalInfoSection } from '@/components/profile/PersonalInfoSection'
import { PrivacyDataSection } from '@/components/profile/PrivacyDataSection'
import { IndexRow, ProfileIdentity, ProfileSectionRows, ProfileSideNav } from '@/components/profile/ProfileNav'
import { SecuritySection } from '@/components/profile/SecuritySection'
import { ThemePicker } from '@/components/ui/ThemePicker'
import { isFaceEnrollmentOffered } from '@/helpers/biometrics'
import { faceRowState } from '@/helpers/profileFaceState'
import { PROFILE_FACE_HASH } from '@/helpers/faceProfile'
import { POLICY_UPDATE_PATH, isPolicyBlocking } from '@/helpers/homePath'
import { PRIVACY_POLICY_ROUTE } from '@/helpers/privacyPolicy'
import { LEGAL_INDEX_ROUTE, TERMS_ROUTE } from '@/legal/legalVersions'
import {
  PROFILE_PATH,
  PROFILE_SECTION_ORDER,
  profileSectionFromHash,
  type ProfileSectionId,
} from '@/helpers/profileSections'
import { useAuth } from '@/hooks/useAuth'
import { useBiometricState } from '@/hooks/useBiometrics'
import { useIsDesktop } from '@/hooks/useMediaQuery'
import { useLogout } from '@/hooks/useLogout'
import { usePermissions } from '@/hooks/usePermissions'
import type { UserWithFamily } from '@/types/index'

const CARD_CLASS = 'rounded-[22px] border border-hairline bg-surface p-5 shadow-card sm:p-8'

/** Mi perfil: identidad, cinco secciones en la URL (`#datos`, `#seguridad`...) y, en celular, una lista que abre subpantallas. */
export function ProfileView() {
  const { hash, state } = useLocation()
  const navigate = useNavigate()
  const isDesktop = useIsDesktop()
  const logout = useLogout()
  const feedback = useFeedbackPanel()
  // Entrar por `/my-profile#reconocimiento` lleva la sección a la vista y el foco a su título (solo esa vez).
  const [arrivedByFaceHash, setArrivedByFaceHash] = useState(hash === PROFILE_FACE_HASH)
  useEffect(() => {
    if (hash !== PROFILE_FACE_HASH) setArrivedByFaceHash(false)
  }, [hash])

  // Solo quien puede registrar su propio rostro consulta el estado (igual que Inicio).
  const { hasPermission } = usePermissions()
  const biometrics = useBiometricState(hasPermission('biometrics.manage-own'))
  // Un residente que no aceptó la política vigente solo puede ver sus datos y el registro de su rostro.
  const { data: sessionUser } = useAuth()
  const restricted = isPolicyBlocking(sessionUser)

  const { data: user, isLoading, refetch } = useQuery<UserWithFamily>({
    queryKey: ['currentUser'],
    queryFn: getUser,
  })

  const requested = profileSectionFromHash(hash)
  // En celular, la subpantalla abierta; `null` es la lista. Cambia al abrir o volver de una sección.
  const sectionOpen = requested !== null
  const headingFocusKey = isDesktop ? null : requested
  const firstRun = useRef(true)

  useEffect(() => {
    if (firstRun.current) {
      firstRun.current = false
      if (headingFocusKey === null) return
    }
    if (headingFocusKey === null) {
      document.querySelector<HTMLElement>('[data-profile-identity]')?.focus()
      return
    }
    window.scrollTo?.({ top: 0 })
    if (headingFocusKey !== 'reconocimiento') {
      document.querySelector<HTMLElement>('[data-profile-heading]')?.focus()
    }
  }, [headingFocusKey])

  if (isLoading) {
    return (
      <div className="mx-auto max-w-5xl">
        <ListSkeleton label="Cargando tu perfil" rows={3} />
      </div>
    )
  }

  if (!user) {
    return (
      <div className="mx-auto max-w-5xl">
        <LoadError message="No pudimos cargar tu perfil. Revisa tu conexión e inténtalo de nuevo." onRetry={() => void refetch()} />
      </div>
    )
  }

  // La sección del rostro se ofrece si el registro está disponible, o si ya hay una autorización (para poder
  // revocarla aunque el condominio apague la función). Con el enlace directo no parpadea mientras carga.
  const faceVisible =
    biometrics.data?.consent != null || isFaceEnrollmentOffered(biometrics.data) || (biometrics.isLoading && requested === 'reconocimiento')
  // En el modo restringido solo existen "Privacidad y mis datos" y "Reconocimiento en el acceso".
  const sectionAllowed = (id: ProfileSectionId) => !restricted || id === 'privacidad' || id === 'reconocimiento'
  const sections = PROFILE_SECTION_ORDER.filter((id) => sectionAllowed(id) && (id !== 'reconocimiento' || faceVisible))
  // El enlace directo a una sección que no está disponible lo dice, en vez de caer en silencio en otra.
  const faceUnavailable = requested === 'reconocimiento' && !faceVisible
  const fallback: ProfileSectionId = restricted ? 'privacidad' : 'datos'
  const shown: ProfileSectionId = requested !== null && sectionAllowed(requested) ? requested : fallback

  const restrictedNotice = restricted ? (
    <p role="status" className="flex flex-wrap items-center gap-x-2 rounded-xl bg-surface-2 px-4 py-2 text-sm text-fg">
      Para usar el resto de Vigilia, acepta la política de privacidad.
      <Link
        to={POLICY_UPDATE_PATH}
        className="inline-flex min-h-11 items-center font-semibold text-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
      >
        Volver a la política
      </Link>
    </p>
  ) : null

  const sectionContent = (
    <div className={CARD_CLASS}>
      {shown === 'datos' && <PersonalInfoSection user={user} />}
      {shown === 'seguridad' && <SecuritySection />}
      {shown === 'avisos' && <NotificationsProfileSection />}
      {shown === 'privacidad' && <PrivacyDataSection />}
      {shown === 'reconocimiento' &&
        (faceUnavailable ? (
          <p role="status" className="text-[15px] leading-relaxed text-fg-muted">
            El registro de tu rostro no está disponible para tu cuenta por ahora. Si ya autorizaste antes, podrás revocarlo cuando vuelva a estar disponible.
          </p>
        ) : (
          <FaceProfileSection autoFocus={arrivedByFaceHash} />
        ))}
    </div>
  )

  if (isDesktop) {
    return (
      <div className="mx-auto flex max-w-5xl flex-col gap-6">
        {restrictedNotice}
        <div className="grid grid-cols-[272px_minmax(0,1fr)] items-start gap-8">
          <div className="flex flex-col gap-6">
            <ProfileIdentity user={user} />
            <ProfileSideNav sections={sections} active={shown} />
          </div>
          {sectionContent}
        </div>
      </div>
    )
  }

  // Celular: la lista (inicio) o una subpantalla con "‹ Mi perfil".
  const goBack = () => {
    if ((state as { fromProfileIndex?: boolean } | null)?.fromProfileIndex === true) navigate(-1)
    else navigate(PROFILE_PATH, { replace: true })
  }

  if (sectionOpen) {
    return (
      <div className="flex flex-col gap-3">
        <h1 className="sr-only">Mi perfil</h1>
        <button
          type="button"
          onClick={goBack}
          className="-mt-2 -ml-2 inline-flex min-h-11 items-center gap-1.5 self-start rounded-xl pr-3 text-base font-semibold text-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          <ChevronLeftIcon aria-hidden="true" className="size-5" />
          Mi perfil
        </button>
        {restrictedNotice}
        {sectionContent}
      </div>
    )
  }

  const accepted = sessionUser?.privacyPolicyAcceptedVersion
  return (
    <div className="flex flex-col gap-4">
      {restrictedNotice}
      <div data-profile-identity="" tabIndex={-1} className="rounded-[22px] border border-hairline bg-surface p-5 shadow-card outline-none">
        <ProfileIdentity user={user} layout="inline" />
      </div>
      <ProfileSectionRows
        sections={sections}
        states={{
          privacidad: accepted ? `Política ${accepted} aceptada` : null,
          reconocimiento: faceRowState(biometrics.data),
        }}
      />
      <ul className="divide-y divide-hairline overflow-hidden rounded-[22px] border border-hairline bg-surface shadow-card">
        <li>
          <IndexRow icon={SunIcon} title="Tema" trailing={<ThemePicker />} />
        </li>
        {feedback.available ? (
          <li>
            <IndexRow icon={ChatBubbleLeftEllipsisIcon} title="Enviar comentarios" onClick={() => feedback.open()} chevron />
          </li>
        ) : null}
        <li>
          <IndexRow icon={ShieldCheckIcon} title="Política de privacidad" to={PRIVACY_POLICY_ROUTE} />
        </li>
        <li>
          <IndexRow icon={DocumentTextIcon} title="Términos" to={TERMS_ROUTE} />
        </li>
        <li>
          <IndexRow icon={ScaleIcon} title="Documentos legales" to={LEGAL_INDEX_ROUTE} />
        </li>
        <li>
          <IndexRow icon={ArrowRightStartOnRectangleIcon} title="Cerrar sesión" danger onClick={() => void logout()} />
        </li>
      </ul>
    </div>
  )
}
