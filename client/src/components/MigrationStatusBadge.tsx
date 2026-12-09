import React from 'react';
import { statusMeta, TONE_CLASSES } from '../utils/status';

/** Pill with a colored dot. The dot pulses for active states. */
const MigrationStatusBadge: React.FC<{ status: string; size?: 'sm' | 'md' }> = ({ status, size = 'sm' }) => {
  const meta = statusMeta(status);
  const tone = TONE_CLASSES[meta.tone];
  const active = meta.tone === 'info';
  return (
    <span
      title={meta.hint}
      className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full font-medium ring-1 ring-inset ${tone.pill} ${
        size === 'md' ? 'px-3 py-1 text-sm' : 'px-2.5 py-0.5 text-xs'
      }`}
    >
      <span className="relative flex h-1.5 w-1.5">
        {active && <span className={`absolute inline-flex h-full w-full animate-ping rounded-full opacity-60 ${tone.dot}`} />}
        <span className={`relative inline-flex h-1.5 w-1.5 rounded-full ${tone.dot}`} />
      </span>
      {meta.label}
    </span>
  );
};

export default MigrationStatusBadge;
