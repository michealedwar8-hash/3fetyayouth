import { UserRole } from '../types';

export type RecipientNameFormatMode = 'first' | 'first_second' | 'full';

const SERVANT_ROLES = new Set<string>([
  'servant',
  'service_secretary',
  'meeting_secretary',
  'community_manager',
  'community_owner',
]);

const EXISTING_TITLE_PREFIX_RE =
  /^(?:أ\.|ا\.|أ\/|ا\/|أستاذة|استاذة|أستاذ|استاذ|أبونا|ابونا|القمص|القس)\s+/u;

const STANDALONE_TITLE_DOT_RE = /^(?:أ\.|ا\.)\s*/u;

/**
 * Formats a member/servant/priest name according to the chosen length mode
 * ('first', 'first_second', or 'full') and automatically prepends:
 * - "أ. " for all servant & leadership ranks (servant, service_secretary,
 *   meeting_secretary, community_manager, community_owner)
 * - "أبونا " for priests
 * - No prefix for regular youth members ('member')
 */
export function formatRecipientNameWithTitle(
  fullName: string,
  role?: UserRole | string,
  mode: RecipientNameFormatMode = 'first'
): string {
  const raw = String(fullName || '').trim().replace(/\s+/g, ' ');
  if (!raw) return '';

  const normalizedRole = String(role || 'member').trim().toLowerCase();
  const isPriest = normalizedRole === 'priest';
  const isServantRank = SERVANT_ROLES.has(normalizedRole);

  let coreName = raw;
  if (isServantRank || isPriest) {
    coreName = coreName
      .replace(EXISTING_TITLE_PREFIX_RE, '')
      .replace(STANDALONE_TITLE_DOT_RE, '')
      .trim();
    if (!coreName) coreName = raw;
  }

  const parts = coreName.split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '';

  const sliced =
    mode === 'first'
      ? parts[0]
      : mode === 'first_second'
      ? parts.slice(0, 2).join(' ')
      : parts.join(' ');

  if (isPriest) {
    return `أبونا ${sliced}`;
  }
  if (isServantRank) {
    return `أ. ${sliced}`;
  }
  return sliced;
}
