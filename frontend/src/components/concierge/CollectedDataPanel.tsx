import type { ComponentType, SVGProps } from 'react';
import {
  UserIcon,
  PhoneIcon,
  TruckIcon,
  DocumentTextIcon,
  ChatBubbleBottomCenterTextIcon,
  CheckCircleIcon,
  XCircleIcon,
  ClockIcon,
  ExclamationTriangleIcon,
} from '@heroicons/react/24/outline';
import { Text, Strong } from '@/components/ui/Text';
import { Badge } from '@/components/ui/Badge';
import type { ResidentPanelResponse } from '@/helpers/kioskResidentResponse';

export interface CollectedData {
  visitorName?: string;
  visitorRut?: string;
  visitorPhone?: string;
  vehiclePlate?: string;
  visitReason?: string;
  destinationHouse?: string;
  residentName?: string;
  residentResponse?: ResidentPanelResponse;
}

interface CollectedDataPanelProps {
  data: CollectedData;
}

type Icon = ComponentType<SVGProps<SVGSVGElement>>;

interface DataCellProps {
  icon: Icon;
  label: string;
  value?: string;
  mono?: boolean;
  /** Ocupa las dos columnas (valores largos, como el motivo). */
  wide?: boolean;
}

/** Un dato recopilado: etiqueta chica y valor; sin dato muestra una raya, así la altura no cambia. */
function DataCell({ icon: CellIcon, label, value, mono = false, wide = false }: DataCellProps) {
  const hasValue = value !== undefined && value !== '';

  return (
    <div
      className={`min-w-0 rounded-xl border border-zinc-200 bg-zinc-50 px-2.5 py-1.5 dark:border-zinc-700 dark:bg-zinc-800/50 ${
        wide ? 'col-span-2' : ''
      }`}
    >
      <dt className="flex items-center gap-1 text-[0.7rem]/4 font-medium tracking-wide text-zinc-500 uppercase dark:text-zinc-400">
        <CellIcon aria-hidden="true" className="size-3.5 shrink-0" />
        {label}
      </dt>
      <dd
        className={`line-clamp-2 text-sm/5 font-semibold wrap-break-word ${mono ? 'font-mono' : ''} ${
          hasValue ? 'text-zinc-950 dark:text-white' : 'text-zinc-400 dark:text-zinc-600'
        }`}
      >
        {hasValue ? value : '—'}
      </dd>
    </div>
  );
}

function getResponseBadge(response?: ResidentPanelResponse) {
  if (!response) return null;

  const config = {
    approved: {
      text: 'Aprobado',
      color: 'lime' as const,
      icon: <CheckCircleIcon className="w-3 h-3" />,
    },
    // Fail-closed: aprobada, pero si el acceso no se abrió no hay "pase".
    'approved-not-opened': {
      text: 'Aprobado · acceso no abierto',
      color: 'amber' as const,
      icon: <ExclamationTriangleIcon className="w-3 h-3" />,
    },
    // Sesión cerrada o espera máxima vencida sin respuesta.
    unanswered: {
      text: 'Sin respuesta',
      color: 'zinc' as const,
      icon: <ClockIcon className="w-3 h-3" />,
    },
    denied: {
      text: 'Rechazado',
      color: 'red' as const,
      icon: <XCircleIcon className="w-3 h-3" />,
    },
    pending: {
      text: 'Pendiente',
      color: 'yellow' as const,
      icon: <ClockIcon className="w-3 h-3" />,
    },
  };

  const { text, color, icon } = config[response];

  return (
    <Badge color={color} className="flex items-center gap-1">
      {icon}
      {text}
    </Badge>
  );
}

/**
 * Datos recopilados por Sofía en un bloque compacto de altura acotada: grilla
 * de dos columnas con los cinco datos siempre presentes (raya mientras no
 * llegan) y, cuando corresponde, la fila del residente notificado. La casa se
 * lee en la barra superior de la llamada.
 */
export function CollectedDataPanel({ data }: CollectedDataPanelProps) {
  return (
    <section
      aria-label="Datos del visitante"
      className="max-h-[36dvh] shrink-0 overflow-y-auto overscroll-contain rounded-2xl border border-zinc-200 bg-white p-3 shadow-xl dark:border-zinc-800 dark:bg-zinc-900"
    >
      <h2 className="mb-2 text-base/6 font-semibold text-zinc-950 dark:text-white">Datos del visitante</h2>

      <dl className="grid grid-cols-2 gap-2">
        <DataCell icon={UserIcon} label="Nombre" value={data.visitorName} />
        <DataCell icon={DocumentTextIcon} label="RUT/Pasaporte" value={data.visitorRut} mono />
        <DataCell icon={PhoneIcon} label="Teléfono" value={data.visitorPhone} mono />
        <DataCell icon={TruckIcon} label="Vehículo" value={data.vehiclePlate?.toUpperCase()} mono />
        <DataCell icon={ChatBubbleBottomCenterTextIcon} label="Motivo de visita" value={data.visitReason} wide />
      </dl>

      {data.residentName && (
        <div className="mt-2 rounded-xl border-2 border-green-200 bg-gradient-to-br from-green-50 to-emerald-50 px-3 py-2 dark:border-green-800 dark:from-green-900/20 dark:to-emerald-900/20">
          <Text className="text-xs text-green-700 dark:text-green-300">Residente notificado</Text>
          <div className="mt-0.5 flex items-center justify-between gap-3">
            <Strong className="text-sm text-green-900 dark:text-green-100">{data.residentName}</Strong>
            {getResponseBadge(data.residentResponse)}
          </div>
        </div>
      )}
    </section>
  );
}
