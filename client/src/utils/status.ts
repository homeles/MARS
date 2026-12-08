import { MigrationState } from '../types';

export type StatusTone = 'success' | 'danger' | 'info' | 'queued' | 'warning' | 'neutral';

export interface StatusMeta {
  label: string;
  tone: StatusTone;
  /** Short help shown on hover. */
  hint: string;
}

/** One place that decides how each GEI state looks and reads. */
export const STATUS_META: Record<MigrationState, StatusMeta> = {
  [MigrationState.SUCCEEDED]: { label: 'Succeeded', tone: 'success', hint: 'Migration completed.' },
  [MigrationState.FAILED]: { label: 'Failed', tone: 'danger', hint: 'Migration failed. See the failure reason.' },
  [MigrationState.FAILED_VALIDATION]: { label: 'Failed validation', tone: 'danger', hint: 'Rejected before starting, usually invalid credentials or access.' },
  [MigrationState.IN_PROGRESS]: { label: 'In progress', tone: 'info', hint: 'Migration is running.' },
  [MigrationState.PENDING_VALIDATION]: { label: 'Validating', tone: 'info', hint: 'GitHub is validating the source and credentials.' },
  [MigrationState.QUEUED]: { label: 'Queued', tone: 'queued', hint: 'Waiting for a migration worker.' },
  [MigrationState.NOT_STARTED]: { label: 'Not started', tone: 'neutral', hint: 'Created but not started yet.' },
};

export function statusMeta(state: string): StatusMeta {
  return STATUS_META[state as MigrationState] ?? { label: state.replace(/_/g, ' ').toLowerCase(), tone: 'neutral', hint: state };
}

/** Tailwind classes per tone: soft background, strong text, matching dot. */
export const TONE_CLASSES: Record<StatusTone, { pill: string; dot: string; text: string; bar: string }> = {
  success: { pill: 'bg-success/10 text-success ring-success/25', dot: 'bg-success', text: 'text-success', bar: 'bg-success' },
  danger: { pill: 'bg-danger/10 text-danger ring-danger/25', dot: 'bg-danger', text: 'text-danger', bar: 'bg-danger' },
  info: { pill: 'bg-info/10 text-info ring-info/25', dot: 'bg-info', text: 'text-info', bar: 'bg-info' },
  queued: { pill: 'bg-queued/10 text-queued ring-queued/25', dot: 'bg-queued', text: 'text-queued', bar: 'bg-queued' },
  warning: { pill: 'bg-warning/10 text-warning ring-warning/25', dot: 'bg-warning', text: 'text-warning', bar: 'bg-warning' },
  neutral: { pill: 'bg-muted/10 text-muted ring-muted/25', dot: 'bg-muted', text: 'text-muted', bar: 'bg-muted' },
};

/** Filter chips on the dashboard; each maps to one or more GEI states. */
export const STATUS_GROUPS: Array<{ key: string; label: string; tone: StatusTone; states: MigrationState[] }> = [
  { key: 'SUCCEEDED', label: 'Succeeded', tone: 'success', states: [MigrationState.SUCCEEDED] },
  { key: 'FAILED', label: 'Failed', tone: 'danger', states: [MigrationState.FAILED, MigrationState.FAILED_VALIDATION] },
  { key: 'IN_PROGRESS', label: 'In progress', tone: 'info', states: [MigrationState.IN_PROGRESS, MigrationState.PENDING_VALIDATION, MigrationState.NOT_STARTED] },
  { key: 'QUEUED', label: 'Queued', tone: 'queued', states: [MigrationState.QUEUED] },
];
