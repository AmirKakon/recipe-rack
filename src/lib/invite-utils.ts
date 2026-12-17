// Pure helpers for household invite links (Phase 1 step 1.5).
// Kept dependency-free so they can be unit-tested with plain `node --test`.

/** sessionStorage key holding an invite code across the sign-in flow. */
export const PENDING_INVITE_KEY = 'recipe-rack:pending-invite';

/** Extract a plausible invite code from a `?code=` search string. */
export function inviteCodeFromSearch(search: string): string | null {
  const code = new URLSearchParams(search).get('code');
  if (!code) return null;
  const trimmed = code.trim();
  // Codes are 43-char base64url; accept a sane range, reject junk early.
  if (trimmed.length < 16 || trimmed.length > 200) return null;
  if (!/^[A-Za-z0-9_-]+$/.test(trimmed)) return null;
  return trimmed;
}

/**
 * Resolve the invite code to redeem: the URL code wins, but fall back to
 * the code stashed in sessionStorage before sign-in. A redirect sign-in can
 * return to /join without the query string; without this fallback the page
 * showed "missing code" and never navigated home even though the join had
 * completed via AuthProvider.
 */
export function resolveInviteCode(
  search: string,
  pending: string | null
): string | null {
  const fromUrl = inviteCodeFromSearch(search);
  if (fromUrl) return fromUrl;
  if (!pending) return null;
  return inviteCodeFromSearch(`?code=${encodeURIComponent(pending)}`);
}

/** How long the joined confirmation shows before auto-redirecting home. */
export const JOIN_REDIRECT_DELAY_MS = 1500;

/**
 * Navigation decision after a join attempt resolves. Success (including
 * already-a-member) always goes home; errors stay put so the message and
 * retry/home actions are visible.
 */
export function joinOutcomeNavigation(
  outcome: 'joined' | 'already-member' | 'error'
): '/' | null {
  return outcome === 'error' ? null : '/';
}

/** Build the shareable invite link for a code. */
export function buildInviteLink(origin: string, code: string): string {
  return `${origin.replace(/\/$/, '')}/join?code=${encodeURIComponent(code)}`;
}
