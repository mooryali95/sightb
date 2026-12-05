/**
 * The governance badge (UX-6, UX-10): reachable by keyboard, named
 * «مرتبط بـ«منظومة»», and its explanation opens on focus, not only on hover.
 */
import { describe, it, expect } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { GovernanceLinkBadge } from '../GovernanceLinkBadge';
import { GOVERNANCE_BADGE_LABEL, GOVERNANCE_LOCK_NOTE } from '@/lib/governance-link';

describe('GovernanceLinkBadge', () => {
  it('renders nothing for an unlinked record', () => {
    const { container } = render(<GovernanceLinkBadge entity={{}} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('is a focusable control named «مرتبط بـ«منظومة»» whose tooltip opens on keyboard focus', async () => {
    render(<GovernanceLinkBadge entity={{ govItemId: 'it_42' }} />);
    const badge = screen.getByRole('button', { name: GOVERNANCE_BADGE_LABEL });
    expect(GOVERNANCE_BADGE_LABEL).toBe('مرتبط بـ«منظومة»');
    expect(badge.tabIndex).toBe(0);
    await act(async () => { badge.focus(); });
    expect(badge).toHaveFocus();
    const tip = await screen.findByRole('tooltip');
    expect(tip).toHaveTextContent(GOVERNANCE_BADGE_LABEL);
    expect(tip).toHaveTextContent(GOVERNANCE_LOCK_NOTE);
    expect(tip).toHaveTextContent('it_42');
  });
});
