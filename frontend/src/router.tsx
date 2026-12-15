import { lazy, Suspense } from "react";
import { BrowserRouter, Navigate, Routes, Route } from "react-router-dom";
import LoginView from "@/views/auth/LoginView";
import ForgotPasswordView from "@/views/auth/ForgotPasswordView";
import ConfirmAccountView from "@/views/auth/ConfirmAccountView";
import NewPasswordView from "@/views/auth/NewPasswordView";
import ConfirmEmailChangeView from "@/views/auth/ConfirmEmailChangeView";
import { AuthLayout } from "@/layouts/AuthLayout";
import RequestCodeView from "./views/auth/RequestCodeView";
import { ProtectedRoute } from "@/components/auth/ProtectedRoute";
import { ForbiddenView } from "@/views/errors/ForbiddenView";
import { NotFoundView } from "@/views/errors/NotFoundView";
import { TraceabilityView } from "./views/TraceabilityView";
import { StackedLayout } from "./layouts/StackedLayout";
import { AppUpdateNotice } from './components/AppUpdateNotice'
import { GlobalApprovalDialogs } from './components/GlobalApprovalDialogs'
import { RealtimeConnection } from './components/RealtimeConnection'
import { DashboardView } from "./views/DashboardView";
import { ResidentDashboardView } from "./views/ResidentDashboardView";
import { SettingsView } from "./views/SettingsView";
import { SETTINGS_ENTRY_PERMISSIONS } from "@/helpers/settingsAccess";
import { NotificationTestView } from "./views/NotificationTestView";
import { NotificationsView } from "./views/NotificationsView";
import { FamiliesView } from "./views/FamiliesView";
import { FamiliesRedirect } from "./views/FamiliesRedirect";
import { VehiclesView } from "./views/VehiclesView";
import { VisitsView } from "./views/VisitsView";
import { QRScannerView } from "./views/QRScannerView";
import { DigitalConciergeView } from "./views/DigitalConciergeView";
import { VirtualAccessView } from "./views/VirtualAccessView";
import { VIRTUAL_ACCESS_PATH, VIRTUAL_ACCESS_PERMISSION } from "@/helpers/virtualAccess";
import { UsersView } from "./views/UsersView";
import { UsersRedirect } from "./views/UsersRedirect";
import { RolesView } from "./views/RolesView";
import { RoleCreateRedirect, RoleEditRedirect, RolesRedirect } from "./views/RolesRedirects";
import { MetricsView } from "./views/MetricsView";
import { FaceReviewView } from "./views/FaceReviewView";
import { FACE_REVIEW_PATH, FACE_REVIEW_PERMISSION } from "@/helpers/faceReviewView";
import { CamerasSettingsView } from "./views/CamerasSettingsView";
import { AuditLogsView } from './views/AuditLogsView'
import { SystemLogsView } from './views/SystemLogsView'
import { ProfileView } from "./views/ProfileView";
import { NotificationSettingsView } from "./views/NotificationSettingsView";
import { NotificationDevicesView } from "./views/NotificationDevicesView";
import { PwaRuntime } from "./components/pwa/PwaRuntime";
import { UnitsView } from "./views/UnitsView";
import CamerasView from "./views/CamerasView";
import { LegalDocumentRoute, LegalIndexRoute } from "./views/LegalRoutes";
import { MoreView } from "./views/MoreView";
import { LEGAL_DOCUMENT_ROUTES, LEGAL_INDEX_ROUTE, type LegalDocumentSlug } from "@/legal/legalVersions";
import { HomeRedirect } from "@/components/auth/HomeRedirect";
import { RedirectIfSignedIn } from "@/components/auth/RedirectIfSignedIn";
import { OnboardingGate } from "@/components/auth/OnboardingGate";
import { WelcomeView } from "./views/WelcomeView";
import { PolicyUpdateView } from "./views/PolicyUpdateView";
import { LOGIN_PATH, ONBOARDING_PATH, POLICY_UPDATE_PATH } from "@/helpers/homePath";

// Kiosco virtual (celular del visitante): su propio chunk, aparte de las vistas de la app.
const VirtualKioskView = lazy(() => import("./views/VirtualKioskView").then((module) => ({ default: module.VirtualKioskView })));

