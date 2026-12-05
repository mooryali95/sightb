/**
 * Marks a company or project linked to the governance system (منظومة
 * الحوكمة): its identity is read-only here. See src/lib/governance-link.ts.
 */
import { Link2 } from 'lucide-react';
import { governanceId, GOVERNANCE_LOCK_NOTE, type GovLinked } from '@/lib/governance-link';

export function GovernanceLinkBadge({ entity }: { entity: GovLinked | null | undefined }) {
  const id = governanceId(entity);
  if (!id) return null;
  return (
    <span
      className="inline-flex max-w-full items-center gap-1 truncate rounded-md bg-info/10 px-2 py-0.5 text-xs text-info"
      title={`${GOVERNANCE_LOCK_NOTE} (${id})`}
      data-testid="governance-link-badge"
    >
      <Link2 className="w-3 h-3" aria-hidden="true" />
      <span className="truncate">مرتبط بالحوكمة</span>
    </span>
  );
}

/** The note shown above a section whose create and edit actions are hidden. */
export function GovernanceLockNote({ entity }: { entity: GovLinked | null | undefined }) {
  if (!governanceId(entity)) return null;
  return (
    <p className="mb-3 rounded-md border border-info/30 bg-info/5 p-2 text-xs text-muted-foreground" role="note">
      {GOVERNANCE_LOCK_NOTE}
    </p>
  );
}
