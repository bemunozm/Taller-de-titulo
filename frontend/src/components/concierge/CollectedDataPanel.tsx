import type { ComponentType, SVGProps } from 'react';
import {
  UserIcon,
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
  /** Fila baja a todo el ancho: etiqueta a la izquierda y valor a la derecha (valores cortos, como la patente). */
  inline?: boolean;
}

/** Un dato recopilado: etiqueta chica y valor; sin dato muestra una raya, así la altura no cambia. */
function DataCell({ icon: CellIcon, label, value, mono = false, wide = false, inline = false }: DataCellProps) {
  const hasValue = value !== undefined && value !== '';

  if (inline) {
    return (
      <div className="col-span-2 flex min-w-0 items-center justify-between gap-3 rounded-xl border border-zinc-200 bg-zinc-50 px-2.5 py-1.5 dark:border-zinc-700 dark:bg-zinc-800/50">
        <dt className="flex shrink-0 items-center gap-1 text-[0.7rem]/4 font-medium tracking-wide text-zinc-500 uppercase dark:text-zinc-400">
          <CellIcon aria-hidden="true" className="size-3.5 shrink-0" />
          {label}
        </dt>
        <dd
          className={`min-w-0 truncate text-sm/5 font-semibold ${mono ? 'font-mono' : ''} ${
            hasValue ? 'text-zinc-950 dark:text-white' : 'text-zinc-400 dark:text-zinc-600'
          }`}
        >
          {hasValue ? value : '—'}
        </dd>
      </div>
    );
  }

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
 * de dos columnas: nombre y RUT/pasaporte siempre presentes (raya mientras no
 * llegan); el vehículo y el motivo solo aparecen cuando hay dato (no todos
 * vienen en vehículo y el motivo solo llega si el visitante lo cuenta por su
 * cuenta). Con 2 datos es una sola fila; con 3, esa fila y la patente en una
 * fila baja a todo el ancho; con 4, además el motivo a todo el ancho. Nunca
 * queda una celda suelta a media fila. Cuando corresponde, la fila del residente notificado. La casa
 * se lee en la barra superior de la llamada.
 */
export function CollectedDataPanel({ data }: CollectedDataPanelProps) {
  const plate = data.vehiclePlate?.trim().toUpperCase() ?? '';
  const reason = data.visitReason?.trim() ?? '';

  return (
    <section
      aria-label="Datos del visitante"
      className="max-h-[38dvh] shrink-0 overflow-y-auto overscroll-contain rounded-2xl border border-zinc-200 bg-white p-3 shadow-xl dark:border-zinc-800 dark:bg-zinc-900"
    >
      <h2 className="mb-1 text-base/6 font-semibold text-zinc-950 dark:text-white">Datos del visitante</h2>

      <dl className="grid grid-cols-2 gap-1.5">
        <DataCell icon={UserIcon} label="Nombre" value={data.visitorName} />
        <DataCell icon={DocumentTextIcon} label="RUT/Pasaporte" value={data.visitorRut} mono />
        {plate !== '' ? <DataCell icon={TruckIcon} label="Vehículo" value={plate} mono inline /> : null}
        {reason !== '' ? (
          <DataCell icon={ChatBubbleBottomCenterTextIcon} label="Motivo de visita" value={reason} wide />
        ) : null}
      </dl>

      {data.residentName && (
        <div className="mt-2 rounded-xl border-2 border-green-200 bg-gradient-to-br from-green-50 to-emerald-50 px-3 py-1.5 dark:border-green-800 dark:from-green-900/20 dark:to-emerald-900/20">
          <Text className="text-xs text-green-700 dark:text-green-300">Residente notificado</Text>
          <div className="flex items-center justify-between gap-3">
            <Strong className="text-sm text-green-900 dark:text-green-100">{data.residentName}</Strong>
            {getResponseBadge(data.residentResponse)}
          </div>
        </div>
      )}
    </section>
  );
}