export default function Router() {
  return (
    <BrowserRouter>
      <Routes>
        {/* Raíz (start_url de la app instalada): con sesión al Inicio, sin sesión al login. No hay landing. */}
        <Route path="/" element={<HomeRedirect />} />
        {/* Enlaces y marcadores antiguos al login. */}
        <Route path="/login" element={<Navigate to={LOGIN_PATH} replace />} />

        {/*
          Política de privacidad, términos y demás documentos legales: PÚBLICOS (art. 14 ter, Ley 21.719). Van
          fuera de StackedLayout, que redirige al login sin sesión. La política conserva /privacy-policy.
        */}
        <Route path={LEGAL_INDEX_ROUTE} element={<LegalIndexRoute />} />
        {(Object.entries(LEGAL_DOCUMENT_ROUTES) as [LegalDocumentSlug, string][]).map(([slug, path]) => (
          <Route key={slug} path={path} element={<LegalDocumentRoute slug={slug} />} />
        ))}

        {/*
          Configuración guiada del residente: pantalla propia, sin el shell de navegación (que invita a
          salirse a medias). `WelcomeView` exige sesión y redirige a quien ya la terminó.
        */}
        <Route path={ONBOARDING_PATH} element={<WelcomeView />} />

        {/*
          "La política cambió": pantalla propia, sin el shell. Exige sesión; la compuerta que manda aquí vive en
          StackedLayout (PolicyAcceptanceGate), así que esta ruta no puede entrar en bucle consigo misma.
        */}
        <Route path={POLICY_UPDATE_PATH} element={<PolicyUpdateView />} />
        <Route
          element={
            <StackedLayout />
          }
        >
          {/* Rutas protegidas por permisos */}
          
          {/* Inicio de Administración (permiso admin.dashboard: Administrador, Super Administrador, Desarrollador) */}
          <Route 
            path="/dashboard" 
            element={
              <ProtectedRoute permission="admin.dashboard" >
                <DashboardView />
              </ProtectedRoute>
            } 
          />
          
          {/* Inicio del residente: sin permiso, accesible con sesión */}
          <Route
            path="/resident"
            element={
              <OnboardingGate>
                <ResidentDashboardView />
              </OnboardingGate>
            }
          />

          
          {/* Gestión de Familias: la canónica es /settings/families (cualquiera con families.read la abre) */}
          <Route path="/families" element={<FamiliesRedirect />} />
          <Route 
            path="/settings/families" 
            element={
              <ProtectedRoute permission="families.read">
                <FamiliesView />
              </ProtectedRoute>
            } 
          />
          
          {/* Gestión de Vehículos */}
          <Route 
            path="/vehicles" 
            element={
              <OnboardingGate>
                <ProtectedRoute permission="vehicles.read">
                  <VehiclesView />
                </ProtectedRoute>
              </OnboardingGate>
            } 
          />
          
          {/* Gestión de Visitas */}
          <Route 
            path="/visits" 
            element={
              <OnboardingGate>
                <ProtectedRoute permission="visits.read">
                  <VisitsView />
                </ProtectedRoute>
              </OnboardingGate>
            } 
          />
          
          {/* Gestión de Usuarios: el detalle de GET /users solo llega con users.update (P5.C) */}
          <Route
            path="/settings/users"
            element={
              <ProtectedRoute allPermissions={['users.read', 'users.update']}>
                <UsersView />
              </ProtectedRoute>
            }
          />
          {/* Reconocimiento en el acceso (en prueba): revisión a ciegas, resultados y duplicados */}
          <Route
            path={FACE_REVIEW_PATH}
            element={
              <ProtectedRoute permission={FACE_REVIEW_PERMISSION}>
                <FaceReviewView />
              </ProtectedRoute>
            }
          />
          {/* Antigua ruta de usuarios: la canónica es /settings/users */}
          <Route path="/users" element={<UsersRedirect />} />

          {/* Gestión de Roles: leer con roles.read; crear, editar y eliminar solo el super-admin, dentro de la misma vista */}
          <Route
            path="/settings/roles"
            element={
              <ProtectedRoute permission="roles.read">
                <RolesView />
              </ProtectedRoute>
            }
          />
          {/* Antiguas rutas de roles: la vista es una sola y el formulario se abre sobre la lista */}
          <Route path="/settings/roles/create" element={<RoleCreateRedirect />} />
          <Route path="/settings/roles/edit/:id" element={<RoleEditRedirect />} />
          <Route path="/roles" element={<RolesRedirect />} />
          <Route path="/roles/create" element={<RoleCreateRedirect />} />
          <Route path="/roles/edit/:id" element={<RoleEditRedirect />} />
          
          {/* Gestión de Unidades */}
          <Route 
            path="/settings/units" 
            element={
              <ProtectedRoute permission="units.read">
                <UnitsView />
              </ProtectedRoute>
            } 
          />
          
          {/* Escaneo de QR */}
          <Route 
            path="/qr-scanner" 
            element={
              <ProtectedRoute permission="visits.validate-qr">
                <QRScannerView />
              </ProtectedRoute>
            } 
          />
          
          {/* Cámaras - Vista unificada */}
          <Route 
            path="/cameras" 
            element={
              <ProtectedRoute anyPermission={['cameras.read', 'cameras.view-stream', 'streams.read']}>
                <CamerasView />
              </ProtectedRoute>
            } 
          />
          
          {/* Rutas antiguas de cámaras (nada las referencia): ahora redirigen a la vista protegida */}
          <Route path="/conserje" element={<Navigate to="/cameras" replace />} />
          <Route path="/residente" element={<Navigate to="/cameras" replace />} />
          
          {/* Configuración: entra quien tiene algún permiso de administración (no Conserje, Seguridad ni Residente) */}
          <Route
            path="/settings"
            element={
              <ProtectedRoute anyPermission={[...SETTINGS_ENTRY_PERMISSIONS]}>
                <SettingsView />
              </ProtectedRoute>
            } 
          />
          
          {/* Configuración de Cámaras */}
          <Route 
            path="/settings/cameras" 
            element={
              <ProtectedRoute permission="cameras.update">
                <CamerasSettingsView />
              </ProtectedRoute>
            } 
          />
          
          {/* Acceso por QR (afiche del kiosco virtual): solo el Administrador del condominio */}
          <Route
            path={VIRTUAL_ACCESS_PATH}
            element={
              <ProtectedRoute permission={VIRTUAL_ACCESS_PERMISSION}>
                <VirtualAccessView />
              </ProtectedRoute>
            }
          />

          {/* Auditoría */}
          <Route 
            path="/settings/audit" 
            element={
              <ProtectedRoute permission="audit.read">
                <AuditLogsView />
              </ProtectedRoute>
            } 
          />
          
          {/* Logs del Sistema: de plataforma, solo el super-admin (P5) */}
          <Route
            path="/settings/logs"
            element={
              <ProtectedRoute permission="logs.read" superAdminOnly>
                <SystemLogsView />
              </ProtectedRoute>
            } 
          />
          
          {/* Mi Perfil - Accesible para todos los usuarios autenticados */}
          <Route 
            path="/my-profile" 
            element={
              <ProtectedRoute>
                <ProfileView />
              </ProtectedRoute>
            } 
          />
          
          {/* Avisos de Mi perfil: qué me avisan y dónde recibo avisos (todos los usuarios autenticados) */}
          <Route
            path="/profile/notifications"
            element={
              <ProtectedRoute>
                <NotificationSettingsView />
              </ProtectedRoute>
            }
          />
          <Route
            path="/profile/notifications/devices"
            element={
              <ProtectedRoute>
                <NotificationDevicesView />
              </ProtectedRoute>
            }
          />

          {/* Trazabilidad */}
          <Route
            path="/traceability"
            element={
              <ProtectedRoute permission="detections.read" anyRole={['Administrador', 'Super Administrador', 'Conserje']}>
                <TraceabilityView />
              </ProtectedRoute>
            } 
          />
          <Route 
            path="/traceability/:id" 
            element={
              <ProtectedRoute permission="detections.read" anyRole={['Administrador', 'Super Administrador', 'Conserje']}>
                <TraceabilityView routeTab="vehicles" />
              </ProtectedRoute>
            }
          />
          {/* Detalle de anomalía: mismo permiso que la lista (GET /anomalies/:id exige detections.read) */}
          <Route
            path="/traceability/anomalies/:id"
            element={
              <ProtectedRoute permission="detections.read" anyRole={['Administrador', 'Super Administrador', 'Conserje']}>
                <TraceabilityView routeTab="alerts" />
              </ProtectedRoute>
            }
          />
          {/* Detalle de un paso peatonal: mismo permiso que la lista (GET /pedestrian-passages/:id exige detections.read) */}
          <Route
            path="/traceability/people/:id"
            element={
              <ProtectedRoute permission="detections.read" anyRole={['Administrador', 'Super Administrador', 'Conserje']}>
                <TraceabilityView routeTab="people" />
              </ProtectedRoute>
            }
          />
          
          {/* Métricas de Rendimiento */}
          <Route 
            path="/metrics" 
            element={
              <ProtectedRoute permission="admin.dashboard" anyRole={['Administrador', 'Super Administrador']}>
                <MetricsView />
              </ProtectedRoute>
            } 
          />
          
          {/* Centro de avisos: lista y detalle (?filter=&topic=&q=&item=). Todos los roles con sesión. */}
          <Route
            path="/notifications"
            element={
              <ProtectedRoute>
                <NotificationsView />
              </ProtectedRoute>
            }
          />

          {/* Prueba de avisos: solo quien puede crearlos (notifications.create) */}
          <Route
            path="/notifications-test"
            element={
              <ProtectedRoute permission="notifications.create">
                <NotificationTestView />
              </ProtectedRoute>
            }
          />
          
          {/* Menú "Más" del celular - Accesible para todos los usuarios autenticados */}
          <Route
            path="/more"
            element={
              <ProtectedRoute>
                <MoreView />
              </ProtectedRoute>
            }
          />

          {/* Los comentarios ahora son un panel (menú de la cuenta): el enlace antiguo lleva al inicio. */}
          <Route path="/share-feedback" element={<Navigate to="/" replace />} />
          
        </Route>

        {/* Rutas de autenticación sin layout principal */}
        <Route element={<AuthLayout />}>
          {" "}
          {/* Se envuelven todas las rutas anidadas en un layout*/}
          <Route
            path="/auth/login"
            element={
              <RedirectIfSignedIn>
                <LoginView />
              </RedirectIfSignedIn>
            }
          />
          <Route
            path="/auth/forgot-password"
            element={<ForgotPasswordView />}
          />
          <Route
            path="/auth/confirm-account"
            element={<ConfirmAccountView />}
          />
          <Route path="/auth/request-code" element={<RequestCodeView />} />
        </Route>

        {/* Crear o restablecer contraseña: su vista trae su propia página, sin el marco de iniciar sesión */}
        <Route path="/auth/new-password" element={<NewPasswordView />} />

        {/* Confirmar el correo nuevo: pública (el enlace puede abrirse en otro equipo, sin sesión) y con su propia página */}
        <Route path="/auth/confirm-email-change" element={<ConfirmEmailChangeView />} />

        {/* Conserje Digital */}
          <Route 
            path="/digital-concierge" 
            element={
                <DigitalConciergeView />
            } 
          />

        {/*
          Kiosco virtual: el QR impreso en el acceso abre esto en el celular del visitante. Pública, sin layout ni
          guard. Como `/digital-concierge`, `isKioskRoute` cubre `/acceso`: no se monta el socket de la sesión, los
          diálogos de aprobación, el aviso de versión ni el service worker de avisos.
        */}
        <Route
          path="/acceso/:accessToken"
          element={
            <Suspense fallback={<div className="min-h-dvh bg-bg" />}>
              <VirtualKioskView />
            </Suspense>
          }
        />

        {/* Páginas de Error - Sin layout */}
        <Route path="/403" element={<ForbiddenView />} />
        <Route path="*" element={<NotFoundView />} />
      </Routes>

      {/* Socket único de la sesión humana, ligado al login (no en el kiosko) */}
      <RealtimeConnection />

      {/* Componentes globales para aprobaciones (no en el kiosko) */}
      <GlobalApprovalDialogs />

      {/* Aviso de versión nueva y recarga al cambiar de ruta (no en el kiosko) */}
      <AppUpdateNotice />

      {/* Service worker de avisos, insignia del icono e invitación a activar avisos (no en el kiosko) */}
      <PwaRuntime />
    </BrowserRouter>
  );
}
