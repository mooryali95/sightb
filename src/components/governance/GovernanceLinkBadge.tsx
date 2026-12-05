/**
 * Marks a company or project linked to the governance system (منظومة
 * الحوكمة): its identity is read-only here. See src/lib/governance-link.ts.
 */
import { Link2 } from 'lucide-react';
import { governanceId, GOVERNANCE_LOCK_NOTE, GOVERNANCE_BADGE_LABEL, type GovLinked } from '@/lib/governance-link';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';

/**
 * The badge is a button, so it is in the tab order so the explanation opens on
 * keyboard focus as well as on hover; its accessible name is the label, and
 * the tooltip carries the note and the governance id.
 */
export function GovernanceLinkBadge({ entity }: { entity: GovLinked | null | undefined }) {
  const id = governanceId(entity);
  if (!id) return null;
  return (
    <TooltipProvider delayDuration={150}>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            aria-label={GOVERNANCE_BADGE_LABEL}
            className="inline-flex max-w-full cursor-help items-center gap-1 truncate rounded-md bg-info/10 px-2 py-0.5 text-xs text-info focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            data-testid="governance-link-badge"
          >
            <Link2 className="w-3 h-3" aria-hidden="true" />
            <span className="truncate">{GOVERNANCE_BADGE_LABEL}</span>
          </button>
        </TooltipTrigger>
        <TooltipContent className="max-w-xs text-xs leading-relaxed" data-testid="governance-link-tooltip">
          <p className="font-semibold">{GOVERNANCE_BADGE_LABEL}</p>
          <p>{GOVERNANCE_LOCK_NOTE}</p>
          <p className="mt-1 text-muted-foreground" dir="ltr">{id}</p>
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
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
