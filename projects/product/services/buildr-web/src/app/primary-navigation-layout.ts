export const CINDY_COMPACT_NAV_MAX_WIDTH = 559;
export const CINDY_TRANSIENT_NAV_MAX_WIDTH = 719;
export const CINDY_SLIM_PINNED_NAV_MAX_WIDTH = 899;

export type PrimaryNavigationLayout = 'wide' | 'slim-pinned' | 'transient-rail' | 'compact';

/**
 * Cindy embed uses staged responsive tiers:
 * - <= 559px: single-row compact top bar (full width for content)
 * - 560–719px: vertical icon rail with hover/click floating secondary menu (never covers content on resize)
 * - 720–899px: vertical icon rail + slim in-flow pinned sidebar (capped at 184px)
 * - >= 900px (and all standalone views): default wide rail behavior
 */
export function resolvePrimaryNavigationLayout(
  viewportWidth: number,
  cindyEmbed: boolean,
): PrimaryNavigationLayout {
  if (!cindyEmbed) return 'wide';
  if (viewportWidth <= CINDY_COMPACT_NAV_MAX_WIDTH) return 'compact';
  if (viewportWidth <= CINDY_TRANSIENT_NAV_MAX_WIDTH) return 'transient-rail';
  if (viewportWidth <= CINDY_SLIM_PINNED_NAV_MAX_WIDTH) return 'slim-pinned';
  return 'wide';
}
