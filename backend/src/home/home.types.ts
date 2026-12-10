import type { AuditLogView } from '../audit/audit.service';
// Contract for the Home summaries. Backend DTOs and frontend zod schemas MUST match this file.
// All dates are ISO-8601 strings. All counts are integers. "Today" = local day of the condominium
// (use the same timezone handling MetricsService already uses).

/** Every section travels on its own so one failing source never takes the page down nor shows as 0. */
export type Section<T> = { ok: true; data: T } | { ok: false };

// ───────────── GET /home/admin  (permission: admin.dashboard, scoped to the active condominium)
export interface AdminHomeResponse {
  generatedAt: string;
  /** v3: name of the active condominium; null for a platform super-admin without one. */
  condominiumName: string | null;
  attention: Section<AttentionItem[]>; // already sorted: critical → warning → info, then oldest first
  today: Section<TodayFigures>;
  week: Section<DayCount[]>; // exactly 7 entries, oldest first, last one is today (partial)
  system: Section<SystemStatus>;
  gate: Section<GateNow>;
  community: Section<Community>;
  /** Omitted (undefined) when the caller lacks audit.read. */
  /** v2: same row as GET /audit (AuditLogView, same masking). Last 6. */
  changes?: Section<AuditListRow[]>;
  /** Present only when the caller belongs to a family; same shape as the resident summary. */
  household?: Section<Household>;
  /** v2: vehicles of the caller's own family; present only when `household` is. */
  householdVehicles?: Section<VehicleRow[]>;
}

export type AttentionKind =
  | 'vehicle-pending' // access attempt with decision Pendiente, not expired. ref = attempt id
  | 'visit-awaiting' // visit in awaiting_approval. ref = visit id
  | 'access-point-offline' // vehicular gate or pedestrian door module not connected. ref = access point id
  | 'passage-no-signal' // gate-safety status no-signal
  | 'camera-no-video' // ref = camera id
  | 'plates-stopped' // ref = camera id
  | 'guardian-stopped' // ref = camera id
  | 'intercom-offline'
  | 'anomalies-open' // count = open anomalies
  | 'accounts-not-activated' // count = users with emailVerified=false created > 3 days ago
  | 'units-without-family' // count
  | 'families-without-unit'; // count

export interface AttentionItem {
  kind: AttentionKind;
  severity: 'critical' | 'warning' | 'info';
  /** When the condition started, if known. */
  since: string | null;
  count?: number;
  ref?: string;
  /** Human label of the thing involved: camera name, access point name ("Portón vehicular"), plate, unit label. */
  label?: string;
  /** vehicle-pending only: when the pending attempt expires. */
  expiresAt?: string;
  /** vehicle-pending / visit-awaiting: destination unit label, if known. */
  unit?: string;
}
// Severity: vehicle-pending, visit-awaiting, access-point-offline = critical;
// passage-no-signal, camera-no-video, plates-stopped, guardian-stopped, intercom-offline, anomalies-open = warning;
// accounts-not-activated, units-without-family, families-without-unit = info.

export interface TodayFigures {
  passes: {
    total: number;
    entries: number;
    exits: number;
    yesterdaySameTime: number;
  };
  visits: { total: number; insideNow: number };
  denied: { total: number; yesterdaySameTime: number };
  manualOpenings: { total: number; lastAt: string | null };
  /** Busiest hour so far today; null when there were no passes. hour is 0-23. */
  peak: { hour: number; passes: number } | null;
  anomalies: { total: number; open: number };
  /** Typical visit stay in minutes (same figure Metrics shows); null without enough data. */
  typicalStayMinutes: number | null;
}

export interface DayCount {
  /** yyyy-mm-dd, local day. */
  date: string;
  passes: number;
}

export type Health = 'ok' | 'degraded' | 'down' | 'unknown';

export interface SystemStatus {
  video: { health: Health; registered: number; total: number };
  plates: { health: Health; reading: number; enabled: number };
  guardian: { health: Health; watching: number; enabled: number };
  /** One row per access point of the condominium (vehicular gate, pedestrian door). No wifi/ip/firmware here. */
  accessPoints: Array<{
    id: string;
    name: string;
    kind: 'vehicular' | 'pedestrian';
    connected: boolean;
    /** Last time it reported (connected) or when it dropped (not connected); null if never seen. */
    since: string | null;
  }>;
  /** gate-safety status as it exists today. */
  passage: 'not-configured' | 'clear' | 'occupied' | 'no-signal';
  /** null when the condominium has no intercom kiosk. */
  intercom: { connected: boolean; lastCallAt: string | null } | null;
}

export interface GateNow {
  insideNow: number;
  awaitingResponse: number;
  expectedLaterToday: number;
  nextArrival: { at: string; unit: string | null } | null;
  lastManualOpening: {
    at: string;
    by: string | null;
    accessPoint: string | null;
  } | null;
}

export interface Community {
  units: { total: number; withFamily: number; withoutFamily: number };
  families: { total: number; withoutUnit: number };
  accounts: { total: number; notActivated: number };
  vehicles: { total: number; addedThisWeek: number };
}

/** v2: row of `GET /audit` (list), serialized as JSON (dates as ISO strings). */
export type AuditListRow = AuditLogView;

// ───────────── GET /home/resident  (any authenticated user; only data of the caller's own family)
export interface ResidentHomeResponse {
  generatedAt: string;
  /** null when the user has no family assigned: the frontend shows "Aún no tienes una casa asignada". */
  household: Household | null;
  visitsToday?: Section<VisitToday[]>;
  vehicles?: Section<VehicleRow[]>;
  movements?: Section<Movement[]>; // newest first, max 8
}

export interface Household {
  familyId: string;
  familyName: string;
  /** Unit label ("Casa 22"); null when the family has no unit. */
  unit: string | null;
  memberCount: number;
  /** Up to 5, for the avatar stack. */
  members: Array<{ id: string; name: string }>;
  /** True when the caller can manage the family (same rule the Families view uses). */
  canManage: boolean;
}

export interface VisitToday {
  id: string;
  visitorName: string;
  /** Scheduled start for expected visits, entry time for those inside or gone. */
  at: string;
  state: 'expected' | 'inside' | 'left' | 'awaiting';
  byVehicle: boolean;
  validUntil: string | null;
  singleEntry: boolean;
}

export interface VehicleRow {
  id: string;
  plate: string;
  label: string | null; // brand + model when present
  lastMovement: { at: string; direction: 'entry' | 'exit' } | null;
  /** true when the last movement is an exit (vehicle is out). */
  away: boolean;
}

export interface Movement {
  id: string;
  at: string;
  kind:
    | 'visit-entry'
    | 'visit-exit'
    | 'vehicle-entry'
    | 'vehicle-exit'
    | 'manual-open';
  /** Visitor name, vehicle label or access point name. */
  subject: string;
  /** For manual-open: true when the caller opened it. */
  own?: boolean;
}
