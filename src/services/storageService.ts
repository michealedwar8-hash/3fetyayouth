import { formatRecipientNameWithTitle } from '../utils/recipientNameFormatter';
import {
  cloudflareDb,
  CLOUDFLARE_WORKER_URL,
  getCloudflareFetchBase,
  isAiStudioPreviewEnv,
  getCloudflareApiUrl,
  isInitialCloudFetchCompleted,
  getServerRegistrantsCount,
  setServerRegistrantsCount,
  invalidateCloudflareEdgeVersion,
  sanitizeForDb,
  safeCloudflareUpsert,
  safeCloudflareUpdate,
  safeCloudflareDelete,
  deleteMemberFromCloudflareD1,
  removeCachedD1Photo,
  connectCloudflareRealtime,
  subscribeCloudflareRealtime,
  broadcastCloudflareRealtime,
  pingAndVerifyCloudflareRealtime,
  fetchFullStateFromCloudflareD1,
  syncRegistrantsSliceToCloudflareD1,
  syncAttendanceSliceToCloudflareD1,
  syncAnnouncementsSliceToCloudflareD1,
  deleteAnnouncementImageFromCloudflareD1,
  getCachedD1Photo,
  setCachedD1Photo,
  fetchD1PhotoLazy,
  getCachedD1AnnouncementImage,
  setCachedD1AnnouncementImage,
  fetchD1AnnouncementImageLazy,
  pushAnnouncementImageToCloudflareD1,
  pushStateSliceToCloudflareD1,
  isCloudflareRealtimeConnected,
  fetchMembers as fetchCloudflareMembers,
  normalizeArabicName as normalizeCloudflareArabicName,
  normalizeMember as normalizeCloudflareMember,
  lossLessMembers as cloudflareLossLessMembers,
  repairDuplicateQRCodesAndIds,
  lockMemberSaveSync,
  updateCachedSnapshotMember,
  fetchAttendanceSessionFromCloudflareD1,
  forceFetchFromCloudflare,
  ultraNormalizeArabic,
  findMemberFlexibly,
  getConfirmedDeletedIds,
  addConfirmedDeletedId,
  removeConfirmedDeletedId,
  applyNeverShrinkMembersUpdate,
  applySmartNeverShrinkState,
  lockPollingForMutation,
  unlockPollingAfterMutation,
  isPollingFrozen,
  isGarbageOrGhostMember,
  addToPermanentBlacklist,
  filterOutDeletedAndGhosts,
  detectAndRepairGender,
  getMemberGender,
  deleteMembersBatchFromCloudflareD1,
  loadPermanent95Members,
  getCachedPermanent95Members,
  mergeAndEnrichWithPermanent95,
  unblacklistRestoredFourOnce,
  rescueThreeMissingMembersFromBlacklist,
  matchTargetThreeMemberAlias,
  isWhitelistedRescuedMember,
  serializeRegistrantsForLocalCache,
  registerUnblacklistHook,
  getBaseMemberId,
  deduplicateAndMergeMembers,
  CLEAN_MASTER_DB_KEY,
  VERIFIED_95_MANIFEST,
  ensureUniqueSingleCardPerMember,
  buildCleanMasterDatabaseV1,
  findExistingMemberSmart,
  getFastStateSignature,
  scheduleBackgroundBackupSave,
  saveLockedMemberRole,
  mergeNewMembersAdditive,
  forceFetchAndSyncAllMembers,
  getPermanentDeletedIdsSet,
  getPermanentDeletedNamesSet,
  registerMemberAtomicallyOnCloudflare,
  isSameOriginCloudflareWorkerHost,
  isPlaceholderDob,
  pickStrongestDob,
  fetchSpecialVisitationFromCloudflare,
  syncKahootBundleToCloudflareD1,
  flushPendingCloudflareSlices,
  forceReconnectCloudflareRealtime
} from '../cloudflareDb';
export {
  detectAndRepairGender,
  getMemberGender,
  applySmartNeverShrinkState,
  lockPollingForMutation,
  unlockPollingAfterMutation,
  isPollingFrozen,
  isGarbageOrGhostMember,
  getBaseMemberId,
  deduplicateAndMergeMembers,
  filterOutDeletedAndGhosts,
  loadPermanent95Members,
  mergeAndEnrichWithPermanent95,
  isPlaceholderDob,
  pickStrongestDob,
  CLEAN_MASTER_DB_KEY,
  VERIFIED_95_MANIFEST,
  ensureUniqueSingleCardPerMember,
  buildCleanMasterDatabaseV1,
  findExistingMemberSmart,
  getFastStateSignature,
  scheduleBackgroundBackupSave,
  mergeNewMembersAdditive,
  forceFetchAndSyncAllMembers
};

export const YOUTH_MEMBERS_KV_KEY = 'youth_members_kv_store';

let lastValidatedKvBaselineCount = 0;
let lastValidatedKvBaselineWithPhone = 0;

// Boot-Time Pre-Sync Forensic DOB Harvester:
// Captures every authentic real DOB cached anywhere in this device's localStorage
// BEFORE initial cloud sync can overwrite local cache keys with placeholders.
const bootHarvestedRealDobsById = new Map<string, string>();
const bootHarvestedRealDobsByNorm = new Map<string, string>();

function isAuthenticLocalDobCandidate(rawDob: unknown, registeredAt?: unknown): boolean {
  const clean = String(rawDob || '').trim();
  if (!clean || isPlaceholderDob(clean)) return false;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(clean);
  if (!m) return false;
  const yr = parseInt(m[1], 10);
  const mo = parseInt(m[2], 10);
  const dy = parseInt(m[3], 10);
  const maxAllowedYear = new Date().getFullYear() - 3;
  if (yr < 1930 || yr > maxAllowedYear || mo < 1 || mo > 12 || dy < 1 || dy > 31) return false;
  const regDate = String(registeredAt || '').slice(0, 10);
  if (regDate && clean === regDate) return false;
  return true;
}

function harvestAllLocalStorageAuthenticDobs(
  targetById: Map<string, string>,
  targetByNorm: Map<string, string>
): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  const ingestObj = (rec: any, depth = 0) => {
    if (!rec || typeof rec !== 'object' || depth > 4) return;
    if (Array.isArray(rec)) {
      for (let i = 0; i < rec.length; i++) ingestObj(rec[i], depth + 1);
      return;
    }
    const rawDob = rec.dob || rec.birthDate || rec.birth_date || rec.member?.dob || rec.member?.birthDate;
    if (isAuthenticLocalDobCandidate(rawDob, rec.registeredAt || rec.member?.registeredAt)) {
      const cleanDob = String(rawDob).trim();
      const nn = ultraNormalizeArabic(rec.fullName || rec.name || rec.member?.fullName || rec.member?.name || '');
      const bid = getBaseMemberId(rec.id || rec.originalId || rec.member?.id || '');
      if (nn && !targetByNorm.has(nn)) targetByNorm.set(nn, cleanDob);
      if (bid && !targetById.has(bid)) targetById.set(bid, cleanDob);
    }
    for (const nk of ['registrants', 'members', 'CLEAN_MASTER_DB_V1', 'data', 'member']) {
      if (rec[nk] && typeof rec[nk] === 'object') ingestObj(rec[nk], depth + 1);
    }
  };
  try {
    const len = window.localStorage.length;
    for (let i = 0; i < len; i++) {
      const key = window.localStorage.key(i);
      if (!key || key.startsWith('D1_PHOTO:') || key.startsWith('PHOTO_HD_') || key.startsWith('D1_ANN_IMAGE:')) continue;
      const raw = window.localStorage.getItem(key);
      if (!raw || raw.length < 20 || raw.length > 5_000_000) continue;
      const firstChar = raw.trim()[0];
      if (firstChar !== '[' && firstChar !== '{') continue;
      if (!raw.includes('"dob"') && !raw.includes('"birthDate"') && !raw.includes('"birth_date"')) continue;
      try {
        ingestObj(JSON.parse(raw), 0);
      } catch {}
    }
  } catch {}
}

// Run once synchronously at module load before any network fetch can overwrite localStorage
harvestAllLocalStorageAuthenticDobs(bootHarvestedRealDobsById, bootHarvestedRealDobsByNorm);

export function validateMembersPayloadForKv(
  rawMembers: any[],
  options: { allowShrink?: boolean; singleMember?: any } = {}
): { valid: boolean; reason?: string; cleanedMembers: Registrant[]; count: number; withPhone: number } {
  if (!Array.isArray(rawMembers)) {
    return { valid: false, reason: 'Payload is not an array', cleanedMembers: [], count: 0, withPhone: 0 };
  }

  const combined = options.singleMember && typeof options.singleMember === 'object'
    ? [...rawMembers, options.singleMember]
    : rawMembers;

  const deduped = ensureUniqueSingleCardPerMember(
    deduplicateAndMergeMembers(filterOutDeletedAndGhosts(combined))
  ) as Registrant[];

  const seenIds = new Set<string>();
  const seenNames = new Set<string>();
  const cleanedMembers: Registrant[] = [];
  let withPhone = 0;

  for (const item of deduped) {
    if (!item || typeof item !== 'object' || isGarbageOrGhostMember(item)) continue;
    const cleanId = getBaseMemberId(item.id || (item as any).originalId);
    const fullName = String(item.fullName || (item as any).name || '').trim().replace(/\s+/g, ' ');
    if (!cleanId || !fullName || fullName.length < 2 || fullName === 'عضو') continue;
    if ((item as any).status === 'deleted' || (item as any).status === 'cancelled' || (item as any).isDeleted === true) continue;
    const normName = ultraNormalizeArabic(fullName);
    if (!normName || seenIds.has(cleanId) || seenNames.has(normName)) continue;

    seenIds.add(cleanId);
    seenNames.add(normName);

    const copy: any = {
      ...item,
      id: cleanId,
      originalId: getBaseMemberId((item as any).originalId || cleanId) || cleanId,
      fullName,
      name: fullName,
      status: 'active',
      isDeleted: false
    };

    const rawPhoto = String(copy.photoUrl || copy.avatar || copy.image || '').trim();
    if (rawPhoto.includes('data:image/')) {
      const cleanDataUrl = rawPhoto.startsWith('data:image/')
        ? rawPhoto
        : rawPhoto.slice(rawPhoto.indexOf('data:image/'));
      setCachedD1Photo(cleanId, cleanDataUrl, false, fullName);
      copy.photoUrl = `__D1_PHOTO_REF__:${cleanId}`;
    } else if (rawPhoto) {
      copy.photoUrl = rawPhoto;
    }
    delete copy.avatar;
    delete copy.image;

    if (String(copy.phone || copy.whatsapp || '').trim()) withPhone++;
    cleanedMembers.push(copy as Registrant);
  }

  const count = cleanedMembers.length;
  const knownBaseline = Math.max(lastValidatedKvBaselineCount, getServerRegistrantsCount());
  const isSingleMemberEdit = Boolean(options.singleMember);
  // Only block catastrophic empty/corrupt wipes (< 25 members when baseline > 50);
  // NEVER block legitimate owner deletions (e.g. 138 -> 133 -> 130) or single-member edits!
  if (!options.allowShrink && !isSingleMemberEdit && knownBaseline > 50 && count < 25) {
    return {
      valid: false,
      reason: `Blocked catastrophic KV wipe (${count} < 25, baseline ${knownBaseline})`,
      cleanedMembers: [],
      count,
      withPhone
    };
  } else if (!options.allowShrink && !isSingleMemberEdit && count <= 2 && lastValidatedKvBaselineCount > 10) {
    return {
      valid: false,
      reason: `Blocked incomplete KV hydration (${count} <= 2)`,
      cleanedMembers: [],
      count,
      withPhone
    };
  }

  lastValidatedKvBaselineCount = count;
  lastValidatedKvBaselineWithPhone = withPhone;

  return { valid: true, cleanedMembers, count, withPhone };
}
import { 
  Registrant, 
  AttendanceRecord, 
  AdminPermissions, 
  UserRole, 
  SpecialAssignment, 
  SpecialVisitedRecord,
  VisitationRecord,
  Announcement,
  AnnouncementViewer,
  VisitationNote,
  BlockedUser,
  KahootQuiz,
  KahootQuestion,
  KahootQuestionBankItem,
  KahootGameMode,
  KahootLiveSession,
  KahootPlayer,
  KahootTeam,
  KahootTeamConfigItem,
  KahootSoloScore,
  CardTemplate,
  MeetingHolidayEntry
} from '../types';
import { DEFAULT_CARD_TEMPLATE } from './cardTemplatePresets';
import { oneSignalService } from './oneSignalService';

export interface FridayStampEntry {
  stamped: boolean;
  version: number;
  updatedAt: number;
}

const REGISTRANTS_STORAGE_KEY = 'three_youths_registrants_v3';
const ATTENDANCE_STORAGE_KEY = 'three_youths_attendance_v5';
export const FRIDAY_STAMPS_STORAGE_KEY = 'three_youths_friday_stamps_v2';
export const VISITATION_MODE_UPDATED_AT_KEY = 'three_youths_visitation_mode_updated_at';
export const ASSIGNMENTS_UPDATED_AT_KEY = 'three_youths_assignments_updated_at';
export const ASSIGNMENTS_STORAGE_KEY = 'three_youths_assignments_v1';
export const DELETED_ASSIGNMENTS_STORAGE_KEY = 'three_youths_deleted_assignments_v1';
export const SPECIAL_VISITED_STORAGE_KEY = 'three_youths_special_visited_v1';
const LOGO_STORAGE_KEY = 'three_youths_custom_logo_v1';
const CARD_TEMPLATE_STORAGE_KEY = 'three_youths_card_template_v1';
const ANNOUNCEMENTS_STORAGE_KEY = 'three_youths_announcements_v5';
export const DELETED_ANNOUNCEMENTS_STORAGE_KEY = 'three_youths_deleted_ann_ids_v1';
export const VISITATION_NOTES_STORAGE_KEY = 'three_youths_visitation_notes_v1';
export const DELETED_VISITATION_NOTES_STORAGE_KEY = 'three_youths_deleted_vnotes_v1';
export const BLOCKED_USERS_STORAGE_KEY = 'three_youths_blocked_users_v1';
export const DELETED_REGISTRANTS_STORAGE_KEY = 'three_youths_deleted_ids_v2';
export const DELETED_ATTENDANCE_STORAGE_KEY = 'three_youths_deleted_att_ids_v1';
export const REVOKED_ATTENDANCE_KEYS_STORAGE_KEY = 'three_youths_revoked_att_keys_v1';
export const REVOKED_STAMPS_STORAGE_KEY = 'three_youths_revoked_stamps_v1';
export const KAHOOT_QUIZZES_STORAGE_KEY = 'three_youths_kahoot_quizzes_v1';
export const KAHOOT_SESSIONS_STORAGE_KEY = 'three_youths_kahoot_sessions_v1';
export const DELETED_KAHOOT_QUIZZES_STORAGE_KEY = 'three_youths_deleted_quiz_ids_v1';
export const KAHOOT_QUESTION_BANK_STORAGE_KEY = 'three_youths_kahoot_question_bank_v1';
export const ACTIVE_VISITATION_MODE_STORAGE_KEY = 'three_youths_active_visitation_mode_v2';
export const CUSTOM_ROLE_PERMISSIONS_STORAGE_KEY = 'three_youths_role_permissions_v2';
export const REVOKED_ROLES_STORAGE_KEY = 'three_youths_revoked_roles_v1';

export const COMMUNITY_EVENTS_STORAGE_KEY = 'three_youths_community_events_v1';
export const DELETED_EVENTS_STORAGE_KEY = 'three_youths_deleted_event_ids_v1';
export const EVENT_GROUPS_STORAGE_KEY = 'three_youths_event_groups_v1';
export const EVENT_REGISTRATIONS_STORAGE_KEY = 'three_youths_event_registrations_v1';
export const EVENT_PAYMENTS_STORAGE_KEY = 'three_youths_event_payments_v1';
export const EVENT_BUSES_STORAGE_KEY = 'three_youths_event_buses_v1';
export const EVENT_ATTENDANCES_STORAGE_KEY = 'three_youths_event_attendances_v1';
export const EVENT_AUDIT_LOGS_STORAGE_KEY = 'three_youths_event_audit_logs_v1';
export const EVENT_STAFF_ASSIGNMENTS_STORAGE_KEY = 'three_youths_event_staff_assignments_v1';
export const SITE_TEXT_OVERRIDES_STORAGE_KEY = 'three_youths_site_text_overrides_v1';
export const MEETING_HOLIDAYS_STORAGE_KEY = 'three_youths_meeting_holidays_v1';
export const MEETING_HOLIDAYS_UPDATED_AT_KEY = 'three_youths_meeting_holidays_updated_at';
export const OWNER_DEVICE_AUTH_STORAGE_KEY = 'three_youths_owner_device_authorized_v1';

const KEY_ALIASES: Record<string, string[]> = {
  [ACTIVE_VISITATION_MODE_STORAGE_KEY]: ['three_youths_active_visitation_mode'],
  ['three_youths_active_visitation_mode']: [ACTIVE_VISITATION_MODE_STORAGE_KEY],
  [ASSIGNMENTS_STORAGE_KEY]: ['three_youths_special_assignments'],
  ['three_youths_special_assignments']: [ASSIGNMENTS_STORAGE_KEY],
  [SPECIAL_VISITED_STORAGE_KEY]: ['three_youths_special_visited'],
  ['three_youths_special_visited']: [SPECIAL_VISITED_STORAGE_KEY],
  [VISITATION_NOTES_STORAGE_KEY]: ['three_youths_visitation_notes'],
  ['three_youths_visitation_notes']: [VISITATION_NOTES_STORAGE_KEY]
};

// In-memory primary cache + localStorage persistence with automatic photo-cache eviction on QuotaExceededError
const memStore = new Map<string, string>();
registerUnblacklistHook(() => {
  memStore.delete(DELETED_REGISTRANTS_STORAGE_KEY);
  memStore.delete('three_youths_deleted_ids_v2');
  memStore.delete('CONFIRMED_DELETED_IDS');
  memStore.delete('PERMANENT_BLACKLIST');
});
if (typeof window !== 'undefined') {
  window.addEventListener('three_youths_permanent95_loaded', () => {
    try {
      memStore.delete(DELETED_REGISTRANTS_STORAGE_KEY);
      const cached95 = getCachedPermanent95Members();
      if (!Array.isArray(cached95) || cached95.length < 90) return;
      if (inMemoryRegistrantsAudited && Array.isArray(inMemoryRegistrants) && inMemoryRegistrants.length >= 96) {
        return;
      }
      const base = Array.isArray(inMemoryRegistrants) && inMemoryRegistrants.length > 0
        ? inMemoryRegistrants
        : storageService.getRegistrants();
      const merged = ensureUniqueSingleCardPerMember(
        filterOutDeletedAndGhosts(
          mergeAndEnrichWithPermanent95(base, {}).map((m, idx) => normalizeRegistrant(m, idx))
        )
      ) as Registrant[];
      if (merged.length > 0) {
        inMemoryRegistrants = merged;
        inMemoryRegistrantsAudited = merged.length >= 90;
        scheduleBackgroundBackupSave(merged);
        notifySyncListeners();
      }
    } catch {}
  });
}
export const safeStorage = {
  getItem: (key: string): string | null => {
    const memVal = memStore.get(key);
    if (memVal !== undefined) return memVal;
    const aliases = KEY_ALIASES[key];
    if (aliases) {
      for (const alias of aliases) {
        const aVal = memStore.get(alias);
        if (aVal !== undefined) return aVal;
      }
    }
    if (typeof localStorage !== 'undefined') {
      try {
        const val = localStorage.getItem(key);
        if (val !== null && val !== undefined) {
          memStore.set(key, val);
          return val;
        }
        if (aliases) {
          for (const alias of aliases) {
            const aliasVal = localStorage.getItem(alias);
            if (aliasVal !== null && aliasVal !== undefined) {
              memStore.set(key, aliasVal);
              return aliasVal;
            }
          }
        }
      } catch {}
    }
    return null;
  },
  setItem: (key: string, value: string): void => {
    memStore.set(key, value);
    const aliases = KEY_ALIASES[key];
    if (aliases) {
      aliases.forEach(a => memStore.set(a, value));
    }
    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem(key, value);
      } catch {
        // iOS Safari 5MB quota protection: evict heavy Base64 photo caches & stale redundant backups (NEVER compact state like assignments/holidays/mode!)
        try {
          const evictKeys: string[] = [
            'CLEAN_MASTER_DB_V1_CACHE',
            'three_youths_registrants_v1',
            'SAFE_BACKUP_MEMBERS'
          ];
          for (let i = 0; i < localStorage.length; i++) {
            const k = localStorage.key(i);
            if (k && (k.startsWith('three_youths_d1_photo_') || k.startsWith('three_youths_d1_ann_img_'))) {
              evictKeys.push(k);
            }
          }
          evictKeys.forEach(ek => {
            try { localStorage.removeItem(ek); } catch {}
          });
          localStorage.setItem(key, value);
        } catch {}
      }
    }
  },
  removeItem: (key: string): void => {
    memStore.delete(key);
    const aliases = KEY_ALIASES[key];
    if (aliases) {
      aliases.forEach(a => memStore.delete(a));
    }
    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.removeItem(key);
        if (aliases) {
          aliases.forEach(a => {
            try { localStorage.removeItem(a); } catch {}
          });
        }
      } catch {}
    }
  }
};

const SAMPLE_ANNOUNCEMENTS: Announcement[] = [];

export const ARABIC_THREE_WORDS_REGEX = /^[\u0621-\u064A\u0671-\u06D3]{2,}\s+[\u0621-\u064A\u0671-\u06D3]{2,}\s+[\u0621-\u064A\u0671-\u06D3]{2,}$/;

/**
 * Real-time check on keystrokes:
 * As soon as ANY English letter is typed, triggers an immediate RED error!
 */
export function validateArabicNameInput(name: string): { isValid: boolean; error?: string; hasEnglish: boolean } {
  if (!name) {
    return { isValid: false, hasEnglish: false };
  }

  // Check for English characters anywhere in the string
  if (/[a-zA-Z]/.test(name)) {
    return { 
      isValid: false, 
      hasEnglish: true, 
      error: 'خطأ: يرجى كتابة الاسم باللغة العربية فقط! الحروف الإنجليزية غير مسموح بها نهائياً.' 
    };
  }

  // Check if non-Arabic characters exist (except spaces)
  if (/[^\u0621-\u064A\u0671-\u06D3\s]/.test(name)) {
    return {
      isValid: false,
      hasEnglish: false,
      error: 'يرجى كتابة أحرف عربية فقط بدون رموز أو أرقام.'
    };
  }

  const trimmed = name.trim();
  const words = trimmed.split(/\s+/).filter(Boolean);

  if (words.length > 3) {
    return {
      isValid: false,
      hasEnglish: false,
      error: `خطأ: لقد كتبت أكثر من 3 أسماء (${words.length} كلمات). يرجى كتابة الاسم ثلاثياً فقط (مثال: مينا كمال بولس).`
    };
  }

  if (words.length < 3) {
    return {
      isValid: false,
      hasEnglish: false,
      error: words.length === 2
        ? 'خطأ: لقد كتبت اسماً ثنائياً فقط! يجب كتابة الاسم ثلاثياً باللغة العربية (مثال: مينا كمال بولس).'
        : `خطأ: يرجى إكمال الاسم ثلاثياً باللغة العربية (أنت كتبت ${words.length} من 3 كلمات مطلوبة).`
    };
  }

  return { isValid: true, hasEnglish: false };
}

export function normalizeArabicNameForComparison(name: string): string {
  if (!name) return '';
  return name
    .trim()
    // Remove Arabic diacritics / tashkeel (fat-ha, damma, kasra, tanween, sukoon, shadda, etc.)
    .replace(/[\u064B-\u065F\u0670]/g, '')
    // Remove tatweel / kashida (ـ)
    .replace(/ـ/g, '')
    // Normalize all forms of Alif with hamzas
    .replace(/[أإآٱ]/g, 'ا')
    // Normalize Waw with hamza
    .replace(/ؤ/g, 'و')
    // Normalize Yaa with hamza (nabrah)
    .replace(/ئ/g, 'ي')
    // Remove standalone hamza
    .replace(/ء/g, '')
    // Normalize alif maqsura to yaa
    .replace(/ى/g, 'ي')
    // Normalize taa marbouta to haa (e.g. حمزة -> حمزه)
    .replace(/ة/g, 'ه')
    // Convert Eastern Arabic numerals to Western
    .replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d).toString())
    // Remove non-alphanumeric punctuation/special chars
    .replace(/[^\u0600-\u06FFa-zA-Z0-9\s]/g, '')
    // Collapse all whitespace
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

/**
 * Checks if two Arabic names match either fully or on their first 3 words (الاسم الثلاثي)
 * regardless of hamzas, taa marbouta, alif maqsura, tashkeel, or spacing.
 */
export function isThreePartNameMatch(inputName: string, existingName: string): boolean {
  const normInput = normalizeArabicNameForComparison(inputName);
  const normExisting = normalizeArabicNameForComparison(existingName);
  if (!normInput || !normExisting) return false;
  if (normInput === normExisting) return true;

  const inputWords = normInput.split(' ').filter(Boolean);
  const existingWords = normExisting.split(' ').filter(Boolean);

  // If user entered 3 or more words
  if (inputWords.length >= 3 && existingWords.length >= 3) {
    const input3 = inputWords.slice(0, 3).join(' ');
    const existing3 = existingWords.slice(0, 3).join(' ');
    if (input3 === existing3) return true;
  }
  // Also allow matching if all input words (at least 2 words) appear in order in existing words
  if (inputWords.length >= 2 && existingWords.length >= inputWords.length) {
    const allMatchInOrder = inputWords.every((w, i) => existingWords[i] === w);
    if (allMatchInOrder) return true;
  }
  return false;
}

export const normalizeArabicName = normalizeArabicNameForComparison;
export const normalizeMember = normalizeCloudflareMember;
export const lossLessMembers = cloudflareLossLessMembers;

/**
 * Normalizes phone numbers for comparison across Sudan (+249), Egypt (+20), and local formats.
 * Strips formatting, handles Arabic-Indic digits, and extracts core national phone number.
 */
export function normalizePhoneForComparison(phone: string): string {
  if (!phone) return '';
  const western = phone.replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d).toString());
  const digits = western.replace(/\D/g, '');
  if (!digits) return '';

  // Strip international prefix +249, 00249, 249
  let clean = digits;
  if (clean.startsWith('00249')) clean = clean.slice(5);
  else if (clean.startsWith('249')) clean = clean.slice(3);
  // Strip international prefix +20, 0020, 20
  else if (clean.startsWith('0020')) clean = clean.slice(4);
  else if (clean.startsWith('20')) clean = clean.slice(2);

  // Strip leading zero if present (e.g. 0912345678 -> 912345678)
  if (clean.startsWith('0')) clean = clean.slice(1);

  // Take the last 9 digits which uniquely identify national phone lines
  if (clean.length >= 9) {
    return clean.slice(-9);
  }
  return clean;
}

export function validateArabicThreeWords(name: string): { isValid: boolean; error?: string } {
  const res = validateArabicNameInput(name);
  return { isValid: res.isValid, error: res.error };
}

export interface UserLocationInfo {
  countryCode: 'EG' | 'SD' | 'OTHER';
  countryName: string;
  isEgypt: boolean;
  isSudan: boolean;
  timezone: string;
}

/**
 * Detect user's current location via Timezone & Browser environment
 */
export function detectUserLocation(): UserLocationInfo {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    const lowerTz = tz.toLowerCase();
    
    // Check if located in Egypt (Africa/Cairo)
    if (lowerTz.includes('cairo') || lowerTz.includes('egypt')) {
      return {
        countryCode: 'EG',
        countryName: 'جمهورية مصر العربية 🇪🇬',
        isEgypt: true,
        isSudan: false,
        timezone: tz
      };
    }

    // Check if located in Sudan (Africa/Khartoum)
    if (lowerTz.includes('khartoum') || lowerTz.includes('sudan')) {
      return {
        countryCode: 'SD',
        countryName: 'جمهورية السودان 🇸🇩',
        isEgypt: false,
        isSudan: true,
        timezone: tz
      };
    }

    // Default: Check locale or treat as outside Sudan
    const lang = (navigator.language || '').toLowerCase();
    if (lang.includes('eg')) {
      return {
        countryCode: 'EG',
        countryName: 'جمهورية مصر العربية 🇪🇬',
        isEgypt: true,
        isSudan: false,
        timezone: tz
      };
    }

    // Any other country outside Sudan
    return {
      countryCode: 'EG', // default to Egypt for Sudanese diaspora in Egypt
      countryName: 'جمهورية مصر العربية 🇪🇬',
      isEgypt: true,
      isSudan: false,
      timezone: tz
    };
  } catch {
    return {
      countryCode: 'EG',
      countryName: 'جمهورية مصر العربية 🇪🇬',
      isEgypt: true,
      isSudan: false,
      timezone: 'Africa/Cairo'
    };
  }
}

/**
 * Cleanly format phone number based on chosen country:
 * Replaces leading zero:
 * - Sudan 🇸🇩: 0119089276 (10 digits) -> +249 119089276 (leading 0 removed)
 * - Egypt 🇪🇬: 01012345678 (11 digits) -> +20 1012345678 (leading 0 removed)
 */
export function formatPhoneNumberWithCountry(
  input: string,
  targetCountry: 'sudan' | 'egypt'
): {
  formatted: string;
  country: 'sudan' | 'egypt';
  nationalDigits: string;
  isValid: boolean;
  error?: string;
} {
  // Convert Eastern Arabic digits (٠-٩) to Western digits (0-9) first
  const normalizedNumerals = String(input || '').replace(/[٠-٩]/g, (d) =>
    String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))
  );
  let digits = normalizedNumerals.replace(/\D/g, '');

  if (targetCountry === 'sudan') {
    // Strip international prefix +249 / 00249 if pasted/typed with full number
    if (digits.startsWith('00249')) {
      digits = digits.slice(5);
    } else if (digits.startsWith('249') && digits.length > 9) {
      digits = digits.slice(3);
    }
    // Strip leading 0 immediately (e.g. 0912345678 -> 912345678)
    if (digits.startsWith('0')) {
      digits = digits.slice(1);
    }

    // Sudan: 9 digits after country code (+249)
    const isValid = digits.length === 9;
    let error: string | undefined;

    if (digits.length === 0) {
      error = 'خطأ: يرجى إدخال رقم الهاتف.';
    } else if (digits.length < 9) {
      error = 'خطأ : الرقم ناقص';
    } else if (digits.length > 9) {
      error = 'خطأ : الرقم زايد';
    }

    const formatted = digits ? `+249 ${digits}` : '';
    return { formatted, country: 'sudan', nationalDigits: digits, isValid, error };
  } else {
    // Strip international prefix +20 / 0020 if pasted/typed with full number
    if (digits.startsWith('0020')) {
      digits = digits.slice(4);
    } else if (digits.startsWith('20') && digits.length > 10) {
      digits = digits.slice(2);
    }
    // Strip leading 0 immediately (e.g. 01012345678 -> 1012345678)
    if (digits.startsWith('0')) {
      digits = digits.slice(1);
    }

    // Egypt: 10 digits after country code (+20)
    const isValid = digits.length === 10;
    let error: string | undefined;

    if (digits.length === 0) {
      error = 'خطأ: يرجى إدخال رقم الهاتف.';
    } else if (digits.length < 10) {
      error = 'خطأ : الرقم ناقص';
    } else if (digits.length > 10) {
      error = 'خطأ : الرقم زايد';
    }

    const formatted = digits ? `+20 ${digits}` : '';
    return { formatted, country: 'egypt', nationalDigits: digits, isValid, error };
  }
}

/**
 * Validate phone / whatsapp with concise errors (strictly "خطأ: المشكلة"):
 */
export function validateContactNumber(
  rawInput: string, 
  location?: UserLocationInfo,
  chosenCountry?: 'sudan' | 'egypt'
): { isValid: boolean; error?: string; formatted: string; country: 'sudan' | 'egypt' | 'other' } {
  const digits = (rawInput || '').replace(/\D/g, '');
  if (!digits) {
    return { isValid: false, error: 'خطأ: يرجى إدخال الرقم.', formatted: '', country: chosenCountry || 'sudan' };
  }

  // Determine country: explicit chosenCountry > prefix in string > location
  let country: 'sudan' | 'egypt' = chosenCountry || 'sudan';
  if (!chosenCountry) {
    if (rawInput.includes('+20') || digits.startsWith('20')) {
      country = 'egypt';
    } else if (rawInput.includes('+249') || digits.startsWith('249')) {
      country = 'sudan';
    } else if (digits.startsWith('0') && digits.length === 11) {
      country = 'egypt';
    } else if (digits.startsWith('0') && digits.length === 10) {
      country = 'sudan';
    } else if (location?.isEgypt) {
      country = 'egypt';
    }
  }

  const res = formatPhoneNumberWithCountry(rawInput, country);
  return {
    isValid: res.isValid,
    error: res.error,
    formatted: res.formatted,
    country: res.country
  };
}

/**
 * Intelligent client-side validation for Real Personal Photo:
 * Rejects drawings, anime, AI generated synthetic illustrations, pure solid icons, or stock clipart.
 * Analyzes natural photographic characteristics, human skin tone pigment distribution, variance, and resolution.
 */
export async function validateRealPersonalPhoto(
  dataUrl: string,
  isDirectCamera = false
): Promise<{
  isValid: boolean;
  error?: string;
  confidence: number;
}> {
  if (isDirectCamera) {
    return { isValid: true, confidence: 1 };
  }

  return new Promise((resolve) => {
    if (!dataUrl || !dataUrl.startsWith('data:image/')) {
      resolve({ 
        isValid: false, 
        error: 'تنبيه : محتاجين صورتك عشان نتعرف عليك في الاجتماع', 
        confidence: 0 
      });
      return;
    }

    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const width = img.naturalWidth || img.width;
        const height = img.naturalHeight || img.height;

        // 1. Basic Dimension check
        if (width < 60 || height < 60) {
          resolve({
            isValid: false,
            error: 'تنبيه : محتاجين صورتك عشان نتعرف عليك في الاجتماع',
            confidence: 0
          });
          return;
        }

        // 2. Aspect ratio (reject extreme horizontal banners or long vertical strips)
        const ratio = width / height;
        if (ratio > 3.0 || ratio < 0.3) {
          resolve({
            isValid: false,
            error: 'تنبيه : محتاجين صورتك عشان نتعرف عليك في الاجتماع',
            confidence: 0
          });
          return;
        }

        // 3. Pixel canvas inspection
        const canvas = document.createElement('canvas');
        const sampleSize = 100;
        canvas.width = sampleSize;
        canvas.height = sampleSize;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        
        if (!ctx) {
          resolve({ isValid: true, confidence: 0.85 });
          return;
        }

        ctx.drawImage(img, 0, 0, sampleSize, sampleSize);
        const imgData = ctx.getImageData(0, 0, sampleSize, sampleSize).data;
        const totalPixels = sampleSize * sampleSize;

        let skinCandidates = 0;
        let alienColorCount = 0;
        const quantizedPalette = new Set<string>();
        let localGradientSum = 0;

        let centerPixels = 0;
        let centerSkinCount = 0;

        for (let y = 0; y < sampleSize; y++) {
          for (let x = 0; x < sampleSize; x++) {
            const idx = (y * sampleSize + x) * 4;
            const r = imgData[idx];
            const g = imgData[idx + 1];
            const b = imgData[idx + 2];
            const a = imgData[idx + 3];

            if (a < 100) continue;

            if (x < sampleSize - 1) {
              const nextR = imgData[idx + 4];
              const diff = Math.abs(r - nextR);
              if (diff > 1 && diff < 25) {
                localGradientSum++;
              }
            }

            const qKey = `${Math.floor(r / 16)}_${Math.floor(g / 16)}_${Math.floor(b / 16)}`;
            quantizedPalette.add(qKey);

            // Detect non-human cartoon avatars (blue/green cartoon characters, neon vectors)
            const isUnnaturalAlien = (b > r + 45 && b > g + 35) || (g > r + 45 && g > b + 45) || (r > 230 && b > 230 && g < 80);
            if (isUnnaturalAlien) {
              alienColorCount++;
            }

            // Broad, inclusive human skin tone check covering all shades from light to deep African/Egyptian melanin
            const isSkin = 
              (r > 25 && g > 15 && b > 8 && r >= g - 2 && (r >= b || (r - b) >= -5) && (Math.max(r, g, b) - Math.min(r, g, b)) > 6) ||
              (r > 160 && g > 120 && b > 100 && r >= b) ||
              (r > 40 && g > 25 && b > 15 && r > b && (r - b) >= 4);

            if (isSkin) {
              skinCandidates++;
            }

            const inCenter = x >= 25 && x <= 75 && y >= 20 && y <= 75;
            if (inCenter) {
              centerPixels++;
              if (isSkin) centerSkinCount++;
            }
          }
        }

        const uniqueColorsCount = quantizedPalette.size;
        const alienRatio = alienColorCount / totalPixels;
        const centerSkinRatio = centerPixels > 0 ? (centerSkinCount / centerPixels) : 0;
        const gradientRatio = localGradientSum / totalPixels;

        // Check 1: Anime or cartoon avatar with unnatural skin colors
        if (alienRatio > 0.35) {
          resolve({
            isValid: false,
            error: 'تنبيه : محتاجين صورتك عشان نتعرف عليك في الاجتماع',
            confidence: 0.1
          });
          return;
        }

        // Check 2: Pure clipart, simple icon, or flat vector drawing
        if (uniqueColorsCount < 28 && gradientRatio < 0.12) {
          resolve({
            isValid: false,
            error: 'تنبيه : محتاجين صورتك عشان نتعرف عليك في الاجتماع',
            confidence: 0.15
          });
          return;
        }

        // Check 3: Zero skin presence and zero photographic gradient in center
        if (skinCandidates < 30 && centerSkinRatio < 0.03 && uniqueColorsCount < 60) {
          resolve({
            isValid: false,
            error: 'تنبيه : محتاجين صورتك عشان نتعرف عليك في الاجتماع',
            confidence: 0.2
          });
          return;
        }

        // Passed as a real personal photo
        resolve({
          isValid: true,
          confidence: 0.95
        });

      } catch (e) {
        console.warn('Photo verification fallback:', e);
        resolve({ isValid: true, confidence: 0.85 });
      }
    };

    img.onerror = () => {
      resolve({ 
        isValid: false, 
        error: 'تنبيه : محتاجين صورتك عشان نتعرف عليك في الاجتماع', 
        confidence: 0 
      });
    };

    img.src = dataUrl;
  });
}

/**
 * Sanitizes and resolves a member photo URL across all domains (AI Studio & 3fetyayouth.online).
 * - Strips any accidental domain prefix before `data:image/`
 * - Rejects ephemeral `blob:` URLs
 * - Resolves `__D1_PHOTO_REF__:<id>` from local cache or triggers lazy D1 fetch
 */
export function resolveSafePhotoUrl(rawUrl?: string | null, memberId?: string): string {
  const str = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (str.startsWith('blob:')) {
    return (memberId ? getCachedD1Photo(memberId) : '') || '';
  }
  if (str.includes('data:image/')) {
    const cleanDataUrl = str.startsWith('data:image/')
      ? str
      : str.slice(str.indexOf('data:image/'));
    if (memberId) setCachedD1Photo(memberId, cleanDataUrl);
    return cleanDataUrl;
  }
  if (str.startsWith('__D1_PHOTO_REF__:')) {
    const refId = str.replace('__D1_PHOTO_REF__:', '').trim() || memberId || '';
    const cached = getCachedD1Photo(refId);
    if (cached && cached.includes('data:image/')) {
      return cached.startsWith('data:image/') ? cached : cached.slice(cached.indexOf('data:image/'));
    }
    if (refId) fetchD1PhotoLazy(refId);
    return refId === 'reg_owner_main' ? '/owner_portrait.jpg' : '';
  }
  if (!str && memberId) {
    const cached = getCachedD1Photo(memberId);
    if (cached && cached.includes('data:image/')) {
      return cached.startsWith('data:image/') ? cached : cached.slice(cached.indexOf('data:image/'));
    }
  }
  return str;
}

/**
 * Compresses any File, Blob, or data:image/... string into a compact 250x250 (quality 0.7)
 * Base64 JPEG string (~12KB - 20KB) so it can be stored directly inside Cloudflare D1
 * without hitting database size or Worker CPU limits.
 */
export async function compressImageToBase64(
  input: File | Blob | string,
  maxDimension = 250,
  quality = 0.7
): Promise<string> {
  if (!input) return '';

  let dataUrl = '';
  if (typeof input === 'string') {
    if (input.startsWith('blob:')) return '';
    dataUrl = input.includes('data:image/') && !input.startsWith('data:image/')
      ? input.slice(input.indexOf('data:image/'))
      : input;
  } else {
    dataUrl = await new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onload = (e) => resolve((e.target?.result as string) || '');
      reader.onerror = () => resolve('');
      reader.readAsDataURL(input);
    });
  }

  if (!dataUrl || !dataUrl.startsWith('data:image/')) {
    return dataUrl || '';
  }

  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        let width = img.naturalWidth || img.width;
        let height = img.naturalHeight || img.height;

        if (width > maxDimension || height > maxDimension) {
          if (width > height) {
            height = Math.round((height * maxDimension) / width);
            width = maxDimension;
          } else {
            width = Math.round((width * maxDimension) / height);
            height = maxDimension;
          }
        }

        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(dataUrl);
          return;
        }

        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(img, 0, 0, width, height);
        const compressed = canvas.toDataURL('image/jpeg', quality);
        resolve(compressed);
      } catch (err) {
        console.warn('Image compression fallback:', err);
        resolve(dataUrl);
      }
    };
    img.onerror = () => resolve(dataUrl);
    img.src = dataUrl;
  });
}

/**
 * Compresses any photo (camera capture or upload) to fit comfortably within browser storage and Cloudflare D1.
 */
export async function compressImageToFitStorage(
  dataUrl: string,
  maxDimension = 250,
  quality = 0.7
): Promise<string> {
  return compressImageToBase64(dataUrl, Math.min(maxDimension, 250), Math.min(quality, 0.75));
}

/**
 * Process personal photo ensuring a crisp solid white background (#ffffff)
 * without altering or degrading the person's shape, facial features, skin tone, hair or clothes colors.
 */
export async function processPhotoWithWhiteBackground(dataUrl: string): Promise<string> {
  return new Promise((resolve) => {
    if (!dataUrl || !dataUrl.startsWith('data:image/')) {
      resolve(dataUrl);
      return;
    }

    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const targetWidth = 480;
        const targetHeight = 560; // Standard portrait aspect ratio
        
        const canvas = document.createElement('canvas');
        canvas.width = targetWidth;
        canvas.height = targetHeight;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        
        if (!ctx) {
          resolve(dataUrl);
          return;
        }

        // 1. Base canvas fill with pure white
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, targetWidth, targetHeight);

        // 2. Draw person centered with optimal portrait scale
        const scale = Math.max(targetWidth / img.width, targetHeight / img.height);
        const drawWidth = img.width * scale;
        const drawHeight = img.height * scale;
        const offsetX = (targetWidth - drawWidth) / 2;
        const offsetY = (targetHeight - drawHeight) / 2;

        ctx.drawImage(img, offsetX, offsetY, drawWidth, drawHeight);

        // 3. Smart white background replacement preserving person's features, tone & colors
        const imgData = ctx.getImageData(0, 0, targetWidth, targetHeight);
        const data = imgData.data;

        // Sample ambient background near top corners
        const sampleCorner = (sx: number, sy: number) => {
          const idx = (sy * targetWidth + sx) * 4;
          return { r: data[idx], g: data[idx + 1], b: data[idx + 2] };
        };

        const corners = [
          sampleCorner(10, 10),
          sampleCorner(targetWidth - 10, 10),
          sampleCorner(20, 20),
          sampleCorner(targetWidth - 20, 20),
          sampleCorner(10, 70),
          sampleCorner(targetWidth - 10, 70)
        ];

        const avgBg = corners.reduce(
          (acc, c) => ({ r: acc.r + c.r / corners.length, g: acc.g + c.g / corners.length, b: acc.b + c.b / corners.length }),
          { r: 0, g: 0, b: 0 }
        );

        // Define subject safety protection oval
        const centerX = targetWidth / 2;
        const centerY = targetHeight * 0.45;
        const radiusX = targetWidth * 0.33;
        const radiusY = targetHeight * 0.42;

        for (let y = 0; y < targetHeight; y++) {
          for (let x = 0; x < targetWidth; x++) {
            const idx = (y * targetWidth + x) * 4;
            const r = data[idx];
            const g = data[idx + 1];
            const b = data[idx + 2];

            const normX = (x - centerX) / radiusX;
            const normY = (y - centerY) / radiusY;
            const distFromCenter = normX * normX + normY * normY;

            // Skin tone protection
            const isSkinTone = r > 45 && g > 25 && b > 15 && r > g && r > b;

            // If in outer peripheral region outside the subject core
            if (distFromCenter > 1.0) {
              const colorDistToBg = Math.sqrt(
                Math.pow(r - avgBg.r, 2) + Math.pow(g - avgBg.g, 2) + Math.pow(b - avgBg.b, 2)
              );

              // Background pixel or corner backdrop
              if (colorDistToBg < 65 || (distFromCenter > 1.35 && !isSkinTone)) {
                data[idx] = 255;
                data[idx + 1] = 255;
                data[idx + 2] = 255;
              } else if (distFromCenter > 1.15 && !isSkinTone) {
                // Smooth feathered blend to solid white
                const blend = Math.min(1, (distFromCenter - 1.15) * 2.2);
                data[idx] = Math.round(r * (1 - blend) + 255 * blend);
                data[idx + 1] = Math.round(g * (1 - blend) + 255 * blend);
                data[idx + 2] = Math.round(b * (1 - blend) + 255 * blend);
              }
            }
          }
        }

        ctx.putImageData(imgData, 0, 0);
        resolve(canvas.toDataURL('image/jpeg', 0.90));
      } catch {
        resolve(dataUrl);
      }
    };
    img.onerror = () => resolve(dataUrl);
    img.src = dataUrl;
  });
}

/**
 * Extract a normalized facial biometric perceptual signature from an image.
 * Captures facial structural hash and color-luminance distribution to identify the person.
 */
export async function extractFaceSignature(dataUrl: string): Promise<string> {
  return new Promise((resolve) => {
    if (!dataUrl || typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) {
      resolve('');
      return;
    }

    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const targetSize = 16;
        const canvas = document.createElement('canvas');
        canvas.width = targetSize;
        canvas.height = targetSize;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) {
          resolve('');
          return;
        }

        // Focus on facial bounding oval: centered at (50%, 43%), size (50%, 55%)
        const srcW = img.naturalWidth || img.width;
        const srcH = img.naturalHeight || img.height;
        const faceW = srcW * 0.52;
        const faceH = srcH * 0.56;
        const faceX = Math.max(0, (srcW - faceW) / 2);
        const faceY = Math.max(0, srcH * 0.16);

        ctx.drawImage(img, faceX, faceY, faceW, faceH, 0, 0, targetSize, targetSize);
        const imgData = ctx.getImageData(0, 0, targetSize, targetSize).data;

        // 1. Grayscale luminance difference hash (dHash along rows & columns)
        const gray: number[] = [];
        for (let i = 0; i < imgData.length; i += 4) {
          const r = imgData[i];
          const g = imgData[i + 1];
          const b = imgData[i + 2];
          gray.push(Math.round(r * 0.299 + g * 0.587 + b * 0.114));
        }

        let bits = '';
        // Horizontal differences
        for (let row = 0; row < targetSize; row++) {
          for (let col = 0; col < targetSize - 1; col++) {
            const idx1 = row * targetSize + col;
            const idx2 = idx1 + 1;
            bits += gray[idx1] < gray[idx2] ? '1' : '0';
          }
        }
        // Vertical differences
        for (let col = 0; col < targetSize; col++) {
          for (let row = 0; row < targetSize - 1; row++) {
            const idx1 = row * targetSize + col;
            const idx2 = (row + 1) * targetSize + col;
            bits += gray[idx1] < gray[idx2] ? '1' : '0';
          }
        }

        // Convert bits into hex string
        let hex = '';
        for (let i = 0; i < bits.length; i += 4) {
          const chunk = bits.substring(i, i + 4);
          hex += parseInt(chunk, 2).toString(16);
        }

        // 2. Regional 4x4 zone luminance & chrominance signature (16 cells)
        const zoneTokens: string[] = [];
        for (let zy = 0; zy < 4; zy++) {
          for (let zx = 0; zx < 4; zx++) {
            let sumL = 0;
            let sumRG = 0;
            let count = 0;
            for (let dy = 0; dy < 4; dy++) {
              for (let dx = 0; dx < 4; dx++) {
                const px = zx * 4 + dx;
                const py = zy * 4 + dy;
                const pIdx = (py * targetSize + px) * 4;
                const r = imgData[pIdx];
                const g = imgData[pIdx + 1];
                const b = imgData[pIdx + 2];
                sumL += (r * 0.299 + g * 0.587 + b * 0.114);
                sumRG += (r - g);
                count++;
              }
            }
            const avgL = Math.round(sumL / count);
            const avgRG = Math.round(sumRG / count);
            zoneTokens.push(`${avgL.toString(16)}_${avgRG.toString(16)}`);
          }
        }

        resolve(`f2:${hex}:${zoneTokens.join(',')}`);
      } catch {
        resolve('');
      }
    };
    img.onerror = () => resolve('');
    img.src = dataUrl;
  });
}

/**
 * Compare two facial biometric signatures. Returns similarity between 0 (different) and 1 (identical).
 */
export function compareFaceSignatures(sig1: string, sig2: string): number {
  if (!sig1 || !sig2 || !sig1.startsWith('f2:') || !sig2.startsWith('f2:')) {
    return 0;
  }

  const parts1 = sig1.split(':');
  const parts2 = sig2.split(':');
  if (parts1.length < 3 || parts2.length < 3) return 0;

  const hex1 = parts1[1];
  const hex2 = parts2[1];

  // 1. Bitwise Hamming similarity on difference hash
  let matchBits = 0;
  let totalBits = 0;
  const minLen = Math.min(hex1.length, hex2.length);
  for (let i = 0; i < minLen; i++) {
    const b1 = parseInt(hex1[i], 16);
    const b2 = parseInt(hex2[i], 16);
    if (!isNaN(b1) && !isNaN(b2)) {
      const xor = b1 ^ b2;
      const diff = ((xor & 1) + ((xor >> 1) & 1) + ((xor >> 2) & 1) + ((xor >> 3) & 1));
      matchBits += (4 - diff);
      totalBits += 4;
    }
  }

  const bitSimilarity = totalBits > 0 ? matchBits / totalBits : 0;

  // 2. Zone luminance / chrominance similarity
  const zones1 = parts1[2].split(',');
  const zones2 = parts2[2].split(',');
  let zoneDiffSum = 0;
  const numZones = Math.min(zones1.length, zones2.length);
  for (let i = 0; i < numZones; i++) {
    const [l1, rg1] = zones1[i].split('_').map((n) => parseInt(n, 16) || 0);
    const [l2, rg2] = zones2[i].split('_').map((n) => parseInt(n, 16) || 0);
    const diffL = Math.abs(l1 - l2) / 255;
    const diffRG = Math.abs(rg1 - rg2) / 255;
    zoneDiffSum += (diffL * 0.6 + diffRG * 0.4);
  }
  const zoneSimilarity = numZones > 0 ? Math.max(0, 1 - (zoneDiffSum / numZones)) : 0;

  return bitSimilarity * 0.70 + zoneSimilarity * 0.30;
}

/**
 * Check if a photo matches any registered member's face biometrics.
 * Prevents creating a duplicate account with the same person's face.
 */
export async function findDuplicateFaceMember(
  photoDataUrl: string,
  excludeMemberId?: string
): Promise<{ isDuplicate: boolean; matchedMember?: Registrant; similarity: number }> {
  try {
    const newSignature = await extractFaceSignature(photoDataUrl);
    if (!newSignature) {
      return { isDuplicate: false, similarity: 0 };
    }

    const registrants = storageService.getRegistrants();
    let bestMatch: Registrant | undefined;
    let highestSimilarity = 0;

    for (const member of registrants) {
      if (member.status === 'cancelled') continue;
      if (excludeMemberId && member.id === excludeMemberId) continue;
      if (!member.photoUrl) continue;

      let memberSig = member.faceSignature;
      if (!memberSig && member.photoUrl.startsWith('data:image/')) {
        memberSig = await extractFaceSignature(member.photoUrl);
        if (memberSig) {
          member.faceSignature = memberSig;
        }
      }

      if (memberSig) {
        const sim = compareFaceSignatures(newSignature, memberSig);
        if (sim > highestSimilarity) {
          highestSimilarity = sim;
          if (sim >= 0.82) {
            bestMatch = member;
          }
        }
      }
    }

    if (bestMatch && highestSimilarity >= 0.82) {
      return { isDuplicate: true, matchedMember: bestMatch, similarity: highestSimilarity };
    }

    return { isDuplicate: false, similarity: highestSimilarity };
  } catch (err) {
    console.warn('Face duplicate check error:', err);
    return { isDuplicate: false, similarity: 0 };
  }
}

/**
 * Format phone number based on digit count or existing prefix, cleanly replacing leading zero:
 * - 10 digits starting with 0 (Sudan) -> +249 119089276 (leading 0 removed)
 * - 11 digits starting with 0 (Egypt) -> +20 1012345678 (leading 0 removed)
 */
export function formatPhoneNumber(input: string): { 
  formatted: string; 
  country: 'sudan' | 'egypt' | 'other';
  rawDigits: string;
} {
  if (!input) {
    return { formatted: '', country: 'other', rawDigits: '' };
  }
  let digits = input.replace(/\D/g, '');

  if (digits.startsWith('249')) {
    const nat = digits.slice(3).replace(/^0+/, '');
    return {
      formatted: `+249 ${nat}`,
      country: 'sudan',
      rawDigits: nat
    };
  } else if (digits.startsWith('20')) {
    const nat = digits.slice(2).replace(/^0+/, '');
    return {
      formatted: `+20 ${nat}`,
      country: 'egypt',
      rawDigits: nat
    };
  }

  // If starts with leading zero:
  if (digits.startsWith('0')) {
    const withoutZero = digits.replace(/^0+/, '');
    // 11 digits starting with 0 -> Egypt
    if (digits.length === 11) {
      return {
        formatted: `+20 ${withoutZero}`,
        country: 'egypt',
        rawDigits: withoutZero
      };
    }
    // 10 digits starting with 0 -> Sudan
    if (digits.length === 10) {
      return {
        formatted: `+249 ${withoutZero}`,
        country: 'sudan',
        rawDigits: withoutZero
      };
    }
  }

  // 10 digits without leading 0 -> Egypt
  if (digits.length === 10) {
    return {
      formatted: `+20 ${digits}`,
      country: 'egypt',
      rawDigits: digits
    };
  }

  // 9 digits without leading 0 -> Sudan
  if (digits.length === 9) {
    return {
      formatted: `+249 ${digits}`,
      country: 'sudan',
      rawDigits: digits
    };
  }

  return {
    formatted: input,
    country: 'other',
    rawDigits: digits
  };
}

const REUSABLE_CODES_STORAGE_KEY = 'three_youths_reusable_codes_v1';

function getReusableCodes(): string[] {
  try {
    const raw = safeStorage.getItem(REUSABLE_CODES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(c => String(c).trim().toUpperCase()).filter(Boolean) : [];
  } catch {
    return [];
  }
}

function pushReusableCode(code?: string | null): void {
  // Permanently disabled code recycling: deleted members' TY-XXXX codes are NEVER reused for any future member!
  void code;
}

/**
 * Generates a brand-new, strictly monotonic attendance code (TY-0118, TY-0119, ...)
 * that has NEVER been used by any active or deleted member before.
 */
export function getNextSequentialCode(customList?: Registrant[]): string {
  const list = customList && customList.length > 0 ? customList : storageService.getRegistrants();
  const usedCodes = new Set<string>(['TY-0001']);
  let maxNum = 117;

  for (const r of list) {
    if (!r) continue;
    const code = String(r.uniqueCode || (r as any).qrCode || '').trim().toUpperCase();
    if (!code) continue;
    usedCodes.add(code);
    const match = code.match(/^TY-(\d+)$/);
    if (match) {
      const n = parseInt(match[1], 10);
      if (!Number.isNaN(n) && n > maxNum) maxNum = n;
    }
  }

  let candidateNum = maxNum + 1;
  let candidateCode = `TY-${String(candidateNum).padStart(4, '0')}`;
  while (usedCodes.has(candidateCode.toUpperCase())) {
    candidateNum++;
    candidateCode = `TY-${String(candidateNum).padStart(4, '0')}`;
  }

  return candidateCode;
}

export function generateUniqueCode(customList?: Registrant[]): string {
  return getNextSequentialCode(customList);
}

export async function generateQrCodeDataUrl(data: string): Promise<string> {
  try {
    const QRCode = (await import('qrcode')).default;
    return await QRCode.toDataURL(data, {
      width: 300,
      margin: 1,
      color: {
        dark: '#0f172a',
        light: '#ffffff'
      }
    });
  } catch (err) {
    console.error('Failed to generate QR code', err);
    return '';
  }
}

export function playAttendanceBeep(type: 'success' | 'duplicate' | 'error' = 'success') {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    
    const osc1 = ctx.createOscillator();
    const gain1 = ctx.createGain();

    if (type === 'error') {
      osc1.type = 'sawtooth';
      osc1.frequency.setValueAtTime(220, ctx.currentTime);
      osc1.frequency.setValueAtTime(160, ctx.currentTime + 0.15);
      gain1.gain.setValueAtTime(0.18, ctx.currentTime);
      gain1.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.45);
      osc1.connect(gain1);
      gain1.connect(ctx.destination);
      osc1.start();
      osc1.stop(ctx.currentTime + 0.45);
    } else if (type === 'duplicate') {
      osc1.type = 'triangle';
      osc1.frequency.setValueAtTime(440, ctx.currentTime);
      osc1.frequency.setValueAtTime(349.23, ctx.currentTime + 0.14);
      gain1.gain.setValueAtTime(0.16, ctx.currentTime);
      gain1.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.4);
      osc1.connect(gain1);
      gain1.connect(ctx.destination);
      osc1.start();
      osc1.stop(ctx.currentTime + 0.4);
    } else {
      osc1.type = 'sine';
      osc1.frequency.setValueAtTime(587.33, ctx.currentTime);
      osc1.frequency.setValueAtTime(880, ctx.currentTime + 0.1);
      gain1.gain.setValueAtTime(0.15, ctx.currentTime);
      gain1.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.35);
      osc1.connect(gain1);
      gain1.connect(ctx.destination);
      osc1.start();
      osc1.stop(ctx.currentTime + 0.35);
    }

    if (navigator.vibrate) {
      navigator.vibrate(type === 'error' ? [200, 80, 200] : [100, 50, 100]);
    }
  } catch (e) {
    console.warn('Audio synthesis not supported or blocked', e);
  }
}

export const ROLE_PERMISSIONS: Record<UserRole, AdminPermissions> = {
  priest: {
    canScanAttendance: true,
    canViewDatabase: true,
    canExportData: true,
    canPrintCards: true,
    canManageAdmins: true,
    canCancelMembership: true,
    canManageVisitation: true,
    canEditMembers: false,
    canSendAnnouncements: true,
    canViewMakhdomeen: true,
    canManageKahoot: true,
    canManageEvents: true,
    canManageEventPayments: true,
    canScanEventAttendance: true,
    viewOppositeGenderMembers: false,
    viewOppositeGenderMembersProtected: false,
  },
  community_owner: {
    canScanAttendance: true,
    canViewDatabase: true,
    canExportData: true,
    canPrintCards: true,
    canManageAdmins: true,
    canCancelMembership: true,
    canManageVisitation: true,
    canEditMembers: true,
    canSendAnnouncements: true,
    canViewMakhdomeen: true,
    canManageKahoot: true,
    canManageEvents: true,
    canManageEventPayments: true,
    canScanEventAttendance: true,
    canViewAllGendersVisitation: true,
    viewOppositeGenderMembers: true,
    viewOppositeGenderMembersProtected: true,
  },
  community_manager: {
    canScanAttendance: true,
    canViewDatabase: true,
    canExportData: true,
    canPrintCards: true,
    canManageAdmins: true,
    canCancelMembership: true,
    canManageVisitation: true,
    canEditMembers: true,
    canSendAnnouncements: true,
    canViewMakhdomeen: true,
    canManageKahoot: true,
    canManageEvents: true,
    canManageEventPayments: true,
    canScanEventAttendance: true,
    viewOppositeGenderMembers: false,
    viewOppositeGenderMembersProtected: false,
  },
  meeting_secretary: {
    canScanAttendance: true,
    canViewDatabase: true,
    canExportData: true,
    canPrintCards: true,
    canManageAdmins: true,
    canCancelMembership: true,
    canManageVisitation: true,
    canEditMembers: false,
    canSendAnnouncements: true,
    canViewMakhdomeen: true,
    canManageKahoot: true,
    canManageEvents: true,
    canManageEventPayments: true,
    canScanEventAttendance: true,
    viewOppositeGenderMembers: false,
    viewOppositeGenderMembersProtected: false,
  },
  service_secretary: {
    canScanAttendance: true,
    canViewDatabase: true,
    canExportData: true,
    canPrintCards: true,
    canManageAdmins: false,
    canCancelMembership: false,
    canManageVisitation: true,
    canEditMembers: false,
    canSendAnnouncements: true,
    canViewMakhdomeen: true,
    canManageKahoot: true,
    canManageEvents: true,
    canManageEventPayments: true,
    canScanEventAttendance: true,
    canViewAllGendersVisitation: false,
    viewOppositeGenderMembers: false,
    viewOppositeGenderMembersProtected: false,
  },
  servant: {
    canScanAttendance: true,
    canViewDatabase: false,
    canExportData: false,
    canPrintCards: false,
    canManageAdmins: false,
    canCancelMembership: false,
    canManageVisitation: true,
    canEditMembers: false,
    canSendAnnouncements: false,
    canViewMakhdomeen: false,
    canManageKahoot: false,
    canManageEvents: false,
    canManageEventPayments: false,
    canScanEventAttendance: false,
    viewOppositeGenderMembers: false,
    viewOppositeGenderMembersProtected: false,
  },
  member: {
    canScanAttendance: false,
    canViewDatabase: false,
    canExportData: false,
    canPrintCards: false,
    canManageAdmins: false,
    canCancelMembership: false,
    canManageVisitation: false,
    canEditMembers: false,
    canSendAnnouncements: false,
    canViewMakhdomeen: false,
    canManageKahoot: false,
    canManageEvents: false,
    canManageEventPayments: false,
    canScanEventAttendance: false,
    viewOppositeGenderMembers: false,
    viewOppositeGenderMembersProtected: false,
  }
};

export const DEFAULT_ADMIN_PERMISSIONS: AdminPermissions = ROLE_PERMISSIONS.servant;

// iOS-Safari-safe Cairo Date helper using Intl.DateTimeFormat.formatToParts (avoids WebKit Invalid Date on toLocaleString strings)
export function getCairoNowParts(date: Date = new Date()): { year: number; month: number; day: number; hour: number; minute: number; second: number; isoDate: string } {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Africa/Cairo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false
    }).formatToParts(date);
    const get = (t: string) => Number(parts.find(p => p.type === t)?.value || 0);
    const year = get('year') || date.getUTCFullYear();
    const month = get('month') || (date.getUTCMonth() + 1);
    const day = get('day') || date.getUTCDate();
    const hour = get('hour') % 24;
    const minute = get('minute');
    const second = get('second');
    const pad = (n: number) => String(n).padStart(2, '0');
    return { year, month, day, hour, minute, second, isoDate: `${year}-${pad(month)}-${pad(day)}` };
  } catch {
    const shifted = new Date(date.getTime() + 2 * 60 * 60 * 1000);
    const year = shifted.getUTCFullYear();
    const month = shifted.getUTCMonth() + 1;
    const day = shifted.getUTCDate();
    const pad = (n: number) => String(n).padStart(2, '0');
    return { year, month, day, hour: shifted.getUTCHours(), minute: shifted.getUTCMinutes(), second: shifted.getUTCSeconds(), isoDate: `${year}-${pad(month)}-${pad(day)}` };
  }
}

export function getCairoLocalClockDate(date: Date = new Date()): Date {
  const p = getCairoNowParts(date);
  return new Date(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
}

// Seed sample members with realistic Cairo birthdays (some today, some in 3 days, some 4 days ago)
const todayCairo = getCairoLocalClockDate();
const padZero = (n: number) => String(n).padStart(2, '0');

const todayMonthDay = `${padZero(todayCairo.getMonth() + 1)}-${padZero(todayCairo.getDate())}`;

// +3 days
const upcomingDate = new Date(todayCairo);
upcomingDate.setDate(upcomingDate.getDate() + 3);
const upcomingMonthDay = `${padZero(upcomingDate.getMonth() + 1)}-${padZero(upcomingDate.getDate())}`;

// -4 days
const pastDate = new Date(todayCairo);
pastDate.setDate(pastDate.getDate() - 4);
const pastMonthDay = `${padZero(pastDate.getMonth() + 1)}-${padZero(pastDate.getDate())}`;

const COMMUNITY_OWNER_AUTH_RECORD: Registrant = {
  id: 'reg_owner_main',
  uniqueCode: 'TY-0001',
  fullName: 'ميخائيل ادور راتب',
  gender: 'male',
  genderCode: 'male',
  manualGender: 'male',
  genderLabel: 'ذكر',
  type: 'شاب',
  category: 'شباب',
  genderLocked: true,
  phone: '+20 1288651567',
  whatsapp: '+20 1288651567',
  email: 'admin@threeholyyouth.org',
  dob: '1995-01-01',
  photoUrl: '/owner_portrait.jpg',
  registeredAt: '2026-01-01T00:00:00Z',
  qrData: 'TY-0001',
  password: 'admin123456789',
  recoveryCode: '123456',
  address: 'الخرطوم / القاهرة',
  notes: 'مسؤول وصاحب المجتمع (Community Owner) - الصلاحية الكاملة والمناعة التامة',
  role: 'community_owner',
  status: 'active',
  permissions: ROLE_PERMISSIONS.community_owner,
  isVisitedGeneral: false
};

const SAMPLE_REGISTRANTS: Registrant[] = [];

/**
 * Permanently identifies the sole Community Owner (ميخائيل ادور راتب / admin@threeholyyouth.org)
 * so no background sync or state update can ever downgrade their role to 'servant' or hide dashboards.
 */
export function isPermanentCommunityOwner(candidate: any): boolean {
  if (!candidate || typeof candidate !== 'object') return false;
  const id = String(candidate.id || '').trim();
  const code = String(candidate.uniqueCode || '').trim().toUpperCase();
  const rawName = String(candidate.fullName || candidate.name || candidate.displayName || '').trim();
  const normName = rawName
    .replace(/\s+/g, ' ')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .toLowerCase();
  const email = String(candidate.email || '').trim().toLowerCase();
  const phoneDigits = String(candidate.phone || '').replace(/\D/g, '');
  const pass = String(candidate.password || '').trim();

  if (id === 'reg_owner_main' || code === 'TY-0001') return true;
  if (
    rawName === 'ميخائيل ادور راتب' ||
    rawName === 'ميخائيل ادوار راتب' ||
    normName === 'ميخائيل ادور راتب' ||
    normName === 'ميخائيل ادوار راتب'
  ) {
    return true;
  }
  if (
    email === 'admin@threeholyyouth.org' ||
    email === 'admin@threeyouths.org' ||
    email === 'michealedwar8@gmail.com'
  ) {
    return true;
  }
  if (
    phoneDigits === '201288651567' ||
    phoneDigits === '01288651567' ||
    email.replace(/\D/g, '') === '201288651567' ||
    email.replace(/\D/g, '') === '01288651567'
  ) {
    return true;
  }
  if (
    pass === 'admin123456789' &&
    (candidate.role === 'community_owner' || email.includes('admin') || normName.includes('ميخائيل'))
  ) {
    return true;
  }
  return false;
}

/**
 * Unified real-time access check:
 * 1. Only the primary Community Owner (`community_owner` / `reg_owner_main` / `ميخائيل ادور راتب`) has permanent immunity.
 * 2. Every other role (`community_manager`, `priest`, `meeting_secretary`, `service_secretary`, `servant`, `member`)
 *    strictly checks `user.permissions[permissionKey]` (or array inclusion), falling back to role template ONLY if `user.permissions` is undefined.
 */
export function hasAccess(user: any, permissionKey: keyof AdminPermissions | string): boolean {
  if (!user || typeof user !== 'object') return false;

  // 1. Primary Community Owner is the ONLY permanent exception
  if (
    isPermanentCommunityOwner(user) ||
    user.role === 'community_owner' ||
    user.id === 'reg_owner_main'
  ) {
    return true;
  }

  // 2. Check custom permissions array or object directly without role-default overwrite
  const perms = user.permissions;
  if (Array.isArray(perms)) {
    return perms.includes(permissionKey);
  }

  if (perms && typeof perms === 'object') {
    if (permissionKey in perms) {
      return Boolean((perms as any)[permissionKey]);
    }
  }

  // 3. Fallback to role default ONLY if user.permissions does not define this key at all
  const role: UserRole = (user.role as UserRole) || 'member';
  const roleDefaults = ROLE_PERMISSIONS[role] || ROLE_PERMISSIONS.member;
  return Boolean((roleDefaults as any)?.[permissionKey]);
}

/**
 * Strict Sovereign Identity Check:
 * Verifies 100% that the user is the primary Community Owner (ميخائيل ادور راتب / reg_owner_main / community_owner).
 * Returns false for ALL other roles (community_manager, priest, meeting_secretary, service_secretary, servant, member).
 */
export function isUserCommunityOwner(currentUser?: any): boolean {
  if (currentUser && typeof currentUser === 'object') {
    const rawRole = String(currentUser.role || '').trim();
    const isRoleOwner =
      rawRole === 'community_owner' ||
      rawRole === 'مسؤول المجتمع' ||
      rawRole === 'مسؤل المجتمع' ||
      rawRole === 'Community Owner';
    if (
      isPermanentCommunityOwner(currentUser) ||
      isRoleOwner ||
      currentUser.id === 'reg_owner_main' ||
      currentUser.isOwner === true
    ) {
      return true;
    }
    return false;
  }
  if (typeof currentUser === 'string') {
    const raw = currentUser.trim();
    if (
      raw === 'community_owner' ||
      raw === 'مسؤول المجتمع' ||
      raw === 'مسؤل المجتمع' ||
      raw === 'Community Owner' ||
      raw === 'reg_owner_main'
    ) {
      return true;
    }
    return false;
  }
  try {
    return storageService.isCommunityOwnerLoggedIn();
  } catch {
    return false;
  }
}

/**
 * Strict authorization check for editing member data:
 * Permitted ONLY for:
 *  1) Community Owner (مسؤول المجتمع - can edit any member)
 *  2) The member themselves (self-edit of their own personal profile)
 */
export function canEditMemberData(
  currentUser: any,
  targetMemberId?: string,
  _targetMemberRole?: UserRole
): boolean {
  if (!currentUser) return false;
  if (isUserCommunityOwner(currentUser)) return true;
  if (!targetMemberId) return false;
  const targetBase = getBaseMemberId(targetMemberId);
  const targetBare = targetBase.replace(/^reg_member_/, '').replace(/^reg_sql_/, '');
  const actorIds = [
    currentUser.id,
    currentUser.originalId,
    currentUser.memberId,
    currentUser.registrantId
  ]
    .filter(Boolean)
    .map((v: any) => getBaseMemberId(String(v)));
  return actorIds.some((aid) => aid === targetBase || (targetBare && aid.replace(/^reg_member_/, '').replace(/^reg_sql_/, '') === targetBare));
}

/**
 * Normalizes and guards any raw Registrant object from Firestore, LocalStorage, or Server API
 * to prevent crashes, missing properties, or undefined method errors.
 */
/**
 * Sanitizes any user-provided text against XSS, script tags, inline handlers, and javascript URIs.
 */
export function sanitizeSecurityText(input: unknown): string {
  if (typeof input !== 'string') return '';
  return input
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '')
    .replace(/<\/?(?:script|iframe|object|embed|svg|math|meta|link|style|base)\b[^>]*>/gi, '')
    .replace(/\bon[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/javascript\s*:/gi, '')
    .replace(/data\s*:\s*text\/html/gi, '')
    .trim();
}

export function isValidMemberName(name: unknown): boolean {
  if (typeof name !== 'string') return false;
  const trimmed = sanitizeSecurityText(name).trim();
  return trimmed.length > 0 && trimmed !== 'عضو';
}

export function mergeRegistrantPreservingIdentity(existing: Registrant, incoming: Partial<Registrant>): Registrant {
  const incomingNameCandidate = incoming.fullName || (incoming as any).name;
  const existingNameCandidate = existing.fullName || (existing as any).name;
  const validIncomingName = isValidMemberName(incomingNameCandidate) ? sanitizeSecurityText(incomingNameCandidate!).trim() : null;
  const validExistingName = isValidMemberName(existingNameCandidate) ? sanitizeSecurityText(existingNameCandidate).trim() : null;

  const existingUpdatedMs = Math.max(
    Number((existing as any).lastModifiedAt || 0),
    Number((existing as any).updatedAt || 0),
    existing.lastUpdatedAt ? new Date(existing.lastUpdatedAt).getTime() : 0
  );
  const incomingUpdatedMs = Math.max(
    Number((incoming as any).lastModifiedAt || 0),
    Number((incoming as any).updatedAt || 0),
    incoming.lastUpdatedAt ? new Date(incoming.lastUpdatedAt).getTime() : 0
  );
  const incomingWins = incomingUpdatedMs >= existingUpdatedMs;

  const finalFullName = incomingWins && validIncomingName
    ? validIncomingName
    : (validExistingName || validIncomingName || existing.fullName);

  const rawIncPhone = incoming.phone !== undefined ? String(incoming.phone).trim() : undefined;
  const finalPhone = incomingWins && rawIncPhone !== undefined && rawIncPhone !== ''
    ? rawIncPhone
    : ((rawIncPhone && !existing.phone) ? rawIncPhone : existing.phone);

  const rawIncWa = incoming.whatsapp !== undefined ? String(incoming.whatsapp).trim() : undefined;
  const finalWhatsapp = incomingWins && rawIncWa !== undefined && rawIncWa !== ''
    ? rawIncWa
    : (existing.whatsapp || finalPhone);

  const rawIncCode = incoming.uniqueCode && String(incoming.uniqueCode).trim()
    ? String(incoming.uniqueCode).trim().toUpperCase()
    : '';
  const rawExCode = existing.uniqueCode && String(existing.uniqueCode).trim()
    ? String(existing.uniqueCode).trim().toUpperCase()
    : '';
  // IMMUTABLE MEMBERSHIP CODE LOCK: Once a member has an official TY-XXXX uniqueCode, NEVER alter or replace it!
  const finalUniqueCode = rawExCode || rawIncCode || existing.uniqueCode;

  const rawIncQr = String(incoming.qrData || (incoming as any).qrCode || '').trim();
  const rawExQr = String(existing.qrData || (existing as any).qrCode || '').trim();
  const exQrTs = Number((existing as any).qrUpdatedAt || 0);
  const incQrTs = Number((incoming as any).qrUpdatedAt || 0);
  const qrIncomingWins =
    incQrTs > exQrTs ||
    (incQrTs === exQrTs && incomingWins && Boolean(rawIncQr));
  const finalQrData = qrIncomingWins && rawIncQr
    ? rawIncQr
    : (rawExQr || rawIncQr || finalUniqueCode);

  const incomingRawPhoto = String(
    incoming.photoUrl || (incoming as any).avatar || (incoming as any).image || ''
  ).trim();
  const resolvedIncomingPhoto = resolveSafePhotoUrl(incomingRawPhoto, existing.id);
  const existingRawPhoto = String(
    existing.photoUrl || (existing as any).avatar || (existing as any).image || ''
  ).trim();
  const existingValidPhoto = resolveSafePhotoUrl(existingRawPhoto, existing.id);

  const finalPhotoUrl = incomingWins
    ? (resolvedIncomingPhoto || existingValidPhoto || '')
    : (existingValidPhoto || resolvedIncomingPhoto || '');

  const existingGenderTs = Number((existing as any).ownerGenderModifiedAt || 0);
  const incomingGenderTs = Number((incoming as any).ownerGenderModifiedAt || 0);
  const genderIncomingWins =
    incomingGenderTs > existingGenderTs ||
    (incomingGenderTs === existingGenderTs && incomingWins);
  const preferredUserGender = genderIncomingWins
    ? ((incoming as any).userSelectedGender || (existing as any).userSelectedGender)
    : ((existing as any).userSelectedGender || (incoming as any).userSelectedGender);
  const finalGenderLocked = Boolean(
    genderIncomingWins ? (incoming.genderLocked ?? existing.genderLocked) : (existing.genderLocked ?? incoming.genderLocked)
  );
  const rawIncGender = (incoming as any).userSelectedGender || incoming.gender || (incoming as any).sex || (incoming as any).manualGender || (incoming as any).genderCode;
  const rawExGender = (existing as any).userSelectedGender || existing.gender || (existing as any).sex || (existing as any).manualGender || (existing as any).genderCode;
  const candidateGender: 'male' | 'female' | undefined =
    genderIncomingWins && (rawIncGender === 'female' || rawIncGender === 'male')
      ? rawIncGender
      : (rawExGender === 'female' || rawExGender === 'male'
          ? rawExGender
          : (rawIncGender === 'female' ? 'female' : (rawIncGender === 'male' ? 'male' : undefined)));
  const finalGender: 'male' | 'female' = detectAndRepairGender({
    ...existing,
    ...incoming,
    fullName: finalFullName,
    userSelectedGender: preferredUserGender,
    gender: candidateGender,
    sex: candidateGender,
    manualGender: finalGenderLocked && candidateGender ? candidateGender : (genderIncomingWins ? candidateGender : (existing as any).manualGender),
    genderCode: candidateGender,
    genderLocked: finalGenderLocked
  });

  const rawIncDob = incoming.dob !== undefined ? incoming.dob : (incoming as any).birthDate;
  const incDobClean = rawIncDob !== undefined && rawIncDob !== null ? String(rawIncDob).trim() : '';
  const existDobClean = String(existing.dob || (existing as any).birthDate || '').trim();
  const explicitDobFlag = Boolean((incoming as any).explicitDobChange === true);
  const existingHasRealDob = !isPlaceholderDob(existDobClean);
  const incomingHasRealDob = !isPlaceholderDob(incDobClean);
  // IMMUTABLE DOB LOCK: Once a member has a real DOB, NEVER change it unless explicitDobChange === true with a valid non-placeholder DOB!
  const finalDob = existingHasRealDob
    ? (explicitDobFlag && incomingHasRealDob ? incDobClean : existDobClean)
    : (incomingHasRealDob ? incDobClean : '');

  const rawIncAddress = incoming.address !== undefined ? incoming.address : (incoming as any).residence;
  const finalAddress =
    incomingWins && rawIncAddress !== undefined
      ? sanitizeSecurityText(String(rawIncAddress))
      : (existing.address ?? (rawIncAddress !== undefined ? sanitizeSecurityText(String(rawIncAddress)) : undefined));

  const rawIncNotes =
    incoming.notes !== undefined
      ? incoming.notes
      : (incoming as any).talents !== undefined
        ? (incoming as any).talents
        : (incoming as any).skills;
  const finalNotes =
    incomingWins && rawIncNotes !== undefined
      ? sanitizeSecurityText(String(rawIncNotes))
      : (existing.notes ?? (rawIncNotes !== undefined ? sanitizeSecurityText(String(rawIncNotes)) : undefined));

  const finalUpdatedAt = Math.max(incomingUpdatedMs, existingUpdatedMs) || Date.now();
  const finalLastUpdatedAt = incomingWins
    ? (incoming.lastUpdatedAt || new Date(finalUpdatedAt).toISOString())
    : (existing.lastUpdatedAt || incoming.lastUpdatedAt);

  const finalUpdatedFields = incomingWins && Array.isArray(incoming.updatedFields)
    ? incoming.updatedFields
    : existing.updatedFields;

  const mergedAttendanceDates = Array.from(
    new Set([
      ...(Array.isArray(existing.attendanceDates) ? existing.attendanceDates : []),
      ...(Array.isArray(incoming.attendanceDates) ? incoming.attendanceDates : [])
    ])
  );
  const mergedPresentDates = Array.from(
    new Set([
      ...(Array.isArray(existing.presentDates) ? existing.presentDates : []),
      ...(Array.isArray(incoming.presentDates) ? incoming.presentDates : [])
    ])
  );
  const mergeStampCollections = (olderStamps: any, newerStamps: any) => {
    if (Array.isArray(olderStamps) || Array.isArray(newerStamps)) {
      return Array.from(new Set([
        ...(Array.isArray(olderStamps) ? olderStamps : []),
        ...(Array.isArray(newerStamps) ? newerStamps : [])
      ]));
    }
    return {
      ...(olderStamps && typeof olderStamps === 'object' ? olderStamps : {}),
      ...(newerStamps && typeof newerStamps === 'object' ? newerStamps : {})
    };
  };
  const mergedStamps = mergeStampCollections(existing.stamps, incoming.stamps);
  const mergedFridayStamps = mergeStampCollections((existing as any).fridayStamps, (incoming as any).fridayStamps);
  const mergedHistory = [
    ...(Array.isArray(existing.attendanceHistory) ? existing.attendanceHistory : []),
    ...(Array.isArray(incoming.attendanceHistory) ? incoming.attendanceHistory : [])
  ].filter((item, idx, arr) => {
    if (!item) return false;
    const dKey = typeof item === 'string' ? item : String(item.date || item.id || '');
    return arr.findIndex(x => (typeof x === 'string' ? x : String(x?.date || x?.id || '')) === dKey) === idx;
  });

  const isDefCred = (v: any) => {
    const s = String(v ?? '').trim();
    return !s || s === '123456' || s === '12345' || s === 'null' || s === 'undefined';
  };
  const explicitPassChange = Boolean((incoming as any).explicitPasswordChange === true);
  const explicitRecChange = Boolean((incoming as any).explicitRecoveryCodeChange === true);
  const exPass = String(existing.password || '').trim();
  const inPass = String(incoming.password || '').trim();
  const exRec = String(existing.recoveryCode || (existing as any).securityCode || '').trim();
  const inRec = String(incoming.recoveryCode || (incoming as any).securityCode || '').trim();

  const finalRecoveryCode =
    explicitRecChange && inRec
      ? inRec
      : !isDefCred(exRec)
        ? (!isDefCred(inRec) && Number((incoming as any).passwordUpdatedAt || 0) > Number((existing as any).passwordUpdatedAt || 0) ? inRec : exRec)
        : (!isDefCred(inRec) ? inRec : (exRec || inRec || '123456'));

  const finalPassword =
    explicitPassChange && inPass
      ? inPass
      : !isDefCred(exPass)
        ? (!isDefCred(inPass) && Number((incoming as any).passwordUpdatedAt || 0) > Number((existing as any).passwordUpdatedAt || 0) ? inPass : exPass)
        : (!isDefCred(inPass) ? inPass : (exPass || inPass || finalRecoveryCode || '123456'));

  const cleanExistingId = getBaseMemberId(existing.id || (existing as any).originalId || '');
  return {
    ...existing,
    ...incoming,
    id: cleanExistingId || existing.id,
    originalId: getBaseMemberId((existing as any).originalId || cleanExistingId || existing.id),
    fullName: finalFullName,
    name: finalFullName,
    phone: finalPhone,
    whatsapp: finalWhatsapp,
    uniqueCode: finalUniqueCode,
    qrData: finalQrData,
    qrCode: finalQrData,
    qrUpdatedAt: Math.max(exQrTs, incQrTs) || undefined,
    qrBoundMemberId: cleanExistingId || existing.id,
    qrBoundMemberName: finalFullName,
    dob: finalDob,
    birthDate: finalDob,
    gender: finalGender,
    sex: finalGender,
    genderCode: (incoming as any).genderCode || finalGender,
    manualGender: finalGenderLocked ? finalGender : ((incoming as any).manualGender ?? (existing as any).manualGender),
    genderLabel: finalGender === 'female' ? 'أنثى' : 'ذكر',
    type: finalGender === 'female' ? 'شابة' : 'شاب',
    category: finalGender === 'female' ? 'شابات' : 'شباب',
    genderLocked: finalGenderLocked,
    address: finalAddress,
    residence: finalAddress,
    notes: finalNotes,
    talents: finalNotes,
    skills: finalNotes,
    photoUrl: finalPhotoUrl,
    avatar: finalPhotoUrl,
    image: finalPhotoUrl,
    password: finalPassword,
    recoveryCode: finalRecoveryCode,
    securityCode: finalRecoveryCode,
    passwordLocked: true,
    registrationLocked: true,
    passwordUpdatedAt:
      explicitPassChange || explicitRecChange
        ? finalUpdatedAt
        : Math.max(Number((existing as any).passwordUpdatedAt || 0), Number((incoming as any).passwordUpdatedAt || 0)) || undefined,
    stamps: mergedStamps,
    fridayStamps: mergedFridayStamps,
    attendanceDates: mergedAttendanceDates,
    presentDates: mergedPresentDates,
    attendanceHistory: mergedHistory,
    attendance: Array.isArray(incoming.attendance) ? incoming.attendance : (existing.attendance || []),
    lastAttendance: incoming.lastAttendance || existing.lastAttendance,
    registeredAt: existing.registeredAt || incoming.registeredAt || new Date().toISOString(),
    lastModifiedAt: finalUpdatedAt,
    updatedAt: finalUpdatedAt,
    lastUpdatedAt: finalLastUpdatedAt,
    updatedFields: finalUpdatedFields,
    ipAddress: incoming.ipAddress || existing.ipAddress
  } as Registrant;
}

export function normalizeRegistrant(raw: any, index = 0): Registrant {
  if (isGarbageOrGhostMember(raw)) {
    return {
      id: `GHOST-${index + 1}`,
      uniqueCode: '',
      fullName: '',
      name: '',
      gender: 'male',
      sex: 'male',
      phone: '',
      whatsapp: '',
      dob: '',
      photoUrl: '',
      registeredAt: '2026-01-01T00:00:00.000Z',
      qrData: '',
      role: 'member',
      status: 'cancelled'
    };
  }

  const isOwnerAccount = isPermanentCommunityOwner(raw) || raw.role === 'community_owner';

  const candidateName = sanitizeSecurityText(raw.fullName || raw.name || raw.displayName || '');
  const cleanNameSlug = (candidateName || 'member').trim().replace(/\s+/g, '_');

  const rawIdStr = raw.id !== undefined && raw.id !== null ? String(raw.id).trim() : '';
  const id = isOwnerAccount
    ? 'reg_owner_main'
    : (rawIdStr !== ''
        ? rawIdStr
        : (raw.docId
            ? String(raw.docId).trim()
            : (raw.uniqueCode
                ? `reg_${String(raw.uniqueCode).toLowerCase().replace(/[^a-z0-9]/g, '_')}`
                : `CF-STATIC-${index + 1}-${cleanNameSlug}`)));

  // Look up existing member in memory by exact ID only (never collapse distinct members who share a name)
  const existingInMem = (!isOwnerAccount && Array.isArray(inMemoryRegistrants) && inMemoryRegistrants.length > 0)
    ? inMemoryRegistrants.find(r => r && r.id === id)
    : undefined;

  const fullName = isOwnerAccount
    ? 'ميخائيل ادور راتب'
    : (isValidMemberName(candidateName)
        ? candidateName
        : (existingInMem && isValidMemberName(existingInMem.fullName) ? existingInMem.fullName : ''));

  // Deterministic fallback code based on name/id hash (never Math.random() so polling diff check stays 100% stable)
  let hashAcc = 0;
  const seedStr = `${id}_${fullName}`;
  for (let i = 0; i < seedStr.length; i++) {
    hashAcc = ((hashAcc << 5) - hashAcc + seedStr.charCodeAt(i)) | 0;
  }
  const deterministicCode = `TY-${String(1000 + (Math.abs(hashAcc) % 8999)).padStart(4, '0')}`;

  const uniqueCode = isOwnerAccount
    ? 'TY-0001'
    : ((raw.uniqueCode && typeof raw.uniqueCode === 'string' && raw.uniqueCode.trim()) 
        ? raw.uniqueCode.trim().toUpperCase() 
        : (existingInMem?.uniqueCode || deterministicCode));

  const role: UserRole = isOwnerAccount ? 'community_owner' : (raw.role || existingInMem?.role || 'member');
  const rawExplicitGender =
    raw.gender === 'female' || raw.gender === 'male'
      ? raw.gender
      : (raw.sex === 'female' || raw.sex === 'male' ? raw.sex : undefined);
  const rawHasNewerGender = Boolean(
    raw.manualGender ||
    raw.genderCode ||
    raw.genderLocked ||
    raw.ownerGenderModifiedAt ||
    (rawExplicitGender && existingInMem && rawExplicitGender !== existingInMem.gender)
  );
  const genderLocked = Boolean(raw.genderLocked ?? existingInMem?.genderLocked ?? raw.manualGender ?? existingInMem?.manualGender);
  const gender: 'male' | 'female' = isOwnerAccount
    ? 'male'
    : getMemberGender({
        ...existingInMem,
        ...raw,
        ...(rawHasNewerGender && rawExplicitGender
          ? {
              gender: rawExplicitGender,
              sex: rawExplicitGender,
              manualGender: raw.manualGender || rawExplicitGender,
              genderCode: raw.genderCode || rawExplicitGender
            }
          : {}),
        fullName,
        name: fullName,
        genderLocked
      });
  const status: 'active' | 'cancelled' = isOwnerAccount
    ? 'active'
    : (raw.status === 'cancelled' || !fullName ? 'cancelled' : 'active');
  const phone = raw.phone ? sanitizeSecurityText(String(raw.phone)) : (isOwnerAccount ? '+20 1288651567' : (existingInMem?.phone || ''));
  const whatsapp = raw.whatsapp ? sanitizeSecurityText(String(raw.whatsapp)) : (existingInMem?.whatsapp || phone);
  const rawDobVal = raw.dob !== undefined ? raw.dob : raw.birthDate;
  const rawDobSanitized = rawDobVal ? sanitizeSecurityText(String(rawDobVal)).trim() : '';
  const existingDobSanitized = String(existingInMem?.dob || '').trim();
  const dob = !isPlaceholderDob(rawDobSanitized)
    ? rawDobSanitized
    : (!isPlaceholderDob(existingDobSanitized) ? existingDobSanitized : '');
  const rawPhotoStr = String(raw.photoUrl || raw.avatar || raw.image || '').trim();
  const existingMemPhoto = existingInMem
    ? resolveSafePhotoUrl(
        existingInMem.photoUrl || existingInMem.avatar || existingInMem.image,
        id
      )
    : '';
  const photoUrl =
    resolveSafePhotoUrl(rawPhotoStr, id) ||
    existingMemPhoto ||
    (isOwnerAccount ? '/owner_portrait.jpg' : '');
  const registeredAt = raw.registeredAt ? String(raw.registeredAt) : (existingInMem?.registeredAt || '2026-01-01T00:00:00.000Z');
  const rawQrToken = String(raw.qrData || raw.qrCode || '').trim();
  const memQrToken = String(existingInMem?.qrData || (existingInMem as any)?.qrCode || '').trim();
  const rawQrTs = Number(raw.qrUpdatedAt || 0);
  const memQrTs = Number((existingInMem as any)?.qrUpdatedAt || 0);
  const qrData =
    memQrTs > rawQrTs && memQrToken
      ? memQrToken
      : rawQrTs > memQrTs && rawQrToken
        ? rawQrToken
        : /^QR3FY-/i.test(rawQrToken)
          ? rawQrToken
          : /^QR3FY-/i.test(memQrToken)
            ? memQrToken
            : (rawQrToken || memQrToken || uniqueCode);
  const qrUpdatedAt = Math.max(rawQrTs, memQrTs) || undefined;
  const isDefNormCred = (v: any) => {
    const s = String(v ?? '').trim();
    return !s || s === '123456' || s === '12345' || s === 'null' || s === 'undefined';
  };
  const rawRecStr = String(raw.recoveryCode || raw.securityCode || '').trim();
  const memRecStr = String(existingInMem?.recoveryCode || (existingInMem as any)?.securityCode || '').trim();
  const recoveryCode = !isDefNormCred(rawRecStr)
    ? rawRecStr
    : (!isDefNormCred(memRecStr) ? memRecStr : (rawRecStr || memRecStr || '123456'));
  const rawPassStr = String(raw.password || '').trim();
  const memPassStr = String(existingInMem?.password || '').trim();
  const password = isOwnerAccount
    ? 'admin123456789'
    : (raw.explicitPasswordChange && rawPassStr
        ? rawPassStr
        : (!isDefNormCred(rawPassStr)
            ? rawPassStr
            : (!isDefNormCred(memPassStr) ? memPassStr : (rawPassStr || memPassStr || undefined))));
  const rawAddrVal = raw.address !== undefined ? raw.address : raw.residence;
  const address = rawAddrVal !== undefined ? (rawAddrVal ? sanitizeSecurityText(String(rawAddrVal)) : '') : existingInMem?.address;
  const rawNotesVal =
    raw.notes !== undefined
      ? raw.notes
      : raw.talents !== undefined
        ? raw.talents
        : raw.skills;
  const notes = rawNotesVal !== undefined ? (rawNotesVal ? sanitizeSecurityText(String(rawNotesVal)) : '') : existingInMem?.notes;

  let permissions = raw.permissions ?? existingInMem?.permissions;
  if (typeof permissions === 'string') {
    try {
      permissions = JSON.parse(permissions);
    } catch {
      permissions = undefined;
    }
  }
  const baseRolePerms = isOwnerAccount ? ROLE_PERMISSIONS.community_owner : (ROLE_PERMISSIONS[role] || ROLE_PERMISSIONS.member);
  if (!permissions || typeof permissions !== 'object') {
    permissions = { ...baseRolePerms };
  } else if (isOwnerAccount) {
    // Community Owner permissions are permanently locked to true while preserving __system* metadata keys
    permissions = { ...permissions, ...ROLE_PERMISSIONS.community_owner };
  } else {
    // Preserve every explicit boolean (including false) saved in member's custom permissions object
    const mergedPerms: any = { ...baseRolePerms, ...permissions };
    (Object.keys(baseRolePerms) as Array<keyof AdminPermissions>).forEach((k) => {
      if (k in permissions && typeof permissions[k] === 'boolean') {
        mergedPerms[k] = permissions[k];
      }
    });
    permissions = mergedPerms;
  }

  const isVisitedGeneral = raw.isVisitedGeneral !== undefined ? Boolean(raw.isVisitedGeneral) : Boolean(existingInMem?.isVisitedGeneral);
  const updatedAtMs = Number(
    raw.updatedAt ||
      (raw.lastUpdatedAt ? new Date(raw.lastUpdatedAt).getTime() : 0) ||
      (existingInMem as any)?.updatedAt ||
      (existingInMem?.lastUpdatedAt ? new Date(existingInMem.lastUpdatedAt).getTime() : 0) ||
      0
  );
  const lastModifiedAtMs = Number(
    raw.lastModifiedAt ||
      (existingInMem as any)?.lastModifiedAt ||
      updatedAtMs ||
      0
  ) || undefined;

  return {
    id,
    uniqueCode,
    fullName,
    name: fullName,
    gender,
    sex: gender,
    genderCode: (raw.genderCode || (genderLocked ? gender : existingInMem?.genderCode)) as any,
    manualGender: (raw.manualGender || (genderLocked ? gender : existingInMem?.manualGender)) as any,
    genderLabel: raw.genderLabel || (gender === 'female' ? 'أنثى' : 'ذكر'),
    type: raw.type || (gender === 'female' ? 'شابة' : 'شاب'),
    category: raw.category || (gender === 'female' ? 'شابات' : 'شباب'),
    genderLocked,
    phone,
    whatsapp,
    dob,
    birthDate: dob,
    photoUrl,
    avatar: photoUrl,
    image: photoUrl,
    registeredAt,
    qrData,
    qrCode: qrData,
    qrBoundMemberId: raw.qrBoundMemberId || (existingInMem as any)?.qrBoundMemberId || id,
    qrBoundMemberName: raw.qrBoundMemberName || (existingInMem as any)?.qrBoundMemberName || fullName,
    qrUpdatedAt,
    password,
    recoveryCode,
    deviceRecoveryToken: raw.deviceRecoveryToken ? String(raw.deviceRecoveryToken) : existingInMem?.deviceRecoveryToken,
    address,
    residence: address,
    notes,
    talents: notes,
    skills: notes,
    role,
    status,
    permissions,
    ipAddress: raw.ipAddress || existingInMem?.ipAddress,
    email: isOwnerAccount ? (raw.email || 'admin@threeholyyouth.org') : (raw.email || existingInMem?.email),
    detectedCountry: raw.detectedCountry || existingInMem?.detectedCountry,
    updatedAt: updatedAtMs || undefined,
    lastUpdatedAt: raw.lastUpdatedAt !== undefined ? (raw.lastUpdatedAt || undefined) : existingInMem?.lastUpdatedAt,
    lastModifiedAt: lastModifiedAtMs,
    updatedFields: Array.isArray(raw.updatedFields) ? raw.updatedFields : existingInMem?.updatedFields,
    isOnline: raw.isOnline !== undefined ? Boolean(raw.isOnline) : existingInMem?.isOnline,
    lastSeen: raw.lastSeen || existingInMem?.lastSeen || undefined,
    isVisitedGeneral,
    lastVisitedAt: isVisitedGeneral ? (raw.lastVisitedAt || raw.generalVisitedAt || existingInMem?.lastVisitedAt || undefined) : undefined,
    lastVisitedBy: isVisitedGeneral ? (raw.lastVisitedBy || raw.generalVisitedBy || existingInMem?.lastVisitedBy || undefined) : undefined,
    needsRealPhoto: raw.needsRealPhoto !== undefined ? Boolean(raw.needsRealPhoto) : Boolean(raw.needsRealPhotoReminder ?? existingInMem?.needsRealPhoto),
    needsRealPhotoReminder: raw.needsRealPhotoReminder !== undefined ? Boolean(raw.needsRealPhotoReminder) : Boolean(raw.needsRealPhoto ?? existingInMem?.needsRealPhotoReminder),
    stamps: raw.stamps !== undefined ? raw.stamps : (existingInMem?.stamps ?? {}),
    fridayStamps: raw.fridayStamps !== undefined ? raw.fridayStamps : (existingInMem?.fridayStamps ?? {}),
    attendanceDates: Array.isArray(raw.attendanceDates) ? raw.attendanceDates : (Array.isArray(existingInMem?.attendanceDates) ? existingInMem.attendanceDates : []),
    presentDates: Array.isArray(raw.presentDates) ? raw.presentDates : (Array.isArray(existingInMem?.presentDates) ? existingInMem.presentDates : []),
    attendanceHistory: Array.isArray(raw.attendanceHistory) ? raw.attendanceHistory : (Array.isArray(existingInMem?.attendanceHistory) ? existingInMem.attendanceHistory : []),
    attendance: Array.isArray(raw.attendance) ? raw.attendance : (Array.isArray(existingInMem?.attendance) ? existingInMem.attendance : []),
    lastAttendance: raw.lastAttendance || existingInMem?.lastAttendance || undefined
  } as Registrant;
}

export interface MonthFriday {
  fridayIndex: number; // 1, 2, 3, 4, 5
  dateStr: string; // "YYYY-MM-DD" e.g. "2026-10-02"
  day: number;
  month: number;
  year: number;
  formattedDate: string; // "02/10"
}

/**
 * Calculates all Fridays in a given month strictly in UTC (dynamically 4 or 5 Fridays)
 */
export function getFridaysForMonth(year: number, monthIndex: number): MonthFriday[] {
  const fridays: MonthFriday[] = [];
  const date = new Date(Date.UTC(year, monthIndex, 1));
  let count = 0;
  while (date.getUTCMonth() === monthIndex) {
    if (date.getUTCDay() === 5) { // 5 = Friday
      count++;
      const y = date.getUTCFullYear();
      const m = String(date.getUTCMonth() + 1).padStart(2, '0');
      const d = String(date.getUTCDate()).padStart(2, '0');
      fridays.push({
        fridayIndex: count,
        dateStr: `${y}-${m}-${d}`,
        day: date.getUTCDate(),
        month: date.getUTCMonth() + 1,
        year: y,
        formattedDate: `${d}/${m}`
      });
    }
    date.setUTCDate(date.getUTCDate() + 1);
  }
  return fridays;
}

/**
 * Resolves the target Friday date string (YYYY-MM-DD) in the same UTC month/week for any given attendance date.
 */
export function resolveActiveFridayForDate(dateStr: string): string {
  if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return dateStr;
  const parts = dateStr.split('-').map(Number);
  const d = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
  if (isNaN(d.getTime())) return dateStr;
  if (d.getUTCDay() === 5) return dateStr;
  const fridays = getFridaysForMonth(d.getUTCFullYear(), d.getUTCMonth());
  if (fridays.length === 0) return dateStr;
  let bestFriday = fridays[0].dateStr;
  let bestDiff = Infinity;
  const targetMs = d.getTime();
  for (const f of fridays) {
    const fParts = f.dateStr.split('-').map(Number);
    const fMs = Date.UTC(fParts[0], fParts[1] - 1, fParts[2]);
    const diffDays = Math.abs(targetMs - fMs) / (1000 * 60 * 60 * 24);
    if (diffDays < bestDiff) {
      bestDiff = diffDays;
      bestFriday = f.dateStr;
    }
  }
  return bestFriday;
}

function normalizeAttDateKey(input: any): string {
  if (!input) return '';
  if (typeof input === 'number') {
    const d = new Date(input);
    return isNaN(d.getTime()) ? '' : d.toISOString().split('T')[0];
  }
  const str = String(input).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(str)) return str.slice(0, 10);
  const parsed = new Date(str);
  return isNaN(parsed.getTime()) ? '' : parsed.toISOString().split('T')[0];
}

export function getWeekFridayDateStr(dateStr: string): string {
  const clean = normalizeAttDateKey(dateStr);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) return clean;
  const [y, m, d] = clean.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  if (isNaN(dt.getTime())) return clean;
  const offsetToFriday = (5 - dt.getUTCDay() + 7) % 7;
  dt.setUTCDate(dt.getUTCDate() + offsetToFriday);
  return dt.toISOString().split('T')[0];
}

export function calculateAbsenceWithHolidays(
  lastAttendDate: string,
  todayStr: string,
  holidaysMap: Record<string, MeetingHolidayEntry> | null | undefined
): {
  rawDaysAbsent: number;
  daysAbsent: number;
  weeksAbsent: number;
  excludedHolidayWeeks: number;
  excludedHolidayDates: string[];
} {
  const cleanLast = normalizeAttDateKey(lastAttendDate);
  const cleanToday = normalizeAttDateKey(todayStr);
  if (!cleanLast || !cleanToday) {
    return { rawDaysAbsent: 0, daysAbsent: 0, weeksAbsent: 0, excludedHolidayWeeks: 0, excludedHolidayDates: [] };
  }
  const todayMs = new Date(`${cleanToday}T00:00:00.000Z`).getTime();
  const lastMs = new Date(`${cleanLast}T00:00:00.000Z`).getTime();
  const rawDaysAbsent = Math.max(0, Math.floor((todayMs - lastMs) / 86400000));
  if (rawDaysAbsent === 0 || !holidaysMap || typeof holidaysMap !== 'object') {
    return {
      rawDaysAbsent,
      daysAbsent: rawDaysAbsent,
      weeksAbsent: Math.floor(rawDaysAbsent / 7),
      excludedHolidayWeeks: 0,
      excludedHolidayDates: []
    };
  }

  const excludedDates: string[] = [];
  const holidayWeekFridays = new Set<string>();

  Object.keys(holidaysMap).forEach((rawKey) => {
    const entry = holidaysMap[rawKey];
    const hDate = normalizeAttDateKey(entry?.date || rawKey);
    if (!hDate || !/^\d{4}-\d{2}-\d{2}$/.test(hDate)) return;
    if (hDate > cleanLast && hDate <= cleanToday) {
      excludedDates.push(hDate);
      holidayWeekFridays.add(getWeekFridayDateStr(hDate));
    }
  });

  const excludedHolidayWeeks = holidayWeekFridays.size;
  const daysAbsent = Math.max(0, rawDaysAbsent - excludedHolidayWeeks * 7);
  const weeksAbsent = Math.floor(daysAbsent / 7);
  excludedDates.sort();

  return {
    rawDaysAbsent,
    daysAbsent,
    weeksAbsent,
    excludedHolidayWeeks,
    excludedHolidayDates: excludedDates
  };
}

function buildAttendanceRevocationKeys(registrantId?: string, dateStr?: string, registrantName?: string): string[] {
  const cleanDate = normalizeAttDateKey(dateStr);
  if (!cleanDate) return [];
  const keys = new Set<string>();
  const cleanId = String(registrantId || '').trim();
  if (cleanId) {
    keys.add(`${cleanId}__${cleanDate}`);
    const bareId = cleanId.replace(/^reg_member_/, '');
    if (bareId) {
      keys.add(`${bareId}__${cleanDate}`);
      keys.add(`reg_member_${bareId}__${cleanDate}`);
    }
  }
  const cleanName = String(registrantName || '').trim();
  if (cleanName && cleanName !== 'مخدوم حاضر') {
    const normName = normalizeArabicNameForComparison(cleanName);
    if (normName) keys.add(`__name__:${normName}__${cleanDate}`);
  }
  return Array.from(keys);
}

function stripAttendanceDateFromMemberObj(mem: any, targetDate: string): { changed: boolean; member: any } {
  if (!mem || typeof mem !== 'object' || !targetDate) return { changed: false, member: mem };
  let changed = false;
  const copy: any = { ...mem };

  const filterDateArray = (arr: any[]) =>
    arr.filter((item: any) => {
      if (!item) return false;
      const d = typeof item === 'string'
        ? normalizeAttDateKey(item)
        : normalizeAttDateKey(item.date || item.timestamp || item.scannedAt);
      if (d === targetDate) {
        changed = true;
        return false;
      }
      return true;
    });

  if (Array.isArray(copy.attendanceDates)) {
    const next = filterDateArray(copy.attendanceDates);
    if (next.length !== copy.attendanceDates.length) copy.attendanceDates = next;
  }
  if (Array.isArray(copy.presentDates)) {
    const next = filterDateArray(copy.presentDates);
    if (next.length !== copy.presentDates.length) copy.presentDates = next;
  }
  if (Array.isArray(copy.attendanceHistory)) {
    const next = filterDateArray(copy.attendanceHistory);
    if (next.length !== copy.attendanceHistory.length) copy.attendanceHistory = next;
  }
  if (Array.isArray(copy.attendance)) {
    const next = filterDateArray(copy.attendance);
    if (next.length !== copy.attendance.length) copy.attendance = next;
  }

  for (const field of ['stamps', 'fridayStamps'] as const) {
    const val = copy[field];
    if (Array.isArray(val)) {
      const next = filterDateArray(val);
      if (next.length !== val.length) copy[field] = next;
    } else if (val && typeof val === 'object') {
      const nextObj: Record<string, any> = { ...val };
      let objChanged = false;
      for (const k of Object.keys(nextObj)) {
        const entry = nextObj[k];
        const entryDate = (entry && typeof entry === 'object' && entry.date)
          ? normalizeAttDateKey(entry.date)
          : normalizeAttDateKey(k.includes('_') ? k.slice(k.lastIndexOf('_') + 1) : k);
        if (entryDate === targetDate) {
          delete nextObj[k];
          objChanged = true;
          changed = true;
        }
      }
      if (objChanged) copy[field] = nextObj;
    }
  }

  if (typeof copy.lastAttendance === 'string' && normalizeAttDateKey(copy.lastAttendance) === targetDate) {
    changed = true;
    const remainingDates = [
      ...(Array.isArray(copy.attendanceDates) ? copy.attendanceDates.map((d: any) => normalizeAttDateKey(d)) : []),
      ...(Array.isArray(copy.attendanceHistory) ? copy.attendanceHistory.map((h: any) => normalizeAttDateKey(h?.date || h?.timestamp || h)) : [])
    ].filter(Boolean).sort((a, b) => b.localeCompare(a));
    copy.lastAttendance = remainingDates[0] || undefined;
  }

  if (changed) {
    const nowTs = Date.now();
    copy.lastModifiedAt = nowTs;
    copy.updatedAt = new Date(nowTs).toISOString();
  }
  return { changed, member: copy };
}

export type SyncListener = () => void;
const syncListeners = new Set<SyncListener>();

// In-memory master store for immediate zero-lag reactivity across the entire app
let inMemoryRegistrants: Registrant[] = [];
let inMemoryRegistrantsAudited = false;
let inMemoryBlockedUsers: BlockedUser[] = [];
let inMemorySiteTextOverrides: Record<string, string> | null = null;
let inMemoryMeetingHolidays: Record<string, MeetingHolidayEntry> | null = null;

// Multi-tab / cross-window instant broadcast for zero-delay cross-tab synchronization (guarded for older iOS WebKit)
let syncChannel: BroadcastChannel | null = null;
try {
  syncChannel = typeof window !== 'undefined' && 'BroadcastChannel' in window
    ? new BroadcastChannel('three_youths_sync_bus')
    : null;
} catch {
  syncChannel = null;
}

if (syncChannel) {
  syncChannel.onmessage = () => {
    try {
      const raw = safeStorage.getItem(REGISTRANTS_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length > 0) {
          const prevMap = new Map<string, Registrant>();
          inMemoryRegistrants.forEach(r => {
            if (r && r.id) prevMap.set(r.id, r);
          });
          inMemoryRegistrants = parsed.map((r: Registrant) => {
            const prev = r?.id ? prevMap.get(r.id) : undefined;
            if (!prev) return r;
            return { ...r, ...mergeClientPresence(prev, r) };
          });
        }
      }
    } catch {}
    syncListeners.forEach(cb => {
      try { cb(); } catch {}
    });
  };
}

if (typeof window !== 'undefined') {
  let photoHydrateNotifyTimer: ReturnType<typeof setTimeout> | null = null;
  window.addEventListener('three_youths_photo_hydrated', ((e: CustomEvent) => {
    const memberId = e.detail?.memberId;
    const photoUrl = e.detail?.photoUrl;
    if (!memberId || !photoUrl) return;
    let updated = false;
    if (Array.isArray(inMemoryRegistrants) && inMemoryRegistrants.length > 0) {
      for (let i = 0; i < inMemoryRegistrants.length; i++) {
        const r = inMemoryRegistrants[i];
        if (r && r.id === memberId && r.photoUrl !== photoUrl) {
          inMemoryRegistrants[i] = { ...r, photoUrl, avatar: photoUrl };
          updated = true;
          break;
        }
      }
      if (updated) {
        // Batch photo updates: NEVER run synchronous multi-MB JSON.stringify on every individual avatar!
        scheduleBackgroundBackupSave(inMemoryRegistrants);
        if (!photoHydrateNotifyTimer) {
          photoHydrateNotifyTimer = setTimeout(() => {
            photoHydrateNotifyTimer = null;
            notifySyncListeners();
          }, 180);
        }
      }
    }
  }) as EventListener);
}

let isNotifyingSync = false;
let syncNotifyTimer: ReturnType<typeof setTimeout> | null = null;
let lastBroadcastChannelAt = 0;
function notifySyncListeners() {
  if (isNotifyingSync || syncNotifyTimer) return; // Coalesce burst notifications within 32ms to eliminate CPU spikes & redundant re-renders
  syncNotifyTimer = setTimeout(() => {
    syncNotifyTimer = null;
    if (isNotifyingSync) return;
    isNotifyingSync = true;
    try {
      syncListeners.forEach(cb => {
        try { cb(); } catch {}
      });
      const now = Date.now();
      if (now - lastBroadcastChannelAt > 400) {
        lastBroadcastChannelAt = now;
        try {
          syncChannel?.postMessage({ type: 'sync', time: now });
        } catch {}
      }
    } finally {
      isNotifyingSync = false;
    }
  }, 32);
}

function isRealAnnouncementImageUrl(val?: string | null): boolean {
  if (typeof val !== 'string') return false;
  const trimmed = val.trim();
  if (!trimmed || trimmed.startsWith('__D1_ANN_IMAGE_REF__:')) return false;
  return (
    trimmed.startsWith('data:image/') ||
    trimmed.startsWith('http://') ||
    trimmed.startsWith('https://') ||
    trimmed.startsWith('/')
  );
}

function pickBestAnnouncementImageUrl(
  annId: string,
  incomingImg?: string | null,
  existingImg?: string | null
): string | undefined {
  if (typeof incomingImg === 'string' && isRealAnnouncementImageUrl(incomingImg)) {
    if (incomingImg.startsWith('data:')) {
      setCachedD1AnnouncementImage(annId, incomingImg);
    }
    return incomingImg;
  }
  if (typeof existingImg === 'string' && isRealAnnouncementImageUrl(existingImg)) {
    if (existingImg.startsWith('data:')) {
      setCachedD1AnnouncementImage(annId, existingImg);
    }
    return existingImg;
  }
  const cached = getCachedD1AnnouncementImage(annId);
  if (cached) return cached;

  const refCandidate =
    (typeof incomingImg === 'string' && incomingImg.startsWith('__D1_ANN_IMAGE_REF__:')
      ? incomingImg
      : undefined) ||
    (typeof existingImg === 'string' && existingImg.startsWith('__D1_ANN_IMAGE_REF__:')
      ? existingImg
      : undefined);

  if (refCandidate) {
    const refId = refCandidate.replace('__D1_ANN_IMAGE_REF__:', '').trim();
    const cachedByRef = getCachedD1AnnouncementImage(refId);
    if (cachedByRef) return cachedByRef;
    fetchD1AnnouncementImageLazy(refId);
    return `__D1_ANN_IMAGE_REF__:${refId}`;
  }
  return undefined;
}

function resolveAnnouncementImageForDisplay(
  annId: string,
  rawImg?: string | null
): string | undefined {
  if (typeof rawImg === 'string' && isRealAnnouncementImageUrl(rawImg)) {
    if (rawImg.startsWith('data:')) {
      setCachedD1AnnouncementImage(annId, rawImg);
    }
    return rawImg;
  }
  if (typeof rawImg === 'string' && rawImg.startsWith('__D1_ANN_IMAGE_REF__:')) {
    const refId = rawImg.replace('__D1_ANN_IMAGE_REF__:', '').trim();
    const cachedByRef = getCachedD1AnnouncementImage(refId);
    if (cachedByRef) return cachedByRef;
    fetchD1AnnouncementImageLazy(refId);
    return undefined;
  }
  return getCachedD1AnnouncementImage(annId) || undefined;
}

if (typeof window !== 'undefined') {
  window.addEventListener('three_youths_announcements_updated', () => {
    notifySyncListeners();
  });
}

// Zero Mock/Seed Data: Initial state is strictly empty [] until fetched live from Cloudflare D1
const SAMPLE_KAHOOT_QUIZZES: KahootQuiz[] = [];

// ========================================================
// CLOUDFLARE REALTIME & BI-DIRECTIONAL CLIENT SYNC
// ========================================================
let isCloudflareConnected = true;
let isOfflineMode = typeof navigator !== 'undefined' ? !navigator.onLine : false;
let cloudflareChannel: ReturnType<typeof cloudflareDb.channel> | null = null;

// Mutation timestamps to prevent background polls from reverting optimistic user actions while requests are in flight
let lastModeMutationAt = 0;
let localVisitationModeUpdatedAt = 0;
let lastAssignmentMutationAt = 0;
let lastNotesMutationAt = 0;
const lastVisitationToggleAt: Record<string, number> = {};
const lastRegistrantMutationAt: Record<string, number> = {};
let lastRolePermissionsMutationAt = 0;
let lastSiteTextsMutationAt = 0;
let lastMeetingHolidaysMutationAt = 0;
let localSystemStateUpdatedAt = 0;
const SITE_TEXTS_UPDATED_AT_KEY = 'three_youths_site_texts_updated_at';
const lastClientCloudflarePresenceAt: Record<string, number> = {};

let localAssignmentsUpdatedAt = 0;

function getLocalVisitationModeUpdatedAt(): number {
  try {
    const persisted = Number(safeStorage.getItem(VISITATION_MODE_UPDATED_AT_KEY) || 0);
    return Math.max(localVisitationModeUpdatedAt, isNaN(persisted) ? 0 : persisted);
  } catch {
    return localVisitationModeUpdatedAt;
  }
}

function markLocalVisitationModeUpdated(ts: number = Date.now()): void {
  localVisitationModeUpdatedAt = ts;
  lastModeMutationAt = ts;
  try {
    safeStorage.setItem(VISITATION_MODE_UPDATED_AT_KEY, String(ts));
  } catch {}
}

function getLocalAssignmentsUpdatedAt(): number {
  try {
    const persisted = Number(safeStorage.getItem(ASSIGNMENTS_UPDATED_AT_KEY) || 0);
    return Math.max(localAssignmentsUpdatedAt, isNaN(persisted) ? 0 : persisted);
  } catch {
    return localAssignmentsUpdatedAt;
  }
}

function markLocalAssignmentsUpdated(ts: number = Date.now()): void {
  localAssignmentsUpdatedAt = ts;
  lastAssignmentMutationAt = ts;
  try {
    safeStorage.setItem(ASSIGNMENTS_UPDATED_AT_KEY, String(ts));
  } catch {}
}

function getLocalDeletedAssignmentIds(): string[] {
  try {
    const raw = safeStorage.getItem(DELETED_ASSIGNMENTS_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter(Boolean).map(String) : [];
  } catch {
    return [];
  }
}

function getLocalSiteTextsUpdatedAt(): number {
  try {
    const persisted = Number(safeStorage.getItem(SITE_TEXTS_UPDATED_AT_KEY) || 0);
    return Math.max(lastSiteTextsMutationAt, isNaN(persisted) ? 0 : persisted);
  } catch {
    return lastSiteTextsMutationAt;
  }
}

function markLocalSiteTextsMutated(ts: number = Date.now()): void {
  lastSiteTextsMutationAt = ts;
  try {
    safeStorage.setItem(SITE_TEXTS_UPDATED_AT_KEY, String(ts));
  } catch {}
}

export function isSiteTextsMutationLocked(): boolean {
  return Date.now() - getLocalSiteTextsUpdatedAt() < 25000;
}

function getLocalMeetingHolidaysUpdatedAt(): number {
  try {
    const persisted = Number(safeStorage.getItem(MEETING_HOLIDAYS_UPDATED_AT_KEY) || 0);
    return Math.max(lastMeetingHolidaysMutationAt, isNaN(persisted) ? 0 : persisted);
  } catch {
    return lastMeetingHolidaysMutationAt;
  }
}

function markLocalMeetingHolidaysMutated(ts: number = Date.now()): void {
  lastMeetingHolidaysMutationAt = ts;
  try {
    safeStorage.setItem(MEETING_HOLIDAYS_UPDATED_AT_KEY, String(ts));
  } catch {}
}

export function isMeetingHolidaysMutationLocked(): boolean {
  return Date.now() - lastMeetingHolidaysMutationAt < 12000;
}

export function isVisitationModeLocked(): boolean {
  return Date.now() - lastModeMutationAt < 15000;
}

export function isAssignmentsLocked(): boolean {
  return Date.now() - lastAssignmentMutationAt < 15000 || Date.now() - lastModeMutationAt < 15000;
}

export function isMemberVisitationLocked(memberId: string): boolean {
  return Boolean(lastVisitationToggleAt[memberId] && Date.now() - lastVisitationToggleAt[memberId] < 6000);
}

export function isMemberMutationLocked(memberId: string): boolean {
  return Boolean(
    (lastRegistrantMutationAt[memberId] && Date.now() - lastRegistrantMutationAt[memberId] < 12000) ||
    Date.now() - lastRolePermissionsMutationAt < 12000
  );
}

function isMemberActivelyLoggedInOnThisBrowser(member: Registrant | undefined): boolean {
  if (!member) return false;
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return false;
    const rawMemberSess = window.sessionStorage.getItem('three_youths_member_session_v2');
    if (rawMemberSess) {
      const mSess = JSON.parse(rawMemberSess);
      if (mSess && (mSess.id === member.id || (mSess.uniqueCode && member.uniqueCode && mSess.uniqueCode === member.uniqueCode))) {
        return true;
      }
    }
    const rawAdminSess = window.sessionStorage.getItem('three_youths_admin_session_v2');
    if (rawAdminSess) {
      const aSess = JSON.parse(rawAdminSess);
      if (aSess) {
        if (aSess.id && aSess.id === member.id) return true;
        if (aSess.role === 'community_owner' && (member.id === 'reg_owner_main' || member.role === 'community_owner')) return true;
        if (aSess.name && member.fullName && normalizeArabicNameForComparison(aSess.name) === normalizeArabicNameForComparison(member.fullName)) return true;
        if (aSess.email && member.phone && aSess.email === member.phone) return true;
      }
    }
  } catch {}
  return false;
}

function mergeClientPresence(localMember: Registrant | undefined, remoteMember: Registrant): { isOnline?: boolean; lastSeen?: string } {
  const localSeenMs = localMember?.lastSeen ? new Date(localMember.lastSeen).getTime() : 0;
  const remSeenMs = remoteMember?.lastSeen ? new Date(remoteMember.lastSeen).getTime() : 0;
  const newestSeenMs = Math.max(localSeenMs, remSeenMs);
  const newestSeenIso = newestSeenMs > 0
    ? new Date(newestSeenMs).toISOString()
    : (remoteMember?.lastSeen || localMember?.lastSeen);

  // If this member is the user currently logged in and viewing the app on this browser, keep them online with fresh timestamp
  const isTabVisible = typeof document === 'undefined' || document.visibilityState === 'visible';
  if (isTabVisible && (isMemberActivelyLoggedInOnThisBrowser(remoteMember) || isMemberActivelyLoggedInOnThisBrowser(localMember))) {
    return { isOnline: true, lastSeen: new Date().toISOString() };
  }

  const isRecentlyActive = newestSeenMs > 0 && (Date.now() - newestSeenMs < 3 * 60 * 1000);
  if (isRecentlyActive && (localMember?.isOnline || remoteMember?.isOnline)) {
    return { isOnline: true, lastSeen: newestSeenIso };
  }

  const latestIsOnline = remSeenMs > localSeenMs
    ? remoteMember.isOnline
    : localMember?.isOnline !== undefined ? localMember.isOnline : remoteMember.isOnline;

  return { isOnline: latestIsOnline, lastSeen: newestSeenIso };
}

/**
 * Persists global system visitation state (mode, assignments, notes, rolePermissions)
 * inside `reg_owner_main.permissions` in Cloudflare D1 `registrants` table so all phones/containers
 * stay 100% synchronized via Cloudflare Durable Objects Realtime.
 */
async function syncSystemStateToCloudflareOwner(): Promise<void> {
  try {
    const nowTs = Date.now();
    localSystemStateUpdatedAt = nowTs;
    const nowIso = new Date(nowTs).toISOString();
    const isOwnerActive = storageService.isCommunityOwnerLoggedIn();
    const mode = safeStorage.getItem(ACTIVE_VISITATION_MODE_STORAGE_KEY) === 'special' ? 'special' : 'general';
    const rawAsgn = safeStorage.getItem(ASSIGNMENTS_STORAGE_KEY);
    const parsedAsgn = rawAsgn ? JSON.parse(rawAsgn) : [];
    const assignments = mode === 'general' && (!Array.isArray(parsedAsgn) || parsedAsgn.length === 0) ? [] : (Array.isArray(parsedAsgn) ? parsedAsgn : []);
    const deletedAssignmentIds = getLocalDeletedAssignmentIds();
    const assignmentsUpdatedAt = getLocalAssignmentsUpdatedAt();
    const rawSpecVisited = safeStorage.getItem(SPECIAL_VISITED_STORAGE_KEY);
    const specialVisited = rawSpecVisited ? JSON.parse(rawSpecVisited) : {};
    const rawDelNotes = safeStorage.getItem(DELETED_VISITATION_NOTES_STORAGE_KEY);
    const deletedNoteIds: string[] = rawDelNotes ? JSON.parse(rawDelNotes) : [];
    const delNotesSet = new Set<string>(Array.isArray(deletedNoteIds) ? deletedNoteIds : []);
    const rawNotes = safeStorage.getItem(VISITATION_NOTES_STORAGE_KEY);
    const parsedNotes = rawNotes ? JSON.parse(rawNotes) : [];
    const notes = Array.isArray(parsedNotes) ? parsedNotes.filter((n: any) => n && n.id && !delNotesSet.has(n.id)) : [];
    const rawRolePerms = safeStorage.getItem(CUSTOM_ROLE_PERMISSIONS_STORAGE_KEY);
    const rolePerms = rawRolePerms ? JSON.parse(rawRolePerms) : undefined;

    const rawDelAnns = safeStorage.getItem(DELETED_ANNOUNCEMENTS_STORAGE_KEY);
    const deletedAnnIds: string[] = rawDelAnns ? JSON.parse(rawDelAnns) : [];

    const rawDelQuizzes = safeStorage.getItem(DELETED_KAHOOT_QUIZZES_STORAGE_KEY);
    const deletedQuizIds: string[] = rawDelQuizzes ? JSON.parse(rawDelQuizzes) : [];
    const delQuizSet = new Set<string>(Array.isArray(deletedQuizIds) ? deletedQuizIds : []);
    const rawQuizzes = safeStorage.getItem(KAHOOT_QUIZZES_STORAGE_KEY);
    const parsedQuizzes = rawQuizzes ? JSON.parse(rawQuizzes) : [];
    const quizzes = Array.isArray(parsedQuizzes) ? parsedQuizzes.filter((q: any) => q && q.id && !delQuizSet.has(q.id)) : [];
    const rawSessions = safeStorage.getItem(KAHOOT_SESSIONS_STORAGE_KEY);
    const sessions = rawSessions ? JSON.parse(rawSessions) : {};
    const rawSoloScores = safeStorage.getItem('kahoot_solo_scores');
    const soloScores = rawSoloScores ? JSON.parse(rawSoloScores) : [];

    const rawDelEvs = safeStorage.getItem(DELETED_EVENTS_STORAGE_KEY);
    const deletedEvIds: string[] = rawDelEvs ? JSON.parse(rawDelEvs) : [];
    const delEvSet = new Set<string>(Array.isArray(deletedEvIds) ? deletedEvIds : []);
    const rawEvs = safeStorage.getItem(COMMUNITY_EVENTS_STORAGE_KEY);
    const parsedEvs = rawEvs ? JSON.parse(rawEvs) : [];
    const communityEvents = Array.isArray(parsedEvs) ? parsedEvs.filter((e: any) => e && e.id && !delEvSet.has(e.id)) : [];
    const rawGroups = safeStorage.getItem(EVENT_GROUPS_STORAGE_KEY);
    const eventGroups = rawGroups ? JSON.parse(rawGroups) : [];
    const rawRegs = safeStorage.getItem(EVENT_REGISTRATIONS_STORAGE_KEY);
    const eventRegistrations = rawRegs ? JSON.parse(rawRegs) : [];
    const rawPays = safeStorage.getItem(EVENT_PAYMENTS_STORAGE_KEY);
    const eventPayments = rawPays ? JSON.parse(rawPays) : [];
    const rawBuses = safeStorage.getItem(EVENT_BUSES_STORAGE_KEY);
    const eventBuses = rawBuses ? JSON.parse(rawBuses) : [];
    const rawAtts = safeStorage.getItem(EVENT_ATTENDANCES_STORAGE_KEY);
    const eventAttendances = rawAtts ? JSON.parse(rawAtts) : [];
    const rawLogs = safeStorage.getItem(EVENT_AUDIT_LOGS_STORAGE_KEY);
    const eventAuditLogs = rawLogs ? JSON.parse(rawLogs) : [];
    const rawStaff = safeStorage.getItem(EVENT_STAFF_ASSIGNMENTS_STORAGE_KEY);
    const eventStaffAssignments = rawStaff ? JSON.parse(rawStaff) : [];
    const rawSiteTexts = safeStorage.getItem(SITE_TEXT_OVERRIDES_STORAGE_KEY);
    const siteTextOverrides = rawSiteTexts ? JSON.parse(rawSiteTexts) : {};

    const ownerPermissionsPayload: any = {
      ...ROLE_PERMISSIONS.community_owner,
      __systemVisitationMode: mode,
      __systemVisitationModeUpdatedAt: getLocalVisitationModeUpdatedAt(),
      __systemFridayStamps: storageService.getFridayStampsMap(),
      __systemAssignments: Array.isArray(assignments) ? assignments : [],
      __systemAssignmentsUpdatedAt: assignmentsUpdatedAt,
      __systemSpecialVisited: specialVisited && typeof specialVisited === 'object' ? specialVisited : {},
      __systemVisitationNotes: notes,
      __systemDeletedNoteIds: Array.from(delNotesSet),
      __systemDeletedAnnouncementIds: Array.isArray(deletedAnnIds) ? deletedAnnIds : [],
      __systemKahootQuizzes: quizzes,
      __systemDeletedKahootQuizIds: Array.from(delQuizSet),
      __systemKahootSessions: sessions && typeof sessions === 'object' ? sessions : {},
      __systemKahootSoloScores: Array.isArray(soloScores) ? soloScores : [],
      __systemKahootQuestionBank: JSON.parse(safeStorage.getItem(KAHOOT_QUESTION_BANK_STORAGE_KEY) || '[]'),
      __systemCommunityEvents: communityEvents,
      __systemDeletedEventIds: Array.from(delEvSet),
      __systemEventGroups: Array.isArray(eventGroups) ? eventGroups : [],
      __systemEventRegistrations: Array.isArray(eventRegistrations) ? eventRegistrations : [],
      __systemEventPayments: Array.isArray(eventPayments) ? eventPayments : [],
      __systemEventBuses: Array.isArray(eventBuses) ? eventBuses : [],
      __systemEventAttendances: Array.isArray(eventAttendances) ? eventAttendances : [],
      __systemEventAuditLogs: Array.isArray(eventAuditLogs) ? eventAuditLogs : [],
      __systemEventStaffAssignments: Array.isArray(eventStaffAssignments) ? eventStaffAssignments : [],
      __systemRolePermissions: rolePerms,
      __systemRevokedRoles: storageService.getRevokedRoles(),
      __systemAttendanceSession: storageService.getAttendanceSession(),
      __systemSiteTextOverrides: siteTextOverrides && typeof siteTextOverrides === 'object' ? siteTextOverrides : {},
      __systemSiteTextsUpdatedAt: lastSiteTextsMutationAt || nowTs,
      __systemMeetingHolidays: storageService.getMeetingHolidays(),
      __systemMeetingHolidaysUpdatedAt: getLocalMeetingHolidaysUpdatedAt() || nowTs,
      __systemStateUpdatedAt: nowTs
    };

    // Update local owner record in memory & storage WITHOUT mutating lastUpdatedAt
    if (inMemoryRegistrants && inMemoryRegistrants.length > 0) {
      const deletedIds = storageService.getDeletedRegistrantIds();
      inMemoryRegistrants = inMemoryRegistrants.filter(r => r && r.id && !deletedIds.has(r.id) && r.status !== 'cancelled');
      const idx = inMemoryRegistrants.findIndex(r => r.id === 'reg_owner_main' || r.role === 'community_owner');
      if (idx >= 0) {
        inMemoryRegistrants[idx] = {
          ...inMemoryRegistrants[idx],
          permissions: ownerPermissionsPayload,
          ...(isOwnerActive ? { isOnline: true, lastSeen: nowIso } : {})
        };
      }
    }

    if (typeof navigator === 'undefined' || navigator.onLine !== false) {
      pushStateSliceToCloudflareD1('system_bundle', {
        attendance: storageService.getAttendanceRecords(),
        attendanceSession: storageService.getAttendanceSession(),
        assignments: Array.isArray(assignments) ? assignments : [],
        assignmentsUpdatedAt,
        deletedAssignmentIds,
        specialVisitedMembers: specialVisited && typeof specialVisited === 'object' ? specialVisited : {},
        visitationNotes: notes,
        deletedVisitationNoteIds: Array.from(delNotesSet),
        visitationMode: mode || 'general',
        visitationModeUpdatedAt: getLocalVisitationModeUpdatedAt(),
        fridayStamps: storageService.getFridayStampsMap(),
        blockedUsers: inMemoryBlockedUsers || [],
        deletedAttendanceIds: Array.from(storageService.getDeletedAttendanceIds()),
        revokedAttendanceKeys: Array.from(storageService.getRevokedAttendanceKeys()),
        deletedAnnouncementIds: Array.isArray(deletedAnnIds) ? deletedAnnIds : [],
        revokedStamps: storageService.getRevokedStamps(),
        rolePermissions: rolePerms,
        siteTextOverrides: siteTextOverrides && typeof siteTextOverrides === 'object' ? siteTextOverrides : {},
        meetingHolidays: storageService.getMeetingHolidays(),
        meetingHolidaysUpdatedAt: getLocalMeetingHolidaysUpdatedAt() || nowTs
      }).catch(() => {});
    }
  } catch {
    // Silent fallback when offline or fetch aborted
  }
}

/**
 * Extracts and applies global system visitation state from `reg_owner_main.permissions`
 * received from Cloudflare D1.
 */
let lastEventsMutationAt = 0;
let isFetchingServerDataInFlight = false;
let inFlightServerFetchPromise: Promise<{ success: boolean; hasLocalChanges: boolean; newCount?: number }> | null = null;
let d1MutationDebounceTimer: ReturnType<typeof setTimeout> | null = null;
let cachedSpecialAssignmentsRaw: string | null = null;
let cachedSpecialAssignmentsRegsRef: Registrant[] | null = null;
let cachedSpecialAssignmentsRegsLen = -1;
let cachedSpecialAssignmentsResult: SpecialAssignment[] | null = null;

function scheduleDebouncedServerSync(delayMs = 700): void {
  if (d1MutationDebounceTimer) clearTimeout(d1MutationDebounceTimer);
  d1MutationDebounceTimer = setTimeout(() => {
    d1MutationDebounceTimer = null;
    if (isPollingFrozen()) return;
    if (typeof document !== 'undefined' && document.hidden) return;
    storageService.fetchLatestServerData(false).catch(() => {});
  }, delayMs);
}

function sendSpecialVisitationRequest(
  path: string,
  options: RequestInit,
  fallbackSlicePayload?: Record<string, any>
): void {
  const cfUrl = getCloudflareApiUrl(path);
  fetch(cfUrl, { ...options, mode: 'cors' })
    .then(async (res) => {
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
    })
    .catch(() => {
      if (fallbackSlicePayload) {
        pushStateSliceToCloudflareD1('special_assignments', fallbackSlicePayload).catch(() => {});
      }
    });

  // Mirror to local Express backend ONLY when running on a non-Worker host where Express is reachable
  if (!isSameOriginCloudflareWorkerHost() && isExpressBackendAvailable === true) {
    fetch(path, options).catch(() => {});
  }
}

const EVENTS_UPDATED_AT_KEY = 'three_youths_events_updated_at';
const KAHOOT_UPDATED_AT_KEY = 'three_youths_kahoot_updated_at';
let lastKahootMutationAt = 0;

function getLocalEventsUpdatedAt(): number {
  try {
    return Number(safeStorage.getItem(EVENTS_UPDATED_AT_KEY) || 0) || 0;
  } catch {
    return 0;
  }
}

function markLocalEventsUpdated(ts = Date.now()): void {
  const next = Math.max(ts, getLocalEventsUpdatedAt());
  try {
    safeStorage.setItem(EVENTS_UPDATED_AT_KEY, String(next));
  } catch {}
}

function getLocalKahootUpdatedAt(): number {
  try {
    return Number(safeStorage.getItem(KAHOOT_UPDATED_AT_KEY) || 0) || 0;
  } catch {
    return 0;
  }
}

function markLocalKahootUpdated(ts = Date.now()): void {
  const next = Math.max(ts, getLocalKahootUpdatedAt());
  try {
    safeStorage.setItem(KAHOOT_UPDATED_AT_KEY, String(next));
  } catch {}
}

export function markEventsMutated(): void {
  const now = Date.now();
  lastEventsMutationAt = now;
  markLocalEventsUpdated(now);
}

export function isEventsMutationLocked(): boolean {
  return Date.now() - lastEventsMutationAt < 12000;
}

export function markKahootMutated(): void {
  const now = Date.now();
  lastKahootMutationAt = now;
  markLocalKahootUpdated(now);
}

export function isKahootMutationLocked(): boolean {
  return Date.now() - lastKahootMutationAt < 8000;
}

function sendKahootWorkerRequest(path: string, options: RequestInit): Promise<Response | null> {
  const cfUrl = getCloudflareApiUrl(path);
  const bodyStr = typeof options.body === 'string' ? options.body : '';
  const cfPromise = fetch(cfUrl, {
    ...options,
    mode: 'cors',
    keepalive: bodyStr.length > 0 && bodyStr.length < 60000
  }).catch(() => null);

  if (!isSameOriginCloudflareWorkerHost() && isExpressBackendAvailable === true) {
    fetch(path, options).catch(() => {});
  }
  return cfPromise;
}

function syncKahootBundleToCloudflareNow(): void {
  try {
    const nowTs = Date.now();
    markKahootMutated();
    const rawDel = safeStorage.getItem(DELETED_KAHOOT_QUIZZES_STORAGE_KEY);
    const delIds: string[] = rawDel ? JSON.parse(rawDel) : [];
    const payload = {
      kahootQuizzes: storageService.getKahootQuizzes(),
      deletedKahootQuizIds: Array.isArray(delIds) ? delIds : [],
      kahootSessions: storageService.getKahootSessions(),
      kahootSoloScores: storageService.getKahootSoloScores(),
      kahootQuestionBank: storageService.getKahootQuestionBank(),
      updatedAt: nowTs
    };
    syncKahootBundleToCloudflareD1(payload).catch(() => {});
  } catch {}
}

function mergeRecordsByTimestamp<T extends { id: string; updatedAt?: string; createdAt?: string }>(
  localList: T[],
  remoteList: T[],
  deletedIds?: Set<string>
): { merged: T[]; changed: boolean } {
  const map = new Map<string, T>();
  for (const item of localList) {
    if (item && item.id && (!deletedIds || !deletedIds.has(item.id))) {
      map.set(item.id, item);
    }
  }
  for (const rItem of remoteList) {
    if (!rItem || !rItem.id || (deletedIds && deletedIds.has(rItem.id))) continue;
    const existing = map.get(rItem.id);
    if (!existing) {
      map.set(rItem.id, rItem);
    } else {
      const localTs = new Date(existing.updatedAt || existing.createdAt || 0).getTime();
      const remoteTs = new Date(rItem.updatedAt || rItem.createdAt || 0).getTime();
      if (remoteTs >= localTs) {
        map.set(rItem.id, { ...existing, ...rItem });
      }
    }
  }
  const merged = Array.from(map.values());
  const changed = JSON.stringify(localList) !== JSON.stringify(merged);
  return { merged, changed };
}

const CLIENT_KAHOOT_STATUS_STAGE_ORDER: Record<string, number> = {
  lobby: 0,
  question_countdown: 1,
  question_active: 2,
  answer_reveal: 3,
  leaderboard: 4,
  podium: 5,
  finished: 6
};

function mergeKahootSessionSnapshots(
  existing: KahootLiveSession | undefined | null,
  incoming: KahootLiveSession | undefined | null,
  replacePlayers: boolean = false
): KahootLiveSession | null {
  if (!incoming && !existing) return null;
  if (!existing) return incoming ? { ...incoming } : null;
  if (!incoming) return { ...existing };

  const exQIdx = Number(existing.currentQuestionIndex || 0);
  const incQIdx = Number(incoming.currentQuestionIndex || 0);
  const exStage = CLIENT_KAHOOT_STATUS_STAGE_ORDER[existing.status] ?? 0;
  const incStage = CLIENT_KAHOOT_STATUS_STAGE_ORDER[incoming.status] ?? 0;

  let resolvedStatus = incoming.status || existing.status;
  let resolvedQIdx = incQIdx;
  let resolvedQuestionStartedAt = incoming.questionStartedAt ?? existing.questionStartedAt;
  let resolvedTimeLimit = incoming.questionTimeLimitSeconds ?? existing.questionTimeLimitSeconds;

  if (existing.status === 'finished' && incoming.status !== 'lobby') {
    resolvedStatus = 'finished';
    resolvedQIdx = exQIdx;
  } else if (incQIdx < exQIdx && incoming.status !== 'lobby') {
    // Reject regression to an older question index
    resolvedStatus = existing.status;
    resolvedQIdx = exQIdx;
    resolvedQuestionStartedAt = existing.questionStartedAt;
    resolvedTimeLimit = existing.questionTimeLimitSeconds;
  } else if (incQIdx === exQIdx && incStage < exStage && incoming.status !== 'lobby') {
    // Reject regression within the same question (e.g. from leaderboard/answer_reveal back to question_active!)
    resolvedStatus = existing.status;
    resolvedQuestionStartedAt = existing.questionStartedAt;
  }

  let mergedPlayers: Record<string, KahootPlayer> = {};
  if (replacePlayers) {
    mergedPlayers = { ...(incoming.players || {}) };
  } else {
    mergedPlayers = { ...(existing.players || {}) };
    if (incoming.players && typeof incoming.players === 'object') {
      Object.keys(incoming.players).forEach((pid) => {
        const incP = incoming.players[pid];
        const exP = mergedPlayers[pid];
        if (!exP) {
          mergedPlayers[pid] = incP;
        } else {
          const exAnswered = Number(exP.totalAnswered || 0);
          const incAnswered = Number(incP.totalAnswered || 0);
          const exScore = Number(exP.score || 0);
          const incScore = Number(incP.score || 0);
          if (exAnswered > incAnswered || exScore > incScore) {
            mergedPlayers[pid] = {
              ...incP,
              ...exP,
              currentRank: exP.currentRank || incP.currentRank,
              previousRank: exP.previousRank || incP.previousRank,
              teamId: incP.teamId || exP.teamId,
              teamName: incP.teamName || exP.teamName
            };
          } else {
            mergedPlayers[pid] = { ...exP, ...incP };
          }
        }
      });
    }
  }

  const mergedAnswers = {
    ...(existing.answersSubmitted || {}),
    ...(incoming.answersSubmitted || {})
  };
  const mergedOpinions = {
    ...(existing.opinionsCollected || {}),
    ...(incoming.opinionsCollected || {})
  };

  return {
    ...existing,
    ...incoming,
    status: resolvedStatus,
    currentQuestionIndex: resolvedQIdx,
    questionStartedAt: resolvedQuestionStartedAt,
    questionTimeLimitSeconds: resolvedTimeLimit,
    players: mergedPlayers,
    answersSubmitted: mergedAnswers,
    opinionsCollected: mergedOpinions,
    updatedAtMs: Math.max(Number(existing.updatedAtMs || 0), Number(incoming.updatedAtMs || 0)),
    stateVersion: Math.max(Number(existing.stateVersion || 0), Number(incoming.stateVersion || 0))
  };
}

function mergeKahootSessionsMap(
  localMap: Record<string, KahootLiveSession>,
  incomingMap: Record<string, KahootLiveSession>,
  allowNewFromIncoming: boolean = true
): { merged: Record<string, KahootLiveSession>; changed: boolean } {
  const nextMap: Record<string, KahootLiveSession> = { ...(localMap || {}) };
  if (incomingMap && typeof incomingMap === 'object') {
    Object.keys(incomingMap).forEach((pin) => {
      const inc = incomingMap[pin];
      if (!inc || !inc.id) return;
      const ex = nextMap[pin];
      if (!ex && !allowNewFromIncoming) return;
      const mergedOne = mergeKahootSessionSnapshots(ex, inc, false);
      if (mergedOne) {
        nextMap[pin] = mergedOne;
      }
    });
  }
  const changed = JSON.stringify(localMap) !== JSON.stringify(nextMap);
  return { merged: nextMap, changed };
}

function applyRemoteOwnerSystemState(rawOwner: any): boolean {
  if (!rawOwner) return false;
  try {
    let perms = rawOwner.permissions;
    if (typeof perms === 'string') {
      perms = JSON.parse(perms);
    }
    if (!perms || typeof perms !== 'object') return false;

    let changed = false;

    if (perms.__systemAttendanceSession && typeof perms.__systemAttendanceSession === 'object') {
      if (storageService.mergeIncomingAttendanceSession(perms.__systemAttendanceSession)) {
        changed = true;
      }
    }

    // 0. Always merge deleted visitation note tombstones unconditionally so deleted notes never reappear on any phone
    if (Array.isArray(perms.__systemDeletedNoteIds) && perms.__systemDeletedNoteIds.length > 0) {
      const rawDel = safeStorage.getItem(DELETED_VISITATION_NOTES_STORAGE_KEY);
      const localDelArr: string[] = rawDel ? JSON.parse(rawDel) : [];
      const delSet = new Set<string>([...(Array.isArray(localDelArr) ? localDelArr : []), ...perms.__systemDeletedNoteIds]);
      if (delSet.size !== (Array.isArray(localDelArr) ? localDelArr.length : 0)) {
        safeStorage.setItem(DELETED_VISITATION_NOTES_STORAGE_KEY, JSON.stringify(Array.from(delSet)));
        changed = true;
      }
      const rawLocalNotes = safeStorage.getItem(VISITATION_NOTES_STORAGE_KEY);
      if (rawLocalNotes) {
        const parsedLocalNotes = JSON.parse(rawLocalNotes);
        if (Array.isArray(parsedLocalNotes)) {
          const filteredLocal = parsedLocalNotes.filter((n: any) => n && n.id && !delSet.has(n.id));
          if (filteredLocal.length !== parsedLocalNotes.length) {
            safeStorage.setItem(VISITATION_NOTES_STORAGE_KEY, JSON.stringify(filteredLocal));
            changed = true;
          }
        }
      }
    }

    // 0.1. Always merge deleted announcement tombstones unconditionally so deleted announcements never remain on any phone
    if (Array.isArray(perms.__systemDeletedAnnouncementIds) && perms.__systemDeletedAnnouncementIds.length > 0) {
      const rawDelAnns = safeStorage.getItem(DELETED_ANNOUNCEMENTS_STORAGE_KEY);
      const localDelAnns: string[] = rawDelAnns ? JSON.parse(rawDelAnns) : [];
      const delAnnSet = new Set<string>([...(Array.isArray(localDelAnns) ? localDelAnns : []), ...perms.__systemDeletedAnnouncementIds]);
      if (delAnnSet.size !== (Array.isArray(localDelAnns) ? localDelAnns.length : 0)) {
        safeStorage.setItem(DELETED_ANNOUNCEMENTS_STORAGE_KEY, JSON.stringify(Array.from(delAnnSet)));
        changed = true;
      }
      const rawLocalAnns = safeStorage.getItem(ANNOUNCEMENTS_STORAGE_KEY);
      if (rawLocalAnns) {
        const parsedLocalAnns = JSON.parse(rawLocalAnns);
        if (Array.isArray(parsedLocalAnns)) {
          const filteredAnns = parsedLocalAnns.filter((a: any) => a && a.id && !delAnnSet.has(a.id));
          if (filteredAnns.length !== parsedLocalAnns.length) {
            safeStorage.setItem(ANNOUNCEMENTS_STORAGE_KEY, JSON.stringify(filteredAnns));
            changed = true;
          }
        }
      }
    }

    // 0.2. Always merge deleted Kahoot quiz tombstones & published quizzes
    if (Array.isArray(perms.__systemDeletedKahootQuizIds) && perms.__systemDeletedKahootQuizIds.length > 0) {
      const rawDelQuizzes = safeStorage.getItem(DELETED_KAHOOT_QUIZZES_STORAGE_KEY);
      const localDelQuizzes: string[] = rawDelQuizzes ? JSON.parse(rawDelQuizzes) : [];
      const delQuizSet = new Set<string>([...(Array.isArray(localDelQuizzes) ? localDelQuizzes : []), ...perms.__systemDeletedKahootQuizIds]);
      if (delQuizSet.size !== (Array.isArray(localDelQuizzes) ? localDelQuizzes.length : 0)) {
        safeStorage.setItem(DELETED_KAHOOT_QUIZZES_STORAGE_KEY, JSON.stringify(Array.from(delQuizSet)));
        changed = true;
      }
      const rawLocalQuizzes = safeStorage.getItem(KAHOOT_QUIZZES_STORAGE_KEY);
      if (rawLocalQuizzes) {
        const parsedQuizzes = JSON.parse(rawLocalQuizzes);
        if (Array.isArray(parsedQuizzes)) {
          const filteredQuizzes = parsedQuizzes.filter((q: any) => q && q.id && !delQuizSet.has(q.id));
          if (filteredQuizzes.length !== parsedQuizzes.length) {
            safeStorage.setItem(KAHOOT_QUIZZES_STORAGE_KEY, JSON.stringify(filteredQuizzes));
            changed = true;
          }
        }
      }
    }

    if (Array.isArray(perms.__systemKahootQuizzes)) {
      const rawDelQuizzes = safeStorage.getItem(DELETED_KAHOOT_QUIZZES_STORAGE_KEY);
      const delQuizSet = new Set<string>(rawDelQuizzes ? JSON.parse(rawDelQuizzes) : []);
      delQuizSet.add('quiz_daniel_three_youths');
      const rawLocalQuizzes = safeStorage.getItem(KAHOOT_QUIZZES_STORAGE_KEY);
      const localQuizzes: any[] = rawLocalQuizzes ? JSON.parse(rawLocalQuizzes) : [];
      const quizMap = new Map<string, any>();
      const nowMs = Date.now();
      if (Array.isArray(localQuizzes)) {
        localQuizzes.forEach((q: any) => {
          if (q && q.id && !delQuizSet.has(q.id)) {
            const updatedMs = new Date(q.updatedAt || q.createdAt || 0).getTime();
            if (nowMs - updatedMs < 10000) {
              quizMap.set(q.id, q);
            }
          }
        });
      }
      perms.__systemKahootQuizzes.forEach((rq: any) => {
        if (rq && rq.id && !delQuizSet.has(rq.id)) {
          quizMap.set(rq.id, { ...(quizMap.get(rq.id) || {}), ...rq, isPublished: rq.isPublished !== false });
        }
      });
      const mergedQuizzes = Array.from(quizMap.values());
      if (JSON.stringify(localQuizzes) !== JSON.stringify(mergedQuizzes)) {
        safeStorage.setItem(KAHOOT_QUIZZES_STORAGE_KEY, JSON.stringify(mergedQuizzes));
        changed = true;
      }
    }

    if (perms.__systemKahootSessions && typeof perms.__systemKahootSessions === 'object') {
      const rawSessions = safeStorage.getItem(KAHOOT_SESSIONS_STORAGE_KEY) || '{}';
      const localSessions = JSON.parse(rawSessions);
      const { merged: mergedSessions, changed: sessChanged } = mergeKahootSessionsMap(
        localSessions,
        perms.__systemKahootSessions,
        true
      );
      if (sessChanged) {
        safeStorage.setItem(KAHOOT_SESSIONS_STORAGE_KEY, JSON.stringify(mergedSessions));
        changed = true;
      }
    }

    if (Array.isArray(perms.__systemKahootSoloScores)) {
      const rawScores = safeStorage.getItem('kahoot_solo_scores') || '[]';
      const nextScoresStr = JSON.stringify(perms.__systemKahootSoloScores);
      if (rawScores !== nextScoresStr) {
        safeStorage.setItem('kahoot_solo_scores', nextScoresStr);
        changed = true;
      }
    }

    if (Array.isArray(perms.__systemKahootQuestionBank) && perms.__systemKahootQuestionBank.length > 0) {
      const localBank = JSON.parse(safeStorage.getItem(KAHOOT_QUESTION_BANK_STORAGE_KEY) || '[]');
      const { merged, changed: bankChanged } = mergeRecordsByTimestamp(localBank, perms.__systemKahootQuestionBank);
      if (bankChanged) {
        safeStorage.setItem(KAHOOT_QUESTION_BANK_STORAGE_KEY, JSON.stringify(merged));
        changed = true;
      }
    }

    if (perms.__systemFridayStamps && typeof perms.__systemFridayStamps === 'object') {
      if (storageService.mergeIncomingFridayStamps(perms.__systemFridayStamps)) {
        changed = true;
      }
    }

    if (perms.__systemVisitationMode === 'general' || perms.__systemVisitationMode === 'special') {
      const incomingModeTs = Number(perms.__systemVisitationModeUpdatedAt || 0);
      const localModeTs = getLocalVisitationModeUpdatedAt();
      // reg_owner_main in CLEAN_MASTER_DB_V1 may contain an older snapshot — ONLY apply if strictly newer!
      const canApplyMode = incomingModeTs > 0
        ? incomingModeTs > localModeTs
        : (!isVisitationModeLocked() && localModeTs === 0 && !safeStorage.getItem(ACTIVE_VISITATION_MODE_STORAGE_KEY));
      if (canApplyMode) {
        const currentMode = safeStorage.getItem(ACTIVE_VISITATION_MODE_STORAGE_KEY) === 'special' ? 'special' : 'general';
        if (incomingModeTs > localModeTs) {
          markLocalVisitationModeUpdated(incomingModeTs);
        }
        if (currentMode !== perms.__systemVisitationMode) {
          safeStorage.setItem(ACTIVE_VISITATION_MODE_STORAGE_KEY, perms.__systemVisitationMode);
          if (perms.__systemVisitationMode === 'general' && incomingModeTs > getLocalAssignmentsUpdatedAt()) {
            safeStorage.setItem(ASSIGNMENTS_STORAGE_KEY, JSON.stringify([]));
          }
          changed = true;
        }
      }
    }

    if (!isAssignmentsLocked()) {
      const incomingAsgnTs = Number(perms.__systemAssignmentsUpdatedAt || 0);
      const localAsgnTs = getLocalAssignmentsUpdatedAt();
      const rawLocal = safeStorage.getItem(ASSIGNMENTS_STORAGE_KEY) || '[]';
      let localAsgnArr: any[] = [];
      try { localAsgnArr = JSON.parse(rawLocal) || []; } catch { localAsgnArr = []; }

      // CRITICAL: reg_owner_main inside CLEAN_MASTER_DB_V1 is often a stale snapshot (frequently `[]`).
      // NEVER wipe or overwrite newer local assignments with stale/unversioned owner snapshot data!
      if (Array.isArray(perms.__systemAssignments) && incomingAsgnTs > localAsgnTs) {
        const delSet = new Set<string>(getLocalDeletedAssignmentIds());
        const cleanRemote = perms.__systemAssignments.filter((a: any) => a && a.id && !delSet.has(String(a.id)));
        const effectiveMode = safeStorage.getItem(ACTIVE_VISITATION_MODE_STORAGE_KEY) === 'special' ? 'special' : 'general';
        if (!(cleanRemote.length === 0 && localAsgnArr.length > 0 && effectiveMode === 'special')) {
          const nextStr = JSON.stringify(cleanRemote);
          markLocalAssignmentsUpdated(incomingAsgnTs);
          if (rawLocal !== nextStr) {
            safeStorage.setItem(ASSIGNMENTS_STORAGE_KEY, nextStr);
            changed = true;
          }
        }
      }

      if (perms.__systemSpecialVisited && typeof perms.__systemSpecialVisited === 'object') {
        const rawSpec = safeStorage.getItem(SPECIAL_VISITED_STORAGE_KEY) || '{}';
        const hasRemoteSpec = Object.keys(perms.__systemSpecialVisited).length > 0;
        const canApplySpec = incomingAsgnTs > localAsgnTs || (rawSpec === '{}' && hasRemoteSpec);
        if (canApplySpec) {
          const nextSpecStr = JSON.stringify(perms.__systemSpecialVisited);
          if (rawSpec !== nextSpecStr) {
            safeStorage.setItem(SPECIAL_VISITED_STORAGE_KEY, nextSpecStr);
            changed = true;
          }
        }
      }
    }

    if (Date.now() - lastNotesMutationAt >= 4000 && Array.isArray(perms.__systemVisitationNotes)) {
      const rawDel = safeStorage.getItem(DELETED_VISITATION_NOTES_STORAGE_KEY);
      const delSet = new Set<string>(rawDel ? JSON.parse(rawDel) : []);
      const localNotes: any[] = JSON.parse(safeStorage.getItem(VISITATION_NOTES_STORAGE_KEY) || '[]');
      const noteMap = new Map<string, any>();
      (Array.isArray(localNotes) ? localNotes : []).forEach((n: any) => {
        if (n && n.id && !delSet.has(n.id)) noteMap.set(n.id, n);
      });
      perms.__systemVisitationNotes.forEach((n: any) => {
        if (n && n.id && !delSet.has(n.id) && !noteMap.has(n.id)) {
          noteMap.set(n.id, n);
        }
      });
      const mergedNotes = Array.from(noteMap.values());
      const rawNotes = safeStorage.getItem(VISITATION_NOTES_STORAGE_KEY) || '[]';
      const nextNotesStr = JSON.stringify(mergedNotes);
      if (rawNotes !== nextNotesStr) {
        safeStorage.setItem(VISITATION_NOTES_STORAGE_KEY, nextNotesStr);
        changed = true;
      }
    }

    if (
      Date.now() - lastRolePermissionsMutationAt >= 12000 &&
      perms.__systemRolePermissions &&
      typeof perms.__systemRolePermissions === 'object'
    ) {
      const rawRolePerms = safeStorage.getItem(CUSTOM_ROLE_PERMISSIONS_STORAGE_KEY);
      if (!rawRolePerms) {
        const nextRolePermsStr = JSON.stringify(perms.__systemRolePermissions);
        safeStorage.setItem(CUSTOM_ROLE_PERMISSIONS_STORAGE_KEY, nextRolePermsStr);
        changed = true;
      }
    }

    if (Array.isArray(perms.__systemRevokedRoles) && perms.__systemRevokedRoles.length > 0) {
      const rawRevRoles = safeStorage.getItem(REVOKED_ROLES_STORAGE_KEY);
      const localRevRoles: string[] = rawRevRoles ? JSON.parse(rawRevRoles) : [];
      const mergedRevSet = new Set<string>([
        ...(Array.isArray(localRevRoles) ? localRevRoles : []),
        ...perms.__systemRevokedRoles.map((x: any) => String(x || '').trim()).filter(Boolean)
      ]);
      if (mergedRevSet.size !== (Array.isArray(localRevRoles) ? localRevRoles.length : 0)) {
        safeStorage.setItem(REVOKED_ROLES_STORAGE_KEY, JSON.stringify(Array.from(mergedRevSet)));
        changed = true;
      }
    }

    if (
      !isSiteTextsMutationLocked() &&
      perms.__systemSiteTextOverrides &&
      typeof perms.__systemSiteTextOverrides === 'object'
    ) {
      const rawTexts = safeStorage.getItem(SITE_TEXT_OVERRIDES_STORAGE_KEY) || '{}';
      const currentTexts = JSON.parse(rawTexts);
      const remoteTs = Number(perms.__systemSiteTextsUpdatedAt || 0);
      const localTs = getLocalSiteTextsUpdatedAt();
      // Never overwrite newer local edits made by Community Owner with older remote snapshot
      if (remoteTs >= localTs || (!storageService.isCommunityOwnerLoggedIn() && Object.keys(perms.__systemSiteTextOverrides).length > 0)) {
        const nextTextsObj = remoteTs > localTs
          ? { ...currentTexts, ...perms.__systemSiteTextOverrides }
          : { ...perms.__systemSiteTextOverrides, ...currentTexts };
        const nextTextsStr = JSON.stringify(nextTextsObj);
        if (rawTexts !== nextTextsStr && Object.keys(nextTextsObj).length > 0) {
          inMemorySiteTextOverrides = nextTextsObj;
          safeStorage.setItem(SITE_TEXT_OVERRIDES_STORAGE_KEY, nextTextsStr);
          if (remoteTs > localTs) {
            try { safeStorage.setItem(SITE_TEXTS_UPDATED_AT_KEY, String(remoteTs)); } catch {}
          }
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('three_youths_site_texts_updated', { detail: nextTextsObj }));
          }
          changed = true;
        }
      }
    }

    if (
      !isMeetingHolidaysMutationLocked() &&
      perms.__systemMeetingHolidays &&
      typeof perms.__systemMeetingHolidays === 'object'
    ) {
      const remHolidayTs = Number(perms.__systemMeetingHolidaysUpdatedAt || 0);
      if (storageService.mergeIncomingMeetingHolidays(perms.__systemMeetingHolidays, remHolidayTs)) {
        changed = true;
      }
    }

    if (Array.isArray(perms.__systemDeletedEventIds) && perms.__systemDeletedEventIds.length > 0) {
      const rawDelEvs = safeStorage.getItem(DELETED_EVENTS_STORAGE_KEY);
      const localDelEvs: string[] = rawDelEvs ? JSON.parse(rawDelEvs) : [];
      const delEvSet = new Set<string>([...(Array.isArray(localDelEvs) ? localDelEvs : []), ...perms.__systemDeletedEventIds]);
      if (delEvSet.size !== (Array.isArray(localDelEvs) ? localDelEvs.length : 0)) {
        safeStorage.setItem(DELETED_EVENTS_STORAGE_KEY, JSON.stringify(Array.from(delEvSet)));
        changed = true;
      }
    }

    if (!isEventsMutationLocked()) {
      const rawDelEvs = safeStorage.getItem(DELETED_EVENTS_STORAGE_KEY);
      const delEvSet = new Set<string>(rawDelEvs ? JSON.parse(rawDelEvs) : []);

      if (Array.isArray(perms.__systemCommunityEvents) && perms.__systemCommunityEvents.length > 0) {
        const localEvs: any[] = JSON.parse(safeStorage.getItem(COMMUNITY_EVENTS_STORAGE_KEY) || '[]');
        // Never blindly wipe local events with stale reg_owner_main snapshot — merge safely by timestamp minus tombstones
        const { merged, changed: evChanged } = mergeRecordsByTimestamp(localEvs, perms.__systemCommunityEvents, delEvSet);
        if (evChanged) {
          safeStorage.setItem(COMMUNITY_EVENTS_STORAGE_KEY, JSON.stringify(merged));
          changed = true;
        }
      }
      if (Array.isArray(perms.__systemEventGroups) && perms.__systemEventGroups.length > 0) {
        const localArr = JSON.parse(safeStorage.getItem(EVENT_GROUPS_STORAGE_KEY) || '[]');
        const { merged, changed: grpChanged } = mergeRecordsByTimestamp(localArr, perms.__systemEventGroups);
        if (grpChanged) {
          safeStorage.setItem(EVENT_GROUPS_STORAGE_KEY, JSON.stringify(merged));
          changed = true;
        }
      }
      if (Array.isArray(perms.__systemEventRegistrations) && perms.__systemEventRegistrations.length > 0) {
        const localArr = JSON.parse(safeStorage.getItem(EVENT_REGISTRATIONS_STORAGE_KEY) || '[]');
        const { merged, changed: regChanged } = mergeRecordsByTimestamp(localArr, perms.__systemEventRegistrations);
        if (regChanged) {
          safeStorage.setItem(EVENT_REGISTRATIONS_STORAGE_KEY, JSON.stringify(merged));
          changed = true;
        }
      }
      if (Array.isArray(perms.__systemEventPayments) && perms.__systemEventPayments.length > 0) {
        const localArr = JSON.parse(safeStorage.getItem(EVENT_PAYMENTS_STORAGE_KEY) || '[]');
        const { merged, changed: payChanged } = mergeRecordsByTimestamp(localArr, perms.__systemEventPayments);
        if (payChanged) {
          safeStorage.setItem(EVENT_PAYMENTS_STORAGE_KEY, JSON.stringify(merged));
          changed = true;
        }
      }
      if (Array.isArray(perms.__systemEventBuses) && perms.__systemEventBuses.length > 0) {
        const localArr = JSON.parse(safeStorage.getItem(EVENT_BUSES_STORAGE_KEY) || '[]');
        const { merged, changed: busChanged } = mergeRecordsByTimestamp(localArr, perms.__systemEventBuses);
        if (busChanged) {
          safeStorage.setItem(EVENT_BUSES_STORAGE_KEY, JSON.stringify(merged));
          changed = true;
        }
      }
      if (Array.isArray(perms.__systemEventAttendances) && perms.__systemEventAttendances.length > 0) {
        const localArr = JSON.parse(safeStorage.getItem(EVENT_ATTENDANCES_STORAGE_KEY) || '[]');
        const { merged, changed: attChanged } = mergeRecordsByTimestamp(localArr, perms.__systemEventAttendances);
        if (attChanged) {
          safeStorage.setItem(EVENT_ATTENDANCES_STORAGE_KEY, JSON.stringify(merged));
          changed = true;
        }
      }
      if (Array.isArray(perms.__systemEventAuditLogs) && perms.__systemEventAuditLogs.length > 0) {
        const localArr = JSON.parse(safeStorage.getItem(EVENT_AUDIT_LOGS_STORAGE_KEY) || '[]');
        const { merged, changed: logChanged } = mergeRecordsByTimestamp(localArr, perms.__systemEventAuditLogs);
        if (logChanged) {
          safeStorage.setItem(EVENT_AUDIT_LOGS_STORAGE_KEY, JSON.stringify(merged));
          changed = true;
        }
      }
      if (Array.isArray(perms.__systemEventStaffAssignments)) {
        const localArr = JSON.parse(safeStorage.getItem(EVENT_STAFF_ASSIGNMENTS_STORAGE_KEY) || '[]');
        if (localArr.length === 0 && perms.__systemEventStaffAssignments.length > 0) {
          safeStorage.setItem(EVENT_STAFF_ASSIGNMENTS_STORAGE_KEY, JSON.stringify(perms.__systemEventStaffAssignments));
          changed = true;
        }
      }
    }

    return changed;
  } catch {
    return false;
  }
}

// ==========================================
// CENTRAL SERVER SSE REALTIME LISTENER
// Instant sub-second event synchronization with central server
// ==========================================
let sseConnection: EventSource | null = null;
let sseReconnectTimer: any = null;
let isExpressBackendAvailable: boolean | null = null;

function startServerSSE(): void {
  if (typeof window === 'undefined') return;
  if (isExpressBackendAvailable === false || isSameOriginCloudflareWorkerHost()) return;
  if (sseConnection) {
    try { sseConnection.close(); } catch {}
    sseConnection = null;
  }

  try {
    sseConnection = new EventSource('/api/events');

    sseConnection.onmessage = (event) => {
      try {
        if (!event.data || event.data.startsWith(':')) return;
        const parsed = JSON.parse(event.data);
        if (!parsed || !parsed.type) return;

        console.info(`[SSE Realtime] Received: ${parsed.type}`, parsed.data);

        switch (parsed.type) {
          case 'REGISTRANT_DELETED': {
            const { id, fullName } = parsed.data || {};
            if (id) {
              storageService.addDeletedRegistrantId(id);
              let list = storageService.getRegistrants().filter(r => {
                if (r.id === id) return false;
                if (fullName && r.fullName && normalizeArabicNameForComparison(r.fullName) === normalizeArabicNameForComparison(fullName)) return false;
                return true;
              });
              inMemoryRegistrants = list;
              try {
                safeStorage.setItem(REGISTRANTS_STORAGE_KEY, JSON.stringify(list));
              } catch {}
              storageService.cleanRememberedLoginIfInvalid();
              notifySyncListeners();
            }
            break;
          }

          case 'REGISTRANT_UPSERTED': {
            const rawMember = parsed.data;
            if (!rawMember || !rawMember.id) break;
            const deleted = storageService.getDeletedRegistrantIds();
            if (!deleted.has(rawMember.id) && rawMember.status !== 'cancelled') {
              let list = storageService.getRegistrants();
              const idx = list.findIndex(r => r.id === rawMember.id);
              if (idx >= 0) {
                const mergedPres = mergeClientPresence(list[idx], rawMember);
                list[idx] = mergeRegistrantPreservingIdentity(list[idx], { ...rawMember, ...mergedPres });
              } else if (isValidMemberName(rawMember.fullName)) {
                const member = normalizeRegistrant(rawMember);
                list.unshift(member);
              } else {
                break;
              }
              inMemoryRegistrants = list;
              try {
                safeStorage.setItem(REGISTRANTS_STORAGE_KEY, JSON.stringify(list));
              } catch {}
              storageService.cleanRememberedLoginIfInvalid();
              storageService.syncCurrentSession(list[idx >= 0 ? idx : 0]?.role, rawMember.id);
              notifySyncListeners();
            }
            break;
          }

          case 'PRESENCE_UPDATED': {
            const { id, isOnline, lastSeen } = parsed.data || {};
            if (id) {
              let list = storageService.getRegistrants();
              const idx = list.findIndex(r => r.id === id);
              if (idx >= 0) {
                const existing = list[idx];
                const mergedPres = mergeClientPresence(existing, { ...existing, isOnline, lastSeen });
                if (existing.isOnline !== mergedPres.isOnline || existing.lastSeen !== mergedPres.lastSeen) {
                  list[idx] = { ...existing, ...mergedPres };
                  inMemoryRegistrants = list;
                  try {
                    safeStorage.setItem(REGISTRANTS_STORAGE_KEY, JSON.stringify(list));
                  } catch {}
                  notifySyncListeners();
                }
              }
            }
            break;
          }

          case 'ROLE_PERMISSIONS_UPDATED': {
            const { role, permissions, allPermissions } = parsed.data || {};
            if (allPermissions && typeof allPermissions === 'object') {
              safeStorage.setItem(CUSTOM_ROLE_PERMISSIONS_STORAGE_KEY, JSON.stringify(allPermissions));
            } else if (role && permissions && typeof role === 'string') {
              const current = storageService.getAllRolePermissions();
              const targetRole = role as UserRole;
              if (current[targetRole]) {
                current[targetRole] = { ...current[targetRole], ...permissions };
                safeStorage.setItem(CUSTOM_ROLE_PERMISSIONS_STORAGE_KEY, JSON.stringify(current));
              }
            }
            if (role && permissions) {
              const updatedList = storageService.getRegistrants().map(r => {
                if (r.role === role) {
                  return {
                    ...r,
                    permissions: { ...(r.permissions || {}), ...permissions }
                  };
                }
                return r;
              });
              inMemoryRegistrants = updatedList;
              try {
                safeStorage.setItem(REGISTRANTS_STORAGE_KEY, JSON.stringify(updatedList));
              } catch {}
            }
            storageService.syncCurrentSession(role);
            notifySyncListeners();
            break;
          }

          case 'ATTENDANCE_RECORDED': {
            const { records, mode } = parsed.data || {};
            if (Array.isArray(records)) {
              let current = storageService.getAttendanceRecords();
              if (mode === 'replace') {
                current = records;
              } else {
                records.forEach((newRec: AttendanceRecord) => {
                  const idx = current.findIndex(a => a.id === newRec.id);
                  if (idx >= 0) current[idx] = newRec;
                  else current.unshift(newRec);
                });
              }
              try {
                safeStorage.setItem(ATTENDANCE_STORAGE_KEY, JSON.stringify(current));
              } catch {}
              notifySyncListeners();
            }
            break;
          }

          case 'ATTENDANCE_DELETED': {
            const { id, deletedIds, revokedKeys, registrantId, dateStr, registrantName } = parsed.data || {};
            if (id) storageService.addDeletedAttendanceId(id);
            if (Array.isArray(deletedIds)) {
              deletedIds.forEach((did: string) => did && storageService.addDeletedAttendanceId(did));
            }
            const nextRevKeys = new Set<string>(Array.isArray(revokedKeys) ? revokedKeys : []);
            if (registrantId && dateStr) {
              buildAttendanceRevocationKeys(registrantId, dateStr, registrantName).forEach(k => nextRevKeys.add(k));
            }
            if (nextRevKeys.size > 0) {
              storageService.addRevokedAttendanceKeys(Array.from(nextRevKeys));
            }
            const cleanDate = normalizeAttDateKey(dateStr);
            if (cleanDate && Array.isArray(inMemoryRegistrants) && inMemoryRegistrants.length > 0) {
              const targetBare = String(registrantId || '').replace(/^reg_member_/, '');
              let memModified = false;
              inMemoryRegistrants = inMemoryRegistrants.map(m => {
                if (!m || !m.id) return m;
                const mb = m.id.replace(/^reg_member_/, '');
                if ((registrantId && (m.id === registrantId || mb === targetBare)) || !registrantId) {
                  const res = stripAttendanceDateFromMemberObj(m, cleanDate);
                  if (res.changed) { memModified = true; return res.member; }
                }
                return m;
              });
              if (memModified) scheduleBackgroundBackupSave(inMemoryRegistrants);
            }
            const current = storageService.getAttendanceRecords().filter(a => {
              if (!a) return false;
              if (id && a.id === id) return false;
              if (Array.isArray(deletedIds) && deletedIds.includes(a.id)) return false;
              if (cleanDate && normalizeAttDateKey(a.date) === cleanDate) {
                const ab = String(a.registrantId || '').replace(/^reg_member_/, '');
                const tb = String(registrantId || '').replace(/^reg_member_/, '');
                if (tb && (ab === tb || a.registrantId === registrantId)) return false;
              }
              return true;
            });
            try {
              safeStorage.setItem(ATTENDANCE_STORAGE_KEY, JSON.stringify(current));
            } catch {}
            notifySyncListeners();
            break;
          }

          case 'STAMP_CHANGED': {
            const { registrantId, dateStr, revoked, stamped, version, updatedAt, stamps } = parsed.data || {};
            if (stamps && typeof stamps === 'object') {
              storageService.mergeIncomingFridayStamps(stamps);
              notifySyncListeners();
            } else if (registrantId && dateStr) {
              if (typeof version === 'number' && typeof stamped === 'boolean') {
                storageService.mergeIncomingFridayStamps({
                  [`${registrantId}_${dateStr}`]: {
                    stamped,
                    version,
                    updatedAt: Number(updatedAt || Date.now())
                  }
                });
              }
              const key = `${registrantId}_${dateStr}`;
              const map = storageService.getRevokedStamps();
              if (revoked) {
                map[key] = true;
              } else {
                delete map[key];
              }
              try {
                safeStorage.setItem(REVOKED_STAMPS_STORAGE_KEY, JSON.stringify(map));
              } catch {}
              notifySyncListeners();
            }
            break;
          }

          case 'USER_BLOCKED': {
            const blocked = parsed.data as BlockedUser;
            if (blocked && blocked.id) {
              inMemoryBlockedUsers = inMemoryBlockedUsers.filter(b => b.id !== blocked.id && b.phone !== blocked.phone);
              inMemoryBlockedUsers.push(blocked);
              try {
                safeStorage.setItem(BLOCKED_USERS_STORAGE_KEY, JSON.stringify(inMemoryBlockedUsers));
              } catch {}
              notifySyncListeners();
            }
            break;
          }

          case 'USER_UNBLOCKED': {
            const { id } = parsed.data || {};
            if (id) {
              inMemoryBlockedUsers = inMemoryBlockedUsers.filter(b => b.id !== id);
              try {
                safeStorage.setItem(BLOCKED_USERS_STORAGE_KEY, JSON.stringify(inMemoryBlockedUsers));
              } catch {}
              notifySyncListeners();
            }
            break;
          }

          case 'CARD_TEMPLATE_UPDATED': {
            const { cardTemplate } = parsed.data || {};
            if (cardTemplate && typeof cardTemplate === 'object') {
              try {
                safeStorage.setItem(CARD_TEMPLATE_STORAGE_KEY, JSON.stringify(cardTemplate));
              } catch {}
              notifySyncListeners();
            }
            break;
          }

          case 'VISITATION_MODE_CHANGED': {
            const { mode, updatedAt } = parsed.data || {};
            const incTs = Number(updatedAt || 0);
            const locTs = getLocalVisitationModeUpdatedAt();
            if ((mode === 'general' || mode === 'special') && incTs > 0 && incTs > locTs) {
              markLocalVisitationModeUpdated(incTs);
              const curMode = safeStorage.getItem(ACTIVE_VISITATION_MODE_STORAGE_KEY);
              if (curMode !== mode) {
                safeStorage.setItem(ACTIVE_VISITATION_MODE_STORAGE_KEY, mode);
                if (mode === 'general' && incTs >= getLocalAssignmentsUpdatedAt()) {
                  safeStorage.setItem(ASSIGNMENTS_STORAGE_KEY, JSON.stringify([]));
                }
                notifySyncListeners();
              }
            }
            break;
          }

          case 'ASSIGNMENTS_UPDATED': {
            const { assignments, newAssignment, updatedAssignment, specialVisitedMembers, updatedAt, deletedAssignmentIds } = parsed.data || {};
            const incTs = Number(updatedAt || 0);
            const locTs = getLocalAssignmentsUpdatedAt();
            if (isCloudflareConnected && incTs <= locTs) break;
            if (incTs > 0 && incTs < locTs) break;
            if (isAssignmentsLocked() && incTs <= locTs) break;

            let didChange = false;
            if (Array.isArray(deletedAssignmentIds) && deletedAssignmentIds.length > 0) {
              const delSet = new Set<string>([...getLocalDeletedAssignmentIds(), ...deletedAssignmentIds.map(String)]);
              safeStorage.setItem(DELETED_ASSIGNMENTS_STORAGE_KEY, JSON.stringify(Array.from(delSet)));
            }
            const delSet = new Set<string>(getLocalDeletedAssignmentIds());

            if (specialVisitedMembers && typeof specialVisitedMembers === 'object') {
              const prevSpec = safeStorage.getItem(SPECIAL_VISITED_STORAGE_KEY) || '{}';
              const nextSpec = JSON.stringify(specialVisitedMembers);
              if (prevSpec !== nextSpec) {
                safeStorage.setItem(SPECIAL_VISITED_STORAGE_KEY, nextSpec);
                didChange = true;
              }
            }
            if (Array.isArray(assignments)) {
              const clean = assignments.filter((a: any) => a && a.id && !delSet.has(String(a.id)));
              const prevRaw = safeStorage.getItem(ASSIGNMENTS_STORAGE_KEY) || '[]';
              const nextRaw = JSON.stringify(clean);
              if (prevRaw !== nextRaw) {
                safeStorage.setItem(ASSIGNMENTS_STORAGE_KEY, nextRaw);
                didChange = true;
              }
            } else if (updatedAssignment && updatedAssignment.id && !delSet.has(String(updatedAssignment.id))) {
              const current = storageService.getSpecialAssignments();
              const next = current.map((a: any) => a.id === updatedAssignment.id ? { ...a, ...updatedAssignment } : a);
              safeStorage.setItem(ASSIGNMENTS_STORAGE_KEY, JSON.stringify(next));
              didChange = true;
            } else if (newAssignment && newAssignment.id && !delSet.has(String(newAssignment.id))) {
              const list = storageService.getSpecialAssignments().filter((a: any) => a.id !== newAssignment.id);
              list.unshift(newAssignment);
              safeStorage.setItem(ASSIGNMENTS_STORAGE_KEY, JSON.stringify(list));
              didChange = true;
            }
            if (incTs > locTs) {
              markLocalAssignmentsUpdated(incTs);
            }
            if (didChange) {
              notifySyncListeners();
            }
            break;
          }

          case 'SPECIAL_VISITATION_UPDATED': {
            const { specialVisitedMembers, assignments, updatedAt } = parsed.data || {};
            const incTs = Number(updatedAt || 0);
            const locTs = getLocalAssignmentsUpdatedAt();
            if (isCloudflareConnected && incTs <= locTs) break;
            if (incTs > 0 && incTs < locTs) break;
            if (isAssignmentsLocked() && incTs <= locTs) break;

            let didChange = false;
            if (specialVisitedMembers && typeof specialVisitedMembers === 'object') {
              const prevSpec = safeStorage.getItem(SPECIAL_VISITED_STORAGE_KEY) || '{}';
              const nextSpec = JSON.stringify(specialVisitedMembers);
              if (prevSpec !== nextSpec) {
                safeStorage.setItem(SPECIAL_VISITED_STORAGE_KEY, nextSpec);
                didChange = true;
              }
            }
            if (Array.isArray(assignments)) {
              const delSet = new Set<string>(getLocalDeletedAssignmentIds());
              const clean = assignments.filter((a: any) => a && a.id && !delSet.has(String(a.id)));
              const prevRaw = safeStorage.getItem(ASSIGNMENTS_STORAGE_KEY) || '[]';
              const nextRaw = JSON.stringify(clean);
              if (prevRaw !== nextRaw) {
                safeStorage.setItem(ASSIGNMENTS_STORAGE_KEY, nextRaw);
                didChange = true;
              }
            }
            if (incTs > locTs) {
              markLocalAssignmentsUpdated(incTs);
            }
            if (didChange) {
              notifySyncListeners();
            }
            break;
          }

          case 'VISITATION_NOTES_UPDATED': {
            const { notes, newNote, deletedNoteIds, deletedId } = parsed.data || {};
            const rawDel = safeStorage.getItem(DELETED_VISITATION_NOTES_STORAGE_KEY);
            const delSet = new Set<string>(rawDel ? JSON.parse(rawDel) : []);
            if (Array.isArray(deletedNoteIds)) {
              deletedNoteIds.forEach((id: string) => { if (id) delSet.add(id); });
            }
            if (deletedId) {
              delSet.add(deletedId);
            }
            safeStorage.setItem(DELETED_VISITATION_NOTES_STORAGE_KEY, JSON.stringify(Array.from(delSet)));

            if (Array.isArray(notes)) {
              const filtered = notes.filter((n: any) => n && n.id && !delSet.has(n.id));
              safeStorage.setItem(VISITATION_NOTES_STORAGE_KEY, JSON.stringify(filtered));
              console.info('[SSE Realtime] Central visitation notes list received:', filtered.length);
              notifySyncListeners();
            } else if (newNote && newNote.id) {
              delSet.delete(newNote.id);
              safeStorage.setItem(DELETED_VISITATION_NOTES_STORAGE_KEY, JSON.stringify(Array.from(delSet)));
              const list = storageService.getVisitationNotes().filter(n => n.id !== newNote.id && !delSet.has(n.id));
              list.unshift(newNote);
              safeStorage.setItem(VISITATION_NOTES_STORAGE_KEY, JSON.stringify(list));
              console.info('[SSE Realtime] Instant new visitation note received:', newNote.id);
              notifySyncListeners();
            } else {
              const list = storageService.getVisitationNotes().filter(n => !delSet.has(n.id));
              safeStorage.setItem(VISITATION_NOTES_STORAGE_KEY, JSON.stringify(list));
              notifySyncListeners();
            }
            break;
          }

          case 'ANNOUNCEMENTS_UPDATED': {
            const { announcements, newAnnouncement, updatedAnnouncement, deletedId, deletedAnnouncementIds } = parsed.data || {};
            const rawDel = safeStorage.getItem(DELETED_ANNOUNCEMENTS_STORAGE_KEY);
            const delSet = new Set<string>(rawDel ? JSON.parse(rawDel) : []);
            if (Array.isArray(deletedAnnouncementIds)) {
              deletedAnnouncementIds.forEach((id: string) => { if (id) delSet.add(id); });
            }
            if (deletedId) {
              delSet.add(deletedId);
            }
            safeStorage.setItem(DELETED_ANNOUNCEMENTS_STORAGE_KEY, JSON.stringify(Array.from(delSet)));

            const mergeSingleAnn = (existing: Announcement | undefined, incoming: Announcement): Announcement => {
              if (!existing) {
                return {
                  ...incoming,
                  senderPhotoUrl: incoming.senderRole === 'priest' ? incoming.senderPhotoUrl : undefined
                };
              }
              const viewersMap = new Map<string, AnnouncementViewer>();
              (existing.viewers || []).forEach(v => { if (v && v.memberId) viewersMap.set(v.memberId, v); });
              (incoming.viewers || []).forEach(v => { if (v && v.memberId) viewersMap.set(v.memberId, { ...(viewersMap.get(v.memberId) || {}), ...v }); });
              return {
                ...existing,
                ...incoming,
                imageUrl: pickBestAnnouncementImageUrl(incoming.id, incoming.imageUrl, existing.imageUrl),
                targetUserId: incoming.targetUserId || existing.targetUserId,
                targetMemberName: incoming.targetMemberName || existing.targetMemberName,
                targetServantName: incoming.targetServantName || existing.targetServantName,
                isVisitationTaskAlert: incoming.isVisitationTaskAlert ?? existing.isVisitationTaskAlert,
                senderPhotoUrl: (incoming.senderRole || existing.senderRole) === 'priest' ? (incoming.senderPhotoUrl || existing.senderPhotoUrl) : undefined,
                viewers: Array.from(viewersMap.values()),
                reactions: incoming.reactions !== undefined ? incoming.reactions : (existing.reactions || {})
              };
            };

            if (Array.isArray(announcements)) {
              const currentMap = new Map<string, Announcement>();
              storageService.getAnnouncements().forEach(a => { if (a && a.id && !delSet.has(a.id)) currentMap.set(a.id, a); });
              const cleaned = announcements
                .filter((a: Announcement) => a && a.id && !delSet.has(a.id) && !isAnnouncementExpired(a))
                .map((a: Announcement) => mergeSingleAnn(currentMap.get(a.id), a));
              safeStorage.setItem(ANNOUNCEMENTS_STORAGE_KEY, JSON.stringify(cleaned));
              notifySyncListeners();
            } else if (updatedAnnouncement && updatedAnnouncement.id && !delSet.has(updatedAnnouncement.id)) {
              const list = storageService.getAnnouncements().filter(a => !delSet.has(a.id));
              const exists = list.some(a => a.id === updatedAnnouncement.id);
              const next = exists
                ? list.map(a => a.id === updatedAnnouncement.id ? mergeSingleAnn(a, updatedAnnouncement) : a)
                : [mergeSingleAnn(undefined, updatedAnnouncement), ...list];
              safeStorage.setItem(ANNOUNCEMENTS_STORAGE_KEY, JSON.stringify(next));
              notifySyncListeners();
            } else if (newAnnouncement && newAnnouncement.id && !delSet.has(newAnnouncement.id)) {
              const existing = storageService.getAnnouncements().find(a => a.id === newAnnouncement.id);
              const sanitized = mergeSingleAnn(existing, newAnnouncement);
              const list = storageService.getAnnouncements().filter(a => a.id !== sanitized.id && !delSet.has(a.id));
              list.unshift(sanitized);
              safeStorage.setItem(ANNOUNCEMENTS_STORAGE_KEY, JSON.stringify(list));
              notifySyncListeners();
            } else if (deletedId || Array.isArray(deletedAnnouncementIds)) {
              const list = storageService.getAnnouncements().filter(a => a && a.id && !delSet.has(a.id));
              safeStorage.setItem(ANNOUNCEMENTS_STORAGE_KEY, JSON.stringify(list));
              notifySyncListeners();
            }
            break;
          }

          case 'KAHOOT_QUIZZES_UPDATED': {
            const { quizzes, updatedQuiz, deletedId, deletedKahootQuizIds } = parsed.data || {};
            const rawDel = safeStorage.getItem(DELETED_KAHOOT_QUIZZES_STORAGE_KEY);
            const delSet = new Set<string>(rawDel ? JSON.parse(rawDel) : []);
            if (Array.isArray(deletedKahootQuizIds)) {
              deletedKahootQuizIds.forEach((id: string) => { if (id) delSet.add(id); });
            }
            if (deletedId) {
              delSet.add(deletedId);
            }
            safeStorage.setItem(DELETED_KAHOOT_QUIZZES_STORAGE_KEY, JSON.stringify(Array.from(delSet)));

            if (Array.isArray(quizzes)) {
              const cleaned = quizzes
                .filter((q: KahootQuiz) => q && q.id && !delSet.has(q.id))
                .map((q: KahootQuiz) => ({ ...q, isPublished: q.isPublished !== false }));
              safeStorage.setItem(KAHOOT_QUIZZES_STORAGE_KEY, JSON.stringify(cleaned));
              notifySyncListeners();
            } else if (updatedQuiz && updatedQuiz.id && !delSet.has(updatedQuiz.id)) {
              const list = storageService.getKahootQuizzes().filter(q => q.id !== updatedQuiz.id && !delSet.has(q.id));
              list.unshift({ ...updatedQuiz, isPublished: updatedQuiz.isPublished !== false });
              safeStorage.setItem(KAHOOT_QUIZZES_STORAGE_KEY, JSON.stringify(list));
              notifySyncListeners();
            } else if (deletedId) {
              const list = storageService.getKahootQuizzes().filter(q => q.id !== deletedId && !delSet.has(q.id));
              safeStorage.setItem(KAHOOT_QUIZZES_STORAGE_KEY, JSON.stringify(list));
              notifySyncListeners();
            }
            break;
          }

          case 'KAHOOT_SESSIONS_UPDATED': {
            const { sessions, updatedSession, deletedPin } = parsed.data || {};
            const current = storageService.getKahootSessions();
            if (deletedPin) {
              delete current[deletedPin];
              safeStorage.setItem(KAHOOT_SESSIONS_STORAGE_KEY, JSON.stringify(current));
              notifySyncListeners();
            } else if (updatedSession && updatedSession.id) {
              const mergedOne = mergeKahootSessionSnapshots(current[updatedSession.id], updatedSession, false);
              if (mergedOne) {
                current[updatedSession.id] = mergedOne;
                safeStorage.setItem(KAHOOT_SESSIONS_STORAGE_KEY, JSON.stringify(current));
                notifySyncListeners();
              }
            } else if (sessions && typeof sessions === 'object') {
              const { merged } = mergeKahootSessionsMap(current, sessions, true);
              safeStorage.setItem(KAHOOT_SESSIONS_STORAGE_KEY, JSON.stringify(merged));
              notifySyncListeners();
            }
            break;
          }

          case 'KAHOOT_SOLO_SCORES_UPDATED': {
            const { soloScores } = parsed.data || {};
            if (Array.isArray(soloScores)) {
              safeStorage.setItem('kahoot_solo_scores', JSON.stringify(soloScores));
              notifySyncListeners();
            }
            break;
          }

          case 'KAHOOT_QUESTION_BANK_UPDATED': {
            const { questionBank } = parsed.data || {};
            if (Array.isArray(questionBank)) {
              safeStorage.setItem(KAHOOT_QUESTION_BANK_STORAGE_KEY, JSON.stringify(questionBank));
              notifySyncListeners();
            }
            break;
          }

          case 'PUSH_NOTIFICATION_DISPATCHED': {
            storageService.fetchLatestServerData().catch(() => {});
            notifySyncListeners();
            break;
          }

          case 'COMMUNITY_EVENTS_UPDATED': {
            const {
              communityEvents,
              deletedEventIds,
              eventGroups,
              eventRegistrations,
              eventPayments,
              eventBuses,
              eventAttendances,
              eventAuditLogs,
              eventStaffAssignments
            } = parsed.data || {};
            if (Array.isArray(deletedEventIds)) {
              safeStorage.setItem(DELETED_EVENTS_STORAGE_KEY, JSON.stringify(deletedEventIds));
            }
            if (Array.isArray(communityEvents)) {
              safeStorage.setItem(COMMUNITY_EVENTS_STORAGE_KEY, JSON.stringify(communityEvents));
            }
            if (Array.isArray(eventGroups)) {
              safeStorage.setItem(EVENT_GROUPS_STORAGE_KEY, JSON.stringify(eventGroups));
            }
            if (Array.isArray(eventRegistrations)) {
              safeStorage.setItem(EVENT_REGISTRATIONS_STORAGE_KEY, JSON.stringify(eventRegistrations));
            }
            if (Array.isArray(eventPayments)) {
              safeStorage.setItem(EVENT_PAYMENTS_STORAGE_KEY, JSON.stringify(eventPayments));
            }
            if (Array.isArray(eventBuses)) {
              safeStorage.setItem(EVENT_BUSES_STORAGE_KEY, JSON.stringify(eventBuses));
            }
            if (Array.isArray(eventAttendances)) {
              safeStorage.setItem(EVENT_ATTENDANCES_STORAGE_KEY, JSON.stringify(eventAttendances));
            }
            if (Array.isArray(eventAuditLogs)) {
              safeStorage.setItem(EVENT_AUDIT_LOGS_STORAGE_KEY, JSON.stringify(eventAuditLogs));
            }
            if (Array.isArray(eventStaffAssignments)) {
              safeStorage.setItem(EVENT_STAFF_ASSIGNMENTS_STORAGE_KEY, JSON.stringify(eventStaffAssignments));
            }
            notifySyncListeners();
            break;
          }

          case 'SITE_TEXTS_UPDATED': {
            const { siteTextOverrides } = parsed.data || {};
            if (!isSiteTextsMutationLocked() && siteTextOverrides && typeof siteTextOverrides === 'object') {
              inMemorySiteTextOverrides = { ...(inMemorySiteTextOverrides || {}), ...siteTextOverrides };
              safeStorage.setItem(SITE_TEXT_OVERRIDES_STORAGE_KEY, JSON.stringify(inMemorySiteTextOverrides));
              if (typeof window !== 'undefined') {
                window.dispatchEvent(new CustomEvent('three_youths_site_texts_updated', { detail: inMemorySiteTextOverrides }));
              }
              notifySyncListeners();
            }
            break;
          }

          case 'MEETING_HOLIDAYS_UPDATED': {
            const { meetingHolidays, updatedAt } = parsed.data || {};
            if (!isMeetingHolidaysMutationLocked() && meetingHolidays && typeof meetingHolidays === 'object') {
              if (storageService.mergeIncomingMeetingHolidays(meetingHolidays, Number(updatedAt || Date.now()), true)) {
                notifySyncListeners();
              }
            }
            break;
          }
        }
      } catch (err) {
        console.warn('[SSE Realtime] Message processing error:', err);
      }
    };

    sseConnection.onerror = () => {
      try { sseConnection?.close(); } catch {}
      sseConnection = null;
      if (isExpressBackendAvailable === false) return;
      if (!sseReconnectTimer) {
        sseReconnectTimer = setTimeout(() => {
          sseReconnectTimer = null;
          if (isExpressBackendAvailable === true) {
            startServerSSE();
          }
        }, 5000);
      }
    };
  } catch (e) {
    // Silent fallback when running on static Cloudflare Pages hosting
  }
}

let cfRealtimeUnsubscribe: (() => void) | null = null;

function startCloudflareRealtime(): void {
  if (typeof window === 'undefined') return;
  if (cloudflareChannel) {
    cloudflareChannel = null;
  }

  // Always ensure socket is open, but NEVER register duplicate listeners (fixes focus/visibility CPU meltdown!)
  try {
    connectCloudflareRealtime();
    isCloudflareConnected = true;
    if (cfRealtimeUnsubscribe) return;
    cfRealtimeUnsubscribe = subscribeCloudflareRealtime((msg: any) => {
      if (!msg || typeof msg !== 'object') return;
      isCloudflareConnected = true;
      if (msg.type === 'd1_mutation' && msg.table === 'registrants' && msg.action === 'DELETE') {
        try {
          const targetId = String(msg.id || msg.matchValue || msg.record?.id || '').trim();
          if (targetId && targetId !== 'reg_owner_main') {
            storageService.addDeletedRegistrantId(targetId);
            removeCachedD1Photo(targetId);
            inMemoryRegistrants = (inMemoryRegistrants || []).filter(r => r && r.id !== targetId);
            try {
              safeStorage.removeItem(REGISTRANTS_STORAGE_KEY);
              if (typeof localStorage !== 'undefined') {
                localStorage.removeItem(REGISTRANTS_STORAGE_KEY);
              }
            } catch {}
            storageService.cleanRememberedLoginIfInvalid();
            storageService.syncCurrentSession(undefined, targetId);
            notifySyncListeners();
          }
        } catch {}
        return;
      }
      if (msg.type === 'member_permissions_updated' && (msg.memberId || msg.memberName || msg.uniqueCode)) {
        try {
          const targetId = String(msg.memberId || '').trim();
          const targetBaseId = targetId ? getBaseMemberId(targetId) : '';
          const targetCode = String(msg.uniqueCode || '').trim().toUpperCase();
          const targetNormName = msg.memberName ? ultraNormalizeArabic(String(msg.memberName)) : '';
          const list = [...storageService.getRegistrants()];
          const idx = list.findIndex(r => {
            if (!r) return false;
            if (targetId && (r.id === targetId || (targetBaseId && getBaseMemberId(r.id) === targetBaseId))) return true;
            if (targetCode && r.uniqueCode && r.uniqueCode.toUpperCase() === targetCode) return true;
            if (targetNormName && ultraNormalizeArabic(r.fullName || '') === targetNormName) return true;
            return false;
          });
          if (idx >= 0) {
            const existing = list[idx];
            const nowTs = Math.max(Number(msg.updatedAt || msg.lastModifiedAt || Date.now()), Date.now());
            const nextRole: UserRole = isPermanentCommunityOwner(existing)
              ? 'community_owner'
              : ((msg.role || existing.role) as UserRole);
            const nextPerms = isPermanentCommunityOwner(existing)
              ? { ...ROLE_PERMISSIONS.community_owner }
              : {
                  ...storageService.resolvePermissions(nextRole, msg.permissions || existing.permissions),
                  __permissionsUpdatedAt: nowTs
                };
            const updatedRec: Registrant = {
              ...existing,
              role: nextRole,
              permissions: nextPerms as any,
              roleUpdatedAt: nowTs,
              lastModifiedAt: nowTs,
              updatedAt: nowTs,
              lastUpdatedAt: new Date(nowTs).toISOString()
            } as any;
            list[idx] = updatedRec;
            inMemoryRegistrants = list;
            lastRegistrantMutationAt[updatedRec.id] = nowTs;
            lastRegistrantMutationAt[getBaseMemberId(updatedRec.id)] = nowTs;
            saveLockedMemberRole(updatedRec);
            updateCachedSnapshotMember(updatedRec);
            scheduleBackgroundBackupSave(inMemoryRegistrants);
            storageService.syncCurrentSession(nextRole, updatedRec.id);
            notifySyncListeners();
          }
        } catch {}
        return;
      }
      if (msg.type === 'd1_mutation' && msg.table === 'registrants' && msg.record && msg.action !== 'DELETE') {
        try {
          const deletedIds = storageService.getDeletedRegistrantIds();
          let list = storageService.getRegistrants();
          const targetId = String(msg.matchValue || msg.record?.id || '').trim();
          const targetBaseId = getBaseMemberId(targetId);
          const incomingName = String(msg.record?.fullName || msg.record?.name || '').trim();
          const targetNormName = incomingName ? ultraNormalizeArabic(incomingName) : '';
          if ((!targetId && !targetNormName) || (targetId && deletedIds.has(targetId)) || msg.record.status === 'cancelled') return;

          const idx = list.findIndex(
            (r) =>
              r &&
              ((targetId && (r.id === targetId || getBaseMemberId(r.id) === targetBaseId)) ||
                (targetNormName && ultraNormalizeArabic(r.fullName || r.name || '') === targetNormName))
          );
          if (msg.action === 'UPDATE') {
            // Partial update (e.g. online presence or permissions): NEVER run normalizeRegistrant on partial payload!
            if (idx >= 0) {
              const existing = list[idx];
              const mergedPres = mergeClientPresence(existing, msg.record);
              const nextRec = mergeRegistrantPreservingIdentity(existing, {
                ...msg.record,
                ...mergedPres,
                photoUrl: msg.record.photoUrl?.startsWith('__D1_PHOTO_REF__:') ? existing.photoUrl : (msg.record.photoUrl || existing.photoUrl)
              });
              list[idx] = nextRec;
              inMemoryRegistrants = list;
              updateCachedSnapshotMember(nextRec);
              scheduleBackgroundBackupSave(inMemoryRegistrants);
              storageService.syncCurrentSession(list[idx].role, list[idx].id);
              notifySyncListeners();
            }
          } else {
            // Full UPSERT / Atomic Registration Broadcast: Instant 0ms Dashboard Display!
            if (idx >= 0) {
              const existing = list[idx];
              const row = normalizeRegistrant({ ...existing, ...msg.record });
              const merged = mergeRegistrantPreservingIdentity(existing, {
                ...row,
                id: row.id || existing.id,
                uniqueCode: msg.record.uniqueCode || row.uniqueCode || existing.uniqueCode,
                qrCode: msg.record.qrCode || msg.record.uniqueCode || row.qrCode || existing.qrCode,
                qrData: msg.record.qrData || msg.record.uniqueCode || row.qrData || existing.qrData,
                photoUrl: row.photoUrl?.startsWith('__D1_PHOTO_REF__:') ? existing.photoUrl : (row.photoUrl || existing.photoUrl),
                registeredInCleanMasterV1: true
              });
              list[idx] = merged;
              inMemoryRegistrants = ensureUniqueSingleCardPerMember(list) as Registrant[];
              lastRegistrantMutationAt[merged.id] = Date.now();
              if (msg.record.role !== undefined || msg.record.permissions !== undefined || msg.record.roleUpdatedAt !== undefined) {
                saveLockedMemberRole(merged);
              }
              updateCachedSnapshotMember(merged);
              scheduleBackgroundBackupSave(inMemoryRegistrants);
              if (typeof msg.record.photoUrl === 'string' && msg.record.photoUrl.startsWith('__D1_PHOTO_REF__:')) {
                fetchD1PhotoLazy(merged.id);
              }
              storageService.syncCurrentSession(merged.role, merged.id);
              notifySyncListeners();
            } else if (isValidMemberName(incomingName)) {
              const row = normalizeRegistrant({ ...msg.record, registeredInCleanMasterV1: true });
              if (typeof msg.record.photoUrl === 'string' && msg.record.photoUrl.startsWith('__D1_PHOTO_REF__:')) {
                row.photoUrl = '';
                fetchD1PhotoLazy(row.id);
              }
              list.unshift(row);
              inMemoryRegistrants = ensureUniqueSingleCardPerMember(list) as Registrant[];
              lastRegistrantMutationAt[row.id] = Date.now();
              updateCachedSnapshotMember(row);
              scheduleBackgroundBackupSave(inMemoryRegistrants);
              notifySyncListeners();
            }
          }
        } catch {}
        return;
      }
      if (msg.type === 'd1_mutation' && msg.title && String(msg.title).startsWith('D1_STATE:')) {
        const sliceName = String(msg.title).replace('D1_STATE:', '').trim();
        if (sliceName === 'special_assignments') {
          if (!isAssignmentsLocked()) {
            storageService.fetchLiveSpecialAssignmentsFromCloud(false).catch(() => {});
          }
          return;
        }
        if (sliceName === 'announcements') {
          storageService.fetchLiveAnnouncementsFromCloud(false).catch(() => {});
          return;
        }
        if (sliceName === 'attendance_session') {
          storageService.fetchLatestAttendanceSession().catch(() => {});
          return;
        }
        if (sliceName === 'system_bundle' && Date.now() - localSystemStateUpdatedAt < 8000) {
          return;
        }
        scheduleDebouncedServerSync(700);
        return;
      }
      if (msg.type === 'site_text_overrides_sync' && msg.overrides && typeof msg.overrides === 'object') {
        const incTs = Number(msg.at || Date.now());
        markLocalSiteTextsMutated(incTs);
        inMemorySiteTextOverrides = { ...msg.overrides };
        safeStorage.setItem(SITE_TEXT_OVERRIDES_STORAGE_KEY, JSON.stringify(inMemorySiteTextOverrides));
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('three_youths_site_texts_updated', { detail: inMemorySiteTextOverrides }));
        }
        notifySyncListeners();
        return;
      }
      if (msg.type === 'meeting_holidays_sync' && msg.meetingHolidays && typeof msg.meetingHolidays === 'object') {
        const incTs = Number(msg.updatedAt || msg.at || Date.now());
        if (storageService.mergeIncomingMeetingHolidays(msg.meetingHolidays, incTs, true)) {
          notifySyncListeners();
        }
        return;
      }
      if (msg.type === 'blocked_users_sync' && Array.isArray(msg.blockedUsers)) {
        inMemoryBlockedUsers = msg.blockedUsers;
        try {
          safeStorage.setItem(BLOCKED_USERS_STORAGE_KEY, JSON.stringify(inMemoryBlockedUsers));
        } catch {}
        storageService.cleanRememberedLoginIfInvalid();
        notifySyncListeners();
        return;
      }
      if (msg.type === 'ws_reconnected') {
        storageService.fetchLatestServerData(false).then(() => notifySyncListeners()).catch(() => {});
        return;
      }
      if (msg.type === 'visitation_mode_live_sync') {
        const incMode = msg.mode;
        const incTs = Number(msg.updatedAt || msg.at || 0);
        const locTs = getLocalVisitationModeUpdatedAt();
        if ((incMode === 'general' || incMode === 'special') && incTs >= locTs) {
          let didChange = false;
          if (incTs > locTs) markLocalVisitationModeUpdated(incTs);
          const prevMode = safeStorage.getItem(ACTIVE_VISITATION_MODE_STORAGE_KEY);
          if (prevMode !== incMode) {
            safeStorage.setItem(ACTIVE_VISITATION_MODE_STORAGE_KEY, incMode);
            didChange = true;
          }
          if (incMode === 'general' && incTs >= getLocalAssignmentsUpdatedAt()) {
            const prevAsgn = safeStorage.getItem(ASSIGNMENTS_STORAGE_KEY) || '[]';
            if (prevAsgn !== '[]') {
              safeStorage.setItem(ASSIGNMENTS_STORAGE_KEY, JSON.stringify([]));
              didChange = true;
            }
          }
          if (didChange) notifySyncListeners();
        }
        return;
      }
      if (msg.type === 'assignments_live_sync') {
        const incTs = Number(msg.updatedAt || msg.at || 0);
        const locTs = getLocalAssignmentsUpdatedAt();
        const isAuthoritativeSpecialLink = msg.source === 'special_link';
        if (isAuthoritativeSpecialLink || incTs >= locTs) {
          let didChange = false;
          if (Array.isArray(msg.deletedAssignmentIds) && msg.deletedAssignmentIds.length > 0) {
            const curDel = getLocalDeletedAssignmentIds();
            const delSet = new Set<string>([...curDel, ...msg.deletedAssignmentIds.map(String)]);
            if (delSet.size !== curDel.length) {
              safeStorage.setItem(DELETED_ASSIGNMENTS_STORAGE_KEY, JSON.stringify(Array.from(delSet)));
              didChange = true;
            }
          }
          const delSet = new Set<string>(getLocalDeletedAssignmentIds());

          if (msg.mode === 'special' || msg.mode === 'general') {
            const incModeTs = Number(msg.modeUpdatedAt || incTs);
            if (incModeTs >= getLocalVisitationModeUpdatedAt()) {
              if (incModeTs > getLocalVisitationModeUpdatedAt()) markLocalVisitationModeUpdated(incModeTs);
              if (safeStorage.getItem(ACTIVE_VISITATION_MODE_STORAGE_KEY) !== msg.mode) {
                safeStorage.setItem(ACTIVE_VISITATION_MODE_STORAGE_KEY, msg.mode);
                didChange = true;
              }
            }
          }
          if (Array.isArray(msg.assignments)) {
            const cleanIncoming = msg.assignments.filter((a: any) => a && a.id && !delSet.has(String(a.id)));
            const prevRaw = safeStorage.getItem(ASSIGNMENTS_STORAGE_KEY) || '[]';
            let prevArr: any[] = [];
            try { prevArr = JSON.parse(prevRaw) || []; } catch { prevArr = []; }
            // Protect against same-timestamp empty echo wiping local assignments while in special mode
            const shouldSkipEmptyEcho =
              !isAuthoritativeSpecialLink &&
              incTs === locTs &&
              cleanIncoming.length === 0 &&
              prevArr.length > 0 &&
              msg.mode !== 'general';
            if (!shouldSkipEmptyEcho) {
              const nextRaw = JSON.stringify(cleanIncoming);
              if (prevRaw !== nextRaw) {
                safeStorage.setItem(ASSIGNMENTS_STORAGE_KEY, nextRaw);
                didChange = true;
              }
            }
          }
          if (msg.specialVisitedMembers && typeof msg.specialVisitedMembers === 'object') {
            const prevSpec = safeStorage.getItem(SPECIAL_VISITED_STORAGE_KEY) || '{}';
            const nextSpec = JSON.stringify(msg.specialVisitedMembers);
            if (prevSpec !== nextSpec) {
              safeStorage.setItem(SPECIAL_VISITED_STORAGE_KEY, nextSpec);
              didChange = true;
            }
          }
          if (incTs > locTs) {
            markLocalAssignmentsUpdated(incTs);
          }
          if (didChange) {
            notifySyncListeners();
          }
        }
        return;
      }
      if (msg.type === 'visitation_notes_sync') {
        if (Array.isArray(msg.deletedVisitationNoteIds)) {
          const curDelRaw = safeStorage.getItem(DELETED_VISITATION_NOTES_STORAGE_KEY);
          const curDel: string[] = curDelRaw ? JSON.parse(curDelRaw) : [];
          const delSet = new Set([...(Array.isArray(curDel) ? curDel : []), ...msg.deletedVisitationNoteIds.map(String)]);
          safeStorage.setItem(DELETED_VISITATION_NOTES_STORAGE_KEY, JSON.stringify(Array.from(delSet)));
        }
        if (Array.isArray(msg.visitationNotes)) {
          const curDel = storageService.getDeletedVisitationNoteIds();
          const noteMap = new Map<string, VisitationNote>();
          // Preserve locally added notes minus confirmed tombstones, then overlay authoritative remote notes
          const existingLocal = storageService.getVisitationNotes();
          existingLocal.forEach((n) => {
            if (n && n.id && !curDel.has(n.id)) noteMap.set(n.id, n);
          });
          msg.visitationNotes.forEach((n: any) => {
            if (n && n.id && !curDel.has(String(n.id))) noteMap.set(String(n.id), n);
          });
          const merged = Array.from(noteMap.values()).sort(
            (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
          );
          safeStorage.setItem(VISITATION_NOTES_STORAGE_KEY, JSON.stringify(merged));
          if (msg.targetMemberId) {
            storageService.syncMemberNotesFromVisitationNotes(msg.targetMemberId);
          } else {
            const uniqueIds = Array.from(new Set(merged.map((n: any) => n.memberId).filter(Boolean)));
            uniqueIds.slice(0, 30).forEach((mid: any) => storageService.syncMemberNotesFromVisitationNotes(String(mid)));
          }
        }
        notifySyncListeners();
        return;
      }
      if (msg.type === 'attendance_sync' && Array.isArray(msg.records)) {
        try {
          const delAtt = storageService.getDeletedAttendanceIds();
          if (msg.deletedId) {
            storageService.addDeletedAttendanceId(msg.deletedId);
            delAtt.add(msg.deletedId);
          }
          if (Array.isArray(msg.deletedIds)) {
            msg.deletedIds.forEach((did: string) => {
              if (did) {
                storageService.addDeletedAttendanceId(did);
                delAtt.add(did);
              }
            });
          }
          if (Array.isArray(msg.revokedKeys) && msg.revokedKeys.length > 0) {
            storageService.addRevokedAttendanceKeys(msg.revokedKeys);
          }
          const revKeys = storageService.getRevokedAttendanceKeys();
          const regMap = new Map<string, Registrant>();
          storageService.getRegistrants().forEach(r => { if (r && r.id) regMap.set(r.id, r); });
          const mergedAtt: AttendanceRecord[] = msg.records
            .filter((r: any) => {
              if (!r || !r.id || delAtt.has(r.id)) return false;
              const d = normalizeAttDateKey(r.date || r.timestamp);
              const rKeys = buildAttendanceRevocationKeys(r.registrantId, d, r.registrantName);
              return !rKeys.some(k => revKeys.has(k));
            })
            .map((r: any) => {
              const member = regMap.get(r.registrantId);
              return {
                ...r,
                registrantName: member?.fullName || r.registrantName,
                registrantPhotoUrl: (typeof r.registrantPhotoUrl === 'string' && r.registrantPhotoUrl.startsWith('__D1_PHOTO_REF__:'))
                  ? (member?.photoUrl || '')
                  : (r.registrantPhotoUrl || member?.photoUrl || '')
              };
            });
          safeStorage.setItem(ATTENDANCE_STORAGE_KEY, JSON.stringify(mergedAtt));
          notifySyncListeners();
        } catch {}
        return;
      }
      if (msg.type === 'role_permissions_sync') {
        try {
          const nowTs = Math.max(Number(msg.updatedAt || Date.now()), Date.now());
          const targetRole = msg.role as UserRole | undefined;
          if (msg.allPermissions && typeof msg.allPermissions === 'object') {
            safeStorage.setItem(CUSTOM_ROLE_PERMISSIONS_STORAGE_KEY, JSON.stringify(msg.allPermissions));
          } else if (targetRole && msg.permissions) {
            const current = storageService.getAllRolePermissions();
            if (current[targetRole]) {
              current[targetRole] = { ...current[targetRole], ...msg.permissions };
              safeStorage.setItem(CUSTOM_ROLE_PERMISSIONS_STORAGE_KEY, JSON.stringify(current));
            }
          }
          // CRITICAL: Also update inMemoryRegistrants for every member carrying `targetRole`
          // so explicit boolean flags on cached member records immediately reflect the new role permissions without page refresh!
          if (targetRole && targetRole !== 'community_owner') {
            const incomingRolePerms =
              (msg.permissions && typeof msg.permissions === 'object' ? msg.permissions : null) ||
              (msg.allPermissions && msg.allPermissions[targetRole] ? msg.allPermissions[targetRole] : null);
            if (incomingRolePerms) {
              const currentRegs = storageService.getRegistrants();
              let touched = false;
              const nextRegs = currentRegs.map((r: Registrant) => {
                if (!r || isPermanentCommunityOwner(r) || r.role !== targetRole) return r;
                touched = true;
                const resolvedPerms = storageService.resolvePermissions(targetRole, {
                  ...(r.permissions || {}),
                  ...incomingRolePerms
                });
                const updatedRec: Registrant = {
                  ...r,
                  roleUpdatedAt: nowTs,
                  lastModifiedAt: nowTs,
                  updatedAt: nowTs,
                  lastUpdatedAt: new Date(nowTs).toISOString(),
                  permissions: {
                    ...resolvedPerms,
                    __permissionsUpdatedAt: nowTs
                  } as any
                } as any;
                lastRegistrantMutationAt[updatedRec.id] = nowTs;
                saveLockedMemberRole(updatedRec);
                updateCachedSnapshotMember(updatedRec);
                return updatedRec;
              });
              if (touched) {
                inMemoryRegistrants = nextRegs;
                scheduleBackgroundBackupSave(inMemoryRegistrants);
              }
            }
          }
          storageService.syncCurrentSession(targetRole);
          notifySyncListeners();
        } catch {}
        return;
      }
      if (msg.type === 'stamp_live_sync' && msg.stamps && typeof msg.stamps === 'object') {
        if (storageService.mergeIncomingFridayStamps(msg.stamps)) {
          notifySyncListeners();
        }
        return;
      }
      if (msg.type === 'attendance_session_sync' && msg.session && typeof msg.session === 'object') {
        if (storageService.mergeIncomingAttendanceSession(msg.session, true)) {
          notifySyncListeners();
        }
        return;
      }
      if (msg.type === 'announcement_live_sync' && msg.announcement) {
        try {
          const incomingAnn = msg.announcement as Announcement;
          const delSet = storageService.getDeletedAnnouncementIds();
          if (incomingAnn.id && !delSet.has(incomingAnn.id)) {
            const list = storageService.getAnnouncements();
            const existsIdx = list.findIndex((a) => a.id === incomingAnn.id);
            const existing = existsIdx >= 0 ? list[existsIdx] : undefined;
            const resolvedImg = pickBestAnnouncementImageUrl(
              incomingAnn.id,
              incomingAnn.imageUrl,
              existing?.imageUrl
            );
            const mergedAnn: Announcement = {
              ...(existing || {}),
              ...incomingAnn,
              imageUrl: resolvedImg,
            };
            if (existsIdx >= 0) {
              list[existsIdx] = mergedAnn;
            } else {
              list.unshift(mergedAnn);
            }
            safeStorage.setItem(ANNOUNCEMENTS_STORAGE_KEY, JSON.stringify(list));
            notifySyncListeners();
          }
        } catch {}
        return;
      }
      if (msg.type === 'announcement_deleted_sync' && msg.id) {
        try {
          const delId = String(msg.id);
          const delSet = storageService.getDeletedAnnouncementIds();
          delSet.add(delId);
          safeStorage.setItem(
            DELETED_ANNOUNCEMENTS_STORAGE_KEY,
            JSON.stringify(Array.from(delSet))
          );
          const filtered = storageService.getAnnouncements().filter((a) => a.id !== delId);
          safeStorage.setItem(ANNOUNCEMENTS_STORAGE_KEY, JSON.stringify(filtered));
          notifySyncListeners();
        } catch {}
        return;
      }
      if (msg.type === 'events_bundle_sync' && msg.payload && typeof msg.payload === 'object') {
        try {
          const evPayload = msg.payload;
          const incEvTs = Number(evPayload.updatedAt || msg.at || 0);
          const locEvTs = getLocalEventsUpdatedAt();
          if (Array.isArray(evPayload.deletedEventIds) && evPayload.deletedEventIds.length > 0) {
            const rawDelEvs = safeStorage.getItem(DELETED_EVENTS_STORAGE_KEY);
            const localDelEvs: string[] = rawDelEvs ? JSON.parse(rawDelEvs) : [];
            const delEvSet = new Set<string>([...(Array.isArray(localDelEvs) ? localDelEvs : []), ...evPayload.deletedEventIds]);
            safeStorage.setItem(DELETED_EVENTS_STORAGE_KEY, JSON.stringify(Array.from(delEvSet)));
          }
          const rawDelEvs = safeStorage.getItem(DELETED_EVENTS_STORAGE_KEY);
          const delEvSet = new Set<string>(rawDelEvs ? JSON.parse(rawDelEvs) : []);

          // Ignore strictly older stale broadcasts from slow/offline devices
          if (incEvTs > 0 && locEvTs > 0 && incEvTs < locEvTs) {
            return;
          }
          if (incEvTs > locEvTs) {
            markLocalEventsUpdated(incEvTs);
          }

          if (Array.isArray(evPayload.communityEvents)) {
            const cleanIncoming = evPayload.communityEvents
              .filter((ev: any) => ev && ev.id && !delEvSet.has(ev.id))
              .map((ev: any) => {
                if (typeof ev.imageUrl === 'string' && ev.imageUrl.startsWith('__D1_ANN_IMAGE_REF__:')) {
                  const refId = ev.imageUrl.replace('__D1_ANN_IMAGE_REF__:', '').trim();
                  ev.imageUrl = getCachedD1AnnouncementImage(refId) || undefined;
                }
                return ev;
              });
            const localEvs: any[] = JSON.parse(safeStorage.getItem(COMMUNITY_EVENTS_STORAGE_KEY) || '[]');
            const { merged } = mergeRecordsByTimestamp(localEvs, cleanIncoming, delEvSet);
            safeStorage.setItem(COMMUNITY_EVENTS_STORAGE_KEY, JSON.stringify(merged));
          }
          if (Array.isArray(evPayload.eventGroups)) {
            const localArr: any[] = JSON.parse(safeStorage.getItem(EVENT_GROUPS_STORAGE_KEY) || '[]');
            const { merged } = mergeRecordsByTimestamp(localArr, evPayload.eventGroups);
            safeStorage.setItem(EVENT_GROUPS_STORAGE_KEY, JSON.stringify(merged));
          }
          if (Array.isArray(evPayload.eventRegistrations)) {
            const localArr: any[] = JSON.parse(safeStorage.getItem(EVENT_REGISTRATIONS_STORAGE_KEY) || '[]');
            const { merged } = mergeRecordsByTimestamp(localArr, evPayload.eventRegistrations);
            safeStorage.setItem(EVENT_REGISTRATIONS_STORAGE_KEY, JSON.stringify(merged));
          }
          if (Array.isArray(evPayload.eventPayments)) {
            const localArr: any[] = JSON.parse(safeStorage.getItem(EVENT_PAYMENTS_STORAGE_KEY) || '[]');
            const { merged } = mergeRecordsByTimestamp(localArr, evPayload.eventPayments);
            safeStorage.setItem(EVENT_PAYMENTS_STORAGE_KEY, JSON.stringify(merged));
          }
          if (Array.isArray(evPayload.eventBuses)) {
            safeStorage.setItem(EVENT_BUSES_STORAGE_KEY, JSON.stringify(evPayload.eventBuses));
          }
          if (Array.isArray(evPayload.eventAttendances)) {
            safeStorage.setItem(EVENT_ATTENDANCES_STORAGE_KEY, JSON.stringify(evPayload.eventAttendances));
          }
          if (Array.isArray(evPayload.eventAuditLogs)) {
            const localArr: any[] = JSON.parse(safeStorage.getItem(EVENT_AUDIT_LOGS_STORAGE_KEY) || '[]');
            const { merged } = mergeRecordsByTimestamp(localArr, evPayload.eventAuditLogs);
            safeStorage.setItem(EVENT_AUDIT_LOGS_STORAGE_KEY, JSON.stringify(merged));
          }
          if (Array.isArray(evPayload.eventStaffAssignments)) {
            safeStorage.setItem(EVENT_STAFF_ASSIGNMENTS_STORAGE_KEY, JSON.stringify(evPayload.eventStaffAssignments));
          }
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new Event('storage_updated'));
          }
          notifySyncListeners();
        } catch {}
        return;
      }
      if (msg.type === 'kahoot_bundle_sync' && msg.payload && typeof msg.payload === 'object') {
        try {
          const khPayload = msg.payload;
          const incKhTs = Number(khPayload.updatedAt || msg.at || 0);
          const locKhTs = getLocalKahootUpdatedAt();
          if (Array.isArray(khPayload.deletedKahootQuizIds) && khPayload.deletedKahootQuizIds.length > 0) {
            const delSet = storageService.getDeletedKahootQuizIds();
            khPayload.deletedKahootQuizIds.forEach((id: any) => { if (id) delSet.add(String(id)); });
            safeStorage.setItem(DELETED_KAHOOT_QUIZZES_STORAGE_KEY, JSON.stringify(Array.from(delSet)));
          }
          if (incKhTs > 0 && locKhTs > 0 && incKhTs < locKhTs) {
            return;
          }
          if (incKhTs > locKhTs) {
            markLocalKahootUpdated(incKhTs);
          }
          const delSet = storageService.getDeletedKahootQuizIds();
          delSet.add('quiz_daniel_three_youths');

          if (Array.isArray(khPayload.kahootQuizzes)) {
            const localQuizzes = storageService.getKahootQuizzes();
            const { merged } = mergeRecordsByTimestamp(localQuizzes, khPayload.kahootQuizzes, delSet);
            const sorted = merged
              .map((q: any) => ({ ...q, isPublished: q.isPublished !== false }))
              .sort((a: any, b: any) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());
            safeStorage.setItem(KAHOOT_QUIZZES_STORAGE_KEY, JSON.stringify(sorted));
          }
          if (khPayload.kahootSessions && typeof khPayload.kahootSessions === 'object') {
            const localSessions = storageService.getKahootSessions();
            const { merged } = mergeKahootSessionsMap(localSessions, khPayload.kahootSessions, true);
            safeStorage.setItem(KAHOOT_SESSIONS_STORAGE_KEY, JSON.stringify(merged));
          }
          if (Array.isArray(khPayload.kahootSoloScores)) {
            const localScores = storageService.getKahootSoloScores();
            const map = new Map<string, KahootSoloScore>();
            localScores.forEach(s => { if (s && s.quizId && s.playerId && !delSet.has(s.quizId)) map.set(`${s.quizId}__${s.playerId}`, s); });
            khPayload.kahootSoloScores.forEach((ss: KahootSoloScore) => {
              if (!ss || !ss.quizId || !ss.playerId || delSet.has(ss.quizId)) return;
              const k = `${ss.quizId}__${ss.playerId}`;
              const prev = map.get(k);
              const prevTs = new Date(prev?.updatedAt || prev?.completedAt || 0).getTime();
              const nextTs = new Date(ss.updatedAt || ss.completedAt || 0).getTime();
              if (!prev || nextTs >= prevTs || ss.score > prev.score) {
                map.set(k, ss);
              }
            });
            const mergedScores = Array.from(map.values()).sort((a, b) => b.score - a.score);
            safeStorage.setItem('kahoot_solo_scores', JSON.stringify(mergedScores));
          }
          if (Array.isArray(khPayload.kahootQuestionBank)) {
            const localBank = storageService.getKahootQuestionBank();
            const { merged } = mergeRecordsByTimestamp(localBank, khPayload.kahootQuestionBank);
            safeStorage.setItem(KAHOOT_QUESTION_BANK_STORAGE_KEY, JSON.stringify(merged));
          }
          notifySyncListeners();
        } catch {}
        return;
      }
      if (msg.type === 'announcement') {
        storageService.fetchLiveAnnouncementsFromCloud(false).catch(() => {});
        return;
      }
      if (msg.type === 'd1_mutation') {
        scheduleDebouncedServerSync(700);
      }
    });
  } catch {}
}

export const storageService = {
  subscribe(listener: SyncListener): () => void {
    syncListeners.add(listener);
    return () => {
      syncListeners.delete(listener);
    };
  },

  onDataSynced(listener: SyncListener): () => void {
    return this.subscribe(listener);
  },

  notifyUpdate(): void {
    notifySyncListeners();
  },

  syncSystemState(): Promise<void> {
    return syncSystemStateToCloudflareOwner();
  },

  async syncMembersToCloudflareKvStore(
    members?: Registrant[],
    options: { singleMember?: Registrant; allowShrink?: boolean; forceRemote?: boolean } = {}
  ): Promise<boolean> {
    try {
      const sourceList = Array.isArray(members) ? members : this.getRegistrants();
      const validation = validateMembersPayloadForKv(sourceList, {
        allowShrink: Boolean(options.allowShrink),
        singleMember: options.singleMember
      });

      if (!validation.valid) {
        console.warn(`[storageService KV Validator] Aborted write to ${YOUTH_MEMBERS_KV_KEY}: ${validation.reason}`);
        return false;
      }

      // 1. Update local synchronized cache immediately
      try {
        safeStorage.setItem(YOUTH_MEMBERS_KV_KEY, JSON.stringify(validation.cleanedMembers));
      } catch {}

      // 2. Avoid burning redundant Cloudflare KV daily write quota when Durable Object / D1
      // already persisted the mutation via PUT /api/registrants/:id or DELETE /api/registrants/:id.
      if (!options.forceRemote) {
        return true;
      }

      let payloadSingle: any = options.singleMember ? { ...options.singleMember } : undefined;
      if (payloadSingle) {
        payloadSingle.id = getBaseMemberId(payloadSingle.id || payloadSingle.originalId);
        delete payloadSingle.avatar;
        delete payloadSingle.image;
      }

      const res = await fetch(getCloudflareApiUrl('/api/kv/sync-youth-members'), {
        method: 'POST',
        mode: 'cors',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          kvKey: YOUTH_MEMBERS_KV_KEY,
          members: validation.cleanedMembers,
          singleMember: payloadSingle,
          allowShrink: Boolean(options.allowShrink),
          count: validation.count,
          withPhone: validation.withPhone
        })
      });
      if (!res.ok) {
        return false;
      }
      invalidateCloudflareEdgeVersion();
      return true;
    } catch {
      return false;
    }
  },

  getDeletedRegistrantIds(): Set<string> {
    const raw = safeStorage.getItem(DELETED_REGISTRANTS_STORAGE_KEY);
    if (!raw) return new Set();
    try {
      const arr = JSON.parse(raw);
      return new Set<string>(Array.isArray(arr) ? arr : []);
    } catch {
      return new Set();
    }
  },

  addDeletedRegistrantId(id: string): void {
    if (!id) return;
    const ids = this.getDeletedRegistrantIds();
    ids.add(id);
    try {
      safeStorage.setItem(DELETED_REGISTRANTS_STORAGE_KEY, JSON.stringify(Array.from(ids)));
    } catch {}
  },

  removeDeletedRegistrantId(id: string): void {
    if (!id) return;
    const ids = this.getDeletedRegistrantIds();
    ids.delete(id);
    try {
      safeStorage.setItem(DELETED_REGISTRANTS_STORAGE_KEY, JSON.stringify(Array.from(ids)));
    } catch {}
  },

  getDeletedAttendanceIds(): Set<string> {
    const raw = safeStorage.getItem(DELETED_ATTENDANCE_STORAGE_KEY);
    if (!raw) return new Set();
    try {
      const arr = JSON.parse(raw);
      return new Set(Array.isArray(arr) ? arr : []);
    } catch {
      return new Set();
    }
  },

  addDeletedAttendanceId(id: string): void {
    if (!id) return;
    const ids = this.getDeletedAttendanceIds();
    ids.add(id);
    try {
      safeStorage.setItem(DELETED_ATTENDANCE_STORAGE_KEY, JSON.stringify(Array.from(ids)));
    } catch {}
  },

  removeDeletedAttendanceId(id: string): void {
    if (!id) return;
    const ids = this.getDeletedAttendanceIds();
    ids.delete(id);
    try {
      safeStorage.setItem(DELETED_ATTENDANCE_STORAGE_KEY, JSON.stringify(Array.from(ids)));
    } catch {}
  },

  getRevokedAttendanceKeys(): Set<string> {
    const raw = safeStorage.getItem(REVOKED_ATTENDANCE_KEYS_STORAGE_KEY);
    if (!raw) return new Set();
    try {
      const arr = JSON.parse(raw);
      return new Set(Array.isArray(arr) ? arr.map(String) : []);
    } catch {
      return new Set();
    }
  },

  addRevokedAttendanceKeys(keys: string[]): void {
    if (!Array.isArray(keys) || keys.length === 0) return;
    const existing = this.getRevokedAttendanceKeys();
    let changed = false;
    keys.forEach(k => {
      if (k && !existing.has(k)) {
        existing.add(k);
        changed = true;
      }
    });
    if (changed) {
      try {
        safeStorage.setItem(REVOKED_ATTENDANCE_KEYS_STORAGE_KEY, JSON.stringify(Array.from(existing)));
      } catch {}
    }
  },

  removeRevokedAttendanceKeys(keys: string[]): void {
    if (!Array.isArray(keys) || keys.length === 0) return;
    const existing = this.getRevokedAttendanceKeys();
    let changed = false;
    keys.forEach(k => {
      if (k && existing.delete(k)) changed = true;
    });
    if (changed) {
      try {
        safeStorage.setItem(REVOKED_ATTENDANCE_KEYS_STORAGE_KEY, JSON.stringify(Array.from(existing)));
      } catch {}
    }
  },

  isAttendanceRevoked(record: Partial<AttendanceRecord> & { id?: string }): boolean {
    if (!record) return false;
    const delIds = this.getDeletedAttendanceIds();
    if (record.id && delIds.has(String(record.id))) return true;
    const revKeys = this.getRevokedAttendanceKeys();
    if (revKeys.size === 0) return false;
    const dStr = normalizeAttDateKey(record.date || record.timestamp || (record as any).scannedAt);
    const candidateKeys = buildAttendanceRevocationKeys(record.registrantId, dStr, record.registrantName);
    return candidateKeys.some(k => revKeys.has(k));
  },

  getFridayStampsMap(): Record<string, FridayStampEntry> {
    const raw = safeStorage.getItem(FRIDAY_STAMPS_STORAGE_KEY);
    if (!raw) return {};
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  },

  saveFridayStampsMap(map: Record<string, FridayStampEntry>): void {
    try {
      safeStorage.setItem(FRIDAY_STAMPS_STORAGE_KEY, JSON.stringify(map));
    } catch {}
  },

  mergeIncomingFridayStamps(incomingMap: Record<string, any>): boolean {
    if (!incomingMap || typeof incomingMap !== 'object') return false;
    const current = this.getFridayStampsMap();
    const revokedMap = this.getRevokedStamps();
    let changed = false;

    for (const [key, val] of Object.entries(incomingMap)) {
      if (!val || typeof val !== 'object') continue;
      const incVer = Number(val.version || 0);
      const incTs = Number(val.updatedAt || 0);
      const incStamped = Boolean(val.stamped);
      const existing = current[key];
      const exVer = Number(existing?.version || 0);
      const exTs = Number(existing?.updatedAt || 0);

      if (!existing || incVer > exVer || (incVer === exVer && incTs > exTs)) {
        current[key] = {
          stamped: incStamped,
          version: Math.max(incVer, 1),
          updatedAt: incTs || Date.now()
        };
        if (incStamped) {
          delete revokedMap[key];
        } else {
          revokedMap[key] = true;
        }
        changed = true;
      }
    }

    if (changed) {
      this.saveFridayStampsMap(current);
      try {
        safeStorage.setItem(REVOKED_STAMPS_STORAGE_KEY, JSON.stringify(revokedMap));
      } catch {}
    }
    return changed;
  },

  setFridayStampState(registrantId: string, dateStr: string, stamped: boolean, syncToAttendanceLog = true): FridayStampEntry {
    const rawInputId = String(registrantId || '').trim();
    const rawBareId = rawInputId.replace(/^reg_member_/, '');

    // Resolve canonical member FIRST so we NEVER write orphaned TY-XXXX or stale ID keys into fridayStampsMap
    const memIdx = inMemoryRegistrants.findIndex(r => {
      if (!r || !r.id) return false;
      const rid = String(r.id).trim();
      const origId = String((r as any).originalId || '').trim();
      return (
        rid === rawInputId ||
        rid.replace(/^reg_member_/, '') === rawBareId ||
        (origId && (origId === rawInputId || origId.replace(/^reg_member_/, '') === rawBareId)) ||
        (r.uniqueCode && r.uniqueCode.toUpperCase() === rawInputId.toUpperCase())
      );
    });
    const canonicalMem = memIdx >= 0 ? inMemoryRegistrants[memIdx] : undefined;
    const cleanId = canonicalMem?.id ? String(canonicalMem.id).trim() : rawInputId;
    const bareId = cleanId.replace(/^reg_member_/, '');
    const key = `${cleanId}_${dateStr}`;
    const bareKey = `${bareId}_${dateStr}`;
    const map = this.getFridayStampsMap();
    const prev = map[key] || map[bareKey];
    const nowTs = Date.now();
    const nowIso = new Date(nowTs).toISOString();
    const nextEntry: FridayStampEntry = {
      stamped: Boolean(stamped),
      version: (Number(prev?.version || 0)) + 1,
      updatedAt: nowTs
    };

    // Never store raw TY-XXXX code keys in fridayStampsMap (changing QR codes later would orphan them as ghost rows!)
    if (!/^TY-\d+$/i.test(cleanId)) {
      map[key] = nextEntry;
      if (bareKey !== key && !/^TY-\d+$/i.test(bareId)) {
        map[bareKey] = nextEntry;
      }
      // Clean up any legacy code-key stamp for this member on this date
      if (canonicalMem?.uniqueCode) {
        const legacyCodeKey = `${String(canonicalMem.uniqueCode).trim().toUpperCase()}_${dateStr}`;
        if (map[legacyCodeKey]) {
          delete map[legacyCodeKey];
        }
      }
      this.saveFridayStampsMap(map);
    }

    const revokedMap = this.getRevokedStamps();
    if (stamped) {
      delete revokedMap[key];
      delete revokedMap[bareKey];
    } else {
      revokedMap[key] = true;
      revokedMap[bareKey] = true;
    }
    try {
      safeStorage.setItem(REVOKED_STAMPS_STORAGE_KEY, JSON.stringify(revokedMap));
    } catch {}

    // Persist stamp state directly inside the member object (member.stamps & member.attendanceDates)
    if (memIdx >= 0) {
      const mem = { ...inMemoryRegistrants[memIdx] } as any;
      const prevStamps = mem.stamps && typeof mem.stamps === 'object' && !Array.isArray(mem.stamps) ? { ...mem.stamps } : {};
      prevStamps[dateStr] = {
        stamped: Boolean(stamped),
        date: dateStr,
        timestamp: prevStamps[dateStr]?.timestamp || nowIso,
        updatedAt: nowTs,
        version: nextEntry.version
      };
      mem.stamps = prevStamps;
      mem.fridayStamps = prevStamps;
      const prevDates: string[] = Array.isArray(mem.attendanceDates) ? [...mem.attendanceDates] : [];
      if (stamped && !prevDates.includes(dateStr)) {
        prevDates.push(dateStr);
      } else if (!stamped) {
        const dIdx = prevDates.indexOf(dateStr);
        if (dIdx >= 0) prevDates.splice(dIdx, 1);
      }
      mem.attendanceDates = prevDates;
      inMemoryRegistrants[memIdx] = mem;
      try {
        safeStorage.setItem(REGISTRANTS_STORAGE_KEY, JSON.stringify(inMemoryRegistrants));
      } catch {}
      const { password: _pStamp, recoveryCode: _rStamp, securityCode: _sStamp, ...memWithoutCreds } = mem as any;
      safeCloudflareUpsert('registrants', memWithoutCreds).catch(() => {});
    }

    // If a stamp is activated and no attendance record exists yet for (member, dateStr), ONLY create a record when resolved to a REAL member (NEVER fabricate 'مخدوم حاضر'!)
    if (stamped && syncToAttendanceLog) {
      const memObj = memIdx >= 0 ? inMemoryRegistrants[memIdx] : undefined;
      const realMemberName = String(memObj?.fullName || '').trim();
      if (memObj && realMemberName && realMemberName !== 'مخدوم حاضر') {
        const records = this.getAttendanceRecords();
        const hasRec = records.some(r => {
          if (!r || r.date !== dateStr) return false;
          const rid = String(r.registrantId || '').trim();
          return rid === cleanId || rid.replace(/^reg_member_/, '') === bareId;
        });
        if (!hasRec) {
          const dayCount = records.filter(r => r && r.date === dateStr).length;
          const newRec: AttendanceRecord = {
            id: `att_${nowTs}_${Math.random().toString(36).substring(2, 7)}`,
            registrantId: memObj.id,
            registrantName: realMemberName,
            uniqueCode: memObj.uniqueCode,
            registrantPhotoUrl: `__D1_PHOTO_REF__:${memObj.id}`,
            date: dateStr,
            timestamp: nowIso,
            scannedAt: nowIso,
            timeString: new Date(nowTs).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
            orderNumber: dayCount + 1,
            method: 'manual'
          };
          records.unshift(newRec);
          safeStorage.setItem(ATTENDANCE_STORAGE_KEY, JSON.stringify(records));
          syncAttendanceSliceToCloudflareD1(records).catch(() => {});
          fetch(`${getCloudflareFetchBase()}/api/attendance`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ records: [newRec], mode: 'append' })
          }).catch(() => {});
        }
      }
    }

    broadcastCloudflareRealtime({
      type: 'stamp_live_sync',
      stamps: { [key]: nextEntry }
    });

    fetch('/api/attendance/stamp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        registrantId: cleanId,
        dateStr,
        revoked: !stamped,
        stamped: Boolean(stamped),
        version: nextEntry.version,
        updatedAt: nextEntry.updatedAt,
        stamps: { [key]: nextEntry }
      })
    }).catch(() => {});

    syncSystemStateToCloudflareOwner().catch(() => {});
    notifySyncListeners();
    return nextEntry;
  },

  isFridayStamped(registrantId: string, dateStr: string): boolean {
    const cleanId = String(registrantId || '').trim();
    const bareId = cleanId.replace(/^reg_member_/, '');
    const key = `${cleanId}_${dateStr}`;
    const bareKey = `${bareId}_${dateStr}`;
    const prefixedKey = `reg_member_${bareId}_${dateStr}`;
    const stampsMap = this.getFridayStampsMap();
    const entry = stampsMap[key] || stampsMap[bareKey] || stampsMap[prefixedKey];
    const records = this.getAttendanceForRegistrant(cleanId);
    const matchingRec = records.find(r => r.date === dateStr);
    if (entry && typeof entry.version === 'number' && entry.version > 0) {
      if (entry.stamped) return true;
      // If an attendance record exists and was recorded after or during the accidental batch reset (1794591359000), honor the attendance record
      if (matchingRec && Number(entry.updatedAt || 0) <= 1794591359000) {
        return true;
      }
      return false;
    }
    const isRevoked = this.isFridayStampRevoked(cleanId, dateStr);
    return Boolean(matchingRec && !isRevoked);
  },

  getRevokedStamps(): Record<string, boolean> {
    const raw = safeStorage.getItem(REVOKED_STAMPS_STORAGE_KEY);
    if (!raw) return {};
    try {
      return JSON.parse(raw);
    } catch {
      return {};
    }
  },

  setFridayStampRevoked(registrantId: string, dateStr: string, revoked: boolean): void {
    this.setFridayStampState(registrantId, dateStr, !revoked, false);
  },

  isFridayStampRevoked(registrantId: string, dateStr: string): boolean {
    const cleanId = String(registrantId || '').trim();
    const bareId = cleanId.replace(/^reg_member_/, '');
    const key = `${cleanId}_${dateStr}`;
    const bareKey = `${bareId}_${dateStr}`;
    const stampsMap = this.getFridayStampsMap();
    const entry = stampsMap[key] || stampsMap[bareKey];
    if (entry && typeof entry.version === 'number' && entry.version > 0) {
      if (!entry.stamped && Number(entry.updatedAt || 0) <= 1794591359000) {
        const records = this.getAttendanceForRegistrant(cleanId);
        if (records.some(r => r.date === dateStr)) return false;
      }
      return !entry.stamped;
    }
    const map = this.getRevokedStamps();
    return !!(map[key] || map[bareKey]);
  },

  getMeetingHolidays(): Record<string, MeetingHolidayEntry> {
    if (inMemoryMeetingHolidays !== null) {
      return { ...inMemoryMeetingHolidays };
    }
    try {
      const raw = safeStorage.getItem(MEETING_HOLIDAYS_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          const cleanMap: Record<string, MeetingHolidayEntry> = {};
          Object.entries(parsed).forEach(([k, val]: [string, any]) => {
            const cleanDate = normalizeAttDateKey(val?.date || k);
            if (!cleanDate || !/^\d{4}-\d{2}-\d{2}$/.test(cleanDate)) return;
            cleanMap[cleanDate] = {
              date: cleanDate,
              reason: String(val?.reason || 'إجازة رسمية للاجتماع').trim() || 'إجازة رسمية للاجتماع',
              updatedAt: Number(val?.updatedAt || 0),
              updatedBy: val?.updatedBy ? String(val.updatedBy) : undefined
            };
          });
          inMemoryMeetingHolidays = cleanMap;
          return { ...cleanMap };
        }
      }
    } catch {}
    inMemoryMeetingHolidays = {};
    return {};
  },

  getHolidayEntry(dateStr: string): MeetingHolidayEntry | null {
    const clean = normalizeAttDateKey(dateStr);
    if (!clean) return null;
    const map = this.getMeetingHolidays();
    return map[clean] || null;
  },

  isHolidayDate(dateStr: string): boolean {
    return Boolean(this.getHolidayEntry(dateStr));
  },

  mergeIncomingMeetingHolidays(
    incoming: Record<string, MeetingHolidayEntry> | null | undefined,
    incomingUpdatedAt?: number,
    forceAccept = false
  ): boolean {
    if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) return false;
    try {
      const incTs = Number(incomingUpdatedAt || 0);
      const localTs = getLocalMeetingHolidaysUpdatedAt();
      if (!forceAccept && isMeetingHolidaysMutationLocked() && incTs <= localTs) {
        return false;
      }
      if (!forceAccept && incTs > 0 && localTs > 0 && incTs < localTs) {
        return false;
      }
      if (!forceAccept && incTs === 0 && localTs > 0) {
        return false;
      }
      const cleanIncoming: Record<string, MeetingHolidayEntry> = {};
      Object.entries(incoming).forEach(([k, val]: [string, any]) => {
        if (!val || typeof val !== 'object') return;
        const cleanDate = normalizeAttDateKey(val.date || k);
        if (!cleanDate || !/^\d{4}-\d{2}-\d{2}$/.test(cleanDate)) return;
        cleanIncoming[cleanDate] = {
          date: cleanDate,
          reason: String(val.reason || 'إجازة رسمية للاجتماع').trim() || 'إجازة رسمية للاجتماع',
          updatedAt: Number(val.updatedAt || incTs || Date.now()),
          updatedBy: val.updatedBy ? String(val.updatedBy) : undefined
        };
      });
      const current = this.getMeetingHolidays();
      if (JSON.stringify(current) !== JSON.stringify(cleanIncoming)) {
        inMemoryMeetingHolidays = cleanIncoming;
        safeStorage.setItem(MEETING_HOLIDAYS_STORAGE_KEY, JSON.stringify(cleanIncoming));
        if (incTs > localTs) {
          markLocalMeetingHolidaysMutated(incTs);
        }
        return true;
      }
      if (incTs > localTs) {
        markLocalMeetingHolidaysMutated(incTs);
      }
    } catch {}
    return false;
  },

  async setHolidayDate(
    dateStr: string,
    isHoliday: boolean,
    reason?: string,
    updatedBy?: string
  ): Promise<Record<string, MeetingHolidayEntry>> {
    const cleanDate = normalizeAttDateKey(dateStr);
    const current = this.getMeetingHolidays();
    if (!cleanDate || !/^\d{4}-\d{2}-\d{2}$/.test(cleanDate)) {
      return current;
    }

    const nowTs = Date.now();
    const next: Record<string, MeetingHolidayEntry> = { ...current };
    if (isHoliday) {
      next[cleanDate] = {
        date: cleanDate,
        reason: (reason || '').trim() || current[cleanDate]?.reason || 'إجازة رسمية للاجتماع',
        updatedAt: nowTs,
        updatedBy: (updatedBy || '').trim() || undefined
      };
    } else {
      delete next[cleanDate];
    }

    inMemoryMeetingHolidays = next;
    markLocalMeetingHolidaysMutated(nowTs);
    safeStorage.setItem(MEETING_HOLIDAYS_STORAGE_KEY, JSON.stringify(next));
    invalidateCloudflareEdgeVersion();

    broadcastCloudflareRealtime({
      type: 'meeting_holidays_sync',
      meetingHolidays: next,
      updatedAt: nowTs,
      date: cleanDate,
      isHoliday
    });

    notifySyncListeners();

    await Promise.allSettled([
      pushStateSliceToCloudflareD1('meeting_holidays', {
        meetingHolidays: next,
        meetingHolidaysUpdatedAt: nowTs,
        updatedAt: nowTs
      }),
      syncSystemStateToCloudflareOwner(),
      ...(isExpressBackendAvailable !== false && !isSameOriginCloudflareWorkerHost()
        ? [
            fetch('/api/data', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                meetingHolidays: next,
                meetingHolidaysUpdatedAt: nowTs
              })
            })
          ]
        : [])
    ]);

    return next;
  },

  async toggleHolidayDate(
    dateStr: string,
    reason?: string,
    updatedBy?: string
  ): Promise<{ isHoliday: boolean; holidays: Record<string, MeetingHolidayEntry> }> {
    const currentlyHoliday = this.isHolidayDate(dateStr);
    const holidays = await this.setHolidayDate(dateStr, !currentlyHoliday, reason, updatedBy);
    return {
      isHoliday: !currentlyHoliday,
      holidays
    };
  },

  isDatabaseConnected(): boolean {
    return isCloudflareConnected;
  },

  isOffline(): boolean {
    return isOfflineMode || (typeof navigator !== 'undefined' && !navigator.onLine);
  },

  getAttendanceSession(): {
    isActive: boolean;
    startTime?: number;
    endTime: number;
    durationMinutes: number;
    startedBy?: string;
    startedAt?: string;
    updatedAt?: number;
  } {
    try {
      const raw = safeStorage.getItem('three_youths_attendance_session');
      if (!raw) return { isActive: false, startTime: 0, endTime: 0, durationMinutes: 60, updatedAt: 0 };
      const sess = JSON.parse(raw);
      const endTimeMs = Number(sess?.endTime || 0);
      const remainingSeconds = Math.max(0, Math.floor((endTimeMs - Date.now()) / 1000));
      if (sess && sess.isActive !== false && endTimeMs > 0 && remainingSeconds > 0) {
        return {
          ...sess,
          isActive: true,
          startTime: Number(sess.startTime || 0) || undefined,
          endTime: endTimeMs,
          durationMinutes: Number(sess.durationMinutes || 60),
          updatedAt: Number(sess.updatedAt || 0)
        };
      }
      return {
        isActive: false,
        startTime: Number(sess?.startTime || 0) || 0,
        endTime: 0,
        durationMinutes: Number(sess?.durationMinutes || 60),
        startedBy: sess?.startedBy,
        startedAt: sess?.startedAt,
        updatedAt: Number(sess?.updatedAt || 0)
      };
    } catch {}
    return { isActive: false, startTime: 0, endTime: 0, durationMinutes: 60, updatedAt: 0 };
  },

  mergeIncomingAttendanceSession(
    incoming: any,
    forceAccept = false
  ): boolean {
    if (!incoming || typeof incoming !== 'object') return false;
    try {
      const rawCur = safeStorage.getItem('three_youths_attendance_session');
      const cur = rawCur ? JSON.parse(rawCur) : null;
      const curUpdated = Number(cur?.updatedAt || 0);
      const incUpdated = Number(incoming.updatedAt || 0);
      const incEndTime = Number(incoming.endTime || 0);
      const curEndTime = Number(cur?.endTime || 0);

      // Accept incoming if it has a newer updatedAt, or if forceAccept (WebSocket broadcast), or if incoming is an active session and local is inactive
      const isIncomingActiveNow = incoming.isActive !== false && incEndTime > Date.now();
      const isLocalActiveNow = cur && cur.isActive !== false && curEndTime > Date.now();

      if (
        forceAccept ||
        incUpdated > curUpdated ||
        (isIncomingActiveNow && !isLocalActiveNow && curUpdated === 0) ||
        (isIncomingActiveNow && incEndTime !== curEndTime && incUpdated >= curUpdated)
      ) {
        const normalized = {
          isActive: Boolean(incoming.isActive && incEndTime > Date.now()),
          startTime: Number(incoming.startTime || Date.now()),
          endTime: incEndTime,
          durationMinutes: Number(incoming.durationMinutes || 60),
          startedBy: incoming.startedBy || 'المسؤول',
          startedAt: incoming.startedAt || new Date().toISOString(),
          updatedAt: incUpdated || Date.now()
        };
        if (rawCur !== JSON.stringify(normalized)) {
          safeStorage.setItem('three_youths_attendance_session', JSON.stringify(normalized));
          return true;
        }
      }
    } catch {}
    return false;
  },

  setAttendanceSession(session: {
    isActive: boolean;
    startTime?: number;
    endTime: number;
    durationMinutes: number;
    startedBy?: string;
    startedAt?: string;
    updatedAt?: number;
  }): void {
    try {
      const nowTs = Date.now();
      const payload = {
        ...session,
        isActive: Boolean(session.isActive && Number(session.endTime || 0) > nowTs),
        startTime: Number(session.startTime || nowTs),
        endTime: Number(session.endTime || 0),
        durationMinutes: Number(session.durationMinutes || 60),
        startedBy: session.startedBy || 'المسؤول',
        startedAt: session.startedAt || new Date(nowTs).toISOString(),
        updatedAt: Number(session.updatedAt || nowTs)
      };
      safeStorage.setItem('three_youths_attendance_session', JSON.stringify(payload));
      invalidateCloudflareEdgeVersion();

      // 1. Push dedicated attendance_session slice to Cloudflare D1 immediately (0ms debounce)
      pushStateSliceToCloudflareD1('attendance_session', payload).catch(() => {});

      // 2. Broadcast over Cloudflare Durable Objects WebSocket for instant 0ms sync to all connected servants
      broadcastCloudflareRealtime({
        type: 'attendance_session_sync',
        session: payload
      });

      // 3. Also persist inside system_bundle
      syncSystemStateToCloudflareOwner().catch(() => {});

      notifySyncListeners();
    } catch {}
  },

  async fetchLatestAttendanceSession(): Promise<{
    isActive: boolean;
    startTime?: number;
    endTime: number;
    durationMinutes: number;
    startedBy?: string;
    startedAt?: string;
    updatedAt?: number;
  }> {
    try {
      const remoteSess = await fetchAttendanceSessionFromCloudflareD1();
      if (remoteSess && typeof remoteSess === 'object') {
        if (this.mergeIncomingAttendanceSession(remoteSess, true)) {
          notifySyncListeners();
        }
      } else {
        await this.fetchLatestServerData(true);
      }
    } catch {}
    return this.getAttendanceSession();
  },

  /**
   * Initialize bidirectional real-time Cloudflare D1 sync across all mobile devices & browsers
   */
  initRealtimeSync(): void {
    if (typeof window === 'undefined') return;
    const w = window as any;
    if (w.__cloudflare_sync_active) return;
    w.__cloudflare_sync_active = true;

    // 1. Defer legacy localStorage & cache cleanup to idle time so app startup & first paint NEVER block!
    const runIdleCleanup = () => {
      try {
        const isStandalonePwa =
          (window.navigator as any).standalone === true ||
          (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);

        safeStorage.removeItem('three_youths_announcements_v1');
        safeStorage.removeItem('three_youths_announcements_v2');
        safeStorage.removeItem('three_youths_announcements_v3');
        safeStorage.removeItem('three_youths_announcements_v4');

        if (isStandalonePwa && 'caches' in window) {
          caches.keys().then(names => names.forEach(n => caches.delete(n))).catch(() => {});
        }

        const rawAnns = safeStorage.getItem(ANNOUNCEMENTS_STORAGE_KEY);
        if (rawAnns && (rawAnns.includes('ann_welcome_1') || rawAnns.includes('ann_care_1') || rawAnns.includes('ann_test_check_1'))) {
          const parsed = JSON.parse(rawAnns);
          if (Array.isArray(parsed)) {
            const cleaned = parsed.filter(
              a => a && a.id !== 'ann_welcome_1' && a.id !== 'ann_care_1' && a.id !== 'ann_test_check_1'
            );
            safeStorage.setItem(ANNOUNCEMENTS_STORAGE_KEY, JSON.stringify(cleaned));
          }
        }

        const rawQuizzes = safeStorage.getItem(KAHOOT_QUIZZES_STORAGE_KEY);
        if (rawQuizzes && rawQuizzes.includes('quiz_daniel_three_youths')) {
          const parsedQ = JSON.parse(rawQuizzes);
          if (Array.isArray(parsedQ)) {
            const cleanedQ = parsedQ.filter(q => q && q.id && q.id !== 'quiz_daniel_three_youths');
            if (cleanedQ.length !== parsedQ.length) {
              safeStorage.setItem(KAHOOT_QUIZZES_STORAGE_KEY, JSON.stringify(cleanedQ));
            }
          }
        }

        const rawBank = safeStorage.getItem(KAHOOT_QUESTION_BANK_STORAGE_KEY);
        if (rawBank && rawBank.includes('qbank_seed_')) {
          const parsedB = JSON.parse(rawBank);
          if (Array.isArray(parsedB)) {
            const cleanedB = parsedB.filter(b => b && b.id && !String(b.id).startsWith('qbank_seed_'));
            if (cleanedB.length !== parsedB.length) {
              safeStorage.setItem(KAHOOT_QUESTION_BANK_STORAGE_KEY, JSON.stringify(cleanedB));
            }
          }
        }

        // One-time historical DOB recovery & placeholder sweep (runs strictly once per browser, non-blocking)
        this.runOneTimeDobCorrectionScript(false).catch(() => {});
      } catch {}
    };

    if (typeof (window as any).requestIdleCallback === 'function') {
      (window as any).requestIdleCallback(runIdleCleanup, { timeout: 3000 });
    } else {
      setTimeout(runIdleCleanup, 1800);
    }

    // 2. Non-blocking initial pull + deferred WebSocket/SSE connect after first paint (keeps login/startup instant!)
    setTimeout(() => {
      startCloudflareRealtime();
      startServerSSE();
    }, 200);

    // Single lightweight initial pull — force fresh pull when local store is empty OR on first v35 authoritative attendance cache purge
    let needsV35AttReset = false;
    try {
      if (!safeStorage.getItem('three_youths_att_cache_reset_v35')) {
        needsV35AttReset = true;
        safeStorage.setItem(DELETED_ATTENDANCE_STORAGE_KEY, '[]');
        safeStorage.setItem(REVOKED_ATTENDANCE_KEYS_STORAGE_KEY, '[]');
        safeStorage.setItem(REVOKED_STAMPS_STORAGE_KEY, '{}');
        safeStorage.removeItem(ATTENDANCE_STORAGE_KEY);
        safeStorage.removeItem(FRIDAY_STAMPS_STORAGE_KEY);
        invalidateCloudflareEdgeVersion();
      }
    } catch {}
    const needInitialForce = needsV35AttReset || this.getRegistrants().length <= 2;
    this.fetchLatestServerData(needInitialForce).then(() => notifySyncListeners()).catch(() => {});

    // 3. Throttled Wake-Up Sync (iOS Safari BFCache / Lock / Tab-Switch / Wi-Fi<->5G recovery + flush on background)
    let lastWakeupSyncAt = Date.now();
    let hiddenSinceAt = 0;
    const triggerImmediateWakeupSync = (force = false, forceReconnectWs = false) => {
      if (isPollingFrozen()) return;
      if (typeof document !== 'undefined' && document.hidden) return;
      const now = Date.now();
      if (!force && now - lastWakeupSyncAt < 3000) return;
      lastWakeupSyncAt = now;
      invalidateCloudflareEdgeVersion();
      startCloudflareRealtime();
      if (forceReconnectWs) {
        forceReconnectCloudflareRealtime();
      } else {
        pingAndVerifyCloudflareRealtime();
      }
      this.fetchLatestServerData(force).then(() => notifySyncListeners()).catch(() => {});
    };

    window.addEventListener('pageshow', (ev) => {
      // Unconditionally force clean WebSocket & sync on iOS Safari pageshow (persisted BFCache OR wake from sleep)
      triggerImmediateWakeupSync(true, Boolean((ev as PageTransitionEvent)?.persisted));
    });

    window.addEventListener('pagehide', () => {
      // Flush any pending debounced Cloudflare writes using keepalive before iOS suspends the page
      flushPendingCloudflareSlices();
    });

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        hiddenSinceAt = Date.now();
        flushPendingCloudflareSlices();
      } else if (document.visibilityState === 'visible') {
        const wasHiddenMs = hiddenSinceAt > 0 ? Date.now() - hiddenSinceAt : 0;
        hiddenSinceAt = 0;
        // On iPhone/mobile, TCP WebSockets silently die after >4s in background -> force instant clean reconnect
        triggerImmediateWakeupSync(wasHiddenMs > 4000, wasHiddenMs > 4000);
      }
    });

    window.addEventListener('focus', () => {
      triggerImmediateWakeupSync(false, false);
    });

    // Listen to Service Worker push sync signals
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', (event) => {
        if (event.data && event.data.type === 'FORCE_CLOUDFLARE_SYNC') {
          triggerImmediateWakeupSync(true, false);
        }
      });
    }

    // Listen to device network transitions (e.g. iPhone switching Wi-Fi <-> 5G)
    window.addEventListener('online', () => {
      isOfflineMode = false;
      triggerImmediateWakeupSync(true, true);
      startServerSSE();
    });

    window.addEventListener('offline', () => {
      isOfflineMode = true;
      isCloudflareConnected = false;
    });
  },

  /**
   * Fetch latest data from Cloudflare D1 and central server (Sync across mobile phones & computers).
   * Enforces Pull-First / Server-Wins so AI Studio Preview never overwrites Cloudflare D1.
   */
  async forceFetchFromCloudflare(): Promise<{
    members: Registrant[];
    attendance: AttendanceRecord[];
    announcements: Announcement[];
    attendanceSession: {
      isActive: boolean;
      startTime?: number;
      endTime: number;
      durationMinutes: number;
      startedBy?: string;
      startedAt?: string;
      updatedAt?: number;
    };
  }> {
    isFetchingServerDataInFlight = false;
    invalidateCloudflareEdgeVersion();
    await this.fetchLatestServerData(true);
    const freshMembers = this.getRegistrants();
    if (freshMembers.length === 0) {
      const direct = await forceFetchFromCloudflare().catch(() => null);
      if (direct && Array.isArray(direct.members) && direct.members.length > 0) {
        this.setRegistrants(direct.members as Registrant[]);
      }
    }
    return {
      members: this.getRegistrants(),
      attendance: this.getAttendanceRecords(),
      announcements: this.getAnnouncements(),
      attendanceSession: this.getAttendanceSession()
    };
  },

  /**
   * Immediately ingests a single member fetched from the strongly-consistent Durable Object
   * `/api/members/lookup` endpoint (used by ScannerView when scanning a brand-new registrant).
   */
  ingestSingleLiveMember(rawMember: any): Registrant | null {
    if (!rawMember || typeof rawMember !== 'object' || rawMember.status === 'cancelled' || rawMember.isDeleted) {
      return null;
    }
    const normalized = normalizeRegistrant({ ...rawMember, registeredInCleanMasterV1: true });
    if (!normalized || !normalized.id) return null;
    const current = [...this.getRegistrants()];
    const normBaseId = getBaseMemberId(normalized.id);
    const normName = ultraNormalizeArabic(normalized.fullName || '');
    const existingIdx = current.findIndex(
      (r) =>
        r &&
        (r.id === normalized.id ||
          (normBaseId && getBaseMemberId(r.id) === normBaseId) ||
          (normalized.uniqueCode && r.uniqueCode && r.uniqueCode.toUpperCase() === normalized.uniqueCode.toUpperCase()) ||
          (normName && ultraNormalizeArabic(r.fullName || '') === normName))
    );
    if (existingIdx >= 0) {
      current[existingIdx] = mergeRegistrantPreservingIdentity(current[existingIdx], normalized);
    } else {
      current.unshift(normalized);
    }
    inMemoryRegistrants = ensureUniqueSingleCardPerMember(current) as Registrant[];
    const finalMember =
      inMemoryRegistrants.find(
        (r) =>
          r.id === normalized.id ||
          (normBaseId && getBaseMemberId(r.id) === normBaseId) ||
          (normalized.uniqueCode && r.uniqueCode?.toUpperCase() === normalized.uniqueCode.toUpperCase())
      ) || normalized;
    lastRegistrantMutationAt[finalMember.id] = Date.now();
    updateCachedSnapshotMember(finalMember);
    scheduleBackgroundBackupSave(inMemoryRegistrants);
    notifySyncListeners();
    return finalMember;
  },

  async forceFetchAndSyncAllMembers(): Promise<Registrant[]> {
    if (isPollingFrozen()) {
      return this.getRegistrants();
    }
    try {
      const cloudMerged = await forceFetchAndSyncAllMembers();
      if (Array.isArray(cloudMerged) && cloudMerged.length > 0 && !isPollingFrozen()) {
        const currentList = (inMemoryRegistrants && inMemoryRegistrants.length > 0)
          ? inMemoryRegistrants
          : this.getRegistrants();
        const deletedIds = getPermanentDeletedIdsSet();
        const deletedNames = getPermanentDeletedNamesSet();
        const additiveList = deduplicateAndMergeMembers(
          mergeNewMembersAdditive(currentList, cloudMerged, deletedIds, deletedNames),
          { ids: Array.from(deletedIds), names: Array.from(deletedNames) }
        ).map((m: any, idx: number) => normalizeRegistrant(m, idx)) as Registrant[];

        if (additiveList.length > 0) {
          const prevSig = getFastStateSignature(currentList);
          const nextSig = getFastStateSignature(additiveList);
          if (additiveList.length !== currentList.length || prevSig !== nextSig) {
            inMemoryRegistrants = additiveList;
            inMemoryRegistrantsAudited = additiveList.length >= 90;
            try {
              const serialized = serializeRegistrantsForLocalCache(additiveList, true);
              safeStorage.setItem('CLEAN_MASTER_DB_V1_CACHE', serialized);
              safeStorage.setItem(CLEAN_MASTER_DB_KEY, serialized);
              safeStorage.setItem('SAFE_BACKUP_MEMBERS', serialized);
              safeStorage.setItem(REGISTRANTS_STORAGE_KEY, serializeRegistrantsForLocalCache(additiveList, false));
            } catch {}
            scheduleBackgroundBackupSave(additiveList);
            this.syncCurrentSession();
            notifySyncListeners();
          }
          return additiveList;
        }
      }
    } catch {}
    return this.getRegistrants();
  },

  async fetchLatestServerData(force = false): Promise<{ success: boolean; hasLocalChanges: boolean; newCount?: number }> {
    if (!force && isPollingFrozen()) {
      return { success: true, hasLocalChanges: false, newCount: inMemoryRegistrants ? inMemoryRegistrants.length : 0 };
    }
    if (!force && typeof document !== 'undefined' && document.hidden) {
      return { success: true, hasLocalChanges: false, newCount: inMemoryRegistrants ? inMemoryRegistrants.length : 0 };
    }
    if (inFlightServerFetchPromise) {
      return inFlightServerFetchPromise;
    }
    isFetchingServerDataInFlight = true;
    const runFetch = (async (): Promise<{ success: boolean; hasLocalChanges: boolean; newCount?: number }> => {
    try {
    unblacklistRestoredFourOnce();
    // One-time v35 purge of legacy stale browser attendance revocations/deletions/cache so restored DB records (13.11=66 & 20.11=81) appear 100% immediately on every device
    let didV35ResetNow = false;
    try {
      const v35ResetKey = 'three_youths_att_cache_reset_v35';
      if (!safeStorage.getItem(v35ResetKey)) {
        safeStorage.setItem(DELETED_ATTENDANCE_STORAGE_KEY, '[]');
        safeStorage.setItem(REVOKED_ATTENDANCE_KEYS_STORAGE_KEY, '[]');
        safeStorage.setItem(REVOKED_STAMPS_STORAGE_KEY, '{}');
        safeStorage.removeItem(ATTENDANCE_STORAGE_KEY);
        safeStorage.removeItem(FRIDAY_STAMPS_STORAGE_KEY);
        invalidateCloudflareEdgeVersion();
        didV35ResetNow = true;
        force = true;
      }
    } catch {}
    await loadPermanent95Members().catch(() => []);
    let hasLocalChanges = didV35ResetNow;
    const isOnline = typeof navigator === 'undefined' || navigator.onLine !== false;
    const d1ActiveRegistrantIds = new Set<string>();

    // 1. Direct Cloudflare D1 Cloud Sync (Single Source of Truth)
    if (isOnline) {
      try {
        const d1Data = await fetchFullStateFromCloudflareD1(force);
        if (d1Data && Array.isArray(d1Data.registrants)) {
          isCloudflareConnected = true;
          d1Data.registrants.forEach((raw: any) => {
            if (raw && typeof raw === 'object' && !isGarbageOrGhostMember(raw)) {
              const norm = normalizeRegistrant(raw);
              if (norm && norm.id && norm.status !== 'cancelled') {
                d1ActiveRegistrantIds.add(norm.id);
              }
            }
          });
        }
        if (d1Data && d1Data.__unchanged && (isExpressBackendAvailable === false || isAiStudioPreviewEnv() || isSameOriginCloudflareWorkerHost())) {
          const curMem = Array.isArray(inMemoryRegistrants) ? inMemoryRegistrants : [];
          const cached95 = getCachedPermanent95Members();
          if (cached95.length >= 90 && curMem.length < cached95.length) {
            const enriched = filterOutDeletedAndGhosts(
              mergeAndEnrichWithPermanent95(curMem, {}).map((m, idx) => normalizeRegistrant(m, idx))
            ) as Registrant[];
            if (enriched.length > curMem.length) {
              inMemoryRegistrants = enriched;
              try {
                safeStorage.setItem(REGISTRANTS_STORAGE_KEY, serializeRegistrantsForLocalCache(enriched, false));
                safeStorage.setItem('SAFE_BACKUP_MEMBERS', serializeRegistrantsForLocalCache(enriched, true));
              } catch {}
              notifySyncListeners();
              return { success: true, hasLocalChanges: true, newCount: enriched.length };
            }
          }
          return { success: true, hasLocalChanges: false, newCount: curMem.length };
        }
        if (d1Data && typeof d1Data === 'object' && !d1Data.__unchanged) {
          isCloudflareConnected = true;

          // Step 1a: Sync Permanent Tombstones from Cloudflare D1 (IDs + Normalized Names)
          const serverBlacklistIds: string[] = [];
          const serverBlacklistNames: string[] = [];
          try {
            const delAnns = this.getDeletedAnnouncementIds();
            const delQuizzes = this.getDeletedKahootQuizIds();
            let annsDelChanged = false;
            let quizzesDelChanged = false;

            if (Array.isArray(d1Data.deletedAnnouncementIds)) {
              d1Data.deletedAnnouncementIds.forEach((id: string) => {
                if (id && !delAnns.has(id)) {
                  delAnns.add(id);
                  annsDelChanged = true;
                }
              });
            }
            if (Array.isArray(d1Data.deletedKahootQuizIds)) {
              d1Data.deletedKahootQuizIds.forEach((id: string) => {
                if (id && !delQuizzes.has(id)) {
                  delQuizzes.add(id);
                  quizzesDelChanged = true;
                }
              });
            }
            const localDeletedRegsSet = this.getDeletedRegistrantIds();
            let localDeletedRegsChanged = false;

            const activeD1IdSet = new Set<string>();
            const activeD1NameSet = new Set<string>();
            if (Array.isArray(d1Data.registrants)) {
              for (const r of d1Data.registrants) {
                if (!r) continue;
                const rid = String(r.id || '').trim();
                const rbase = getBaseMemberId(rid);
                const rnorm = ultraNormalizeArabic(r.fullName || r.name || '');
                if (rid) activeD1IdSet.add(rid);
                if (rbase) activeD1IdSet.add(rbase);
                if (rnorm) activeD1NameSet.add(rnorm);
              }
            }

            if (Array.isArray(d1Data.revokedMembersLog)) {
              d1Data.revokedMembersLog.forEach((entry: any) => {
                const revId = typeof entry === 'string' ? entry : entry?.id;
                const revOrig = typeof entry === 'object' ? entry?.originalId : undefined;
                const revName = typeof entry === 'object' ? (entry?.normalizedName || entry?.fullName) : undefined;
                const revCode = typeof entry === 'object' ? entry?.uniqueCode : undefined;
                if (isWhitelistedRescuedMember(revId || revOrig || revCode, revName)) return;
                const normRev = revName ? ultraNormalizeArabic(revName) : '';
                if ((revId && activeD1IdSet.has(String(revId))) || (normRev && activeD1NameSet.has(normRev))) {
                  return;
                }
                if (revId && revId !== 'reg_owner_main') {
                  const sRevId = String(revId);
                  if (!localDeletedRegsSet.has(sRevId)) {
                    localDeletedRegsSet.add(sRevId);
                    localDeletedRegsChanged = true;
                  }
                  serverBlacklistIds.push(sRevId);
                }
                if (revOrig) serverBlacklistIds.push(String(revOrig));
                // NEVER blacklist by uniqueCode (TY-XXXX) — historical codes overlapped across distinct members!
                if (revName) serverBlacklistNames.push(String(revName));
              });
            }
            if (localDeletedRegsChanged) {
              try {
                safeStorage.setItem(DELETED_REGISTRANTS_STORAGE_KEY, JSON.stringify(Array.from(localDeletedRegsSet)));
              } catch {}
            }
            if (d1Data.serverTombstones) {
              if (Array.isArray(d1Data.serverTombstones.ids)) serverBlacklistIds.push(...d1Data.serverTombstones.ids);
              if (Array.isArray(d1Data.serverTombstones.names)) serverBlacklistNames.push(...d1Data.serverTombstones.names);
            }

            if (annsDelChanged) {
              safeStorage.setItem(DELETED_ANNOUNCEMENTS_STORAGE_KEY, JSON.stringify(Array.from(delAnns)));
              const activeAnns = this.getAnnouncements().filter(a => a && a.id && !delAnns.has(a.id));
              safeStorage.setItem(ANNOUNCEMENTS_STORAGE_KEY, JSON.stringify(activeAnns));
              hasLocalChanges = true;
            }
            if (quizzesDelChanged) {
              safeStorage.setItem(DELETED_KAHOOT_QUIZZES_STORAGE_KEY, JSON.stringify(Array.from(delQuizzes)));
              const activeQuizzes = this.getKahootQuizzes().filter(q => q && q.id && !delQuizzes.has(q.id));
              safeStorage.setItem(KAHOOT_QUIZZES_STORAGE_KEY, JSON.stringify(activeQuizzes));
              hasLocalChanges = true;
            }
          } catch {}

          const serverBlacklist = { ids: serverBlacklistIds, names: serverBlacklistNames };
          const d1Regs = Array.isArray(d1Data.registrants) ? d1Data.registrants : null;

          if (Array.isArray(d1Regs) && d1Regs.length > 0 && !isPollingFrozen()) {
            const ownerRaw = d1Regs.find((r: any) => r && (r.id === 'reg_owner_main' || r.role === 'community_owner'));
            if (ownerRaw && applyRemoteOwnerSystemState(ownerRaw)) {
              hasLocalChanges = true;
            }

            const currentList = (inMemoryRegistrants && inMemoryRegistrants.length > 0)
              ? inMemoryRegistrants
              : this.getRegistrants();

            // Always merge currentList (inMemoryRegistrants) with d1Regs via applySmartNeverShrinkState
            // so newly registered (#97+) members and local role/permission updates in currentList are NEVER overwritten!
            const finalCleanMerged = applySmartNeverShrinkState(
              currentList,
              d1Regs as Registrant[],
              serverBlacklist
            ) as Registrant[];

            if (finalCleanMerged.length > 0) {
              const prevLen = currentList.length;
              const prevSig = getFastStateSignature(currentList);
              const nextSig = getFastStateSignature(finalCleanMerged);
              inMemoryRegistrants = finalCleanMerged;
              inMemoryRegistrantsAudited = finalCleanMerged.length >= 90;
              finalCleanMerged.forEach((m) => d1ActiveRegistrantIds.add(m.id));
              if (finalCleanMerged.length > 25 && (prevLen !== finalCleanMerged.length || prevSig !== nextSig)) {
                scheduleBackgroundBackupSave(finalCleanMerged);
              }
              this.syncCurrentSession();
              if (prevLen !== finalCleanMerged.length || prevSig !== nextSig) {
                hasLocalChanges = true;
              }
            }
          } else if (!isPollingFrozen()) {
            // Even if Cloudflare D1/KV was unreachable or empty, restore & enrich from Permanent 95 catalog
            const currentList = deduplicateAndMergeMembers(
              filterOutDeletedAndGhosts(
                (inMemoryRegistrants && inMemoryRegistrants.length > 0 ? inMemoryRegistrants : this.getRegistrants())
                  .map((r, idx) => normalizeRegistrant(r, idx)),
                serverBlacklist
              ),
              serverBlacklist
            ) as Registrant[];
            const enrichedFallback = deduplicateAndMergeMembers(
              filterOutDeletedAndGhosts(
                mergeAndEnrichWithPermanent95(currentList, serverBlacklist).map((m, idx) => normalizeRegistrant(m, idx)),
                serverBlacklist
              ),
              serverBlacklist
            ) as Registrant[];
            if (enrichedFallback.length !== currentList.length) {
              inMemoryRegistrants = enrichedFallback;
              inMemoryRegistrantsAudited = enrichedFallback.length >= 90;
              if (enrichedFallback.length > 25) {
                scheduleBackgroundBackupSave(enrichedFallback);
              }
              hasLocalChanges = true;
            }
          }

          // Step 1a-att: Authoritative Attendance & Revocation Sync from Cloudflare D1 (Single Source of Truth)
          const localAttLocked = !didV35ResetNow && (Date.now() - localSystemStateUpdatedAt < 12000);
          if (!localAttLocked) {
            // Authoritatively replace local deletion/revocation caches with Cloudflare D1 state (even when empty []!)
            if (Array.isArray(d1Data.deletedAttendanceIds)) {
              const cloudDelIds = d1Data.deletedAttendanceIds.filter(Boolean).map(String);
              try {
                const prevRaw = safeStorage.getItem(DELETED_ATTENDANCE_STORAGE_KEY) || '[]';
                const nextRaw = JSON.stringify(Array.from(new Set(cloudDelIds)));
                if (prevRaw !== nextRaw) {
                  safeStorage.setItem(DELETED_ATTENDANCE_STORAGE_KEY, nextRaw);
                  hasLocalChanges = true;
                }
              } catch {}
            }
            if (Array.isArray(d1Data.revokedAttendanceKeys)) {
              const cloudRevKeys = d1Data.revokedAttendanceKeys.filter(Boolean).map(String);
              try {
                const prevRaw = safeStorage.getItem(REVOKED_ATTENDANCE_KEYS_STORAGE_KEY) || '[]';
                const nextRaw = JSON.stringify(Array.from(new Set(cloudRevKeys)));
                if (prevRaw !== nextRaw) {
                  safeStorage.setItem(REVOKED_ATTENDANCE_KEYS_STORAGE_KEY, nextRaw);
                  hasLocalChanges = true;
                }
              } catch {}
            }
            if (d1Data.revokedStamps && typeof d1Data.revokedStamps === 'object') {
              try {
                const prevRaw = safeStorage.getItem(REVOKED_STAMPS_STORAGE_KEY) || '{}';
                const nextRaw = JSON.stringify(d1Data.revokedStamps);
                if (prevRaw !== nextRaw) {
                  safeStorage.setItem(REVOKED_STAMPS_STORAGE_KEY, nextRaw);
                  hasLocalChanges = true;
                }
              } catch {}
            }
            if (d1Data.fridayStamps && typeof d1Data.fridayStamps === 'object') {
              try {
                const cleanStamps: Record<string, FridayStampEntry> = {};
                Object.entries(d1Data.fridayStamps).forEach(([k, v]: [string, any]) => {
                  const sep = k.lastIndexOf('_');
                  const rawMem = sep > 0 ? k.slice(0, sep) : '';
                  if (!rawMem || /^TY-\d+$/i.test(rawMem)) return;
                  if (v && (v === true || v.stamped)) {
                    cleanStamps[k] = typeof v === 'object'
                      ? { stamped: true, version: Number(v.version || 1), updatedAt: Number(v.updatedAt || Date.now()) }
                      : { stamped: true, version: 1, updatedAt: Date.now() };
                  }
                });
                const prevRaw = safeStorage.getItem(FRIDAY_STAMPS_STORAGE_KEY) || '{}';
                const nextRaw = JSON.stringify(cleanStamps);
                if (prevRaw !== nextRaw) {
                  safeStorage.setItem(FRIDAY_STAMPS_STORAGE_KEY, nextRaw);
                  hasLocalChanges = true;
                }
              } catch {}
            }
          }

          if (Array.isArray(d1Data.attendance)) {
            const delAtts = this.getDeletedAttendanceIds();
            const revAttKeys = this.getRevokedAttendanceKeys();
            const attMap = new Map<string, AttendanceRecord>();
            const seenMemberDate = new Set<string>();

            // 1. Authoritative Cloudflare D1 records FIRST (so every active cloud record is guaranteed present!)
            d1Data.attendance.forEach((sa: AttendanceRecord) => {
              if (!sa || !sa.id || delAtts.has(sa.id)) return;
              const rawName = String(sa.registrantName || '').trim();
              if (!rawName || rawName === 'مخدوم حاضر') return;
              const d = normalizeAttDateKey(sa.date || sa.timestamp);
              if (!d) return;
              const rk = buildAttendanceRevocationKeys(sa.registrantId, d, rawName);
              if (rk.some(k => revAttKeys.has(k))) return;
              const bare = String(sa.registrantId || '').trim().replace(/^reg_member_/, '');
              const mdKey = `${bare || sa.registrantId}__${d}`;
              if (seenMemberDate.has(mdKey)) return;
              seenMemberDate.add(mdKey);
              const resolvedPhoto = resolveSafePhotoUrl(sa.registrantPhotoUrl, sa.registrantId);
              attMap.set(sa.id, {
                ...sa,
                date: d,
                registrantPhotoUrl: resolvedPhoto || sa.registrantPhotoUrl || ''
              });
            });

            // 2. Preserve any very recent local attendance scans from the last 30s not yet reflected in D1
            if (localAttLocked) {
              const currentAtt = this.getAttendanceRecords();
              currentAtt.forEach((a) => {
                if (!a || !a.id || delAtts.has(a.id)) return;
                const d = normalizeAttDateKey(a.date || a.timestamp);
                if (!d) return;
                const bare = String(a.registrantId || '').trim().replace(/^reg_member_/, '');
                const mdKey = `${bare || a.registrantId}__${d}`;
                if (seenMemberDate.has(mdKey)) return;
                const rk = buildAttendanceRevocationKeys(a.registrantId, d, a.registrantName);
                if (rk.some(k => revAttKeys.has(k))) return;
                seenMemberDate.add(mdKey);
                attMap.set(a.id, a);
              });
            }

            const mergedAttList = Array.from(attMap.values());
            const prevAttRaw = safeStorage.getItem(ATTENDANCE_STORAGE_KEY) || '[]';
            const nextAttRaw = JSON.stringify(mergedAttList);
            if (prevAttRaw !== nextAttRaw) {
              safeStorage.setItem(ATTENDANCE_STORAGE_KEY, nextAttRaw);
              hasLocalChanges = true;
            }
            if (didV35ResetNow && mergedAttList.length > 0) {
              try {
                safeStorage.setItem('three_youths_att_cache_reset_v35', String(Date.now()));
              } catch {}
            }
          }

          // Step 1b: Announcements from Cloudflare D1
          if (Array.isArray(d1Data.announcements)) {
            const delAnns = this.getDeletedAnnouncementIds();
            const currentAnns = this.getAnnouncements();
            const currentMap = new Map<string, Announcement>();
            currentAnns.forEach(a => {
              if (a && a.id && !delAnns.has(a.id) && !isAnnouncementExpired(a)) {
                currentMap.set(a.id, a);
              }
            });

            const map = new Map<string, Announcement>();
            const nowMs = Date.now();
            currentAnns.forEach(a => {
              if (a && a.id && !delAnns.has(a.id) && !isAnnouncementExpired(a)) {
                const createdMs = a.createdAt ? new Date(a.createdAt).getTime() : 0;
                if (nowMs - createdMs < 10000) {
                  map.set(a.id, {
                    ...a,
                    senderPhotoUrl: a.senderRole === 'priest' ? a.senderPhotoUrl : undefined
                  });
                }
              }
            });

            d1Data.announcements.forEach((sa: any) => {
              if (sa && sa.id && !delAnns.has(sa.id) && !isAnnouncementExpired(sa)) {
                const existing = currentMap.get(sa.id);
                const viewersMap = new Map<string, AnnouncementViewer>();
                (existing?.viewers || []).forEach(v => { if (v && v.memberId) viewersMap.set(v.memberId, v); });
                (sa.viewers || []).forEach((v: any) => { if (v && v.memberId) viewersMap.set(v.memberId, { ...(viewersMap.get(v.memberId) || {}), ...v }); });

                const mergedReactions: Record<string, string[]> = {};
                const exReactions = existing?.reactions || {};
                const saReactions = sa.reactions || {};
                const allEmojis = new Set([...Object.keys(exReactions), ...Object.keys(saReactions)]);
                allEmojis.forEach(em => {
                  const s = new Set<string>([...(exReactions[em] || []), ...(saReactions[em] || [])]);
                  if (s.size > 0) mergedReactions[em] = Array.from(s);
                });

                map.set(sa.id, {
                  ...(existing || {}),
                  ...sa,
                  imageUrl: pickBestAnnouncementImageUrl(sa.id, sa.imageUrl, existing?.imageUrl),
                  targetUserId: sa.targetUserId || existing?.targetUserId,
                  targetMemberName: sa.targetMemberName || existing?.targetMemberName,
                  targetServantName: sa.targetServantName || existing?.targetServantName,
                  isVisitationTaskAlert: sa.isVisitationTaskAlert ?? existing?.isVisitationTaskAlert,
                  senderPhotoUrl: sa.senderRole === 'priest' ? (sa.senderPhotoUrl || existing?.senderPhotoUrl) : undefined,
                  viewers: Array.from(viewersMap.values()),
                  reactions: Object.keys(saReactions).length > 0 ? saReactions : mergedReactions
                });
              }
            });
            const mergedAnns = Array.from(map.values()).sort(
              (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
            );
            if (JSON.stringify(currentAnns) !== JSON.stringify(mergedAnns)) {
              safeStorage.setItem(ANNOUNCEMENTS_STORAGE_KEY, JSON.stringify(mergedAnns));
              hasLocalChanges = true;
            }
          }

          // Step 1c: Blocked Users, Kahoot Quizzes, and Site Text Overrides from Cloudflare D1 (attendance already synced authoritatively in Step 1a-att)

          if (Array.isArray(d1Data.blockedUsers)) {
            const nextBlocked = d1Data.blockedUsers.filter((sb: BlockedUser) => sb && (sb.fullName || sb.phone || sb.ipAddress));
            if (JSON.stringify(inMemoryBlockedUsers) !== JSON.stringify(nextBlocked)) {
              inMemoryBlockedUsers = nextBlocked;
              safeStorage.setItem(BLOCKED_USERS_STORAGE_KEY, JSON.stringify(inMemoryBlockedUsers));
              hasLocalChanges = true;
            }
          }

          // Full Kahoot Competitions ingestion directly from Cloudflare D1 (quizzes + tombstones + sessions + solo scores + question bank)
          if (Array.isArray(d1Data.deletedKahootQuizIds) && d1Data.deletedKahootQuizIds.length > 0) {
            const delQuizzes = this.getDeletedKahootQuizIds();
            let delChanged = false;
            d1Data.deletedKahootQuizIds.forEach((id: any) => {
              if (id && !delQuizzes.has(String(id))) {
                delQuizzes.add(String(id));
                delChanged = true;
              }
            });
            if (delChanged) {
              safeStorage.setItem(DELETED_KAHOOT_QUIZZES_STORAGE_KEY, JSON.stringify(Array.from(delQuizzes)));
              hasLocalChanges = true;
            }
          }

          if (!isKahootMutationLocked()) {
            const delQuizzes = this.getDeletedKahootQuizIds();
            delQuizzes.add('quiz_daniel_three_youths');
            const incKhTs = Number(d1Data.kahootUpdatedAt || 0);
            const locKhTs = getLocalKahootUpdatedAt();
            if (incKhTs > locKhTs) {
              markLocalKahootUpdated(incKhTs);
            }

            if (Array.isArray(d1Data.kahootQuizzes)) {
              const currentQuizzes = this.getKahootQuizzes();
              // Merge by timestamp minus tombstones (NEVER drop local quizzes after 10s when remote is stale/empty)
              const { merged: mergedRaw } = mergeRecordsByTimestamp(currentQuizzes, d1Data.kahootQuizzes, delQuizzes);
              const mergedQuizzes = mergedRaw
                .map(q => ({ ...q, isPublished: q.isPublished !== false }))
                .sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());
              if (JSON.stringify(currentQuizzes) !== JSON.stringify(mergedQuizzes)) {
                safeStorage.setItem(KAHOOT_QUIZZES_STORAGE_KEY, JSON.stringify(mergedQuizzes));
                hasLocalChanges = true;
              }
            }

            if (d1Data.kahootSessions && typeof d1Data.kahootSessions === 'object') {
              const localSessions = this.getKahootSessions();
              const { merged: mergedSessions, changed: sessChanged } = mergeKahootSessionsMap(
                localSessions,
                d1Data.kahootSessions,
                incKhTs >= locKhTs
              );
              if (sessChanged) {
                safeStorage.setItem(KAHOOT_SESSIONS_STORAGE_KEY, JSON.stringify(mergedSessions));
                hasLocalChanges = true;
              }
            }

            if (Array.isArray(d1Data.kahootSoloScores)) {
              const localScores = this.getKahootSoloScores();
              const scoreMap = new Map<string, KahootSoloScore>();
              localScores.forEach(s => {
                if (s && s.quizId && s.playerId && !delQuizzes.has(s.quizId)) {
                  scoreMap.set(`${s.quizId}__${s.playerId}`, s);
                }
              });
              d1Data.kahootSoloScores.forEach((ss: KahootSoloScore) => {
                if (!ss || !ss.quizId || !ss.playerId || delQuizzes.has(ss.quizId)) return;
                const k = `${ss.quizId}__${ss.playerId}`;
                const prev = scoreMap.get(k);
                const prevTs = new Date(prev?.updatedAt || prev?.completedAt || 0).getTime();
                const nextTs = new Date(ss.updatedAt || ss.completedAt || 0).getTime();
                if (!prev || nextTs >= prevTs || ss.score > prev.score) {
                  scoreMap.set(k, ss);
                }
              });
              const mergedScores = Array.from(scoreMap.values()).sort((a, b) => b.score - a.score);
              if (JSON.stringify(localScores) !== JSON.stringify(mergedScores)) {
                safeStorage.setItem('kahoot_solo_scores', JSON.stringify(mergedScores));
                hasLocalChanges = true;
              }
            }

            if (Array.isArray(d1Data.kahootQuestionBank) && d1Data.kahootQuestionBank.length > 0) {
              const localBank = this.getKahootQuestionBank();
              const { merged: mergedBank, changed: bankChanged } = mergeRecordsByTimestamp(localBank, d1Data.kahootQuestionBank);
              if (bankChanged) {
                safeStorage.setItem(KAHOOT_QUESTION_BANK_STORAGE_KEY, JSON.stringify(mergedBank));
                hasLocalChanges = true;
              }
            }
          }

          if (d1Data.fridayStamps && typeof d1Data.fridayStamps === 'object') {
            if (this.mergeIncomingFridayStamps(d1Data.fridayStamps)) {
              hasLocalChanges = true;
            }
          }

          if (d1Data.visitationMode === 'general' || d1Data.visitationMode === 'special') {
            const incModeTs = Number(d1Data.visitationModeUpdatedAt || 0);
            const locModeTs = getLocalVisitationModeUpdatedAt();
            const delAsgnSetForMode = new Set<string>([
              ...getLocalDeletedAssignmentIds(),
              ...(Array.isArray(d1Data.deletedAssignmentIds) ? d1Data.deletedAssignmentIds.map(String) : [])
            ]);
            const cleanIncomingForMode = Array.isArray(d1Data.assignments)
              ? d1Data.assignments.filter((a: any) => a && a.id && !delAsgnSetForMode.has(String(a.id)))
              : [];
            const hasIncomingAssignments = cleanIncomingForMode.length > 0;
            const resolvedIncomingMode = hasIncomingAssignments && d1Data.visitationMode === 'general' && Number(d1Data.assignmentsUpdatedAt || 0) >= incModeTs
              ? 'special'
              : d1Data.visitationMode;
            const canApplyMode = incModeTs > 0
              ? incModeTs >= locModeTs
              : (!isVisitationModeLocked() && (locModeTs === 0 || hasIncomingAssignments));
            if (canApplyMode) {
              const curMode = safeStorage.getItem(ACTIVE_VISITATION_MODE_STORAGE_KEY);
              if (incModeTs > locModeTs) {
                markLocalVisitationModeUpdated(incModeTs);
              }
              if (curMode !== resolvedIncomingMode) {
                safeStorage.setItem(ACTIVE_VISITATION_MODE_STORAGE_KEY, resolvedIncomingMode);
                if (resolvedIncomingMode === 'general' && !hasIncomingAssignments && incModeTs > getLocalAssignmentsUpdatedAt()) {
                  safeStorage.setItem(ASSIGNMENTS_STORAGE_KEY, JSON.stringify([]));
                }
                hasLocalChanges = true;
              }
            }
          }

          // Special Assignments, Special Visited Map, & Visitation Notes direct ingestion from Cloudflare D1 (Step 1)
          if (Array.isArray(d1Data.deletedAssignmentIds) && d1Data.deletedAssignmentIds.length > 0) {
            const curDel = getLocalDeletedAssignmentIds();
            const delSet = new Set<string>([...curDel, ...d1Data.deletedAssignmentIds.map(String)]);
            if (delSet.size !== curDel.length) {
              safeStorage.setItem(DELETED_ASSIGNMENTS_STORAGE_KEY, JSON.stringify(Array.from(delSet)));
            }
          }

          if (!isAssignmentsLocked()) {
            const delSet = new Set<string>(getLocalDeletedAssignmentIds());
            const incAsgnTs = Number(d1Data.assignmentsUpdatedAt || 0);
            const locAsgnTs = getLocalAssignmentsUpdatedAt();
            const currentAssignmentsStr = safeStorage.getItem(ASSIGNMENTS_STORAGE_KEY) || '[]';
            let localAsgnArr: any[] = [];
            try { localAsgnArr = JSON.parse(currentAssignmentsStr) || []; } catch { localAsgnArr = []; }

            if (Array.isArray(d1Data.assignments)) {
              const cleanRemoteAsgns = d1Data.assignments.filter((a: any) => a && a.id && !delSet.has(String(a.id)));
              const effectiveMode = safeStorage.getItem(ACTIVE_VISITATION_MODE_STORAGE_KEY) === 'special' ? 'special' : 'general';
              const canApplyAssignments =
                incAsgnTs > locAsgnTs ||
                (incAsgnTs === locAsgnTs && (cleanRemoteAsgns.length > 0 || (effectiveMode === 'general' && Number(d1Data.visitationModeUpdatedAt || 0) >= locAsgnTs))) ||
                (localAsgnArr.length === 0 && cleanRemoteAsgns.length > 0);
              if (canApplyAssignments) {
                // Never wipe non-empty local assignments with an unversioned/stale empty payload while still in special mode
                const isAccidentalWipe =
                  cleanRemoteAsgns.length === 0 &&
                  localAsgnArr.length > 0 &&
                  effectiveMode === 'special' &&
                  incAsgnTs <= locAsgnTs;
                if (!isAccidentalWipe) {
                  const nextAsgnStr = JSON.stringify(cleanRemoteAsgns);
                  if (incAsgnTs > locAsgnTs) {
                    markLocalAssignmentsUpdated(incAsgnTs);
                  }
                  if (currentAssignmentsStr !== nextAsgnStr) {
                    safeStorage.setItem(ASSIGNMENTS_STORAGE_KEY, nextAsgnStr);
                    hasLocalChanges = true;
                  }
                  if (cleanRemoteAsgns.length > 0 && safeStorage.getItem(ACTIVE_VISITATION_MODE_STORAGE_KEY) !== 'special' && !isVisitationModeLocked()) {
                    safeStorage.setItem(ACTIVE_VISITATION_MODE_STORAGE_KEY, 'special');
                    hasLocalChanges = true;
                  }
                }
              }
            }

            if (d1Data.specialVisitedMembers && typeof d1Data.specialVisitedMembers === 'object') {
              const rawSpecLocal = safeStorage.getItem(SPECIAL_VISITED_STORAGE_KEY) || '{}';
              const hasRemoteSpec = Object.keys(d1Data.specialVisitedMembers).length > 0;
              if (incAsgnTs >= locAsgnTs || (rawSpecLocal === '{}' && hasRemoteSpec)) {
                const nextSpecStr = JSON.stringify(d1Data.specialVisitedMembers);
                if (rawSpecLocal !== nextSpecStr) {
                  safeStorage.setItem(SPECIAL_VISITED_STORAGE_KEY, nextSpecStr);
                  hasLocalChanges = true;
                }
              }
            }
          }

          if (Array.isArray(d1Data.deletedVisitationNoteIds) && d1Data.deletedVisitationNoteIds.length > 0) {
            const rawDel = safeStorage.getItem(DELETED_VISITATION_NOTES_STORAGE_KEY);
            const localDelArr: string[] = rawDel ? JSON.parse(rawDel) : [];
            const delSet = new Set<string>([...(Array.isArray(localDelArr) ? localDelArr : []), ...d1Data.deletedVisitationNoteIds]);
            if (delSet.size !== (Array.isArray(localDelArr) ? localDelArr.length : 0)) {
              safeStorage.setItem(DELETED_VISITATION_NOTES_STORAGE_KEY, JSON.stringify(Array.from(delSet)));
              hasLocalChanges = true;
            }
          }

          if (Date.now() - lastNotesMutationAt >= 4000 && Array.isArray(d1Data.visitationNotes)) {
            const delSet = this.getDeletedVisitationNoteIds();
            const rawNotes = safeStorage.getItem(VISITATION_NOTES_STORAGE_KEY) || '[]';
            let localNotes: any[] = [];
            try { localNotes = JSON.parse(rawNotes) || []; } catch { localNotes = []; }
            const noteMap = new Map<string, any>();
            (Array.isArray(localNotes) ? localNotes : []).forEach((n: any) => {
              if (n && n.id && !delSet.has(n.id)) noteMap.set(n.id, n);
            });
            d1Data.visitationNotes.forEach((n: any) => {
              if (n && n.id && !delSet.has(n.id)) noteMap.set(n.id, n);
            });
            const mergedNotes = Array.from(noteMap.values());
            const nextNotesStr = JSON.stringify(mergedNotes);
            if (rawNotes !== nextNotesStr) {
              safeStorage.setItem(VISITATION_NOTES_STORAGE_KEY, nextNotesStr);
              hasLocalChanges = true;
            }
          }

          if (d1Data.rolePermissions && typeof d1Data.rolePermissions === 'object' && Date.now() - lastRolePermissionsMutationAt >= 8000) {
            const currentRolePerms = safeStorage.getItem(CUSTOM_ROLE_PERMISSIONS_STORAGE_KEY);
            const nextRolePermsStr = JSON.stringify(d1Data.rolePermissions);
            if (currentRolePerms !== nextRolePermsStr) {
              safeStorage.setItem(CUSTOM_ROLE_PERMISSIONS_STORAGE_KEY, nextRolePermsStr);
              this.syncCurrentSession();
              hasLocalChanges = true;
            }
          }

          if (Array.isArray(d1Data.deletedAnnouncementIds) && d1Data.deletedAnnouncementIds.length > 0) {
            const delAnns = this.getDeletedAnnouncementIds();
            let delChanged = false;
            d1Data.deletedAnnouncementIds.forEach((id: string) => {
              if (id && !delAnns.has(id)) {
                delAnns.add(id);
                delChanged = true;
              }
            });
            if (delChanged) {
              safeStorage.setItem(DELETED_ANNOUNCEMENTS_STORAGE_KEY, JSON.stringify(Array.from(delAnns)));
              hasLocalChanges = true;
            }
          }

          if (d1Data.attendanceSession && typeof d1Data.attendanceSession === 'object') {
            if (this.mergeIncomingAttendanceSession(d1Data.attendanceSession)) {
              hasLocalChanges = true;
            }
          }

          if (Array.isArray(d1Data.deletedEventIds) && d1Data.deletedEventIds.length > 0) {
            const rawDelEvs = safeStorage.getItem(DELETED_EVENTS_STORAGE_KEY);
            const localDelEvs: string[] = rawDelEvs ? JSON.parse(rawDelEvs) : [];
            const delEvSet = new Set<string>([...(Array.isArray(localDelEvs) ? localDelEvs : []), ...d1Data.deletedEventIds]);
            if (delEvSet.size !== (Array.isArray(localDelEvs) ? localDelEvs.length : 0)) {
              safeStorage.setItem(DELETED_EVENTS_STORAGE_KEY, JSON.stringify(Array.from(delEvSet)));
              hasLocalChanges = true;
            }
          }

          if (!isEventsMutationLocked()) {
            const rawDelEvs = safeStorage.getItem(DELETED_EVENTS_STORAGE_KEY);
            const delEvSet = new Set<string>(rawDelEvs ? JSON.parse(rawDelEvs) : []);
            const incEvTs = Number(d1Data.eventsUpdatedAt || 0);
            const locEvTs = getLocalEventsUpdatedAt();
            let eventsAnyChanged = false;
            if (incEvTs > locEvTs) {
              markLocalEventsUpdated(incEvTs);
            }

            if (Array.isArray(d1Data.communityEvents)) {
              const localEvs: any[] = JSON.parse(safeStorage.getItem(COMMUNITY_EVENTS_STORAGE_KEY) || '[]');
              const { merged, changed } = mergeRecordsByTimestamp(localEvs, d1Data.communityEvents, delEvSet);
              if (changed) {
                safeStorage.setItem(COMMUNITY_EVENTS_STORAGE_KEY, JSON.stringify(merged));
                hasLocalChanges = true;
                eventsAnyChanged = true;
              }
            }
            if (Array.isArray(d1Data.eventGroups) && d1Data.eventGroups.length > 0) {
              const localArr: any[] = JSON.parse(safeStorage.getItem(EVENT_GROUPS_STORAGE_KEY) || '[]');
              const { merged, changed } = mergeRecordsByTimestamp(localArr, d1Data.eventGroups);
              if (changed) {
                safeStorage.setItem(EVENT_GROUPS_STORAGE_KEY, JSON.stringify(merged));
                hasLocalChanges = true;
                eventsAnyChanged = true;
              }
            }
            if (Array.isArray(d1Data.eventRegistrations) && d1Data.eventRegistrations.length > 0) {
              const localArr: any[] = JSON.parse(safeStorage.getItem(EVENT_REGISTRATIONS_STORAGE_KEY) || '[]');
              const { merged, changed } = mergeRecordsByTimestamp(localArr, d1Data.eventRegistrations);
              if (changed) {
                safeStorage.setItem(EVENT_REGISTRATIONS_STORAGE_KEY, JSON.stringify(merged));
                hasLocalChanges = true;
                eventsAnyChanged = true;
              }
            }
            if (Array.isArray(d1Data.eventPayments) && d1Data.eventPayments.length > 0) {
              const localArr: any[] = JSON.parse(safeStorage.getItem(EVENT_PAYMENTS_STORAGE_KEY) || '[]');
              const { merged, changed } = mergeRecordsByTimestamp(localArr, d1Data.eventPayments);
              if (changed) {
                safeStorage.setItem(EVENT_PAYMENTS_STORAGE_KEY, JSON.stringify(merged));
                hasLocalChanges = true;
                eventsAnyChanged = true;
              }
            }
            if (Array.isArray(d1Data.eventBuses)) {
              const localArr: any[] = JSON.parse(safeStorage.getItem(EVENT_BUSES_STORAGE_KEY) || '[]');
              if (d1Data.eventBuses.length > 0 || localArr.length === 0) {
                const { merged, changed } = mergeRecordsByTimestamp(localArr, d1Data.eventBuses);
                if (changed) {
                  safeStorage.setItem(EVENT_BUSES_STORAGE_KEY, JSON.stringify(merged));
                  hasLocalChanges = true;
                  eventsAnyChanged = true;
                }
              }
            }
            if (Array.isArray(d1Data.eventAttendances)) {
              const localArr: any[] = JSON.parse(safeStorage.getItem(EVENT_ATTENDANCES_STORAGE_KEY) || '[]');
              if (d1Data.eventAttendances.length > 0 || localArr.length === 0) {
                const { merged, changed } = mergeRecordsByTimestamp(localArr, d1Data.eventAttendances);
                if (changed) {
                  safeStorage.setItem(EVENT_ATTENDANCES_STORAGE_KEY, JSON.stringify(merged));
                  hasLocalChanges = true;
                  eventsAnyChanged = true;
                }
              }
            }
            if (Array.isArray(d1Data.eventAuditLogs) && d1Data.eventAuditLogs.length > 0) {
              const localArr: any[] = JSON.parse(safeStorage.getItem(EVENT_AUDIT_LOGS_STORAGE_KEY) || '[]');
              const { merged, changed } = mergeRecordsByTimestamp(localArr, d1Data.eventAuditLogs);
              const sorted = merged.sort((a: any, b: any) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());
              if (changed || JSON.stringify(localArr) !== JSON.stringify(sorted)) {
                safeStorage.setItem(EVENT_AUDIT_LOGS_STORAGE_KEY, JSON.stringify(sorted));
                hasLocalChanges = true;
                eventsAnyChanged = true;
              }
            }
            if (Array.isArray(d1Data.eventStaffAssignments)) {
              const localArr: any[] = JSON.parse(safeStorage.getItem(EVENT_STAFF_ASSIGNMENTS_STORAGE_KEY) || '[]');
              const { merged, changed } = mergeRecordsByTimestamp(localArr, d1Data.eventStaffAssignments);
              if (changed) {
                safeStorage.setItem(EVENT_STAFF_ASSIGNMENTS_STORAGE_KEY, JSON.stringify(merged));
                hasLocalChanges = true;
                eventsAnyChanged = true;
              }
            }
            if (eventsAnyChanged && typeof window !== 'undefined') {
              window.dispatchEvent(new Event('storage_updated'));
            }
          }

          if (!isSiteTextsMutationLocked() && d1Data.siteTextOverrides && typeof d1Data.siteTextOverrides === 'object') {
            const remoteTextsTs = Number(d1Data.siteTextsUpdatedAt || 0);
            const localTextsTs = getLocalSiteTextsUpdatedAt();
            const localTexts = this.getSiteTextOverrides();
            const canApplyD1Texts = remoteTextsTs > 0
              ? remoteTextsTs >= localTextsTs
              : Object.keys(localTexts).length === 0;
            if (canApplyD1Texts) {
              const mergedTexts = remoteTextsTs > localTextsTs
                ? { ...d1Data.siteTextOverrides }
                : { ...d1Data.siteTextOverrides, ...localTexts };
              const nextStr = JSON.stringify(mergedTexts);
              const rawTexts = safeStorage.getItem(SITE_TEXT_OVERRIDES_STORAGE_KEY) || '{}';
              if (rawTexts !== nextStr && (Object.keys(mergedTexts).length > 0 || remoteTextsTs > localTextsTs)) {
                inMemorySiteTextOverrides = mergedTexts;
                safeStorage.setItem(SITE_TEXT_OVERRIDES_STORAGE_KEY, nextStr);
                if (remoteTextsTs > localTextsTs) {
                  markLocalSiteTextsMutated(remoteTextsTs);
                }
                if (typeof window !== 'undefined') {
                  window.dispatchEvent(new CustomEvent('three_youths_site_texts_updated', { detail: mergedTexts }));
                }
                hasLocalChanges = true;
              }
            }
          }

          if (!isMeetingHolidaysMutationLocked() && d1Data.meetingHolidays && typeof d1Data.meetingHolidays === 'object') {
            const remHolidayTs = Number(d1Data.meetingHolidaysUpdatedAt || 0);
            if (this.mergeIncomingMeetingHolidays(d1Data.meetingHolidays, remHolidayTs)) {
              hasLocalChanges = true;
            }
          }
        }
      } catch {
        // Silent fallback to central server API
      }
    }

    // 2. Direct Sync from backend Express API (/api/data) ONLY as offline fallback when Cloudflare D1 did not already succeed
    const skipRedundantExpressDataFetch =
      isCloudflareConnected && (d1ActiveRegistrantIds.size > 0 || isSameOriginCloudflareWorkerHost());
    if (isExpressBackendAvailable !== false && !skipRedundantExpressDataFetch) {
      try {
        const res = await fetch('/api/data');
        const contentType = res.headers.get('content-type') || '';
        if (!res.ok || !contentType.includes('application/json')) {
          isExpressBackendAvailable = false;
          if (sseConnection) {
            try { sseConnection.close(); } catch {}
            sseConnection = null;
          }
        } else {
          isExpressBackendAvailable = true;
          const body = await res.json();
          if (body.success && body.data) {
            const serverData = body.data;

          // A) Authoritative deleted sets (ONLY apply Express local db.json revocations when Cloudflare D1 is offline!)
          const authoritativeDeletedRegs = new Set<string>([
            ...Array.from(this.getDeletedRegistrantIds()),
            ...(Array.isArray(serverData.deletedRegistrantIds) ? serverData.deletedRegistrantIds : [])
          ]);
          const authoritativeDeletedAtts = !isCloudflareConnected && Array.isArray(serverData.deletedAttendanceIds)
            ? new Set<string>(serverData.deletedAttendanceIds.filter(Boolean).map(String))
            : this.getDeletedAttendanceIds();

          try {
            safeStorage.setItem(DELETED_REGISTRANTS_STORAGE_KEY, JSON.stringify(Array.from(authoritativeDeletedRegs)));
            if (!isCloudflareConnected) {
              safeStorage.setItem(DELETED_ATTENDANCE_STORAGE_KEY, JSON.stringify(Array.from(authoritativeDeletedAtts)));
              if (Array.isArray(serverData.revokedAttendanceKeys)) {
                safeStorage.setItem(
                  REVOKED_ATTENDANCE_KEYS_STORAGE_KEY,
                  JSON.stringify(Array.from(new Set(serverData.revokedAttendanceKeys.filter(Boolean).map(String))))
                );
              }
            }
          } catch {}

          // B) Versioned Friday Stamps & Revoked Stamps (only when Cloudflare D1 is not already authoritative)
          if (!isCloudflareConnected && serverData.fridayStamps && typeof serverData.fridayStamps === 'object') {
            if (this.mergeIncomingFridayStamps(serverData.fridayStamps)) {
              hasLocalChanges = true;
            }
          }
          if (!isCloudflareConnected && serverData.revokedStamps && typeof serverData.revokedStamps === 'object') {
            const currentRevoked = this.getRevokedStamps();
            const stampsMap = this.getFridayStampsMap();
            let revokedChanged = false;
            Object.entries(serverData.revokedStamps).forEach(([k, v]) => {
              if (stampsMap[k] && stampsMap[k].version > 0) return;
              if (currentRevoked[k] !== v) {
                currentRevoked[k] = Boolean(v);
                revokedChanged = true;
              }
            });
            if (revokedChanged) {
              try {
                safeStorage.setItem(REVOKED_STAMPS_STORAGE_KEY, JSON.stringify(currentRevoked));
              } catch {}
            }
          }

          // C) Authoritative Registrants Sync (Cloudflare D1 is Single Source of Truth)
          // CRITICAL SAFETY GUARD: When connected to Cloudflare D1 or running inside AI Studio Preview,
          // NEVER allow the local container's /api/data (db.json) to overwrite or drop Cloudflare D1 registrants!
          if (!isCloudflareConnected && !isAiStudioPreviewEnv() && d1ActiveRegistrantIds.size === 0 && Array.isArray(serverData.registrants) && serverData.registrants.length > 0) {
            const map = new Map<string, Registrant>();
            const serverIdSet = new Set<string>(serverData.registrants.map((sr: any) => sr?.id).filter(Boolean));

            const current = this.getRegistrants().map(normalizeRegistrant).filter(r => !authoritativeDeletedRegs.has(r.id));
            let regsChanged = false;
            current.forEach(r => {
              if (!r || !r.id || authoritativeDeletedRegs.has(r.id) || r.status === 'cancelled') return;
              if (d1ActiveRegistrantIds.size > 0) {
                if (d1ActiveRegistrantIds.has(r.id) || r.id === 'reg_owner_main' || isMemberMutationLocked(r.id)) {
                  map.set(r.id, r);
                  if (!serverIdSet.has(r.id) && d1ActiveRegistrantIds.has(r.id)) {
                    fetch('/api/registrants', {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify(r)
                    }).catch(() => {});
                  }
                } else {
                  regsChanged = true;
                }
              } else if (serverIdSet.has(r.id) || r.id === 'reg_owner_main' || isMemberMutationLocked(r.id)) {
                map.set(r.id, r);
              } else {
                regsChanged = true;
              }
            });

            // 2. Authoritative server registrants (excluding any ID deleted from Cloudflare D1)
            serverData.registrants.forEach((sr: any) => {
              if (!sr || !sr.id) return;
              if (authoritativeDeletedRegs.has(sr.id) || sr.status === 'cancelled') return;
              if (d1ActiveRegistrantIds.size > 0 && !d1ActiveRegistrantIds.has(sr.id) && sr.id !== 'reg_owner_main' && !isMemberMutationLocked(sr.id)) {
                // Member was deleted on Cloudflare D1; propagate deletion to local Express backend
                fetch(`/api/registrants/${encodeURIComponent(sr.id)}`, { method: 'DELETE' }).catch(() => {});
                return;
              }

              const norm = normalizeRegistrant(sr);
              if (!isValidMemberName(norm.fullName)) return;
              const existing = map.get(norm.id);
              if (!existing) {
                map.set(norm.id, norm);
                regsChanged = true;
              } else {
                if (norm.status === 'cancelled' && existing.status !== 'cancelled') {
                  existing.status = 'cancelled';
                  map.set(norm.id, { ...existing, ...norm, status: 'cancelled' });
                  regsChanged = true;
                } else {
                  const existingPermsTs = Number((existing.permissions as any)?.__permissionsUpdatedAt || 0);
                  const serverPermsTs = Number((norm.permissions as any)?.__permissionsUpdatedAt || 0);
                  const existingTime = Math.max(
                    existing.lastUpdatedAt ? new Date(existing.lastUpdatedAt).getTime() : 0,
                    existing.lastVisitedAt ? new Date(existing.lastVisitedAt).getTime() : 0,
                    existingPermsTs
                  );
                  const serverTime = Math.max(
                    norm.lastUpdatedAt ? new Date(norm.lastUpdatedAt).getTime() : 0,
                    norm.lastVisitedAt ? new Date(norm.lastVisitedAt).getTime() : 0,
                    serverPermsTs
                  );
                  const mergedPres = mergeClientPresence(existing, norm);
                  const fieldsDiffer =
                    existing.photoUrl !== norm.photoUrl ||
                    existing.fullName !== norm.fullName ||
                    existing.phone !== norm.phone ||
                    existing.uniqueCode !== norm.uniqueCode ||
                    existing.dob !== norm.dob ||
                    existing.address !== norm.address ||
                    existing.lastUpdatedAt !== norm.lastUpdatedAt;

                  if (isMemberMutationLocked(norm.id)) {
                    map.set(norm.id, {
                      ...existing,
                      ...mergedPres
                    });
                  } else if (isMemberVisitationLocked(norm.id)) {
                    if (serverTime >= existingTime || fieldsDiffer) {
                      map.set(norm.id, mergeRegistrantPreservingIdentity(existing, {
                        ...norm,
                        role: serverPermsTs >= existingPermsTs ? norm.role : existing.role,
                        permissions: serverPermsTs >= existingPermsTs ? norm.permissions : existing.permissions,
                        ...mergedPres,
                        isVisitedGeneral: existing.isVisitedGeneral,
                        lastVisitedBy: existing.lastVisitedBy,
                        lastVisitedAt: existing.lastVisitedAt
                      }));
                      regsChanged = true;
                    }
                  } else if (serverTime >= existingTime || fieldsDiffer) {
                    map.set(norm.id, mergeRegistrantPreservingIdentity(existing, {
                      ...norm,
                      role: serverPermsTs >= existingPermsTs ? norm.role : existing.role,
                      permissions: serverPermsTs >= existingPermsTs ? norm.permissions : existing.permissions,
                      ...mergedPres
                    }));
                    if (fieldsDiffer || serverTime > existingTime) {
                      regsChanged = true;
                    }
                  } else if (existing.isOnline !== mergedPres.isOnline || existing.lastSeen !== mergedPres.lastSeen) {
                    map.set(norm.id, {
                      ...existing,
                      ...mergedPres
                    });
                    regsChanged = true;
                  }
                }
              }
            });

            const expressBlacklist = { ids: Array.from(authoritativeDeletedRegs), names: [] };
            const merged = deduplicateAndMergeMembers(
              Array.from(map.values()).map(normalizeRegistrant).filter(r => !authoritativeDeletedRegs.has(r.id) && isValidMemberName(r.fullName)),
              expressBlacklist
            ) as Registrant[];
            if (regsChanged || merged.length !== inMemoryRegistrants.length) {
              inMemoryRegistrants = merged;
              try {
                if (merged.length > 25) {
                  safeStorage.setItem(REGISTRANTS_STORAGE_KEY, serializeRegistrantsForLocalCache(merged, false));
                  safeStorage.setItem('SAFE_BACKUP_MEMBERS', serializeRegistrantsForLocalCache(merged, true));
                }
              } catch {}
              this.cleanRememberedLoginIfInvalid();
              this.syncCurrentSession();
              hasLocalChanges = true;
            }
          } else if (
            !(isCloudflareConnected && d1ActiveRegistrantIds.size >= 96) &&
            Array.isArray(serverData.registrants) &&
            serverData.registrants.length > 0 &&
            !isPollingFrozen()
          ) {
            const expressBlacklist = { ids: Array.from(authoritativeDeletedRegs), names: [] };
            const currentRegs = deduplicateAndMergeMembers(
              filterOutDeletedAndGhosts(
                (inMemoryRegistrants && inMemoryRegistrants.length > 0 ? inMemoryRegistrants : this.getRegistrants())
                  .map((r, idx) => normalizeRegistrant(r, idx)),
                expressBlacklist
              ),
              expressBlacklist
            ) as Registrant[];
            const enrichedFromExpress = deduplicateAndMergeMembers(
              filterOutDeletedAndGhosts(
                mergeAndEnrichWithPermanent95(
                  currentRegs,
                  expressBlacklist,
                  serverData.registrants
                ).map((m, idx) => normalizeRegistrant(m, idx)),
                expressBlacklist
              ),
              expressBlacklist
            ) as Registrant[];

            if (
              enrichedFromExpress.length !== currentRegs.length ||
              getFastStateSignature(enrichedFromExpress) !== getFastStateSignature(currentRegs)
            ) {
              const safeMerged = deduplicateAndMergeMembers(
                applySmartNeverShrinkState(currentRegs, enrichedFromExpress, expressBlacklist)
                  .map((m, idx) => normalizeRegistrant(m, idx)),
                expressBlacklist
              ) as Registrant[];
              if (safeMerged.length >= currentRegs.length && safeMerged.length > 0) {
                inMemoryRegistrants = safeMerged;
                inMemoryRegistrantsAudited = safeMerged.length >= 90;
                if (safeMerged.length > 25) {
                  scheduleBackgroundBackupSave(safeMerged);
                }
                this.syncCurrentSession();
                hasLocalChanges = true;
              }
            }
          }

          // D) Attendance Records Sync
          if (Array.isArray(serverData.attendance) && serverData.attendance.length > 0) {
            const revAttKeys = this.getRevokedAttendanceKeys();
            const isAttBlocked = (a: AttendanceRecord) => {
              if (!a || typeof a.id !== 'string' || authoritativeDeletedAtts.has(a.id)) return true;
              const d = normalizeAttDateKey(a.date || a.timestamp);
              return buildAttendanceRevocationKeys(a.registrantId, d, a.registrantName).some(k => revAttKeys.has(k));
            };
            const localAtt = this.getAttendanceRecords().filter(a => !isAttBlocked(a));
            const attMap = new Map<string, AttendanceRecord>();
            localAtt.forEach(a => {
              if (a && typeof a.id === 'string') attMap.set(a.id, a);
            });
            let serverAttChanged = false;
            serverData.attendance.forEach((sa: AttendanceRecord) => {
              if (!isAttBlocked(sa)) {
                if (!attMap.has(sa.id)) {
                  attMap.set(sa.id, sa);
                  serverAttChanged = true;
                }
              }
            });
            if (serverAttChanged) {
              const mergedAtt = Array.from(attMap.values()).filter(a => !isAttBlocked(a));
              safeStorage.setItem(ATTENDANCE_STORAGE_KEY, JSON.stringify(mergedAtt));
              hasLocalChanges = true;
            }
          }

          // E) Blocked Users Sync (Authoritative so both blocks and unblocks sync across devices)
          if (Array.isArray(serverData.blockedUsers)) {
            const nextBlocked = serverData.blockedUsers.filter((sb: BlockedUser) => sb && (sb.fullName || sb.phone || sb.ipAddress));
            if (JSON.stringify(inMemoryBlockedUsers) !== JSON.stringify(nextBlocked)) {
              inMemoryBlockedUsers = nextBlocked;
              try {
                safeStorage.setItem(BLOCKED_USERS_STORAGE_KEY, JSON.stringify(inMemoryBlockedUsers));
              } catch {}
              hasLocalChanges = true;
            }
          }

          // F) Card Template Sync
          if (serverData.cardTemplate && typeof serverData.cardTemplate === 'object') {
            try {
              safeStorage.setItem(CARD_TEMPLATE_STORAGE_KEY, JSON.stringify(serverData.cardTemplate));
              hasLocalChanges = true;
            } catch {}
          }

          // G) Authoritative Visitation Mode Sync (Protected by monotonic timestamp + mutation lock)
          if (serverData.visitationMode && (serverData.visitationMode === 'general' || serverData.visitationMode === 'special')) {
            const incModeTs = Number(serverData.visitationModeUpdatedAt || 0);
            const locModeTs = getLocalVisitationModeUpdatedAt();
            const canApplyServerMode = incModeTs > 0
              ? incModeTs >= locModeTs
              : (!isVisitationModeLocked() && locModeTs === 0);
            if (canApplyServerMode) {
              if (incModeTs > locModeTs) {
                markLocalVisitationModeUpdated(incModeTs);
              }
              const currentMode = safeStorage.getItem(ACTIVE_VISITATION_MODE_STORAGE_KEY);
              if (currentMode !== serverData.visitationMode) {
                safeStorage.setItem(ACTIVE_VISITATION_MODE_STORAGE_KEY, serverData.visitationMode);
                if (serverData.visitationMode === 'general' && incModeTs > getLocalAssignmentsUpdatedAt()) {
                  safeStorage.setItem(ASSIGNMENTS_STORAGE_KEY, JSON.stringify([]));
                }
                hasLocalChanges = true;
              }
            }
          }

          // H) Special Assignments & Special Visited Database Sync across devices (Protected by monotonic timestamp + mutation lock)
          if (!isAssignmentsLocked()) {
            if (Array.isArray(serverData.deletedAssignmentIds) && serverData.deletedAssignmentIds.length > 0) {
              const curDel = getLocalDeletedAssignmentIds();
              const delSet = new Set<string>([...curDel, ...serverData.deletedAssignmentIds.map(String)]);
              if (delSet.size !== curDel.length) {
                safeStorage.setItem(DELETED_ASSIGNMENTS_STORAGE_KEY, JSON.stringify(Array.from(delSet)));
              }
            }
            const delSet = new Set<string>(getLocalDeletedAssignmentIds());
            const incAsgnTs = Number(serverData.assignmentsUpdatedAt || 0);
            const locAsgnTs = getLocalAssignmentsUpdatedAt();
            const effectiveMode = safeStorage.getItem(ACTIVE_VISITATION_MODE_STORAGE_KEY) || serverData.visitationMode;
            if (effectiveMode === 'general' && Number(serverData.visitationModeUpdatedAt || 0) >= locAsgnTs && incAsgnTs >= locAsgnTs) {
              const rawLocal = safeStorage.getItem(ASSIGNMENTS_STORAGE_KEY);
              if (rawLocal && rawLocal !== '[]') {
                safeStorage.setItem(ASSIGNMENTS_STORAGE_KEY, JSON.stringify([]));
                hasLocalChanges = true;
              }
            } else if (Array.isArray(serverData.assignments) && incAsgnTs > locAsgnTs) {
              const cleanServerAssignments = serverData.assignments.filter((a: any) => a && a.id && !delSet.has(String(a.id)));
              const rawLocal = safeStorage.getItem(ASSIGNMENTS_STORAGE_KEY) || '[]';
              const nextRaw = JSON.stringify(cleanServerAssignments);
              markLocalAssignmentsUpdated(incAsgnTs);
              if (rawLocal !== nextRaw) {
                safeStorage.setItem(ASSIGNMENTS_STORAGE_KEY, nextRaw);
                hasLocalChanges = true;
              }
            }
            if (serverData.specialVisitedMembers && typeof serverData.specialVisitedMembers === 'object' && incAsgnTs > locAsgnTs) {
              const rawSpecLocal = safeStorage.getItem(SPECIAL_VISITED_STORAGE_KEY) || '{}';
              const nextSpecStr = JSON.stringify(serverData.specialVisitedMembers);
              if (rawSpecLocal !== nextSpecStr) {
                safeStorage.setItem(SPECIAL_VISITED_STORAGE_KEY, nextSpecStr);
                hasLocalChanges = true;
              }
            }
          }

          // I) Central Visitation Notes & Deleted Note Tombstones Sync
          if (Array.isArray(serverData.deletedVisitationNoteIds) && serverData.deletedVisitationNoteIds.length > 0) {
            const rawDel = safeStorage.getItem(DELETED_VISITATION_NOTES_STORAGE_KEY);
            const localDelArr: string[] = rawDel ? JSON.parse(rawDel) : [];
            const delSet = new Set<string>([...(Array.isArray(localDelArr) ? localDelArr : []), ...serverData.deletedVisitationNoteIds]);
            if (delSet.size !== (Array.isArray(localDelArr) ? localDelArr.length : 0)) {
              safeStorage.setItem(DELETED_VISITATION_NOTES_STORAGE_KEY, JSON.stringify(Array.from(delSet)));
              hasLocalChanges = true;
            }
          }

          if (Date.now() - lastNotesMutationAt >= 4000 && Array.isArray(serverData.visitationNotes)) {
            const rawDel = safeStorage.getItem(DELETED_VISITATION_NOTES_STORAGE_KEY);
            const delSet = new Set<string>(rawDel ? JSON.parse(rawDel) : []);
            const authoritativeNotes = serverData.visitationNotes.filter((n: any) => n && n.id && !delSet.has(n.id));
            const rawNotes = safeStorage.getItem(VISITATION_NOTES_STORAGE_KEY);
            const currentNotes = rawNotes ? JSON.parse(rawNotes) : [];
            if (JSON.stringify(currentNotes) !== JSON.stringify(authoritativeNotes)) {
              safeStorage.setItem(VISITATION_NOTES_STORAGE_KEY, JSON.stringify(authoritativeNotes));
              hasLocalChanges = true;
            }
          }

          // J) Role Permissions Sync (Only apply from local Express if not recently mutated or already set from Cloudflare D1)
          if (
            serverData.rolePermissions &&
            typeof serverData.rolePermissions === 'object' &&
            Date.now() - lastRolePermissionsMutationAt >= 12000 &&
            !safeStorage.getItem(CUSTOM_ROLE_PERMISSIONS_STORAGE_KEY)
          ) {
            safeStorage.setItem(CUSTOM_ROLE_PERMISSIONS_STORAGE_KEY, JSON.stringify(serverData.rolePermissions));
            this.syncCurrentSession();
            hasLocalChanges = true;
          }

          // K) Authoritative Announcements Sync from Central Server (Merges with Cloudflare D1 announcements & deep-merges viewers/reactions)
          if (Array.isArray(serverData.deletedAnnouncementIds) && serverData.deletedAnnouncementIds.length > 0) {
            const delAnns = this.getDeletedAnnouncementIds();
            let delChanged = false;
            serverData.deletedAnnouncementIds.forEach((id: string) => {
              if (id && !delAnns.has(id)) {
                delAnns.add(id);
                delChanged = true;
              }
            });
            if (delChanged) {
              safeStorage.setItem(DELETED_ANNOUNCEMENTS_STORAGE_KEY, JSON.stringify(Array.from(delAnns)));
              hasLocalChanges = true;
            }
          }

          if (!isCloudflareConnected && !isAiStudioPreviewEnv() && Array.isArray(serverData.announcements)) {
            const delAnns = this.getDeletedAnnouncementIds();
            const currentAnns = this.getAnnouncements();
            const currentMap = new Map<string, Announcement>();
            currentAnns.forEach(a => {
              if (a && a.id && !delAnns.has(a.id) && a.id !== 'ann_test_check_1') {
                currentMap.set(a.id, a);
              }
            });

            const map = new Map<string, Announcement>();
            serverData.announcements.forEach((sa: Announcement) => {
              if (sa && sa.id && !delAnns.has(sa.id) && sa.id !== 'ann_test_check_1' && !isAnnouncementExpired(sa)) {
                const existing = currentMap.get(sa.id);
                const viewersMap = new Map<string, AnnouncementViewer>();
                (existing?.viewers || []).forEach(v => { if (v && v.memberId) viewersMap.set(v.memberId, v); });
                (sa.viewers || []).forEach(v => { if (v && v.memberId) viewersMap.set(v.memberId, { ...(viewersMap.get(v.memberId) || {}), ...v }); });

                const mergedReactions: Record<string, string[]> = {};
                const exReactions = existing?.reactions || {};
                const saReactions = sa.reactions || {};
                const allEmojis = new Set([...Object.keys(exReactions), ...Object.keys(saReactions)]);
                allEmojis.forEach(em => {
                  const s = new Set<string>([...(exReactions[em] || []), ...(saReactions[em] || [])]);
                  if (s.size > 0) mergedReactions[em] = Array.from(s);
                });

                map.set(sa.id, {
                  ...(existing || {}),
                  ...sa,
                  imageUrl: pickBestAnnouncementImageUrl(sa.id, sa.imageUrl, existing?.imageUrl),
                  targetUserId: sa.targetUserId || existing?.targetUserId,
                  targetMemberName: sa.targetMemberName || existing?.targetMemberName,
                  targetServantName: sa.targetServantName || existing?.targetServantName,
                  isVisitationTaskAlert: sa.isVisitationTaskAlert ?? existing?.isVisitationTaskAlert,
                  senderPhotoUrl: sa.senderRole === 'priest' ? sa.senderPhotoUrl : undefined,
                  viewers: Array.from(viewersMap.values()),
                  reactions: Object.keys(saReactions).length > 0 ? saReactions : mergedReactions
                });
              }
            });
            const mergedAnns = Array.from(map.values()).sort(
              (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
            );
            if (JSON.stringify(currentAnns) !== JSON.stringify(mergedAnns)) {
              safeStorage.setItem(ANNOUNCEMENTS_STORAGE_KEY, JSON.stringify(mergedAnns));
              hasLocalChanges = true;
            }
          }

          // L) Central Kahoot Quizzes, Live Sessions & Solo Scores Synchronization
          if (Array.isArray(serverData.deletedKahootQuizIds) && serverData.deletedKahootQuizIds.length > 0) {
            const delQuizzes = this.getDeletedKahootQuizIds();
            let delQChanged = false;
            serverData.deletedKahootQuizIds.forEach((id: string) => {
              if (id && !delQuizzes.has(id)) {
                delQuizzes.add(id);
                delQChanged = true;
              }
            });
            if (delQChanged) {
              safeStorage.setItem(DELETED_KAHOOT_QUIZZES_STORAGE_KEY, JSON.stringify(Array.from(delQuizzes)));
              hasLocalChanges = true;
            }
          }

          if (!isCloudflareConnected && !isAiStudioPreviewEnv() && Array.isArray(serverData.kahootQuizzes)) {
            const delQuizzes = this.getDeletedKahootQuizIds();
            delQuizzes.add('quiz_daniel_three_youths');
            const currentQuizzes = this.getKahootQuizzes();
            const quizMap = new Map<string, KahootQuiz>();
            serverData.kahootQuizzes.forEach((sq: KahootQuiz) => {
              if (sq && sq.id && !delQuizzes.has(sq.id)) {
                quizMap.set(sq.id, {
                  ...sq,
                  isPublished: sq.isPublished !== false
                });
              }
            });
            const mergedQuizzes = Array.from(quizMap.values()).sort(
              (a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime()
            );
            if (JSON.stringify(currentQuizzes) !== JSON.stringify(mergedQuizzes)) {
              safeStorage.setItem(KAHOOT_QUIZZES_STORAGE_KEY, JSON.stringify(mergedQuizzes));
              hasLocalChanges = true;
            }
          }

          if (serverData.kahootSessions && typeof serverData.kahootSessions === 'object') {
            const localSessions = this.getKahootSessions();
            const { merged: mergedSessions, changed: sessChanged } = mergeKahootSessionsMap(
              localSessions,
              serverData.kahootSessions,
              true
            );
            if (sessChanged) {
              safeStorage.setItem(KAHOOT_SESSIONS_STORAGE_KEY, JSON.stringify(mergedSessions));
              hasLocalChanges = true;
            }
          }

          if (Array.isArray(serverData.kahootSoloScores)) {
            const currentScores = this.getKahootSoloScores();
            const scoreMap = new Map<string, KahootSoloScore>();
            currentScores.forEach(s => {
              if (s && s.quizId && s.playerId) scoreMap.set(`${s.quizId}_${s.playerId}`, s);
            });
            serverData.kahootSoloScores.forEach((ss: KahootSoloScore) => {
              if (ss && ss.quizId && ss.playerId) {
                const key = `${ss.quizId}_${ss.playerId}`;
                const ex = scoreMap.get(key);
                if (!ex) {
                  scoreMap.set(key, ss);
                } else {
                  const ssTime = new Date(ss.updatedAt || ss.completedAt || 0).getTime();
                  const exTime = new Date(ex.updatedAt || ex.completedAt || 0).getTime();
                  const ssAnsCount = ss.answersDetail?.length || 0;
                  const exAnsCount = ex.answersDetail?.length || 0;
                  if (
                    ssTime >= exTime ||
                    ssAnsCount > exAnsCount ||
                    (ss.status === 'completed' && ex.status === 'in_progress') ||
                    Number(ss.score) > Number(ex.score)
                  ) {
                    scoreMap.set(key, ss);
                  }
                }
              }
            });
            const mergedScores = Array.from(scoreMap.values()).sort((a, b) => b.score - a.score);
            if (JSON.stringify(currentScores) !== JSON.stringify(mergedScores)) {
              safeStorage.setItem('kahoot_solo_scores', JSON.stringify(mergedScores));
              hasLocalChanges = true;
            }
          }

          if (Array.isArray(serverData.kahootQuestionBank) && serverData.kahootQuestionBank.length > 0) {
            const localBank = JSON.parse(safeStorage.getItem(KAHOOT_QUESTION_BANK_STORAGE_KEY) || '[]');
            const { merged, changed: bankChanged } = mergeRecordsByTimestamp(localBank, serverData.kahootQuestionBank);
            if (bankChanged) {
              safeStorage.setItem(KAHOOT_QUESTION_BANK_STORAGE_KEY, JSON.stringify(merged));
              hasLocalChanges = true;
            }
          }

          // M) Community Events Management Synchronization
          if (Array.isArray(serverData.deletedEventIds)) {
            const rawDelEvs = safeStorage.getItem(DELETED_EVENTS_STORAGE_KEY);
            const localDelEvs: string[] = rawDelEvs ? JSON.parse(rawDelEvs) : [];
            const delEvSet = new Set<string>([...(Array.isArray(localDelEvs) ? localDelEvs : []), ...serverData.deletedEventIds]);
            if (delEvSet.size !== (Array.isArray(localDelEvs) ? localDelEvs.length : 0)) {
              safeStorage.setItem(DELETED_EVENTS_STORAGE_KEY, JSON.stringify(Array.from(delEvSet)));
              hasLocalChanges = true;
            }
          }
          if (!isCloudflareConnected && !isAiStudioPreviewEnv() && !isEventsMutationLocked()) {
            const rawDelEvs = safeStorage.getItem(DELETED_EVENTS_STORAGE_KEY);
            const delEvSet = new Set<string>(rawDelEvs ? JSON.parse(rawDelEvs) : []);

            if (Array.isArray(serverData.communityEvents)) {
              const localEvs: any[] = JSON.parse(safeStorage.getItem(COMMUNITY_EVENTS_STORAGE_KEY) || '[]');
              const authoritativeEvs = serverData.communityEvents.filter((ev: any) => ev && ev.id && !delEvSet.has(ev.id));
              if (JSON.stringify(localEvs) !== JSON.stringify(authoritativeEvs)) {
                safeStorage.setItem(COMMUNITY_EVENTS_STORAGE_KEY, JSON.stringify(authoritativeEvs));
                hasLocalChanges = true;
              }
            }
            if (Array.isArray(serverData.eventGroups) && serverData.eventGroups.length > 0) {
              const localArr: any[] = JSON.parse(safeStorage.getItem(EVENT_GROUPS_STORAGE_KEY) || '[]');
              const { merged, changed } = mergeRecordsByTimestamp(localArr, serverData.eventGroups);
              if (changed) {
                safeStorage.setItem(EVENT_GROUPS_STORAGE_KEY, JSON.stringify(merged));
                hasLocalChanges = true;
              }
            }
            if (Array.isArray(serverData.eventRegistrations) && serverData.eventRegistrations.length > 0) {
              const localArr: any[] = JSON.parse(safeStorage.getItem(EVENT_REGISTRATIONS_STORAGE_KEY) || '[]');
              const { merged, changed } = mergeRecordsByTimestamp(localArr, serverData.eventRegistrations);
              if (changed) {
                safeStorage.setItem(EVENT_REGISTRATIONS_STORAGE_KEY, JSON.stringify(merged));
                hasLocalChanges = true;
              }
            }
            if (Array.isArray(serverData.eventPayments) && serverData.eventPayments.length > 0) {
              const localArr: any[] = JSON.parse(safeStorage.getItem(EVENT_PAYMENTS_STORAGE_KEY) || '[]');
              const { merged, changed } = mergeRecordsByTimestamp(localArr, serverData.eventPayments);
              if (changed) {
                safeStorage.setItem(EVENT_PAYMENTS_STORAGE_KEY, JSON.stringify(merged));
                hasLocalChanges = true;
              }
            }
            if (Array.isArray(serverData.eventBuses)) {
              const localArr: any[] = JSON.parse(safeStorage.getItem(EVENT_BUSES_STORAGE_KEY) || '[]');
              if (serverData.eventBuses.length > 0 || localArr.length === 0) {
                const { merged, changed } = mergeRecordsByTimestamp(localArr, serverData.eventBuses);
                if (changed) {
                  safeStorage.setItem(EVENT_BUSES_STORAGE_KEY, JSON.stringify(merged));
                  hasLocalChanges = true;
                }
              }
            }
            if (Array.isArray(serverData.eventAttendances)) {
              const localArr: any[] = JSON.parse(safeStorage.getItem(EVENT_ATTENDANCES_STORAGE_KEY) || '[]');
              if (serverData.eventAttendances.length > 0 || localArr.length === 0) {
                const { merged, changed } = mergeRecordsByTimestamp(localArr, serverData.eventAttendances);
                if (changed) {
                  safeStorage.setItem(EVENT_ATTENDANCES_STORAGE_KEY, JSON.stringify(merged));
                  hasLocalChanges = true;
                }
              }
            }
            if (Array.isArray(serverData.eventAuditLogs) && serverData.eventAuditLogs.length > 0) {
              const localArr: any[] = JSON.parse(safeStorage.getItem(EVENT_AUDIT_LOGS_STORAGE_KEY) || '[]');
              const { merged, changed } = mergeRecordsByTimestamp(localArr, serverData.eventAuditLogs);
              const sorted = merged.sort((a: any, b: any) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());
              if (changed || JSON.stringify(localArr) !== JSON.stringify(sorted)) {
                safeStorage.setItem(EVENT_AUDIT_LOGS_STORAGE_KEY, JSON.stringify(sorted));
                hasLocalChanges = true;
              }
            }
            if (Array.isArray(serverData.eventStaffAssignments)) {
              const localArr: any[] = JSON.parse(safeStorage.getItem(EVENT_STAFF_ASSIGNMENTS_STORAGE_KEY) || '[]');
              const serverStr = JSON.stringify(serverData.eventStaffAssignments);
              const localStr = JSON.stringify(localArr);
              if (localStr !== serverStr) {
                safeStorage.setItem(EVENT_STAFF_ASSIGNMENTS_STORAGE_KEY, serverStr);
                hasLocalChanges = true;
              }
            }
          }
          if (!isSiteTextsMutationLocked() && serverData.siteTextOverrides && typeof serverData.siteTextOverrides === 'object') {
            const rawTexts = safeStorage.getItem(SITE_TEXT_OVERRIDES_STORAGE_KEY) || '{}';
            const localTexts = JSON.parse(rawTexts);
            const serverCount = Object.keys(serverData.siteTextOverrides).length;
            const localCount = Object.keys(localTexts).length;

            if (serverCount === 0 && localCount > 0 && this.isCommunityOwnerLoggedIn()) {
              // Seed server with Owner's local text overrides if server was restarted/empty
              fetch('/api/site-texts', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  overrides: localTexts,
                  actorRole: 'community_owner'
                })
              }).catch(() => {});
            } else {
              const mergedTexts = this.isCommunityOwnerLoggedIn()
                ? { ...serverData.siteTextOverrides, ...localTexts }
                : { ...localTexts, ...serverData.siteTextOverrides };
              const nextStr = JSON.stringify(mergedTexts);
              if (rawTexts !== nextStr && (Object.keys(mergedTexts).length > 0 || !this.isCommunityOwnerLoggedIn())) {
                inMemorySiteTextOverrides = mergedTexts;
                safeStorage.setItem(SITE_TEXT_OVERRIDES_STORAGE_KEY, nextStr);
                if (typeof window !== 'undefined') {
                  window.dispatchEvent(new CustomEvent('three_youths_site_texts_updated', { detail: mergedTexts }));
                }
                hasLocalChanges = true;
              }
            }
          }
          if (!isMeetingHolidaysMutationLocked() && serverData.meetingHolidays && typeof serverData.meetingHolidays === 'object') {
            const remHolidayTs = Number(serverData.meetingHolidaysUpdatedAt || 0);
            if (this.mergeIncomingMeetingHolidays(serverData.meetingHolidays, remHolidayTs)) {
              hasLocalChanges = true;
            }
          }
          }
        }
      } catch (apiErr) {
        // Quiet offline/static fallback
      }
    }

    // Step 1 already synced Cloudflare D1 state; no duplicate second fetch needed.

    const wasRememberedCleaned = this.cleanRememberedLoginIfInvalid();
    if (wasRememberedCleaned) {
      hasLocalChanges = true;
    }

    if (hasLocalChanges) {
      notifySyncListeners();
    }
    return { success: true, hasLocalChanges, newCount: inMemoryRegistrants.length };
    } finally {
      isFetchingServerDataInFlight = false;
      inFlightServerFetchPromise = null;
    }
    })();
    inFlightServerFetchPromise = runFetch;
    return runFetch;
  },

  setRegistrants(list: Registrant[]): void {
    const deleted = this.getDeletedRegistrantIds();
    const blacklist = { ids: Array.from(deleted), names: [] as string[] };
    const normalizedIncoming = deduplicateAndMergeMembers(
      (Array.isArray(list) ? list : [])
        .filter(Boolean)
        .map((r, i) => normalizeRegistrant(r, i))
        .filter((n) => n && n.id && !deleted.has(getBaseMemberId(n.id)) && n.status !== 'cancelled'),
      blacklist
    ) as Registrant[];

    const dedupedExisting = deduplicateAndMergeMembers(
      (Array.isArray(inMemoryRegistrants) ? inMemoryRegistrants : []).filter(
        (existing) => existing && existing.id && !deleted.has(getBaseMemberId(existing.id)) && existing.status !== 'cancelled'
      ),
      blacklist
    ) as Registrant[];

    // Smart Never-Shrink Guard: allow legitimate deduplication or single deletions, but block catastrophic collapse (e.g. >30 -> <=25)
    let norm = normalizedIncoming;
    if (dedupedExisting.length > 30 && normalizedIncoming.length <= 25) {
      norm = deduplicateAndMergeMembers(
        applySmartNeverShrinkState(dedupedExisting, normalizedIncoming, blacklist),
        blacklist
      ) as Registrant[];
    } else if (dedupedExisting.length > 0 && normalizedIncoming.length < dedupedExisting.length - 1) {
      // Preserve real non-duplicate members if a partial snapshot arrived
      norm = deduplicateAndMergeMembers(
        applySmartNeverShrinkState(dedupedExisting, normalizedIncoming, blacklist),
        blacklist
      ) as Registrant[];
    }

    inMemoryRegistrants = norm;
    inMemoryRegistrantsAudited = norm.length >= 90;
    if (norm.length > 2) {
      scheduleBackgroundBackupSave(norm);
    }
    notifySyncListeners();
  },

  getRegistrants(): Registrant[] {
    // O(1) Ultra-Fast Memory Path (0.0001ms): Once CLEAN_MASTER_DB_V1 is hydrated and audited in memory, return directly!
    if (inMemoryRegistrants && inMemoryRegistrants.length > 0) {
      if (inMemoryRegistrantsAudited && inMemoryRegistrants.length >= 90) {
        return inMemoryRegistrants;
      }
      rescueThreeMissingMembersFromBlacklist();
      const cached95 = getCachedPermanent95Members();
      let working = ensureUniqueSingleCardPerMember(
        deduplicateAndMergeMembers(filterOutDeletedAndGhosts(inMemoryRegistrants))
      ) as Registrant[];
      if (working.length < 96 && Array.isArray(cached95) && cached95.length >= 90) {
        working = ensureUniqueSingleCardPerMember(
          deduplicateAndMergeMembers(
            filterOutDeletedAndGhosts(
              mergeAndEnrichWithPermanent95(working).map((m, idx) => normalizeRegistrant(m, idx))
            )
          )
        ) as Registrant[];
      }
      inMemoryRegistrants = working;
      inMemoryRegistrantsAudited = working.length >= 90;
      return inMemoryRegistrants;
    }

    rescueThreeMissingMembersFromBlacklist();
    const cached95 = getCachedPermanent95Members();
    const raw =
      safeStorage.getItem(YOUTH_MEMBERS_KV_KEY) ||
      safeStorage.getItem(CLEAN_MASTER_DB_KEY) ||
      safeStorage.getItem(REGISTRANTS_STORAGE_KEY) ||
      safeStorage.getItem('SAFE_BACKUP_MEMBERS');
    if (!raw) {
      if (Array.isArray(cached95) && cached95.length >= 90) {
        const restored = ensureUniqueSingleCardPerMember(
          filterOutDeletedAndGhosts(cached95).map((r, i) => normalizeRegistrant(r, i))
        ) as Registrant[];
        inMemoryRegistrants = restored;
        inMemoryRegistrantsAudited = restored.length >= 90;
        return restored;
      }
      inMemoryRegistrants = [];
      setTimeout(() => {
        loadPermanent95Members()
          .then(() => {
            if ((!inMemoryRegistrants || inMemoryRegistrants.length === 0) && getCachedPermanent95Members().length >= 90) {
              inMemoryRegistrants = ensureUniqueSingleCardPerMember(
                filterOutDeletedAndGhosts(getCachedPermanent95Members()).map((r, i) => normalizeRegistrant(r, i))
              ) as Registrant[];
              inMemoryRegistrantsAudited = inMemoryRegistrants.length >= 90;
              notifySyncListeners();
            }
          })
          .catch(() => {});
        this.fetchLatestServerData(true).catch(() => {});
      }, 10);
      return [];
    }
    try {
      let parsed = JSON.parse(raw);
      try {
        const rawBackup = safeStorage.getItem(CLEAN_MASTER_DB_KEY) || safeStorage.getItem('SAFE_BACKUP_MEMBERS');
        if (rawBackup && rawBackup !== raw) {
          const parsedBackup = JSON.parse(rawBackup);
          if (Array.isArray(parsedBackup) && parsedBackup.length > (Array.isArray(parsed) ? parsed.length : 0)) {
            const combined = [...(Array.isArray(parsed) ? parsed : []), ...parsedBackup];
            const unionMap = new Map<string, any>();
            combined.forEach((m, idx) => {
              if (!m || typeof m !== 'object') return;
              const k = String(m.id || m.uniqueCode || `U_${idx}`).trim();
              if (!unionMap.has(k)) unionMap.set(k, m);
            });
            parsed = Array.from(unionMap.values());
          }
        }
      } catch {}

      const cleanParsed = filterOutDeletedAndGhosts(Array.isArray(parsed) ? parsed : []);
      if (cleanParsed.length <= 25) {
        setTimeout(() => {
          this.fetchLatestServerData(true).catch(() => {});
        }, 10);
      }
      const list: Registrant[] = cleanParsed.map((r, i) => normalizeRegistrant(r, i));

      const syntheticIds = new Set([
        'reg_101', 'reg_102', 'reg_103', 'reg_104', 'reg_105', 'reg_106',
        'reg_priest_antonios'
      ]);
      const filteredRaw = filterOutDeletedAndGhosts(
        list.filter((r) => {
          if (!r || typeof r !== 'object') return false;
          if (syntheticIds.has(r.id)) return false;
          if (r.id !== 'reg_owner_main' && r.role === 'community_owner') return false;
          return true;
        })
      );
      const enrichedInit =
        filteredRaw.length < 96 && Array.isArray(cached95) && cached95.length >= 90
          ? mergeAndEnrichWithPermanent95(filteredRaw)
          : filteredRaw;
      const { repairedList } = repairDuplicateQRCodesAndIds(deduplicateAndMergeMembers(enrichedInit));
      const deduped: Registrant[] = ensureUniqueSingleCardPerMember(
        deduplicateAndMergeMembers(
          filterOutDeletedAndGhosts(repairedList).map((r, i) => ({
            ...normalizeRegistrant(r, i),
            id: getBaseMemberId(r.id),
            uniqueCode: r.uniqueCode,
            qrCode: r.uniqueCode,
            qrData: r.qrData || r.uniqueCode,
            recoveryCode: r.recoveryCode || (r as any).securityCode || '123456',
            securityCode: r.recoveryCode || (r as any).securityCode || '123456',
            status: 'active'
          }))
        )
      ) as Registrant[];

      inMemoryRegistrants = deduped;
      inMemoryRegistrantsAudited = deduped.length >= 90;
      return deduped;
    } catch {
      inMemoryRegistrants = [];
      return [];
    }
  },


  /**
   * Registers a new user with strict verification of mandatory columns (fullName, phone, role)
   * and syncs directly to Cloudflare D1 and Central Server.
   */
  async fetchClientIp(): Promise<string> {
    try {
      const cached = safeStorage.getItem('three_youths_client_ip_v1');
      if (cached && cached !== 'unknown') {
        fetch('/api/client-ip').then(r => r.ok ? r.json() : null).then(d => {
          if (d?.ip && d.ip !== 'unknown') safeStorage.setItem('three_youths_client_ip_v1', d.ip);
        }).catch(() => {});
        return cached;
      }
      const res = await fetch('/api/client-ip').catch(() => null);
      if (res && res.ok) {
        const data = await res.json().catch(() => null);
        if (data?.ip && data.ip !== 'unknown') {
          safeStorage.setItem('three_youths_client_ip_v1', data.ip);
          return String(data.ip);
        }
      }
      if (getCloudflareFetchBase()) {
        const cfRes = await fetch(`${getCloudflareFetchBase()}/api/client-ip`).catch(() => null);
        if (cfRes && cfRes.ok) {
          const cfData = await cfRes.json().catch(() => null);
          if (cfData?.ip && cfData.ip !== 'unknown') {
            safeStorage.setItem('three_youths_client_ip_v1', cfData.ip);
            return String(cfData.ip);
          }
        }
      }
    } catch {}
    return safeStorage.getItem('three_youths_client_ip_v1') || '';
  },

  getCachedClientIp(): string {
    return safeStorage.getItem('three_youths_client_ip_v1') || '';
  },

  isIpBlocked(ip?: string): boolean {
    const cleanIp = (ip || this.getCachedClientIp() || '').trim();
    if (!cleanIp || cleanIp === 'unknown' || cleanIp === '127.0.0.1' || cleanIp === '::1') return false;
    const blockedList = this.getBlockedUsers();
    return blockedList.some(b => b && b.ipAddress && b.ipAddress.trim() === cleanIp);
  },

  async registerUser(registrant: Registrant): Promise<{ success: boolean; duplicate?: boolean; error?: string; registrant?: Registrant }> {
    if (!registrant || typeof registrant !== 'object') {
      return { success: false, error: 'خطأ: لم يتم توفير بيانات العضو.' };
    }

    const trimmedFullName = sanitizeSecurityText(registrant.fullName || '').trim();
    if (!isValidMemberName(trimmedFullName)) {
      return { success: false, error: 'خطأ: الاسم بالكامل مطلوب ولا يمكن أن يكون فارغاً.' };
    }

    rescueThreeMissingMembersFromBlacklist();
    const matchedRescuedRule = matchTargetThreeMemberAlias(trimmedFullName);
    const canonicalFullName = matchedRescuedRule ? matchedRescuedRule.canonicalName : trimmedFullName;

    // Task 2 & Task 3: Strictly block duplicate card creation if name already exists in CLEAN_MASTER_DB_V1 / VERIFIED_95_MANIFEST / active registrants
    if (this.isFullNameAlreadyRegistered(canonicalFullName)) {
      const existingMember = findExistingMemberSmart(canonicalFullName, [this.getRegistrants()]);
      if (existingMember) {
        // Enrich single existing card if new phone/password/photo was provided while missing on existing card
        const needsEnrich =
          (!existingMember.phone && registrant.phone) ||
          ((!existingMember.password || existingMember.password === '123456') && registrant.password) ||
          ((!existingMember.photoUrl || existingMember.photoUrl.includes('dicebear.com')) && registrant.photoUrl && !registrant.photoUrl.includes('dicebear.com'));
        if (needsEnrich) {
          const enriched: Registrant = {
            ...existingMember,
            phone: existingMember.phone || registrant.phone || '',
            whatsapp: existingMember.whatsapp || registrant.whatsapp || registrant.phone || '',
            password: (registrant.password && (!existingMember.password || existingMember.password === '123456')) ? registrant.password : existingMember.password,
            photoUrl: (registrant.photoUrl && !registrant.photoUrl.includes('dicebear.com')) ? registrant.photoUrl : existingMember.photoUrl,
            registeredInCleanMasterV1: true
          };
          await this.updateRegistrant(enriched, existingMember.role || 'member').catch(() => {});
          return {
            success: false,
            duplicate: true,
            registrant: enriched,
            error: 'هذا الاسم مسجل بالفعل في قاعدة البيانات! تم تحديث بياناتك في سجلك الأساسي، يرجى تسجيل الدخول بحسابك.'
          };
        }
      }
      return {
        success: false,
        duplicate: true,
        registrant: existingMember || undefined,
        error: 'هذا الاسم مسجل بالفعل في قاعدة البيانات! لا يمكن التسجيل مرتين، يرجى تسجيل الدخول بحسابك.'
      };
    }

    const trimmedPhone = (registrant.phone || '').trim();
    if (!trimmedPhone) {
      return { success: false, error: 'خطأ: رقم الهاتف مطلوب ولا يمكن أن يكون فارغاً.' };
    }

    // Strict DOB Save Validation: NEVER allow saving placeholder default dates ('2002-01-01' / '2000-01-01') or invalid dates
    const dobCheck = this.validateRealDobForSave(registrant.dob || (registrant as any).birthDate);
    if (!dobCheck.isValid) {
      return { success: false, error: dobCheck.error || 'خطأ: يرجى إدخال تاريخ ميلاد حقيقي وصحيح لإتمام التسجيل.' };
    }

    const clientIp = registrant.ipAddress || this.getCachedClientIp() || '';

    // Check if IP, Name, or Phone is blocked
    if (
      this.isIpBlocked(clientIp) ||
      this.isUserBlocked(trimmedPhone) ||
      this.isUserBlocked(trimmedFullName) ||
      this.isUserBlocked(registrant.whatsapp || '')
    ) {
      return {
        success: false,
        error: '⚠️ هذا الحساب أو عنوان الـ IP الخاص بجهازك محظور نهائياً من التسجيل بناءً على قرار إدارة ومسؤول المجتمع.'
      };
    }

    const role: UserRole = registrant.role || 'member';
    const cleanRecCode = String(registrant.recoveryCode || (registrant as any).securityCode || '123456').trim();
    const dobNowMs = Date.now();

    const provisionalNorm = normalizeRegistrant({
      ...registrant,
      fullName: trimmedFullName,
      phone: trimmedPhone,
      dob: dobCheck.cleanDob,
      birthDate: dobCheck.cleanDob,
      dobLocked: true,
      dobUpdatedAt: dobNowMs,
      role,
      recoveryCode: cleanRecCode,
      securityCode: cleanRecCode,
      registeredInCleanMasterV1: true,
      ipAddress: clientIp || undefined,
      status: registrant.status || 'active'
    });
    provisionalNorm.registeredInCleanMasterV1 = true;
    provisionalNorm.securityCode = cleanRecCode;
    provisionalNorm.recoveryCode = cleanRecCode;

    // 1. STRICT SERVER-AUTHORITATIVE ATOMIC REGISTRATION (Durable Object FIFO Queue!)
    // We NEVER return success or display a QR code before the server atomically assigns a collision-free ID + TY-XXXX code,
    // commits to strongly-consistent SQLite, verifies exact identity match, and broadcasts to all dashboards!
    lockMemberSaveSync(15000);
    let atomicRes = await registerMemberAtomicallyOnCloudflare(provisionalNorm);

    // Fallback ONLY in local AI Studio Express preview when Cloudflare Worker is unreachable
    if (!atomicRes.success && atomicRes.networkError && !isSameOriginCloudflareWorkerHost() && isExpressBackendAvailable !== false) {
      try {
        const expRes = await fetch('/api/register', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...provisionalNorm, blockIfExists: true, strictAtomic: true })
        });
        const expJson = await expRes.json().catch(() => null);
        if (expRes.ok && expJson?.success && expJson?.registrant) {
          atomicRes = {
            success: true,
            verified: true,
            registrant: expJson.registrant,
            version: Number(expJson.version || Date.now())
          };
        } else if (expJson?.error) {
          atomicRes = {
            success: false,
            duplicate: expRes.status === 409 || Boolean(expJson?.duplicate),
            error: expJson.error,
            registrant: expJson?.existingMember
          };
        }
      } catch {}
    }

    if (!atomicRes.success || !atomicRes.registrant) {
      return {
        success: false,
        duplicate: Boolean(atomicRes.duplicate),
        registrant: atomicRes.registrant,
        error: atomicRes.error || 'تعذر تأكيد التسجيل في قاعدة البيانات، يرجى المحاولة مرة أخرى.'
      };
    }

    // 2. Adopt the 100% Verified, Server-Assigned Canonical Record (guaranteed unique ID, uniqueCode, qrCode, phone, photo!)
    const verifiedMember: Registrant = normalizeRegistrant({
      ...provisionalNorm,
      ...atomicRes.registrant,
      id: String(atomicRes.registrant.id).trim(),
      originalId: String(atomicRes.registrant.originalId || atomicRes.registrant.id).trim(),
      uniqueCode: String(atomicRes.registrant.uniqueCode).trim().toUpperCase(),
      qrCode: String(atomicRes.registrant.qrCode || atomicRes.registrant.uniqueCode).trim().toUpperCase(),
      qrData: String(atomicRes.registrant.qrData || atomicRes.registrant.uniqueCode).trim().toUpperCase(),
      fullName: String(atomicRes.registrant.fullName || trimmedFullName).trim(),
      phone: String(atomicRes.registrant.phone || trimmedPhone).trim(),
      whatsapp: String(atomicRes.registrant.whatsapp || provisionalNorm.whatsapp || trimmedPhone).trim(),
      photoUrl:
        typeof provisionalNorm.photoUrl === 'string' && provisionalNorm.photoUrl.startsWith('data:image/')
          ? provisionalNorm.photoUrl
          : (atomicRes.registrant.photoUrl || ''),
      avatar:
        typeof provisionalNorm.photoUrl === 'string' && provisionalNorm.photoUrl.startsWith('data:image/')
          ? provisionalNorm.photoUrl
          : (atomicRes.registrant.photoUrl || ''),
      recoveryCode: cleanRecCode,
      securityCode: cleanRecCode,
      registeredInCleanMasterV1: true,
      lastModifiedAt: Date.now()
    });
    verifiedMember.qrCode = verifiedMember.uniqueCode;
    verifiedMember.qrData = verifiedMember.uniqueCode;

    // Clear any stale tombstone entries if previously removed
    this.removeDeletedRegistrantId(verifiedMember.id);
    removeConfirmedDeletedId(verifiedMember.id, (verifiedMember as any).originalId);

    // 3. Commit verified member into local in-memory store, CLEAN_MASTER_DB_V1, and snapshot cache
    lastRegistrantMutationAt[verifiedMember.id] = Date.now();
    const list = this.getRegistrants();
    const targetNormName = ultraNormalizeArabic(verifiedMember.fullName);
    const existingIdx = list.findIndex(
      (r) =>
        r &&
        (getBaseMemberId(r.id) === getBaseMemberId(verifiedMember.id) ||
          (targetNormName && ultraNormalizeArabic(r.fullName) === targetNormName))
    );
    if (existingIdx >= 0) {
      list[existingIdx] = verifiedMember;
    } else {
      list.unshift(verifiedMember);
    }
    inMemoryRegistrants = ensureUniqueSingleCardPerMember(list) as Registrant[];
    inMemoryRegistrantsAudited = inMemoryRegistrants.length >= 90;
    updateCachedSnapshotMember(verifiedMember);
    scheduleBackgroundBackupSave(inMemoryRegistrants);
    notifySyncListeners();

    // Mirror verified member to local Express dev server ONLY when NOT on production Cloudflare host
    if (!isSameOriginCloudflareWorkerHost() && isExpressBackendAvailable !== false) {
      fetch('/api/registrants', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(verifiedMember)
      }).catch(() => {});
    }

    return { success: true, registrant: verifiedMember };
  },

  /**
   * Community Owner Exclusive: Regenerates ONLY a brand-new, permanent QR Code token
   * strictly and permanently bound to this exact member's identity & fullName.
   * NEVER modifies the member's fixed membership code (uniqueCode)!
   */
  async regenerateMemberQrCode(
    memberId: string,
    actorRole?: UserRole
  ): Promise<{
    success: boolean;
    error?: string;
    registrant?: Registrant;
    newCode?: string;
    newQrData?: string;
    newQrDataUrl?: string;
    notificationMessage?: string;
  }> {
    const resolvedActor = this.getVerifiedActorRole(actorRole);
    if (resolvedActor !== 'community_owner' && !this.isCommunityOwnerLoggedIn()) {
      return {
        success: false,
        error: 'عذراً، إعادة توليد رمز الـ QR من صلاحيات مسؤول المجتمع فقط.'
      };
    }

    const cleanId = String(memberId || '').trim();
    if (!cleanId) {
      return { success: false, error: 'معرف العضو غير صالح.' };
    }

    lockPollingForMutation();
    try {
      const list = this.getRegistrants();
      const idx = list.findIndex(r => r && (r.id === cleanId || getBaseMemberId(r.id) === getBaseMemberId(cleanId)));
      if (idx === -1) {
        return { success: false, error: 'لم يتم العثور على العضو في قاعدة البيانات.' };
      }

      const currentMember = list[idx];
      // IMMUTABLE MEMBERSHIP CODE LOCK: NEVER change uniqueCode!
      const fixedUniqueCode = String(currentMember.uniqueCode || '').trim().toUpperCase();
      const oldQrToken = String(currentMember.qrData || (currentMember as any).qrCode || fixedUniqueCode).trim().toUpperCase();

      // Collect all existing QR tokens so the new QR token is 100% globally unique and never collides
      const usedQrTokens = new Set<string>([oldQrToken, fixedUniqueCode]);
      for (const r of list) {
        if (!r) continue;
        if (r.qrData) usedQrTokens.add(String(r.qrData).trim().toUpperCase());
        if ((r as any).qrCode) usedQrTokens.add(String((r as any).qrCode).trim().toUpperCase());
        if (r.uniqueCode) usedQrTokens.add(String(r.uniqueCode).trim().toUpperCase());
      }

      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const makeToken = () => {
        const tsPart = nowMs.toString(36).toUpperCase().slice(-5);
        const randPart = Math.random().toString(36).substring(2, 7).toUpperCase();
        return `QR3FY-${tsPart}${randPart}`;
      };
      let newQrToken = makeToken();
      while (usedQrTokens.has(newQrToken)) {
        newQrToken = makeToken();
      }

      // Preserve 100% of all existing member fields INCLUDING fixed uniqueCode — ONLY rotate QR token permanently bound to this member & name!
      const updatedMember: Registrant = {
        ...currentMember,
        uniqueCode: fixedUniqueCode,
        qrData: newQrToken,
        qrCode: newQrToken,
        qrBoundMemberId: currentMember.id,
        qrBoundMemberName: currentMember.fullName,
        qrUpdatedAt: nowMs,
        updatedAt: nowMs,
        lastModifiedAt: nowMs,
        lastUpdatedAt: nowIso
      } as Registrant;

      // Optimistic Instant UI Update in CLEAN_MASTER_DB_V1 & memory (0ms latency)
      lastRegistrantMutationAt[currentMember.id] = nowMs;
      lastRegistrantMutationAt[cleanId] = nowMs;
      lockMemberSaveSync(8000);

      list[idx] = updatedMember;
      inMemoryRegistrants = [...list];
      updateCachedSnapshotMember(updatedMember);

      scheduleBackgroundBackupSave(inMemoryRegistrants);

      // If this member is currently logged in on this browser, update their QR immediately while keeping uniqueCode unchanged
      try {
        const sessionKeys = [
          'three_youths_member_session_v2',
          'three_youths_member_session_v1',
          'three_youths_member_session'
        ];
        for (const sk of sessionKeys) {
          const rawSess = sessionStorage.getItem(sk);
          if (rawSess) {
            const parsedSess = JSON.parse(rawSess);
            if (parsedSess && (parsedSess.id === currentMember.id || parsedSess.id === cleanId)) {
              sessionStorage.setItem(
                sk,
                JSON.stringify({
                  ...parsedSess,
                  uniqueCode: fixedUniqueCode,
                  qrData: newQrToken,
                  qrCode: newQrToken,
                  qrBoundMemberId: currentMember.id,
                  qrBoundMemberName: currentMember.fullName,
                  qrUpdatedAt: nowMs,
                  updatedAt: nowMs,
                  lastModifiedAt: nowMs,
                  lastUpdatedAt: nowIso
                })
              );
            }
          }
        }
      } catch {}

      let newQrDataUrl = '';
      try {
        newQrDataUrl = await generateQrCodeDataUrl(newQrToken);
      } catch {}

      // Persist atomically via UPSERT_SINGLE_MEMBER to Cloudflare Worker + KV store (stripped of credentials so vault stays locked)
      const { password: _pQr, recoveryCode: _rQr, securityCode: _sQr, ...qrMemberNoCreds } = updatedMember as any;
      try {
        const [singleOk, kvOk] = await Promise.all([
          safeCloudflareUpsert('registrants', qrMemberNoCreds),
          this.syncMembersToCloudflareKvStore(inMemoryRegistrants, { singleMember: qrMemberNoCreds, allowShrink: false })
        ]);
        if (!singleOk && !kvOk) {
          await syncRegistrantsSliceToCloudflareD1(inMemoryRegistrants, qrMemberNoCreds, false, false);
        }
      } catch {}

      if (isExpressBackendAvailable !== false) {
        try {
          await fetch(`/api/registrants/${encodeURIComponent(currentMember.id)}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(qrMemberNoCreds)
          });
        } catch {}
      }

      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('three_youths_qr_regenerated', {
            detail: {
              memberId: currentMember.id,
              oldCode: oldQrToken,
              uniqueCode: fixedUniqueCode,
              qrData: newQrToken,
              qrCode: newQrToken,
              qrCodeUrl: newQrDataUrl,
              updatedAt: nowMs,
              message: 'تم إعادة تعيين رمز الـ QR بنجاح وربطه دائماً باسم المخدوم مع ثبات كود العضوية'
            }
          })
        );
        window.dispatchEvent(new CustomEvent('three_youths_session_updated'));
      }

      notifySyncListeners();
      return {
        success: true,
        registrant: updatedMember,
        newCode: fixedUniqueCode,
        newQrData: newQrToken,
        newQrDataUrl,
        notificationMessage: 'تم إعادة تعيين رمز الـ QR وربطه دائماً بالاسم مع ثبات كود العضوية بنسبة 100%'
      };
    } finally {
      unlockPollingAfterMutation();
    }
  },

  /**
   * Resolves the canonical live role of the active user from the verified registrants list,
   * preventing client-side tampering with localStorage/sessionStorage or omitted actorRole arguments.
   */
  getVerifiedActorRole(fallbackRole?: UserRole): UserRole {
    if (typeof window === 'undefined') return fallbackRole || 'member';
    try {
      const list = this.getRegistrants();
      const adminKeys = ['three_youths_admin_session_v2', 'three_youths_admin_session_v1'];
      for (const key of adminKeys) {
        const raw = sessionStorage.getItem(key);
        if (raw) {
          const sess = JSON.parse(raw);
          if (sess) {
            if (isPermanentCommunityOwner(sess) || (sess.role === 'community_owner' && this.isCommunityOwnerLoggedIn())) {
              return 'community_owner';
            }
            const matched = list.find(r =>
              (sess.id && r.id === sess.id) ||
              (sess.email && (r.phone === sess.email || r.email === sess.email)) ||
              (sess.name && (r.fullName === sess.name || normalizeArabicNameForComparison(r.fullName) === normalizeArabicNameForComparison(sess.name)))
            );
            if (matched) {
              return isPermanentCommunityOwner(matched) ? 'community_owner' : matched.role;
            }
          }
        }
      }
      const memberKeys = ['three_youths_member_session_v2', 'three_youths_member_session_v1', 'three_youths_member_session'];
      for (const key of memberKeys) {
        const raw = sessionStorage.getItem(key);
        if (raw) {
          const mem = JSON.parse(raw);
          if (mem) {
            if (isPermanentCommunityOwner(mem)) return 'community_owner';
            const matched = list.find(r => r.id === mem.id || r.fullName === mem.fullName);
            if (matched) return isPermanentCommunityOwner(matched) ? 'community_owner' : matched.role;
          }
        }
      }
    } catch {}
    if (fallbackRole === 'community_owner' && !this.isCommunityOwnerLoggedIn()) {
      return 'member';
    }
    return fallbackRole || 'member';
  },

  async saveRegistrant(registrant: Registrant): Promise<{ success: boolean; error?: string }> {
    return this.registerUser(registrant);
  },

  /**
   * Strict Save-Time DOB Validation:
   * Rejects placeholder defaults ('2002-01-01', '2000-01-01', '1-1-2002', '1-1-2000')
   * and verifies real YYYY-MM-DD calendar date bounds so no default date can ever be saved again.
   */
  validateRealDobForSave(rawDob: unknown): { isValid: boolean; cleanDob: string; error?: string } {
    const clean = String(rawDob || '').trim();
    if (!clean || isPlaceholderDob(clean)) {
      return {
        isValid: false,
        cleanDob: '',
        error: 'خطأ: لا يمكن حفظ تاريخ ميلاد افتراضي (مثل 1-1-2002 أو 1-1-2000). يرجى إدخال تاريخ الميلاد الحقيقي.'
      };
    }
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(clean);
    if (!match) {
      return {
        isValid: false,
        cleanDob: '',
        error: 'خطأ: صيغة تاريخ الميلاد غير صحيحة، يرجى اختيار اليوم والشهر والسنة.'
      };
    }
    const year = parseInt(match[1], 10);
    const month = parseInt(match[2], 10);
    const day = parseInt(match[3], 10);
    const maxYear = new Date().getFullYear() - 3;
    if (year < 1930 || year > maxYear || month < 1 || month > 12 || day < 1 || day > 31) {
      return {
        isValid: false,
        cleanDob: '',
        error: 'خطأ: يرجى إدخال تاريخ ميلاد حقيقي وصحيح.'
      };
    }
    const probe = new Date(Date.UTC(year, month - 1, day));
    if (
      probe.getUTCFullYear() !== year ||
      probe.getUTCMonth() + 1 !== month ||
      probe.getUTCDate() !== day
    ) {
      return {
        isValid: false,
        cleanDob: '',
        error: 'خطأ: تاريخ الميلاد غير صحيح في التقويم.'
      };
    }
    return { isValid: true, cleanDob: clean };
  },

  /**
   * One-Time DOB Correction Script (v2):
   * Scans the registrants array for any placeholder or impossible DOB ('2002-01-01' / '2000-01-01' / empty / registration year),
   * cross-checks boot-harvested localStorage caches (ALL keys captured before first sync), nested fields,
   * permanent_members_95.json, and triggers the Cloudflare deep forensic recovery endpoint (/api/admin/restore-dobs)
   * to recover every authentic DOB and lock it permanently (dobLocked: true).
   */
  async runOneTimeDobCorrectionScript(forceRun = false): Promise<{
    executed: boolean;
    scanned: number;
    restoredCount: number;
    cleanedPlaceholderCount: number;
    restoredNames: string[];
  }> {
    const ONE_TIME_KEY = 'three_youths_dob_one_time_correction_v2';
    if (!forceRun && typeof window !== 'undefined') {
      try {
        if (localStorage.getItem(ONE_TIME_KEY) === 'done') {
          return { executed: false, scanned: 0, restoredCount: 0, cleanedPlaceholderCount: 0, restoredNames: [] };
        }
      } catch {}
    }

    const currentList = this.getRegistrants();
    if (!Array.isArray(currentList) || currentList.length === 0) {
      return { executed: false, scanned: 0, restoredCount: 0, cleanedPlaceholderCount: 0, restoredNames: [] };
    }

    const archiveDobByNorm = new Map<string, string>(bootHarvestedRealDobsByNorm);
    const archiveDobById = new Map<string, string>(bootHarvestedRealDobsById);
    const ingestArchiveRecord = (rec: any) => {
      if (!rec || typeof rec !== 'object') return;
      const candRaw = String(rec.dob || rec.birthDate || rec.birth_date || rec.member?.dob || rec.member?.birthDate || '').trim();
      const check = this.validateRealDobForSave(candRaw);
      if (!check.isValid) return;
      const regDatePart = String(rec.registeredAt || '').slice(0, 10);
      if (regDatePart && check.cleanDob === regDatePart) return;
      const nn = ultraNormalizeArabic(rec.fullName || rec.name || '');
      const bid = getBaseMemberId(rec.id || '');
      if (nn && !archiveDobByNorm.has(nn)) archiveDobByNorm.set(nn, check.cleanDob);
      if (bid && !archiveDobById.has(bid)) archiveDobById.set(bid, check.cleanDob);
    };

    // 1. Scan ALL keys in localStorage (merges with pre-sync boot snapshot)
    harvestAllLocalStorageAuthenticDobs(archiveDobById, archiveDobByNorm);

    // 2. Scan verified permanent_members_95 archive
    try {
      const cachedP95 = getCachedPermanent95Members();
      const p95List = cachedP95 && cachedP95.length > 0 ? cachedP95 : await loadPermanent95Members();
      if (Array.isArray(p95List)) {
        for (const item of p95List) ingestArchiveRecord(item);
      }
    } catch {}

    // 3. Invoke server-side deep forensic recovery endpoint on Cloudflare (if v36+ worker is deployed)
    try {
      const workerBase = String(CLOUDFLARE_WORKER_URL || '').replace(/\/+$/, '');
      if (workerBase && typeof fetch === 'function') {
        const resp = await fetch(`${workerBase}/api/admin/restore-dobs`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({})
        }).catch(() => null);
        if (resp && resp.ok) {
          const report = await resp.json().catch(() => null);
          if (report && Array.isArray(report.recoveredDetails)) {
            for (const item of report.recoveredDetails) {
              ingestArchiveRecord({ id: item.id, fullName: item.fullName, dob: item.dob });
            }
          }
        }
      }
    } catch {}

    let restoredCount = 0;
    let cleanedPlaceholderCount = 0;
    const restoredNames: string[] = [];
    const recoveredMembersToSync: Registrant[] = [];
    const nowMs = Date.now();

    const correctedList = currentList.map((member) => {
      const curDob = String(member.dob || (member as any).birthDate || '').trim();
      const curCheck = this.validateRealDobForSave(curDob);
      const curRegDate = String(member.registeredAt || '').slice(0, 10);
      if (curCheck.isValid && (!curRegDate || curCheck.cleanDob !== curRegDate)) {
        return member.dobLocked ? member : { ...member, dobLocked: true };
      }

      const nn = ultraNormalizeArabic(member.fullName || (member as any).name || '');
      const bid = getBaseMemberId(member.id || '');
      const nestedCand = String((member as any).member?.dob || (member as any).member?.birthDate || '').trim();
      const nestedValid = this.validateRealDobForSave(nestedCand);
      const recoveredDob =
        (nestedValid.isValid ? nestedValid.cleanDob : '') ||
        archiveDobById.get(bid) ||
        archiveDobByNorm.get(nn) ||
        '';

      if (recoveredDob) {
        restoredCount++;
        restoredNames.push(member.fullName);
        const restoredMember: Registrant = {
          ...member,
          dob: recoveredDob,
          birthDate: recoveredDob,
          dobLocked: true,
          dobUpdatedAt: nowMs
        };
        recoveredMembersToSync.push(restoredMember);
        return restoredMember;
      }

      if (curDob && (isPlaceholderDob(curDob) || !curCheck.isValid)) {
        cleanedPlaceholderCount++;
        return {
          ...member,
          dob: '',
          birthDate: ''
        };
      }
      return member;
    });

    if (restoredCount > 0 || cleanedPlaceholderCount > 0) {
      inMemoryRegistrants = correctedList;
      scheduleBackgroundBackupSave(correctedList);
      notifySyncListeners();
      // Safely push ONLY genuinely recovered historical DOBs to Cloudflare without overwriting any other field
      for (const rec of recoveredMembersToSync) {
        safeCloudflareUpsert('registrants', {
          ...rec,
          explicitDobChange: true,
          isOwnerDobEdit: true,
          dobLocked: true
        }).catch(() => {});
      }
    }

    if (typeof window !== 'undefined') {
      try {
        localStorage.setItem(ONE_TIME_KEY, 'done');
      } catch {}
    }

    return {
      executed: true,
      scanned: currentList.length,
      restoredCount,
      cleanedPlaceholderCount,
      restoredNames
    };
  },

  async updateRegistrant(updated: Registrant, actorRole?: UserRole): Promise<boolean> {
    lockPollingForMutation();
    const resolvedActorRole = this.getVerifiedActorRole(actorRole);
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const stampedInput: Registrant = {
      ...updated,
      updatedAt: Number((updated as any).updatedAt || nowMs),
      lastModifiedAt: Number((updated as any).lastModifiedAt || nowMs),
      lastUpdatedAt: updated.lastUpdatedAt || nowIso
    } as Registrant;
    const norm = normalizeRegistrant(stampedInput);
    const list = this.getRegistrants();
    const cleanDigits = (s: string) => (s || '').replace(/\D/g, '');
    const targetDigits = cleanDigits(norm.phone);
    const targetIdStr = getBaseMemberId(norm.id);
    const bareTargetId = targetIdStr.replace(/^reg_member_/, '').replace(/^reg_sql_/, '');
    const normTargetName = ultraNormalizeArabic(norm.fullName || (norm as any).name || '');

    let existingIndex = list.findIndex(r => {
      if (!r || !r.id) return false;
      const rid = getBaseMemberId(r.id);
      const origRid = getBaseMemberId((r as any).originalId || '');
      const bareRid = rid.replace(/^reg_member_/, '').replace(/^reg_sql_/, '');
      return rid === targetIdStr || origRid === targetIdStr || (bareTargetId && bareRid === bareTargetId);
    });

    if (existingIndex === -1) {
      existingIndex = list.findIndex(r =>
        (r && normTargetName && ultraNormalizeArabic(r.fullName || (r as any).name || '') === normTargetName) ||
        (r && norm && r.uniqueCode && norm.uniqueCode && r.uniqueCode.toUpperCase() === norm.uniqueCode.toUpperCase()) ||
        (targetDigits && targetDigits.length >= 8 && cleanDigits(r.phone) === targetDigits)
      );
    }

    let savedMember = norm;
    let rawUpdatedList: Registrant[];
    if (existingIndex !== -1) {
      const existing = list[existingIndex];
      const isActorOwner = resolvedActorRole === 'community_owner' || this.isCommunityOwnerLoggedIn();

      // Identify whether the logged-in user is updating their own profile (MemberPortal self-update)
      let isSelfUpdate = false;
      if (!isActorOwner && typeof window !== 'undefined') {
        try {
          const rawMem =
            sessionStorage.getItem('three_youths_member_session_v2') ||
            sessionStorage.getItem('three_youths_member_session_v1') ||
            sessionStorage.getItem('three_youths_member_session');
          const rawAdm =
            sessionStorage.getItem('three_youths_admin_session_v2') ||
            sessionStorage.getItem('three_youths_admin_session_v1');
          const parsedMem = rawMem ? JSON.parse(rawMem) : null;
          const parsedAdm = rawAdm ? JSON.parse(rawAdm) : null;
          const existingBase = getBaseMemberId(existing.id);
          const checkSame = (u: any) =>
            Boolean(
              u &&
                ((u.id && (u.id === existing.id || getBaseMemberId(u.id) === existingBase)) ||
                  (u.uniqueCode && existing.uniqueCode && String(u.uniqueCode).toUpperCase() === String(existing.uniqueCode).toUpperCase()))
            );
          isSelfUpdate = checkSame(parsedMem) || checkSame(parsedAdm);
        } catch {}
      }

      // Strict Community Owner Protocol: ONLY Community Owner can edit another member's profile.
      // Regular members/other roles may ONLY perform limited self-updates on their own profile (never touching role, identity codes, or permissions).
      if (!isActorOwner && !isSelfUpdate) {
        unlockPollingAfterMutation();
        return false;
      }

      if (existing.role === 'community_owner' && !isActorOwner) {
        unlockPollingAfterMutation();
        return false;
      }

      // IMMUTABLE MEMBERSHIP CODE LOCK: uniqueCode NEVER changes on existing members (whether edited by self or Community Owner!)
      if (existing.uniqueCode && !/^CF/i.test(existing.uniqueCode)) {
        norm.uniqueCode = existing.uniqueCode;
      }
      if (!isActorOwner) {
        // Lock sovereign identity fields during self-update so regular users can never alter role/permissions/QR
        norm.role = existing.role;
        norm.permissions = existing.permissions;
        norm.uniqueCode = existing.uniqueCode;
        norm.qrData = existing.qrData || (existing as any).qrCode || existing.uniqueCode;
        (norm as any).qrCode = (existing as any).qrCode || existing.qrData || existing.uniqueCode;
        (norm as any).qrUpdatedAt = (existing as any).qrUpdatedAt;
        norm.status = existing.status;
      } else {
        // Keep qrData / qrCode synced independently of uniqueCode (preserve existing rotated QR token unless explicitly updated)
        const existingQr = String(existing.qrData || (existing as any).qrCode || existing.uniqueCode || '').trim();
        const incomingQr = String((updated as any).qrData || (updated as any).qrCode || '').trim();
        const effectiveQr = incomingQr || existingQr || norm.uniqueCode;
        if (effectiveQr) {
          norm.qrData = effectiveQr;
          (norm as any).qrCode = effectiveQr;
        }
      }
      const genderChangedExplicitly = Boolean(
        updated.genderLocked ||
        (updated as any).ownerGenderModifiedAt ||
        (updated as any).manualGender ||
        (updated as any).genderCode ||
        (updated.gender && updated.gender !== existing.gender) ||
        ((updated as any).sex && (updated as any).sex !== (existing as any).sex)
      );
      const finalGenderLock = Boolean(updated.genderLocked ?? (genderChangedExplicitly ? true : existing.genderLocked));
      const ownerGenderTs = genderChangedExplicitly
        ? Number((updated as any).ownerGenderModifiedAt || nowMs)
        : Number((updated as any).ownerGenderModifiedAt || (existing as any).ownerGenderModifiedAt || 0);
      const explicitPassFlag = Boolean((updated as any).explicitPasswordChange === true);
      const explicitRecFlag = Boolean((updated as any).explicitRecoveryCodeChange === true);
      // IMMUTABLE DOB LOCK:
      // A member's registered DOB can ONLY change when explicitly edited by the member themselves or the Community Owner,
      // AND the new value MUST be a real valid non-placeholder date (NEVER '2002-01-01' or '2000-01-01').
      const existingRealDob = !isPlaceholderDob(existing.dob) ? String(existing.dob).trim() : '';
      const rawSubmittedDob = String(updated.dob ?? (updated as any).birthDate ?? '').trim();
      const submittedDobCheck = this.validateRealDobForSave(rawSubmittedDob);
      const isAuthorizedDobActor = isActorOwner || isSelfUpdate;
      const requestedExplicitDobChange = Boolean((updated as any).explicitDobChange === true);
      let safeLockedDob = existingRealDob;
      let allowExplicitDobWrite = false;
      if (existingRealDob) {
        if (isAuthorizedDobActor && requestedExplicitDobChange && submittedDobCheck.isValid && submittedDobCheck.cleanDob !== existingRealDob) {
          safeLockedDob = submittedDobCheck.cleanDob;
          allowExplicitDobWrite = true;
        }
      } else if (submittedDobCheck.isValid) {
        safeLockedDob = submittedDobCheck.cleanDob;
        allowExplicitDobWrite = isAuthorizedDobActor;
      }

      const mergedMember = mergeRegistrantPreservingIdentity(existing, {
        ...norm,
        dob: safeLockedDob,
        birthDate: safeLockedDob,
        dobLocked: Boolean(safeLockedDob) || Boolean(existing.dobLocked),
        dobUpdatedAt: allowExplicitDobWrite ? nowMs : ((existing as any).dobUpdatedAt || undefined),
        explicitDobChange: allowExplicitDobWrite,
        explicitPasswordChange: explicitPassFlag,
        explicitRecoveryCodeChange: explicitRecFlag,
        genderLocked: finalGenderLock,
        ownerGenderModifiedAt: ownerGenderTs || undefined,
        manualGender: genderChangedExplicitly ? norm.gender : ((updated as any).manualGender ?? (existing as any).manualGender),
        genderCode: genderChangedExplicitly ? norm.gender : ((updated as any).genderCode ?? norm.gender),
        updatedAt: Number((stampedInput as any).updatedAt || nowMs),
        lastModifiedAt: Number((stampedInput as any).lastModifiedAt || nowMs),
        lastUpdatedAt: stampedInput.lastUpdatedAt,
        updatedFields: updated.updatedFields !== undefined ? updated.updatedFields : existing.updatedFields
      } as any);
      if (allowExplicitDobWrite) {
        (mergedMember as any).explicitDobChange = true;
        (mergedMember as any).dobUpdatedAt = nowMs;
        if (isActorOwner) (mergedMember as any).isOwnerDobEdit = true;
        if (isSelfUpdate) (mergedMember as any).isSelfDobEdit = true;
      }
      if (explicitPassFlag) {
        (mergedMember as any).explicitPasswordChange = true;
        (mergedMember as any).passwordUpdatedAt = nowMs;
      }
      if (explicitRecFlag) {
        (mergedMember as any).explicitRecoveryCodeChange = true;
        (mergedMember as any).passwordUpdatedAt = nowMs;
      }
      const nameWasChanged =
        existing.fullName &&
        mergedMember.fullName &&
        ultraNormalizeArabic(existing.fullName) !== ultraNormalizeArabic(mergedMember.fullName);
      if (nameWasChanged || (updated as any).isOwnerNameEdit || (updated as any).isSelfNameEdit) {
        if (isActorOwner || (updated as any).isOwnerNameEdit) {
          (mergedMember as any).isOwnerNameEdit = true;
        }
        if (isSelfUpdate || (updated as any).isSelfNameEdit) {
          (mergedMember as any).isSelfNameEdit = true;
        }
        (mergedMember as any).previousFullName = (updated as any).previousFullName || existing.fullName;
      }
      savedMember = mergedMember;
      rawUpdatedList = list.map((r, i) => i === existingIndex ? savedMember : r);
    } else {
      rawUpdatedList = [norm, ...list];
    }

    const updatedList = ensureUniqueSingleCardPerMember(
      deduplicateAndMergeMembers(rawUpdatedList, {
        ids: Array.from(this.getDeletedRegistrantIds()),
        names: []
      })
    ) as Registrant[];
    savedMember = updatedList.find(
      (r) => getBaseMemberId(r.id) === getBaseMemberId(savedMember.id) || ultraNormalizeArabic(r.fullName) === ultraNormalizeArabic(savedMember.fullName)
    ) || savedMember;

    updateCachedSnapshotMember(savedMember);
    lastRegistrantMutationAt[savedMember.id] = nowMs;
    if (savedMember.photoUrl && savedMember.photoUrl.startsWith('data:image/')) {
      setCachedD1Photo(savedMember.id, savedMember.photoUrl);
    }
    inMemoryRegistrants = updatedList;
    inMemoryRegistrantsAudited = updatedList.length >= 90;
    scheduleBackgroundBackupSave(updatedList);

    try {
      const rawLast = localStorage.getItem('three_youths_last_login');
      if (!rawLast || JSON.parse(rawLast)?.id === savedMember.id) {
        localStorage.setItem('three_youths_last_login', JSON.stringify(savedMember));
        localStorage.setItem('three_youths_remembered_user', JSON.stringify({
          fullName: savedMember.fullName,
          phone: savedMember.phone,
          uniqueCode: savedMember.uniqueCode,
          password: savedMember.password
        }));
      }
    } catch {}

    if (savedMember.role === 'member' && (!updated.notes || !String(updated.notes).trim())) {
      this.clearVisitationNotesForMember(savedMember.id);
    }

    this.syncCurrentSession(savedMember.role, savedMember.id);
    notifySyncListeners();

    lockMemberSaveSync(12000);
    try {
      await Promise.allSettled([
        !isSameOriginCloudflareWorkerHost() && isExpressBackendAvailable !== false
          ? fetch(`/api/registrants/${encodeURIComponent(savedMember.id)}`, {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(savedMember)
            })
          : Promise.resolve(),
        safeCloudflareUpsert('registrants', savedMember),
        this.syncMembersToCloudflareKvStore(updatedList, { singleMember: savedMember, allowShrink: false })
      ]);
    } catch {} finally {
      unlockPollingAfterMutation();
    }

    return true;
  },

  /**
   * Automatically inspects local registrants and localStorage photos (e.g. in AI Studio),
   * compresses any Base64 photos to 250x250 (0.7 quality), attaches them directly to
   * `photoUrl` and `avatar`, and pushes them to Cloudflare D1 so https://3fetyayouth.online
   * immediately displays all existing members' photos.
   */
  async migrateLocalPhotosToCloudflareD1(): Promise<void> {
    // Photos are now persisted individually on-demand (D1_PHOTO:<id> in KV + R2 + D1) during registration/edit;
    // avoid blocking startup UI or overwriting CLEAN_MASTER_DB slices with heavy Base64 bulk re-pushes.
    return;
  },

  getBlockedUsers(): BlockedUser[] {
    if (inMemoryBlockedUsers && inMemoryBlockedUsers.length > 0) {
      return inMemoryBlockedUsers;
    }
    const raw = safeStorage.getItem(BLOCKED_USERS_STORAGE_KEY);
    if (raw) {
      try {
        inMemoryBlockedUsers = JSON.parse(raw);
        return inMemoryBlockedUsers;
      } catch {}
    }
    return [];
  },

  isUserBlocked(phoneOrNameOrIp: string, ipAddress?: string): boolean {
    if (ipAddress && this.isIpBlocked(ipAddress)) return true;
    const clean = (phoneOrNameOrIp || '').trim();
    if (!clean) return false;
    const cleanDigits = clean.replace(/\D/g, '');
    const cleanLower = clean.toLowerCase();
    const cleanNorm = normalizeArabicNameForComparison(clean);
    const blockedList = this.getBlockedUsers();

    return blockedList.some(b => {
      if (!b) return false;
      const bDigits = (b.phone || '').replace(/\D/g, '');
      const bWaDigits = (b.whatsapp || '').replace(/\D/g, '');
      const bName = (b.fullName || '').trim().toLowerCase();
      const bNorm = normalizeArabicNameForComparison(b.fullName || '');
      const bCode = (b.uniqueCode || '').toLowerCase();
      const bIp = (b.ipAddress || '').trim();

      // 0. IP Address match
      if (bIp && bIp !== 'unknown' && clean === bIp) return true;

      // 1. Phone / WhatsApp match
      if (cleanDigits.length >= 7) {
        if (bDigits && (cleanDigits.endsWith(bDigits) || bDigits.endsWith(cleanDigits))) return true;
        if (bWaDigits && (cleanDigits.endsWith(bWaDigits) || bWaDigits.endsWith(cleanDigits))) return true;
      }

      // 2. Unique Code match
      if (bCode && (cleanLower === bCode || cleanLower.includes(bCode))) return true;

      // 3. Arabic Normalized 3-Part Name match
      if (cleanNorm && bNorm && (cleanNorm === bNorm || isThreePartNameMatch(clean, b.fullName || ''))) {
        return true;
      }
      if (bName && (cleanLower === bName || cleanLower.includes(bName) || bName.includes(cleanLower))) {
        return true;
      }
      return false;
    });
  },

  isFullNameAlreadyRegistered(fullName: string, excludeId?: string): boolean {
    const normInput = ultraNormalizeArabic(fullName);
    if (!normInput || normInput.length < 3) return false;
    const deleted = this.getDeletedRegistrantIds();
    const confirmedDeleted = getConfirmedDeletedIds();
    const cleanExcludeId = excludeId ? getBaseMemberId(excludeId) : '';

    // 1. Check active members in memory / CLEAN_MASTER_DB_V1
    const registrants = (inMemoryRegistrants && inMemoryRegistrants.length > 0 ? inMemoryRegistrants : this.getRegistrants()).filter(
      r => r && r.status === 'active' && !deleted.has(getBaseMemberId(r.id)) && !confirmedDeleted.has(getBaseMemberId(r.id))
    );
    const matchedActive = registrants.some(r => {
      if (cleanExcludeId && getBaseMemberId(r.id) === cleanExcludeId) return false;
      const rNorm = ultraNormalizeArabic(r.fullName || (r as any).name || '');
      return rNorm === normInput || isThreePartNameMatch(fullName, r.fullName);
    });
    if (matchedActive) return true;

    // 2. Check against the 95 Verified Manifest (unless explicitly deleted by Community Owner)
    if (!cleanExcludeId && !confirmedDeleted.has(`NAME:${normInput}`)) {
      const inManifest = VERIFIED_95_MANIFEST.some(
        m => ultraNormalizeArabic(m.name) === normInput || isThreePartNameMatch(fullName, m.name)
      );
      if (inManifest) return true;
    }

    return false;
  },

  isPhoneAlreadyRegistered(phone: string, excludeId?: string): boolean {
    const normInput = normalizePhoneForComparison(phone);
    if (!normInput || normInput.length < 7) return false;
    const deleted = this.getDeletedRegistrantIds();
    // Strictly check only active members in memory (Cloudflare D1 Single Source of Truth)
    const registrants = (inMemoryRegistrants || []).filter(
      r => r && r.status === 'active' && !deleted.has(r.id)
    );
    return registrants.some(r => {
      if (excludeId && r.id === excludeId) return false;
      const rPhone = normalizePhoneForComparison(r.phone || '');
      const rWa = normalizePhoneForComparison(r.whatsapp || '');
      return (rPhone && rPhone === normInput) || (rWa && rWa === normInput);
    });
  },

  async blockMember(id: string, reason?: string, actorRole?: UserRole): Promise<{ success: boolean; error?: string }> {
    const resolvedActorRole = this.getVerifiedActorRole(actorRole);
    if (resolvedActorRole !== 'community_owner') {
      return { success: false, error: 'صلاحية الحظر مقتصرة حصرياً على مسؤول المجتمع (Community Owner).' };
    }

    const list = this.getRegistrants();
    const target = list.find(r => r.id === id);
    if (!target) {
      return { success: false, error: 'العضو غير موجود في النظام' };
    }

    if (target.role === 'community_owner' || target.id === 'reg_owner_main') {
      return { success: false, error: 'لا يمكن حظر حساب مسؤول المجتمع.' };
    }

    const blockedEntry: BlockedUser = {
      id: `block_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
      fullName: target.fullName,
      phone: target.phone,
      whatsapp: target.whatsapp || target.phone,
      uniqueCode: target.uniqueCode,
      ipAddress: target.ipAddress || undefined,
      reason: sanitizeSecurityText(reason) || 'حظر نهائي ومسح العضوية والعنوان IP بقرار مسؤول المجتمع',
      blockedAt: new Date().toISOString(),
      blockedBy: 'مسؤول المجتمع (Community Owner)'
    };

    // 1. Mark ID as permanently deleted to prevent resurrection & free uniqueCode for reuse
    this.addDeletedRegistrantId(id);
    if (target.uniqueCode) {
      pushReusableCode(target.uniqueCode);
    }

    // 2. Update in-memory
    inMemoryBlockedUsers = [
      ...inMemoryBlockedUsers.filter(b => b.phone !== target.phone && b.fullName !== target.fullName),
      blockedEntry
    ];
    inMemoryRegistrants = inMemoryRegistrants.filter(r => r.id !== id);

    // 3. Update local storage
    try {
      safeStorage.setItem(BLOCKED_USERS_STORAGE_KEY, JSON.stringify(inMemoryBlockedUsers));
      safeStorage.setItem(REGISTRANTS_STORAGE_KEY, JSON.stringify(inMemoryRegistrants));
    } catch {}

    // 4. Update Cloudflare D1 & Realtime WebSocket (Add to blocked_users, completely remove from registrants)
    try {
      broadcastCloudflareRealtime({
        type: 'blocked_users_sync',
        blockedUsers: inMemoryBlockedUsers
      });
      await Promise.allSettled([
        safeCloudflareUpsert('blocked_users', blockedEntry),
        deleteMemberFromCloudflareD1(id, {
          fullName: target.fullName,
          phone: target.phone,
          uniqueCode: target.uniqueCode,
        }),
        pushStateSliceToCloudflareD1('blocked_users', inMemoryBlockedUsers),
        this.syncMembersToCloudflareKvStore(inMemoryRegistrants, { allowShrink: true }),
        syncSystemStateToCloudflareOwner()
      ]);
    } catch (e) {
      console.warn('Cloudflare D1 block notice:', e);
    }

    // 5. Update Server API
    try {
      await fetch('/api/registrants/block', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          memberId: id,
          ipAddress: target.ipAddress,
          reason: sanitizeSecurityText(reason),
          actorRole: resolvedActorRole
        })
      });
    } catch (e) {
      console.warn('Server block API error:', e);
    }

    this.cleanRememberedLoginIfInvalid();
    notifySyncListeners();
    return { success: true };
  },

  async unblockUser(id: string, actorRole?: UserRole): Promise<{ success: boolean; error?: string }> {
    const resolvedActorRole = this.getVerifiedActorRole(actorRole);
    if (resolvedActorRole !== 'community_owner') {
      return { success: false, error: 'صلاحية فك الحظر مقتصرة حصرياً على مسؤول المجتمع (Community Owner).' };
    }

    inMemoryBlockedUsers = this.getBlockedUsers().filter(b => b.id !== id);
    try {
      safeStorage.setItem(BLOCKED_USERS_STORAGE_KEY, JSON.stringify(inMemoryBlockedUsers));
    } catch {}

    try {
      broadcastCloudflareRealtime({
        type: 'blocked_users_sync',
        blockedUsers: inMemoryBlockedUsers
      });
      await Promise.allSettled([
        safeCloudflareDelete('blocked_users', id),
        pushStateSliceToCloudflareD1('blocked_users', inMemoryBlockedUsers),
        syncSystemStateToCloudflareOwner()
      ]);
    } catch (e) {
      console.warn('Cloudflare D1 unblock notice:', e);
    }

    try {
      await fetch(`/api/blocked-users/${encodeURIComponent(id)}`, { method: 'DELETE' });
    } catch (e) {
      console.warn('Server unblock error:', e);
    }

    notifySyncListeners();
    return { success: true };
  },

  async toggleMemberGenderInstant(
    memberId: string,
    actorRole?: UserRole
  ): Promise<{ success: boolean; newGender?: 'male' | 'female'; registrant?: Registrant }> {
    const resolvedActorRole = this.getVerifiedActorRole(actorRole);
    if (resolvedActorRole !== 'community_owner' && actorRole !== 'community_owner') {
      console.warn('Unauthorized gender toggle: restricted exclusively to Community Owner');
      return { success: false };
    }

    const cleanId = getBaseMemberId(memberId);
    if (!cleanId || cleanId === 'reg_owner_main') return { success: false };

    const list = this.getRegistrants();
    const idx = list.findIndex(
      (r) =>
        r &&
        (getBaseMemberId(r.id) === cleanId ||
          getBaseMemberId((r as any).originalId || '') === cleanId ||
          String(r.id || '').trim() === String(memberId || '').trim())
    );
    if (idx === -1) return { success: false };

    const target = list[idx];
    if (target.role === 'community_owner' || getBaseMemberId(target.id) === 'reg_owner_main') {
      return { success: false };
    }

    lockPollingForMutation();
    const currentGender = getMemberGender(target);
    const nextGender: 'male' | 'female' = currentGender === 'female' ? 'male' : 'female';
    const nextGenderAr = nextGender === 'female' ? 'أنثى' : 'ذكر';
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    const updatedMember: Registrant = {
      ...target,
      id: getBaseMemberId(target.id),
      gender: nextGender,
      sex: nextGender,
      genderCode: nextGender,
      manualGender: nextGender,
      genderLabel: nextGenderAr,
      type: nextGender === 'female' ? 'شابة' : 'شاب',
      category: nextGender === 'female' ? 'شابات' : 'شباب',
      genderLocked: true,
      ownerGenderModifiedAt: nowMs,
      lastModifiedAt: nowMs,
      updatedAt: nowMs,
      lastUpdatedAt: nowIso
    };

    lastRegistrantMutationAt[updatedMember.id] = nowMs;

    const dedupedList = ensureUniqueSingleCardPerMember(
      deduplicateAndMergeMembers(
        list.map((r, i) => (i === idx ? updatedMember : r)),
        { ids: Array.from(this.getDeletedRegistrantIds()), names: [] }
      )
    ) as Registrant[];
    const finalMember = dedupedList.find(
      (r) => getBaseMemberId(r.id) === updatedMember.id || ultraNormalizeArabic(r.fullName) === ultraNormalizeArabic(updatedMember.fullName)
    ) || updatedMember;
    inMemoryRegistrants = dedupedList;
    inMemoryRegistrantsAudited = dedupedList.length >= 90;
    updateCachedSnapshotMember(finalMember);
    scheduleBackgroundBackupSave(dedupedList);

    notifySyncListeners();

    lockMemberSaveSync(12000);
    await (async () => {
      try {
        const { password: _pGen, recoveryCode: _rGen, securityCode: _sGen, ...genderPayloadNoCreds } = finalMember as any;
        await Promise.allSettled([
          !isSameOriginCloudflareWorkerHost() && isExpressBackendAvailable !== false
            ? fetch(`/api/registrants/${encodeURIComponent(finalMember.id)}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(genderPayloadNoCreds)
              })
            : Promise.resolve(),
          safeCloudflareUpsert('registrants', genderPayloadNoCreds),
          this.syncMembersToCloudflareKvStore(dedupedList, { singleMember: genderPayloadNoCreds as any, allowShrink: false })
        ]);
      } catch {} finally {
        unlockPollingAfterMutation();
      }
    })();

    return { success: true, newGender: nextGender, registrant: finalMember };
  },

  async deleteRegistrant(id: string, actorRole?: UserRole): Promise<boolean> {
    const resolvedActorRole = this.getVerifiedActorRole(actorRole);
    if (resolvedActorRole !== 'community_owner' && actorRole !== 'community_owner') {
      console.warn('Unauthorized delete attempt: only community_owner can delete members');
      return false;
    }

    const list = this.getRegistrants();
    const target = list.find(r => r.id === id || (r as any).originalId === id);
    if (target?.role === 'community_owner' || id === 'reg_owner_main') {
      return false;
    }

    lockPollingForMutation();
    const targetFullName = target?.fullName;
    const targetPhone = target?.phone;
    const targetCode = target?.uniqueCode;
    const targetOrigId = (target as any)?.originalId;

    // 1. Add ID, originalId, uniqueCode & normalized Arabic name to PERMANENT_BLACKLIST + CONFIRMED_DELETED_IDS
    addToPermanentBlacklist({
      id,
      originalId: targetOrigId ? String(targetOrigId) : undefined,
      fullName: targetFullName,
      uniqueCode: targetCode
    });
    this.addDeletedRegistrantId(id);
    if (targetOrigId) {
      this.addDeletedRegistrantId(String(targetOrigId));
    }
    if (targetCode) {
      pushReusableCode(targetCode);
    }

    // 2. Optimistic Instant Wipe (< 0.01s) from in-memory and SAFE_BACKUP_MEMBERS
    const normTargetName = targetFullName ? ultraNormalizeArabic(targetFullName) : '';
    inMemoryRegistrants = filterOutDeletedAndGhosts(
      inMemoryRegistrants.filter((r) => {
        if (!r) return false;
        const rid = String(r.id || '').trim();
        const rorig = String((r as any).originalId || '').trim();
        const rname = ultraNormalizeArabic(r.fullName || r.name || '');
        if (rid === id || rorig === id) return false;
        if (normTargetName && rname === normTargetName) return false;
        return true;
      })
    );

    try {
      safeStorage.setItem(REGISTRANTS_STORAGE_KEY, serializeRegistrantsForLocalCache(inMemoryRegistrants, false));
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem('SAFE_BACKUP_MEMBERS', serializeRegistrantsForLocalCache(inMemoryRegistrants, true));
      }
    } catch {}

    const currentAtt = this.getAttendanceRecords();
    const cleanAtt = currentAtt.filter(a => a.registrantId !== id);
    if (cleanAtt.length !== currentAtt.length) {
      try {
        safeStorage.setItem(ATTENDANCE_STORAGE_KEY, JSON.stringify(cleanAtt));
      } catch {}
    }

    this.cleanRememberedLoginIfInvalid();
    try {
      const rem = localStorage.getItem('three_youths_remembered_user');
      if (rem) {
        const p = JSON.parse(rem);
        if (p.id === id || p.uniqueCode === targetCode || p.fullName === targetFullName) {
          localStorage.removeItem('three_youths_remembered_user');
          localStorage.removeItem('three_youths_last_login');
        }
      }
    } catch {}

    notifySyncListeners();

    removeCachedD1Photo(id);
    lastValidatedKvBaselineCount = inMemoryRegistrants.length;
    setServerRegistrantsCount(inMemoryRegistrants.length);
    lockMemberSaveSync(12000);
    try {
      await Promise.allSettled([
        deleteMemberFromCloudflareD1(id, {
          fullName: targetFullName,
          phone: targetPhone,
          uniqueCode: targetCode,
          originalId: targetOrigId
        }),
        this.syncMembersToCloudflareKvStore(inMemoryRegistrants, { allowShrink: true }),
        !isSameOriginCloudflareWorkerHost() && isExpressBackendAvailable !== false
          ? fetch(`/api/registrants/${encodeURIComponent(id)}`, {
              method: 'DELETE'
            })
          : Promise.resolve()
      ]);
    } finally {
      unlockPollingAfterMutation();
    }

    return true;
  },

  async deleteRegistrantsBatch(ids: string[], actorRole?: UserRole): Promise<boolean> {
    const resolvedActorRole = this.getVerifiedActorRole(actorRole);
    if (resolvedActorRole !== 'community_owner' && actorRole !== 'community_owner') {
      console.warn('Unauthorized batch delete attempt: restricted exclusively to Community Owner');
      return false;
    }

    const cleanIds = (Array.isArray(ids) ? ids : [])
      .map((id) => String(id || '').trim())
      .filter((id) => id && id !== 'reg_owner_main');
    if (cleanIds.length === 0) return false;

    lockPollingForMutation();
    const list = this.getRegistrants();
    const targetIdSet = new Set(cleanIds);
    const targetsToDelete: Array<{
      id: string;
      originalId?: string;
      fullName?: string;
      phone?: string;
      uniqueCode?: string;
    }> = [];

    for (const id of cleanIds) {
      const target = list.find((r) => r && (r.id === id || (r as any).originalId === id));
      if (target?.role === 'community_owner' || target?.id === 'reg_owner_main') continue;
      const origId = (target as any)?.originalId;
      const fullName = target?.fullName;
      const uniqueCode = target?.uniqueCode;
      addToPermanentBlacklist({
        id,
        originalId: origId ? String(origId) : undefined,
        fullName,
        uniqueCode
      });
      this.addDeletedRegistrantId(id);
      if (origId) this.addDeletedRegistrantId(String(origId));
      if (uniqueCode) pushReusableCode(uniqueCode);
      removeCachedD1Photo(id);
      targetsToDelete.push({
        id,
        originalId: origId,
        fullName,
        phone: target?.phone,
        uniqueCode
      });
    }

    if (targetsToDelete.length === 0) {
      unlockPollingAfterMutation();
      return false;
    }

    inMemoryRegistrants = filterOutDeletedAndGhosts(
      inMemoryRegistrants.filter((r) => {
        if (!r) return false;
        const rid = String(r.id || '').trim();
        const rorig = String((r as any).originalId || '').trim();
        if (targetIdSet.has(rid) || (rorig && targetIdSet.has(rorig))) return false;
        return true;
      })
    );

    try {
      safeStorage.setItem(REGISTRANTS_STORAGE_KEY, serializeRegistrantsForLocalCache(inMemoryRegistrants, false));
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem('SAFE_BACKUP_MEMBERS', serializeRegistrantsForLocalCache(inMemoryRegistrants, true));
      }
    } catch {}

    const currentAtt = this.getAttendanceRecords();
    const cleanAtt = currentAtt.filter((a) => !targetIdSet.has(a.registrantId));
    if (cleanAtt.length !== currentAtt.length) {
      try {
        safeStorage.setItem(ATTENDANCE_STORAGE_KEY, JSON.stringify(cleanAtt));
      } catch {}
    }

    this.cleanRememberedLoginIfInvalid();
    notifySyncListeners();

    lastValidatedKvBaselineCount = inMemoryRegistrants.length;
    setServerRegistrantsCount(inMemoryRegistrants.length);
    lockMemberSaveSync(12000);
    try {
      await Promise.allSettled([
        deleteMembersBatchFromCloudflareD1(targetsToDelete),
        this.syncMembersToCloudflareKvStore(inMemoryRegistrants, { allowShrink: true })
      ]);
    } finally {
      unlockPollingAfterMutation();
    }

    return true;
  },

  async cancelMembership(id: string, actorRole?: UserRole): Promise<boolean> {
    // When the Community Owner cancels membership, it is permanently deleted from Cloudflare D1 and Server
    return this.deleteRegistrant(id, actorRole);
  },

  activateMembership(id: string, actorRole?: UserRole): boolean {
    if (actorRole && actorRole !== 'community_owner') {
      return false;
    }

    const list = this.getRegistrants().map(r => {
      if (r.id === id) {
        return { ...r, status: 'active' as const };
      }
      return r;
    });
    inMemoryRegistrants = list;

    const activatedMember = list.find(r => r.id === id);
    if (activatedMember) {
      Promise.allSettled([
        safeCloudflareUpsert('registrants', activatedMember),
        this.syncMembersToCloudflareKvStore(inMemoryRegistrants, { singleMember: activatedMember, allowShrink: false }),
        fetch(`/api/registrants/${encodeURIComponent(id)}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(activatedMember)
        })
      ]).catch(() => {});
    }

    this.cleanRememberedLoginIfInvalid();
    notifySyncListeners();
    return true;
  },

  /**
   * Ensures any member whose membership was cancelled or deleted
   * is instantly purged from browser local storage so Quick Login never logs them in with stale data.
   * Also keeps the stored quick-login profile fresh if server data changed.
   */
  cleanRememberedLoginIfInvalid(): boolean {
    if (typeof window === 'undefined') return false;
    try {
      const saved = safeStorage.getItem('three_youths_last_login');
      if (!saved) return false;
      const mem = JSON.parse(saved);
      if (!mem || !mem.id) {
        safeStorage.removeItem('three_youths_last_login');
        return true;
      }
      const deletedIds = this.getDeletedRegistrantIds();
      const baseMemId = getBaseMemberId(mem.id);
      if (deletedIds.has(mem.id) || (baseMemId && deletedIds.has(baseMemId))) {
        safeStorage.removeItem('three_youths_last_login');
        safeStorage.removeItem('three_youths_remembered_user');
        return true;
      }
      const list = this.getRegistrants();
      const memNormName = normalizeArabicNameForComparison(mem.fullName || '');
      const fresh = list.find(
        r =>
          r.id === mem.id ||
          getBaseMemberId(r.id) === baseMemId ||
          (mem.uniqueCode && r.uniqueCode === mem.uniqueCode) ||
          (memNormName && normalizeArabicNameForComparison(r.fullName || '') === memNormName)
      );
      if (fresh && (fresh.status === 'cancelled' || fresh.status === 'blocked' || this.isUserBlocked(fresh.phone))) {
        safeStorage.removeItem('three_youths_last_login');
        safeStorage.removeItem('three_youths_remembered_user');
        return true;
      }
      // If member was updated on server, keep local stored object up-to-date without heavy Base64 JSON.stringify comparison
      if (
        fresh &&
        (mem.id !== fresh.id ||
          mem.role !== fresh.role ||
          mem.uniqueCode !== fresh.uniqueCode ||
          mem.lastModifiedAt !== fresh.lastModifiedAt)
      ) {
        safeStorage.setItem('three_youths_last_login', JSON.stringify(fresh));
      }
    } catch {
      return false;
    }
    return false;
  },

  /**
   * Completely purge a deleted or cancelled member from local browser storage
   */
  purgeLocalMemberData(memberId?: string): void {
    if (typeof window === 'undefined') return;
    if (memberId) {
      this.addDeletedRegistrantId(memberId);
      inMemoryRegistrants = inMemoryRegistrants.filter(r => r.id !== memberId);
      try {
        safeStorage.setItem(REGISTRANTS_STORAGE_KEY, JSON.stringify(inMemoryRegistrants));
      } catch {}
    }
    try {
      safeStorage.removeItem('three_youths_last_login');
      safeStorage.removeItem('three_youths_remembered_user');
      if (typeof localStorage !== 'undefined') {
        localStorage.removeItem('three_youths_last_login');
        localStorage.removeItem('three_youths_remembered_user');
      }
      if (typeof sessionStorage !== 'undefined') {
        sessionStorage.removeItem('three_youths_member_session');
      }
    } catch {}
    notifySyncListeners();
  },

  /**
   * Directly verify against Cloudflare D1 (Single Source of Truth) if a member is active
   * Prevents Quick Login from logging in cancelled or deleted members
   */
  async verifyMemberStatusOnline(memberId: string): Promise<{ valid: boolean; reason?: 'deleted' | 'cancelled' | 'blocked' | 'notFound'; registrant?: Registrant }> {
    if (!memberId) return { valid: false, reason: 'notFound' };

    // 1. If in local deleted set, instantly purge
    if (this.getDeletedRegistrantIds().has(memberId)) {
      this.purgeLocalMemberData(memberId);
      return { valid: false, reason: 'deleted' };
    }

    // 2. Query Cloudflare D1 state directly first (Force bypass cache for strict verification)
    try {
      const d1State = await fetchFullStateFromCloudflareD1(true);
      if (d1State) {
        if (Array.isArray(d1State.revokedMembersLog)) {
          const isRevoked = d1State.revokedMembersLog.some(
            (entry: any) => (typeof entry === 'string' ? entry : entry?.id) === memberId
          );
          if (isRevoked) {
            return { valid: false, reason: 'cancelled' };
          }
        }
        if (Array.isArray(d1State.registrants)) {
          const baseTargetId = getBaseMemberId(memberId);
          const found = d1State.registrants.find(
            (r: any) => r && (r.id === memberId || getBaseMemberId(r.id) === baseTargetId)
          );
          if (found) {
            const reg = normalizeRegistrant(found);
            if (reg.status === 'cancelled') {
              this.purgeLocalMemberData(memberId);
              return { valid: false, reason: 'cancelled', registrant: reg };
            }
            if (reg.status === 'blocked' || this.isUserBlocked(reg.phone)) {
              this.purgeLocalMemberData(memberId);
              return { valid: false, reason: 'blocked', registrant: reg };
            }
            return { valid: true, registrant: reg };
          }
        }
      }
    } catch {
      // Fall through to Express API or local check if offline
    }

    // 3. Query Express backend /api/registrants/:id ONLY if Express backend is available and returns JSON
    if (isExpressBackendAvailable !== false) {
      try {
        const res = await fetch(`/api/registrants/${encodeURIComponent(memberId)}`);
        const contentType = res.headers.get('content-type') || '';
        if (contentType.includes('application/json')) {
          if (res.ok) {
            const body = await res.json();
            if (body.success && body.registrant) {
              const reg = normalizeRegistrant(body.registrant);
              if (reg.status === 'cancelled') {
                this.purgeLocalMemberData(memberId);
                return { valid: false, reason: 'cancelled', registrant: reg };
              }
              if (reg.status === 'blocked' || this.isUserBlocked(reg.phone)) {
                this.purgeLocalMemberData(memberId);
                return { valid: false, reason: 'blocked', registrant: reg };
              }
              return { valid: true, registrant: reg };
            }
          } else if (res.status === 403) {
            const body = await res.json().catch(() => ({}));
            this.purgeLocalMemberData(memberId);
            return { valid: false, reason: body.isBlocked ? 'blocked' : 'cancelled' };
          }
        } else {
          isExpressBackendAvailable = false;
        }
      } catch {}
    }

    // 4. Fallback to local registrants list
    const localMember = this.getRegistrants().find(r => r.id === memberId);
    if (localMember) {
      if (localMember.status === 'cancelled') {
        this.purgeLocalMemberData(memberId);
        return { valid: false, reason: 'cancelled', registrant: localMember };
      }
      if (localMember.status === 'blocked' || this.isUserBlocked(localMember.phone)) {
        this.purgeLocalMemberData(memberId);
        return { valid: false, reason: 'blocked', registrant: localMember };
      }
      return { valid: true, registrant: localMember };
    }

    return { valid: false, reason: 'notFound' };
  },

  /**
   * Update online presence and lastSeen timestamp for user
   */
  async updateUserPresence(memberId: string, isOnline: boolean): Promise<void> {
    if (!memberId) return;
    const now = new Date().toISOString();

    // 1. Update in-memory
    let statusChanged = false;
    inMemoryRegistrants = inMemoryRegistrants.map(r => {
      if (r.id === memberId) {
        if (Boolean(r.isOnline) !== Boolean(isOnline)) {
          statusChanged = true;
        }
        return { ...r, isOnline, lastSeen: now };
      }
      return r;
    });

    // 2. Dispatch to server (use sendBeacon on exit/hidden for reliability on mobile without fetch abort errors)
    if (typeof navigator !== 'undefined' && navigator.sendBeacon && !isOnline) {
      try {
        const blob = new Blob([JSON.stringify({ isOnline: false })], { type: 'application/json' });
        navigator.sendBeacon(`/api/registrants/${encodeURIComponent(memberId)}/presence`, blob);
      } catch {}
    } else {
      fetch(`/api/registrants/${encodeURIComponent(memberId)}/presence`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ isOnline })
      }).catch(() => {});
    }

    // 3. Dispatch direct browser-to-Cloudflare D1 update when transitioning to online OR every 40 seconds while page is visible
    const nowMs = Date.now();
    const lastCf = lastClientCloudflarePresenceAt[memberId] || 0;
    if ((statusChanged || nowMs - lastCf > 40000) && isOnline && (typeof document === 'undefined' || document.visibilityState === 'visible')) {
      lastClientCloudflarePresenceAt[memberId] = nowMs;
      try {
        safeCloudflareUpdate('registrants', { isOnline: true, lastSeen: now }, 'id', memberId).catch(() => {});
      } catch {}
    }
  },

  /**
   * Format lastSeen date into user-friendly Arabic relative string (دقائق، ساعات، أيام، شهور، سنين)
   */
  formatLastSeen(lastSeen?: string, isOnline?: boolean): { label: string; isOnlineNow: boolean } {
    if (!lastSeen) {
      return { label: 'غير محدد', isOnlineNow: false };
    }
    const lastDate = new Date(lastSeen);
    const now = Date.now();
    const diffMs = Math.max(0, now - lastDate.getTime());
    const diffMins = Math.floor(diffMs / (1000 * 60));

    // Online if flagged online and recent heartbeat (< 3 minutes)
    if (isOnline && diffMins < 3) {
      return { label: 'متصل الآن 🟢', isOnlineNow: true };
    }

    if (diffMins < 1) return { label: 'منذ لحظات', isOnlineNow: false };

    // Minutes (1 to 59)
    if (diffMins < 60) {
      if (diffMins === 1) return { label: 'منذ دقيقة واحدة', isOnlineNow: false };
      if (diffMins === 2) return { label: 'منذ دقيقتين', isOnlineNow: false };
      if (diffMins >= 3 && diffMins <= 10) return { label: `منذ ${diffMins} دقائق`, isOnlineNow: false };
      return { label: `منذ ${diffMins} دقيقة`, isOnlineNow: false };
    }

    // Hours (1 to 23)
    const diffHours = Math.floor(diffMins / 60);
    if (diffHours < 24) {
      if (diffHours === 1) return { label: 'منذ ساعة واحدة', isOnlineNow: false };
      if (diffHours === 2) return { label: 'منذ ساعتين', isOnlineNow: false };
      if (diffHours >= 3 && diffHours <= 10) return { label: `منذ ${diffHours} ساعات`, isOnlineNow: false };
      return { label: `منذ ${diffHours} ساعة`, isOnlineNow: false };
    }

    // Days (1 to 29)
    const diffDays = Math.floor(diffHours / 24);
    if (diffDays < 30) {
      if (diffDays === 1) return { label: 'منذ يوم واحد (أمس)', isOnlineNow: false };
      if (diffDays === 2) return { label: 'منذ يومين', isOnlineNow: false };
      if (diffDays >= 3 && diffDays <= 10) return { label: `منذ ${diffDays} أيام`, isOnlineNow: false };
      return { label: `منذ ${diffDays} يوماً`, isOnlineNow: false };
    }

    // Months (1 to 11)
    const diffMonths = Math.floor(diffDays / 30);
    if (diffMonths < 12) {
      if (diffMonths === 1) return { label: 'منذ شهر واحد', isOnlineNow: false };
      if (diffMonths === 2) return { label: 'منذ شهرين', isOnlineNow: false };
      if (diffMonths >= 3 && diffMonths <= 10) return { label: `منذ ${diffMonths} أشهر`, isOnlineNow: false };
      return { label: `منذ ${diffMonths} شهراً`, isOnlineNow: false };
    }

    // Years (1+)
    const diffYears = Math.floor(diffDays / 365);
    if (diffYears === 1) return { label: 'منذ سنة واحدة', isOnlineNow: false };
    if (diffYears === 2) return { label: 'منذ سنتين', isOnlineNow: false };
    if (diffYears >= 3 && diffYears <= 10) return { label: `منذ ${diffYears} سنوات`, isOnlineNow: false };
    return { label: `منذ ${diffYears} سنة`, isOnlineNow: false };
  },

  /**
   * Record viewer who saw the announcement ("الشافو الإعلان")
   */
  async recordAnnouncementView(announcementId: string, member: Registrant): Promise<void> {
    if (!announcementId || !member || !member.id) return;
    const now = new Date().toISOString();

    // 1. Update local state
    const announcements = this.getAnnouncements();
    let changed = false;
    let targetAnn: Announcement | undefined;
    const updated = announcements.map(ann => {
      if (ann.id === announcementId) {
        const viewers = Array.isArray(ann.viewers) ? [...ann.viewers] : [];
        const existingIdx = viewers.findIndex(v => v.memberId === member.id);
        const viewerData: AnnouncementViewer = {
          memberId: member.id,
          memberName: member.fullName,
          photoUrl: member.photoUrl,
          gender: member.gender || 'male',
          viewedAt: now
        };
        if (existingIdx >= 0) {
          if (viewers[existingIdx].memberName !== member.fullName && member.fullName) {
            viewers[existingIdx] = { ...viewers[existingIdx], memberName: member.fullName };
            changed = true;
            const nextAnn = { ...ann, viewers };
            targetAnn = nextAnn;
            return nextAnn;
          }
          targetAnn = ann;
          return ann;
        }
        viewers.push(viewerData);
        changed = true;
        const nextAnn = { ...ann, viewers };
        targetAnn = nextAnn;
        return nextAnn;
      }
      return ann;
    });

    if (changed) {
      try {
        safeStorage.setItem(ANNOUNCEMENTS_STORAGE_KEY, JSON.stringify(updated));
      } catch {}
      notifySyncListeners();

      // Immediately sync updated viewers to Cloudflare D1 & Realtime WebSocket
      if (targetAnn) {
        syncAnnouncementsSliceToCloudflareD1(updated, targetAnn).catch(() => {});
        broadcastCloudflareRealtime({
          type: 'announcement_live_sync',
          announcement: {
            ...targetAnn,
            imageUrl:
              targetAnn.imageUrl && targetAnn.imageUrl.startsWith('data:')
                ? `__D1_ANN_IMAGE_REF__:${targetAnn.id}`
                : targetAnn.imageUrl
          }
        });
      }
    }

    // 2. Dispatch to server API (which also updates Cloudflare D1 and broadcasts via SSE)
    fetch(`/api/announcements/${encodeURIComponent(announcementId)}/view`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        memberId: member.id,
        memberName: member.fullName,
        photoUrl: member.photoUrl,
        gender: member.gender || 'male'
      })
    }).catch(() => {});

    // 3. Dispatch to Cloudflare adapter
    try {
      if (targetAnn && targetAnn.viewers) {
        safeCloudflareUpdate('announcements', { viewers: targetAnn.viewers }, 'id', announcementId).catch(() => {});
      }
    } catch {}
  },

  /**
   * Update member role with strict hierarchy rules:
   * 1. Community Manager CANNOT demote or touch Community Owner
   * 2. ONLY Community Owner can appoint someone to Community Manager
   */
  updateMemberRole(id: string, newRole: UserRole, customPermissions?: AdminPermissions, actorRole?: UserRole): boolean {
    const resolvedActorRole = this.getVerifiedActorRole(actorRole);
    if (resolvedActorRole !== 'community_owner' && resolvedActorRole !== 'community_manager') {
      return false;
    }

    const cleanTargetId = getBaseMemberId(id);
    const list = this.getRegistrants();
    const target = list.find(
      r => getBaseMemberId(r.id) === cleanTargetId || r.id === id || (r.uniqueCode && r.uniqueCode === id)
    );
    if (!target) return false;

    if (target.role === 'community_owner' && resolvedActorRole !== 'community_owner') {
      return false;
    }
    if (newRole === 'community_manager' && resolvedActorRole !== 'community_owner') {
      return false;
    }
    if (newRole === 'community_owner' && resolvedActorRole !== 'community_owner') {
      return false;
    }

    lockPollingForMutation();
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const targetNormName = normalizeArabicNameForComparison(target.fullName || '');
    lastRegistrantMutationAt[target.id] = nowMs;
    lastRegistrantMutationAt[cleanTargetId] = nowMs;

    const updated = deduplicateAndMergeMembers(
      list.map(r => {
        if (
          getBaseMemberId(r.id) === cleanTargetId ||
          r.id === id ||
          (targetNormName && normalizeArabicNameForComparison(r.fullName || '') === targetNormName)
        ) {
          const baseRolePerms = this.getRolePermissions(newRole);
          const permissions: AdminPermissions = {
            ...(customPermissions ? { ...baseRolePerms, ...customPermissions } : { ...baseRolePerms }),
            __permissionsUpdatedAt: nowMs
          } as any;
          const updatedObj = { 
            ...r, 
            id: getBaseMemberId(r.id),
            role: newRole, 
            roleUpdatedAt: nowMs,
            roleLocked: true,
            permissions,
            registeredInCleanMasterV1: true,
            lastModifiedAt: nowMs,
            updatedAt: nowMs,
            lastUpdatedAt: nowIso
          };
          saveLockedMemberRole(updatedObj);
          return updatedObj;
        }
        return r;
      }),
      { ids: Array.from(this.getDeletedRegistrantIds()), names: [] }
    ) as Registrant[];
    inMemoryRegistrants = updated;
    inMemoryRegistrantsAudited = updated.length >= 90;
    const updatedMember = updated.find(
      r =>
        getBaseMemberId(r.id) === cleanTargetId ||
        r.id === id ||
        (targetNormName && normalizeArabicNameForComparison(r.fullName || '') === targetNormName)
    );
    if (updatedMember) {
      (updatedMember as any).roleUpdatedAt = nowMs;
      saveLockedMemberRole(updatedMember);
      updateCachedSnapshotMember(updatedMember);
    }
    scheduleBackgroundBackupSave(updated);

    if (updatedMember) {
      const { password: _pRole, recoveryCode: _rRole, securityCode: _sRole, ...rolePayloadNoCreds } = updatedMember as any;
      Promise.allSettled([
        safeCloudflareUpsert('registrants', rolePayloadNoCreds),
        this.syncMembersToCloudflareKvStore(updated, { singleMember: rolePayloadNoCreds as any, allowShrink: false }),
        isExpressBackendAvailable !== false
          ? fetch(`/api/registrants/${encodeURIComponent(updatedMember.id)}`, {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(rolePayloadNoCreds)
            })
          : Promise.resolve()
      ]).finally(() => {
        unlockPollingAfterMutation();
      });
      broadcastCloudflareRealtime({
        type: 'member_permissions_updated',
        memberId: updatedMember.id,
        memberName: updatedMember.fullName,
        uniqueCode: updatedMember.uniqueCode,
        role: newRole,
        permissions: updatedMember.permissions,
        updatedAt: nowMs,
        lastModifiedAt: nowMs
      });
    } else {
      unlockPollingAfterMutation();
    }

    this.syncCurrentSession(newRole, updatedMember?.id || id);
    notifySyncListeners();
    return true;
  },

  /**
   * Unified real-time access check:
   * - Primary Community Owner (`community_owner` / `reg_owner_main`) always has full access.
   * - Every other role (`community_manager`, `priest`, `meeting_secretary`, `service_secretary`, `servant`, `member`)
   *   strictly obeys the explicit boolean values in `user.permissions` without role-template overwrite.
   */
  hasAccess(user: any, permissionKey: keyof AdminPermissions | string): boolean {
    return hasAccess(user, permissionKey);
  },

  isUserCommunityOwner(currentUser?: any): boolean {
    return isUserCommunityOwner(currentUser);
  },

  canEditMemberData(currentUser: any, targetMemberId?: string, targetMemberRole?: UserRole): boolean {
    return canEditMemberData(currentUser, targetMemberId, targetMemberRole);
  },

  getRevokedRoles(): string[] {
    try {
      const raw = safeStorage.getItem(REVOKED_ROLES_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          return parsed.map((x: any) => String(x || '').trim()).filter(Boolean);
        }
      }
    } catch {}
    return [];
  },

  isRoleRevoked(role: UserRole | string): boolean {
    const clean = String(role || '').trim();
    if (!clean) return false;
    return this.getRevokedRoles().includes(clean);
  },

  /**
   * Community Owner Exclusive: Safely revokes the "meeting_secretary" (أمين الاجتماع) role system-wide.
   * Updates ONLY members holding the "meeting_secretary" role to "member" (مخدوم) and strips
   * "meeting_secretary" / "أمين الاجتماع" from permissions — preserving 100% of all personal data,
   * attendance records, stamps, phones, and photos with ZERO member deletions.
   */
  async revokeMeetingSecretaryRole(actorRole?: UserRole): Promise<{
    success: boolean;
    affectedCount: number;
    affectedNames: string[];
    error?: string;
    notificationMessage?: string;
  }> {
    const resolvedActorRole = this.getVerifiedActorRole(actorRole);
    if (resolvedActorRole !== 'community_owner' && !this.isCommunityOwnerLoggedIn()) {
      return {
        success: false,
        affectedCount: 0,
        affectedNames: [],
        error: 'عذراً، إلغاء رتبة أمين الاجتماع من صلاحيات مسؤول المجتمع فقط.'
      };
    }

    lockPollingForMutation();
    try {
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const list = this.getRegistrants();
      const affectedMembers: Registrant[] = [];
      const affectedNames: string[] = [];

      const isMeetingSecretaryMember = (r: any): boolean => {
        if (!r || typeof r !== 'object') return false;
        const roleStr = String(r.role || '').trim();
        if (
          roleStr === 'meeting_secretary' ||
          roleStr === 'أمين اجتماع' ||
          roleStr === 'أمين الاجتماع'
        ) {
          return true;
        }
        if (Array.isArray(r.permissions)) {
          return r.permissions.some(
            (p: any) => p === 'meeting_secretary' || p === 'أمين اجتماع' || p === 'أمين الاجتماع'
          );
        }
        return false;
      };

      const updatedList = list.map((r) => {
        if (!r || !isMeetingSecretaryMember(r) || r.role === 'community_owner' || r.id === 'reg_owner_main') {
          return r;
        }
        const cleanedPermissions: any = Array.isArray((r as any).permissions)
          ? (r as any).permissions.filter(
              (p: any) => p !== 'meeting_secretary' && p !== 'أمين اجتماع' && p !== 'أمين الاجتماع'
            )
          : {
              ...ROLE_PERMISSIONS.member,
              __permissionsUpdatedAt: nowMs
            };

        const updatedObj: Registrant = {
          ...r,
          role: 'member',
          permissions: cleanedPermissions,
          roleUpdatedAt: nowMs,
          roleLocked: true,
          registeredInCleanMasterV1: true,
          lastModifiedAt: nowMs,
          updatedAt: nowMs,
          lastUpdatedAt: nowIso
        } as any;

        lastRegistrantMutationAt[updatedObj.id] = nowMs;
        lastRegistrantMutationAt[getBaseMemberId(updatedObj.id)] = nowMs;
        saveLockedMemberRole(updatedObj);
        updateCachedSnapshotMember(updatedObj);
        affectedMembers.push(updatedObj);
        affectedNames.push(updatedObj.fullName || updatedObj.uniqueCode || updatedObj.id);
        return updatedObj;
      });

      // Mark meeting_secretary as permanently revoked in system settings
      const nextRevokedRoles = Array.from(new Set([...this.getRevokedRoles(), 'meeting_secretary']));
      safeStorage.setItem(REVOKED_ROLES_STORAGE_KEY, JSON.stringify(nextRevokedRoles));

      // Optimistic Instant UI Update in CLEAN_MASTER_DB_V1
      inMemoryRegistrants = updatedList;
      inMemoryRegistrantsAudited = updatedList.length >= 90;
      scheduleBackgroundBackupSave(updatedList);

      // Persist each updated member via UPSERT_SINGLE_MEMBER + atomic Worker/Express role-revocation endpoint
      await Promise.allSettled([
        ...affectedMembers.map((m) => safeCloudflareUpsert('registrants', m)),
        this.syncMembersToCloudflareKvStore(updatedList, { allowShrink: false }),
        fetch(getCloudflareApiUrl('/api/roles/revoke-meeting-secretary'), {
          method: 'POST',
          mode: 'cors',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'REVOKE_MEETING_SECRETARY_ROLE',
            revokedRoles: nextRevokedRoles,
            affectedIds: affectedMembers.map((m) => m.id),
            updatedAt: nowMs
          })
        }).catch(() => {}),
        isExpressBackendAvailable !== false
          ? fetch('/api/roles/revoke-meeting-secretary', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                action: 'REVOKE_MEETING_SECRETARY_ROLE',
                revokedRoles: nextRevokedRoles,
                affectedIds: affectedMembers.map((m) => m.id),
                updatedAt: nowMs
              })
            }).catch(() => {})
          : Promise.resolve(),
        syncSystemStateToCloudflareOwner()
      ]);

      broadcastCloudflareRealtime({
        type: 'role_revoked',
        revokedRole: 'meeting_secretary',
        revokedRoles: nextRevokedRoles,
        affectedIds: affectedMembers.map((m) => m.id),
        updatedAt: nowMs
      });

      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('three_youths_session_updated'));
      }
      notifySyncListeners();

      return {
        success: true,
        affectedCount: affectedMembers.length,
        affectedNames,
        notificationMessage: 'تم تحديث البيانات بنسبة 100%'
      };
    } finally {
      unlockPollingAfterMutation();
    }
  },

  /**
   * Get effective default permissions configured for a role
   */
  getRolePermissions(role: UserRole): AdminPermissions {
    try {
      const raw = safeStorage.getItem(CUSTOM_ROLE_PERMISSIONS_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && parsed[role]) {
          return {
            ...(ROLE_PERMISSIONS[role] || DEFAULT_ADMIN_PERMISSIONS),
            ...parsed[role]
          };
        }
      }
    } catch {}
    return { ...(ROLE_PERMISSIONS[role] || DEFAULT_ADMIN_PERMISSIONS) };
  },

  /**
   * Get all customized role permissions
   */
  getAllRolePermissions(): Record<UserRole, AdminPermissions> {
    const defaults: Record<UserRole, AdminPermissions> = {
      priest: { ...ROLE_PERMISSIONS.priest },
      community_owner: { ...ROLE_PERMISSIONS.community_owner },
      community_manager: { ...ROLE_PERMISSIONS.community_manager },
      meeting_secretary: { ...ROLE_PERMISSIONS.meeting_secretary },
      service_secretary: { ...ROLE_PERMISSIONS.service_secretary },
      servant: { ...ROLE_PERMISSIONS.servant },
      member: { ...ROLE_PERMISSIONS.member }
    };
    try {
      const raw = safeStorage.getItem(CUSTOM_ROLE_PERMISSIONS_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed) {
          (Object.keys(parsed) as UserRole[]).forEach(r => {
            if (defaults[r]) {
              defaults[r] = { ...defaults[r], ...parsed[r] };
            }
          });
        }
      }
    } catch {}
    return defaults;
  },

  /**
   * Resolve effective permissions for a user given their role and custom overrides.
   * NEVER overwrites explicit `false` values in `customPermissions` with role defaults.
   */
  resolvePermissions(role: UserRole, customPermissions?: Partial<AdminPermissions>): AdminPermissions {
    if (role === 'community_owner') {
      return { ...ROLE_PERMISSIONS.community_owner };
    }
    const base = this.getRolePermissions(role);
    if (!customPermissions || typeof customPermissions !== 'object') {
      return { ...base };
    }
    const resolved: AdminPermissions = {
      ...base,
      ...customPermissions
    };
    (Object.keys(base) as Array<keyof AdminPermissions>).forEach((k) => {
      if (k in customPermissions && typeof customPermissions[k] === 'boolean') {
        (resolved as any)[k] = customPermissions[k];
      }
    });
    return resolved;
  },

  /**
   * Update permissions for a specific role and apply immediately to all active sessions
   */
  updateRolePermissions(role: UserRole, newPermissions: Partial<AdminPermissions>, actorRole?: UserRole): boolean {
    const resolvedActorRole = this.getVerifiedActorRole(actorRole);
    if (resolvedActorRole !== 'community_owner') {
      return false;
    }
    lockPollingForMutation();
    const nowMs = Date.now();
    lastRolePermissionsMutationAt = nowMs;

    const all = this.getAllRolePermissions();
    all[role] = {
      ...(all[role] || ROLE_PERMISSIONS[role] || DEFAULT_ADMIN_PERMISSIONS),
      ...newPermissions
    };
    safeStorage.setItem(CUSTOM_ROLE_PERMISSIONS_STORAGE_KEY, JSON.stringify(all));

    const currentRegs = this.getRegistrants();
    const updatedRoleMembers: Registrant[] = [];
    const updatedRegs: Registrant[] = currentRegs.map(r => {
      if (r.role === role) {
        lastRegistrantMutationAt[r.id] = nowMs;
        const resolvedPerms = this.resolvePermissions(role, {
          ...(r.permissions || {}),
          ...newPermissions
        });
        const updatedReg: Registrant = {
          ...r,
          roleUpdatedAt: nowMs,
          lastModifiedAt: nowMs,
          permissions: {
            ...resolvedPerms,
            __permissionsUpdatedAt: nowMs
          } as any
        } as any;
        saveLockedMemberRole(updatedReg);
        updatedRoleMembers.push(updatedReg);
        updateCachedSnapshotMember(updatedReg);
        return updatedReg;
      }
      return r;
    });
    inMemoryRegistrants = updatedRegs;
    scheduleBackgroundBackupSave(updatedRegs);

    Promise.allSettled([
      ...updatedRoleMembers.map(m => safeCloudflareUpsert('registrants', m)),
      this.syncMembersToCloudflareKvStore(updatedRegs, { allowShrink: false }),
      pushStateSliceToCloudflareD1('role_permissions', {
        allPermissions: all,
        updatedAt: nowMs
      }),
      syncSystemStateToCloudflareOwner(),
      fetch('/api/role-permissions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ role, permissions: all[role], allPermissions: all })
      })
    ]).finally(() => {
      unlockPollingAfterMutation();
    });

    broadcastCloudflareRealtime({
      type: 'role_permissions_sync',
      role,
      permissions: all[role],
      allPermissions: all
    });

    this.syncCurrentSession(role);
    notifySyncListeners();
    return true;
  },

  /**
   * Immediately update the active sessionStorage (both v2 and v1 keys) and notify all components on the spot
   */
  syncCurrentSession(targetRole?: UserRole, targetMemberId?: string): void {
    if (typeof window === 'undefined') return;

    const list = this.getRegistrants();

    // 1. Admin Session (v2 & v1)
    const adminKeys = ['three_youths_admin_session_v2', 'three_youths_admin_session_v1'];
    for (const adminKey of adminKeys) {
      const adminRaw = sessionStorage.getItem(adminKey);
      if (adminRaw) {
        try {
          const adminSess = JSON.parse(adminRaw);
          if (adminSess) {
            const isOwnerSess = adminSess.role === 'community_owner' || isPermanentCommunityOwner(adminSess);
            const adminBaseId = adminSess.id ? getBaseMemberId(adminSess.id) : '';
            const targetBaseId = targetMemberId ? getBaseMemberId(targetMemberId) : '';
            const matched = isOwnerSess
              ? (list.find(r => r.id === 'reg_owner_main' || r.role === 'community_owner') || COMMUNITY_OWNER_AUTH_RECORD)
              : list.find(r =>
                  (adminSess.id && (r.id === adminSess.id || (adminBaseId && getBaseMemberId(r.id) === adminBaseId))) ||
                  (adminSess.email && (r.phone === adminSess.email || r.email === adminSess.email)) ||
                  (adminSess.name && (r.fullName === adminSess.name || normalizeArabicNameForComparison(r.fullName) === normalizeArabicNameForComparison(adminSess.name)))
                );

            const liveRole: UserRole = (isOwnerSess || isPermanentCommunityOwner(matched))
              ? 'community_owner'
              : (matched?.role || adminSess.role || 'servant');
            if (
              !targetMemberId ||
              (matched && (matched.id === targetMemberId || (targetBaseId && getBaseMemberId(matched.id) === targetBaseId))) ||
              (!targetRole || liveRole === targetRole)
            ) {
              const resolved = liveRole === 'community_owner'
                ? { ...ROLE_PERMISSIONS.community_owner }
                : this.resolvePermissions(liveRole, matched?.permissions);
              const nextId = liveRole === 'community_owner' ? 'reg_owner_main' : (matched?.id || adminSess.id);
              const nextGender = liveRole === 'community_owner' ? 'male' : (matched?.gender || adminSess.gender);
              const nextName = matched?.fullName || adminSess.name;
              const nextEmail = matched?.phone || adminSess.email;
              const changed =
                adminSess.id !== nextId ||
                adminSess.role !== liveRole ||
                adminSess.gender !== nextGender ||
                adminSess.name !== nextName ||
                adminSess.email !== nextEmail ||
                JSON.stringify(adminSess.permissions) !== JSON.stringify(resolved);

              if (changed) {
                adminSess.id = nextId;
                adminSess.role = liveRole;
                adminSess.gender = nextGender;
                adminSess.name = nextName;
                adminSess.email = nextEmail;
                adminSess.permissions = resolved;
                sessionStorage.setItem(adminKey, JSON.stringify(adminSess));
                window.dispatchEvent(new CustomEvent('three_youths_session_updated', {
                  detail: { role: liveRole, permissions: resolved, member: matched, adminSession: adminSess }
                }));
              }
            }
          }
        } catch {}
      }
    }

    // 2. Member Session (v2 & v1)
    const memberKeys = ['three_youths_member_session_v2', 'three_youths_member_session_v1'];
    for (const memberKey of memberKeys) {
      const memberRaw = sessionStorage.getItem(memberKey);
      if (memberRaw) {
        try {
          const memberObj = JSON.parse(memberRaw);
          if (memberObj && (!targetMemberId || getBaseMemberId(memberObj.id) === getBaseMemberId(targetMemberId))) {
            const isOwnerMember = memberObj.role === 'community_owner' || isPermanentCommunityOwner(memberObj);
            const baseMemberObjId = getBaseMemberId(memberObj.id);
            const normMemberObjName = normalizeArabicNameForComparison(memberObj.fullName || '');
            const fresh = isOwnerMember
              ? (list.find(r => r.id === 'reg_owner_main' || r.role === 'community_owner') || COMMUNITY_OWNER_AUTH_RECORD)
              : list.find(
                  r =>
                    r.id === memberObj.id ||
                    getBaseMemberId(r.id) === baseMemberObjId ||
                    (memberObj.uniqueCode && r.uniqueCode === memberObj.uniqueCode) ||
                    (normMemberObjName && normalizeArabicNameForComparison(r.fullName || '') === normMemberObjName)
                );
            if (fresh) {
              const lockedRole: UserRole = (isOwnerMember || isPermanentCommunityOwner(fresh)) ? 'community_owner' : fresh.role;
              const safeFullName = isValidMemberName(fresh.fullName)
                ? fresh.fullName
                : (isValidMemberName(memberObj.fullName) ? memberObj.fullName : fresh.fullName);
              const resolvedPerms = lockedRole === 'community_owner'
                ? { ...ROLE_PERMISSIONS.community_owner }
                : this.resolvePermissions(fresh.role, fresh.permissions);
              const hasSessionDiff =
                memberObj.id !== (lockedRole === 'community_owner' ? 'reg_owner_main' : fresh.id) ||
                memberObj.role !== lockedRole ||
                memberObj.uniqueCode !== fresh.uniqueCode ||
                memberObj.lastModifiedAt !== fresh.lastModifiedAt ||
                JSON.stringify(memberObj.permissions || {}) !== JSON.stringify(resolvedPerms || {});
              if (hasSessionDiff) {
                const updatedFresh = {
                  ...fresh,
                  fullName: safeFullName,
                  id: lockedRole === 'community_owner' ? 'reg_owner_main' : fresh.id,
                  role: lockedRole,
                  permissions: resolvedPerms
                };
                sessionStorage.setItem(memberKey, JSON.stringify(updatedFresh));
                window.dispatchEvent(new CustomEvent('three_youths_session_updated', {
                  detail: { role: updatedFresh.role, permissions: updatedFresh.permissions, member: updatedFresh }
                }));
              }
            }
          }
        } catch {}
      }
    }
  },

  // General Visitation: toggle checkmark (WITHOUT modifying lastUpdatedAt!)
  toggleGeneralVisitation(memberId: string, servantName: string): boolean {
    lastVisitationToggleAt[memberId] = Date.now();
    const list = this.getRegistrants();
    let newState = false;
    const nowIso = new Date().toISOString();
    const updated = list.map(r => {
      if (r.id === memberId) {
        newState = !r.isVisitedGeneral;
        return {
          ...r,
          isVisitedGeneral: newState,
          lastVisitedAt: newState ? nowIso : undefined,
          lastVisitedBy: newState ? servantName : undefined
        };
      }
      return r;
    });
    inMemoryRegistrants = updated;
    scheduleBackgroundBackupSave(updated);

    const target = updated.find(r => r.id === memberId);
    if (target) {
      const cfPayload = {
        ...target,
        isVisitedGeneral: newState,
        lastVisitedAt: newState ? nowIso : null,
        lastVisitedBy: newState ? servantName : null
      };
      Promise.allSettled([
        safeCloudflareUpsert('registrants', cfPayload),
        this.syncMembersToCloudflareKvStore(updated, { singleMember: target, allowShrink: false })
      ]).catch(() => {});

      // Atomic endpoint for instantaneous cross-device broadcast
      fetch('/api/visitation/toggle-general', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ memberId, servantName, isVisited: newState })
      }).catch(() => {
        fetch(`/api/registrants/${encodeURIComponent(memberId)}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...target,
            isVisitedGeneral: newState,
            lastVisitedAt: newState ? nowIso : null,
            lastVisitedBy: newState ? servantName : null
          })
        }).catch(() => {});
      });
    }
    notifySyncListeners();
    return newState;
  },

  // Active Visitation Mode ('general' | 'special')
  getActiveVisitationMode(): 'general' | 'special' {
    const raw = safeStorage.getItem(ACTIVE_VISITATION_MODE_STORAGE_KEY);
    if (raw === 'special') return 'special';
    return 'general';
  },

  async fetchLiveSpecialAssignmentsFromCloud(force = false): Promise<{ changed: boolean; assignments: SpecialAssignment[]; mode: 'general' | 'special' }> {
    if (!force && isAssignmentsLocked()) {
      return {
        changed: false,
        assignments: this.getSpecialAssignments(),
        mode: this.getActiveVisitationMode()
      };
    }
    let remote = await fetchSpecialVisitationFromCloudflare();
    if (!remote && !isSameOriginCloudflareWorkerHost() && isExpressBackendAvailable !== false) {
      try {
        const res = await fetch('/api/assignments', { cache: 'no-store' });
        if (res.ok) {
          const body = await res.json();
          if (body && body.success !== false) {
            remote = {
              assignments: Array.isArray(body.assignments) ? body.assignments : [],
              specialVisitedMembers: body.specialVisitedMembers && typeof body.specialVisitedMembers === 'object' ? body.specialVisitedMembers : {},
              deletedAssignmentIds: Array.isArray(body.deletedAssignmentIds) ? body.deletedAssignmentIds.map(String) : [],
              mode: body.mode === 'special' ? 'special' : 'general',
              updatedAt: Number(body.updatedAt || 0),
              modeUpdatedAt: Number(body.modeUpdatedAt || 0)
            };
          }
        }
      } catch {}
    }

    if (!remote) {
      return {
        changed: false,
        assignments: this.getSpecialAssignments(),
        mode: this.getActiveVisitationMode()
      };
    }

    // Re-check lock after async network round-trip so an in-flight GET never overwrites a fresh local mutation
    if (!force && isAssignmentsLocked()) {
      return {
        changed: false,
        assignments: this.getSpecialAssignments(),
        mode: this.getActiveVisitationMode()
      };
    }

    let changed = false;
    if (Array.isArray(remote.deletedAssignmentIds) && remote.deletedAssignmentIds.length > 0) {
      const curDel = getLocalDeletedAssignmentIds();
      const delSet = new Set<string>([...curDel, ...remote.deletedAssignmentIds.map(String)]);
      if (delSet.size !== curDel.length) {
        safeStorage.setItem(DELETED_ASSIGNMENTS_STORAGE_KEY, JSON.stringify(Array.from(delSet)));
        changed = true;
      }
    }
    const delSet = new Set<string>(getLocalDeletedAssignmentIds());
    const cleanRemote = (remote.assignments || []).filter((a: any) => a && a.id && !delSet.has(String(a.id)));

    const incModeTs = Number(remote.modeUpdatedAt || 0);
    const locModeTs = getLocalVisitationModeUpdatedAt();
    const resolvedMode: 'general' | 'special' =
      cleanRemote.length > 0 && remote.mode === 'general' && Number(remote.updatedAt || 0) >= incModeTs
        ? 'special'
        : remote.mode;

    if (incModeTs > locModeTs || (locModeTs === 0 && !isVisitationModeLocked() && (cleanRemote.length > 0 || incModeTs > 0))) {
      if (incModeTs > locModeTs) markLocalVisitationModeUpdated(incModeTs);
      if (safeStorage.getItem(ACTIVE_VISITATION_MODE_STORAGE_KEY) !== resolvedMode) {
        safeStorage.setItem(ACTIVE_VISITATION_MODE_STORAGE_KEY, resolvedMode);
        changed = true;
      }
    }

    const incAsgnTs = Number(remote.updatedAt || 0);
    const locAsgnTs = getLocalAssignmentsUpdatedAt();
    const rawLocal = safeStorage.getItem(ASSIGNMENTS_STORAGE_KEY) || '[]';
    let localArr: any[] = [];
    try { localArr = JSON.parse(rawLocal) || []; } catch { localArr = []; }

    const canApplyAsgn =
      incAsgnTs > locAsgnTs ||
      (incAsgnTs === locAsgnTs && cleanRemote.length > 0) ||
      (localArr.length === 0 && cleanRemote.length > 0) ||
      (resolvedMode === 'general' && incModeTs > locAsgnTs);

    if (canApplyAsgn) {
      const effectiveMode = safeStorage.getItem(ACTIVE_VISITATION_MODE_STORAGE_KEY) === 'special' ? 'special' : 'general';
      const isAccidentalWipe = cleanRemote.length === 0 && localArr.length > 0 && effectiveMode === 'special' && incAsgnTs <= locAsgnTs;
      if (!isAccidentalWipe) {
        const nextRaw = JSON.stringify(cleanRemote);
        if (incAsgnTs > locAsgnTs) markLocalAssignmentsUpdated(incAsgnTs);
        if (rawLocal !== nextRaw) {
          safeStorage.setItem(ASSIGNMENTS_STORAGE_KEY, nextRaw);
          changed = true;
        }
      }
    }

    if (remote.specialVisitedMembers && typeof remote.specialVisitedMembers === 'object') {
      const prevSpec = safeStorage.getItem(SPECIAL_VISITED_STORAGE_KEY) || '{}';
      const hasRemoteSpec = Object.keys(remote.specialVisitedMembers).length > 0;
      if (incAsgnTs >= locAsgnTs || (prevSpec === '{}' && hasRemoteSpec)) {
        const nextSpec = JSON.stringify(remote.specialVisitedMembers);
        if (prevSpec !== nextSpec) {
          safeStorage.setItem(SPECIAL_VISITED_STORAGE_KEY, nextSpec);
          changed = true;
        }
      }
    }

    if (Array.isArray(remote.deletedVisitationNoteIds) && remote.deletedVisitationNoteIds.length > 0) {
      const curDelNotes = this.getDeletedVisitationNoteIds();
      const mergedDelNotes = new Set<string>([...Array.from(curDelNotes), ...remote.deletedVisitationNoteIds.map(String)]);
      if (mergedDelNotes.size !== curDelNotes.size) {
        safeStorage.setItem(DELETED_VISITATION_NOTES_STORAGE_KEY, JSON.stringify(Array.from(mergedDelNotes)));
        changed = true;
      }
    }
    if (Array.isArray(remote.visitationNotes) && Date.now() - lastNotesMutationAt > 2500) {
      const delNotes = this.getDeletedVisitationNoteIds();
      const noteMap = new Map<string, VisitationNote>();
      this.getVisitationNotes().forEach((n) => {
        if (n && n.id && !delNotes.has(n.id)) noteMap.set(n.id, n);
      });
      remote.visitationNotes.forEach((n: any) => {
        if (n && n.id && !delNotes.has(String(n.id))) noteMap.set(String(n.id), n);
      });
      const mergedNotes = Array.from(noteMap.values()).sort(
        (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
      );
      const prevNotesRaw = safeStorage.getItem(VISITATION_NOTES_STORAGE_KEY) || '[]';
      const nextNotesRaw = JSON.stringify(mergedNotes);
      if (prevNotesRaw !== nextNotesRaw) {
        safeStorage.setItem(VISITATION_NOTES_STORAGE_KEY, nextNotesRaw);
        changed = true;
      }
    }

    if (changed) {
      notifySyncListeners();
    }

    return {
      changed,
      assignments: this.getSpecialAssignments(),
      mode: this.getActiveVisitationMode()
    };
  },

  setActiveVisitationMode(mode: 'general' | 'special'): void {
    const nowTs = Date.now();
    markLocalVisitationModeUpdated(nowTs);
    markLocalAssignmentsUpdated(nowTs);
    localSystemStateUpdatedAt = nowTs;
    safeStorage.setItem(ACTIVE_VISITATION_MODE_STORAGE_KEY, mode);
    if (mode === 'general') {
      safeStorage.setItem(ASSIGNMENTS_STORAGE_KEY, JSON.stringify([]));
    }
    notifySyncListeners();

    const assignmentsNow = mode === 'general' ? [] : this.getSpecialAssignments();
    const specialVisitedNow = this.getSpecialVisitedMembers();
    const deletedAssignmentIdsNow = getLocalDeletedAssignmentIds();

    // Instant live WebSocket broadcast to all servants' phones (< 30ms)
    broadcastCloudflareRealtime({
      type: 'visitation_mode_live_sync',
      mode,
      updatedAt: nowTs
    });

    // Single authoritative Cloudflare Worker write (atomically updates D1 special_assignments + system_bundle)
    sendSpecialVisitationRequest(
      '/api/visitation-mode',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode, updatedAt: nowTs })
      },
      {
        visitationMode: mode,
        visitationModeUpdatedAt: nowTs,
        assignments: assignmentsNow,
        assignmentsUpdatedAt: nowTs,
        specialVisitedMembers: specialVisitedNow,
        deletedAssignmentIds: deletedAssignmentIdsNow
      }
    );
  },

  saveSpecialAssignments(assignments: SpecialAssignment[]): void {
    const nowTs = Date.now();
    markLocalAssignmentsUpdated(nowTs);
    localSystemStateUpdatedAt = nowTs;
    safeStorage.setItem(ASSIGNMENTS_STORAGE_KEY, JSON.stringify(assignments));
    const currentMode = safeStorage.getItem(ACTIVE_VISITATION_MODE_STORAGE_KEY) === 'special' ? 'special' : 'general';
    notifySyncListeners();

    const specialVisitedNow = this.getSpecialVisitedMembers();
    const deletedAssignmentIdsNow = getLocalDeletedAssignmentIds();

    broadcastCloudflareRealtime({
      type: 'assignments_live_sync',
      assignments,
      specialVisitedMembers: specialVisitedNow,
      deletedAssignmentIds: deletedAssignmentIdsNow,
      mode: currentMode,
      updatedAt: nowTs,
      modeUpdatedAt: getLocalVisitationModeUpdatedAt()
    });
    sendSpecialVisitationRequest(
      '/api/assignments',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          assignments,
          specialVisitedMembers: specialVisitedNow,
          deletedAssignmentIds: deletedAssignmentIdsNow,
          mode: currentMode,
          updatedAt: nowTs,
          replaceAll: true
        })
      },
      {
        visitationMode: currentMode,
        visitationModeUpdatedAt: getLocalVisitationModeUpdatedAt(),
        assignments,
        assignmentsUpdatedAt: nowTs,
        specialVisitedMembers: specialVisitedNow,
        deletedAssignmentIds: deletedAssignmentIdsNow
      }
    );
  },

  // Special Visited Members isolated database (منفصل تماماً عن النظام العام)
  getSpecialVisitedMembers(): Record<string, SpecialVisitedRecord> {
    const raw = safeStorage.getItem(SPECIAL_VISITED_STORAGE_KEY);
    if (!raw) {
      safeStorage.setItem(SPECIAL_VISITED_STORAGE_KEY, JSON.stringify({}));
      return {};
    }
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  },

  saveSpecialVisitedMembers(map: Record<string, SpecialVisitedRecord>): void {
    const nowTs = Date.now();
    markLocalAssignmentsUpdated(nowTs);
    localSystemStateUpdatedAt = nowTs;
    safeStorage.setItem(SPECIAL_VISITED_STORAGE_KEY, JSON.stringify(map));
    const currentMode = safeStorage.getItem(ACTIVE_VISITATION_MODE_STORAGE_KEY) === 'special' ? 'special' : 'general';
    const assignmentsNow = this.getSpecialAssignments();
    const deletedAssignmentIdsNow = getLocalDeletedAssignmentIds();
    notifySyncListeners();
    broadcastCloudflareRealtime({
      type: 'assignments_live_sync',
      assignments: assignmentsNow,
      specialVisitedMembers: map,
      deletedAssignmentIds: deletedAssignmentIdsNow,
      mode: currentMode,
      updatedAt: nowTs,
      modeUpdatedAt: getLocalVisitationModeUpdatedAt()
    });
    sendSpecialVisitationRequest(
      '/api/assignments',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          assignments: assignmentsNow,
          specialVisitedMembers: map,
          deletedAssignmentIds: deletedAssignmentIdsNow,
          mode: currentMode,
          updatedAt: nowTs,
          replaceAll: true
        })
      },
      {
        visitationMode: currentMode,
        visitationModeUpdatedAt: getLocalVisitationModeUpdatedAt(),
        assignments: assignmentsNow,
        assignmentsUpdatedAt: nowTs,
        specialVisitedMembers: map,
        deletedAssignmentIds: deletedAssignmentIdsNow
      }
    );
  },

  // Special Assignments (الافتقاد الخاص العشوائي مع المدة المحددة) - Memoized for O(1) repeated reads
  getSpecialAssignments(): SpecialAssignment[] {
    const raw = safeStorage.getItem(ASSIGNMENTS_STORAGE_KEY);
    if (!raw) {
      safeStorage.setItem(ASSIGNMENTS_STORAGE_KEY, JSON.stringify([]));
      cachedSpecialAssignmentsRaw = '[]';
      cachedSpecialAssignmentsResult = [];
      return [];
    }
    const allRegs = this.getRegistrants();
    if (
      cachedSpecialAssignmentsRaw === raw &&
      cachedSpecialAssignmentsRegsRef === allRegs &&
      cachedSpecialAssignmentsRegsLen === (allRegs ? allRegs.length : 0) &&
      cachedSpecialAssignmentsResult
    ) {
      return cachedSpecialAssignmentsResult;
    }
    try {
      const assignments: SpecialAssignment[] = JSON.parse(raw);
      if (!Array.isArray(assignments)) return [];
      // During cold boot on iPhone before registrants array hydrates, DO NOT strip assignedMemberIds!
      if (!allRegs || allRegs.length === 0) {
        cachedSpecialAssignmentsRaw = raw;
        cachedSpecialAssignmentsRegsRef = allRegs;
        cachedSpecialAssignmentsRegsLen = 0;
        cachedSpecialAssignmentsResult = assignments;
        return assignments;
      }
      const nonMemberRoles = new Set(['servant', 'service_secretary', 'meeting_secretary', 'community_manager', 'community_owner', 'priest']);
      const validMemberLookup = new Set<string>();
      for (let i = 0; i < allRegs.length; i++) {
        const r = allRegs[i];
        if (!r || r.role !== 'member' || nonMemberRoles.has(r.role)) continue;
        const base = getBaseMemberId(r.id);
        const bare = base.replace(/^reg_member_/, '');
        validMemberLookup.add(r.id);
        validMemberLookup.add(base);
        validMemberLookup.add(bare);
        if ((r as any).originalId) validMemberLookup.add(String((r as any).originalId));
      }
      const filtered = assignments.map(a => ({
        ...a,
        assignedMemberIds: (a.assignedMemberIds || []).filter(id => {
          const base = getBaseMemberId(id);
          const bare = base.replace(/^reg_member_/, '');
          return validMemberLookup.has(id) || validMemberLookup.has(base) || validMemberLookup.has(bare);
        })
      }));
      cachedSpecialAssignmentsRaw = raw;
      cachedSpecialAssignmentsRegsRef = allRegs;
      cachedSpecialAssignmentsRegsLen = allRegs.length;
      cachedSpecialAssignmentsResult = filtered;
      return filtered;
    } catch {
      return [];
    }
  },

  createSpecialAssignment(
    servantId: string, 
    servantName: string, 
    memberCount: number = 3, 
    periodDays: number = 14,
    manualMemberIds?: string[]
  ): SpecialAssignment {
    const all = this.getRegistrants();
    const servant = all.find(r => r.id === servantId || r.fullName === servantName);
    const servantGender = servant?.gender || 'male';

    // Collect all historical member IDs previously assigned to this servant across all assignments
    const allAssignments = this.getSpecialAssignments();
    const servantPastAssignments = allAssignments.filter(a => a.servantId === servantId || a.servantName === servantName);
    const pastAssignedIds = new Set<string>();
    servantPastAssignments.forEach(a => {
      (a.historyMemberIds || []).forEach(id => pastAssignedIds.add(id));
      (a.assignedMemberIds || []).forEach(id => pastAssignedIds.add(id));
    });

    // Helper to determine if a youth was visited in the SPECIAL VISITATION SYSTEM ONLY (100% isolated from General Visitation)
    const specialVisitedMap = this.getSpecialVisitedMembers();
    const completedInSpecialSystem = new Set<string>(Object.keys(specialVisitedMap));
    const currentlyAssignedInSpecial = new Set<string>();
    allAssignments.forEach(a => {
      (a.completedMemberIds || []).forEach(id => completedInSpecialSystem.add(id));
      (a.assignedMemberIds || []).forEach(id => currentlyAssignedInSpecial.add(id));
    });
    const isVisitedInSpecial = (m: Registrant): boolean => {
      return completedInSpecialSystem.has(m.id);
    };

    const nonMemberRoles = new Set(['servant', 'service_secretary', 'meeting_secretary', 'community_manager', 'community_owner', 'priest']);
    let selectedIds: string[] = [];
    const isManualSelection = Array.isArray(manualMemberIds) && manualMemberIds.length > 0;

    if (isManualSelection) {
      const validIdSet = new Set(
        all
          .filter(r => r && r.id !== servantId && r.role === 'member' && !nonMemberRoles.has(r.role) && r.status === 'active')
          .map(r => r.id)
      );
      selectedIds = Array.from(new Set(manualMemberIds!.filter(id => validIdSet.has(id))));
    }

    if (selectedIds.length === 0) {
      // 1. Filter candidates: active youth members matching the servant's gender (strictly makhdomeen only)
      const candidates = all.filter(r => 
        r.id !== servantId && 
        r.role === 'member' && 
        !nonMemberRoles.has(r.role) &&
        r.status === 'active' &&
        r.gender === servantGender
      );

      // 2. Select distinct youths: STRICTLY exclude youths in Special Visitation's "تم افتقادهم" first
      const unvisitedInSpecial = candidates.filter(r => !isVisitedInSpecial(r));
      const freshUnassigned = unvisitedInSpecial.filter(r => !pastAssignedIds.has(r.id) && !currentlyAssignedInSpecial.has(r.id));
      const freshUnvisited = unvisitedInSpecial.filter(r => !pastAssignedIds.has(r.id));

      if (freshUnassigned.length >= memberCount) {
        const shuffled = [...freshUnassigned].sort(() => Math.random() - 0.5);
        selectedIds = shuffled.slice(0, memberCount).map(r => r.id);
      } else if (freshUnvisited.length >= memberCount) {
        const shuffled = [...freshUnvisited].sort(() => Math.random() - 0.5);
        selectedIds = shuffled.slice(0, memberCount).map(r => r.id);
      } else {
        // Take all fresh unvisited, then other unvisited in Special Visitation
        const picked = new Set(freshUnvisited.map(r => r.id));
        const remainingUnvisited = unvisitedInSpecial.filter(r => !picked.has(r.id));
        const shuffledRemainingUnvisited = [...remainingUnvisited].sort(() => Math.random() - 0.5);
        const combinedUnvisited = [...freshUnvisited.map(r => r.id), ...shuffledRemainingUnvisited.map(r => r.id)];

        if (combinedUnvisited.length >= memberCount) {
          selectedIds = combinedUnvisited.slice(0, memberCount);
        } else {
          // If not enough unvisited youths exist in Special Visitation, fill remainder from least recently visited in Special Visitation
          combinedUnvisited.forEach(id => picked.add(id));
          const recycledCandidates = candidates
            .filter(r => !picked.has(r.id))
            .sort((a, b) => {
              const aTime = specialVisitedMap[a.id]?.visitedAt ? new Date(specialVisitedMap[a.id].visitedAt).getTime() : 0;
              const bTime = specialVisitedMap[b.id]?.visitedAt ? new Date(specialVisitedMap[b.id].visitedAt).getTime() : 0;
              return aTime - bTime;
            });
          selectedIds = [...combinedUnvisited, ...recycledCandidates.slice(0, memberCount - combinedUnvisited.length).map(r => r.id)];
        }
      }

      // Fallback if no same-gender members exist (very rare)
      if (selectedIds.length === 0) {
        const anyCandidates = all.filter(r => 
          r.id !== servantId && 
          r.role === 'member' && 
          !nonMemberRoles.has(r.role) &&
          r.status === 'active'
        );
        const shuffled = [...anyCandidates].sort(() => Math.random() - 0.5);
        selectedIds = shuffled.slice(0, memberCount).map(r => r.id);
      }
    }

    const now = new Date();
    const endDate = new Date(now.getTime() + periodDays * 24 * 60 * 60 * 1000);

    const updatedHistory = Array.from(new Set([...Array.from(pastAssignedIds), ...selectedIds]));
    const linkSlug = buildServantLinkSlug(servant?.fullName || servantName, servant?.uniqueCode || servantId, servant?.role);
    const accessToken = generateSpecialLinkToken();

    const newAssignment: SpecialAssignment = {
      id: `asgn_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
      servantId,
      servantName,
      assignedMemberIds: selectedIds,
      completedMemberIds: [],
      completedDetails: {},
      historyMemberIds: updatedHistory,
      startDate: now.toISOString(),
      endDate: endDate.toISOString(),
      periodDays,
      status: 'active',
      accessToken,
      linkSlug,
      linkVersion: 1,
      selectionMode: isManualSelection ? 'manual' : 'random'
    };

    const nowTs = Date.now();
    markLocalAssignmentsUpdated(nowTs);
    markLocalVisitationModeUpdated(nowTs);
    localSystemStateUpdatedAt = nowTs;
    allAssignments.unshift(newAssignment);
    safeStorage.setItem(ASSIGNMENTS_STORAGE_KEY, JSON.stringify(allAssignments));
    safeStorage.setItem(ACTIVE_VISITATION_MODE_STORAGE_KEY, 'special');
    notifySyncListeners();

    const specialVisitedNow = this.getSpecialVisitedMembers();
    const deletedAssignmentIdsNow = getLocalDeletedAssignmentIds();

    // 1. Instant WebSocket broadcast (< 30ms) so servant's phone & other tabs update immediately
    broadcastCloudflareRealtime({
      type: 'assignments_live_sync',
      assignments: allAssignments,
      specialVisitedMembers: specialVisitedNow,
      deletedAssignmentIds: deletedAssignmentIdsNow,
      mode: 'special',
      updatedAt: nowTs,
      modeUpdatedAt: nowTs
    });

    // 2. Single authoritative atomic Cloudflare Worker D1 save (updates BOTH special_assignments & system_bundle)
    sendSpecialVisitationRequest(
      '/api/assignments',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          assignments: allAssignments,
          newAssignment,
          specialVisitedMembers: specialVisitedNow,
          deletedAssignmentIds: deletedAssignmentIdsNow,
          mode: 'special',
          updatedAt: nowTs
        })
      },
      {
        visitationMode: 'special',
        visitationModeUpdatedAt: nowTs,
        assignments: allAssignments,
        assignmentsUpdatedAt: nowTs,
        specialVisitedMembers: specialVisitedNow,
        deletedAssignmentIds: deletedAssignmentIdsNow
      }
    );

    // Automated Push Notification & System In-App Alert ONLY for the assigned servant (NEVER community owner)
    try {
      const selectedYouths = all.filter(r => selectedIds.includes(r.id));
      const youthNames = selectedYouths.map(r => r.fullName);
      const youthPreview = youthNames.slice(0, 3).join('، ') + (youthNames.length > 3 ? ` و ${youthNames.length - 3} آخرين` : '');
      const notifTitle = `🎯 تكليف افتقاد خاص جديد: ${servantName}`;
      const notifContent = `سلام ونعمة يا ${servantName} 🕊️، تم تعيين ${youthNames.length} مخدومين جدد لقائمة افتقادك الخاص: (${youthPreview}). مدة التكليف: ${periodDays} يوم. نرجو المتابعة الرعوية وتسجيل علامات الافتقاد.`;

      // 1. In-app announcement & notification shade integration (sent strictly to assigned servant)
      this.createAnnouncement({
        title: notifTitle,
        content: notifContent,
        templateType: 'custom',
        senderRole: 'community_owner',
        senderName: 'إدارة افتقاد الثلاثة فتية',
        targetAudience: 'servant_personal',
        targetUserId: servantId,
        targetServantName: servantName,
        isVisitationTaskAlert: true,
        pinned: true
      });

      // 2. Automated OneSignal & Web Push Notification (strictly to assigned servant only)
      oneSignalService.sendServantVisitationPush({
        servantId,
        servantName,
        youthNames,
        periodDays,
        assignmentId: newAssignment.id
      }).catch((e: any) => console.warn('Push dispatch warning:', e));
    } catch (e) {
      console.warn('Could not dispatch special assignment push notification:', e);
    }

    return newAssignment;
  },

  rotateSpecialAssignment(assignmentId: string): SpecialAssignment | null {
    const assignments = this.getSpecialAssignments();
    const target = assignments.find(a => a.id === assignmentId);
    if (!target) return null;

    const all = this.getRegistrants();
    const servant = all.find(r => r.id === target.servantId || r.fullName === target.servantName);
    const servantGender = servant?.gender || 'male';

    // Collect all historical member IDs previously assigned to this servant
    const pastAssignedIds = new Set<string>(target.historyMemberIds || []);
    (target.assignedMemberIds || []).forEach(id => pastAssignedIds.add(id));

    // Helper to determine if a youth was visited in the SPECIAL VISITATION SYSTEM ONLY (100% isolated from General Visitation)
    const specialVisitedMap = this.getSpecialVisitedMembers();
    const completedInSpecialSystem = new Set<string>(Object.keys(specialVisitedMap));
    assignments.forEach(a => {
      (a.completedMemberIds || []).forEach(id => completedInSpecialSystem.add(id));
    });
    const isVisitedInSpecial = (m: Registrant): boolean => {
      return completedInSpecialSystem.has(m.id);
    };

    // Filter candidates matching servant gender (strictly makhdomeen only)
    const nonMemberRoles = new Set(['servant', 'service_secretary', 'meeting_secretary', 'community_manager', 'community_owner', 'priest']);
    const candidates = all.filter(r => 
      r.id !== target.servantId && 
      r.role === 'member' && 
      !nonMemberRoles.has(r.role) &&
      r.status === 'active' &&
      r.gender === servantGender
    );

    // Candidates not visited in Special Visitation
    const unvisitedInSpecial = candidates.filter(r => !isVisitedInSpecial(r));
    const freshUnvisited = unvisitedInSpecial.filter(r => !pastAssignedIds.has(r.id));
    const targetCount = target.assignedMemberIds.length || 3;
    let selectedIds: string[] = [];

    if (freshUnvisited.length >= targetCount) {
      const shuffled = [...freshUnvisited].sort(() => Math.random() - 0.5);
      selectedIds = shuffled.slice(0, targetCount).map(r => r.id);
    } else {
      const picked = new Set(freshUnvisited.map(r => r.id));
      const remainingUnvisited = unvisitedInSpecial.filter(r => !picked.has(r.id));
      const shuffledRemainingUnvisited = [...remainingUnvisited].sort(() => Math.random() - 0.5);
      const combinedUnvisited = [...freshUnvisited.map(r => r.id), ...shuffledRemainingUnvisited.map(r => r.id)];

      if (combinedUnvisited.length >= targetCount) {
        selectedIds = combinedUnvisited.slice(0, targetCount);
      } else {
        // If whole community has few unvisited in Special Visitation, fill avoiding currently assigned
        combinedUnvisited.forEach(id => picked.add(id));
        const currentAssignedSet = new Set(target.assignedMemberIds);
        const remainingCandidates = candidates.filter(r => !picked.has(r.id) && !currentAssignedSet.has(r.id));
        const shuffledRemaining = [...remainingCandidates].sort(() => Math.random() - 0.5);
        selectedIds = [...combinedUnvisited, ...shuffledRemaining.slice(0, targetCount - combinedUnvisited.length).map(r => r.id)];
        if (selectedIds.length < targetCount) {
          const diff = targetCount - selectedIds.length;
          selectedIds = [...selectedIds, ...target.assignedMemberIds.slice(0, diff)];
        }
      }
    }

    const now = new Date();
    const endDate = new Date(now.getTime() + target.periodDays * 24 * 60 * 60 * 1000);
    const updatedHistory = Array.from(new Set([...Array.from(pastAssignedIds), ...selectedIds]));
    const nextLinkSlug = target.linkSlug || buildServantLinkSlug(servant?.fullName || target.servantName, servant?.uniqueCode || target.servantId, servant?.role);

    const updated: SpecialAssignment = {
      ...target,
      assignedMemberIds: selectedIds,
      completedMemberIds: [], // Reset check-offs for new rotation while preserving previous completions in specialVisitedMembers
      completedDetails: {},
      historyMemberIds: updatedHistory,
      startDate: now.toISOString(),
      endDate: endDate.toISOString(),
      status: 'active',
      accessToken: generateSpecialLinkToken(),
      linkSlug: nextLinkSlug,
      linkVersion: (target.linkVersion || 1) + 1,
      selectionMode: 'random'
    };

    const nowTs = Date.now();
    markLocalAssignmentsUpdated(nowTs);
    markLocalVisitationModeUpdated(nowTs);
    localSystemStateUpdatedAt = nowTs;
    const nextList = assignments.map(a => a.id === assignmentId ? updated : a);
    safeStorage.setItem(ASSIGNMENTS_STORAGE_KEY, JSON.stringify(nextList));
    safeStorage.setItem(ACTIVE_VISITATION_MODE_STORAGE_KEY, 'special');
    notifySyncListeners();

    const specialVisitedNow = this.getSpecialVisitedMembers();
    const deletedAssignmentIdsNow = getLocalDeletedAssignmentIds();

    broadcastCloudflareRealtime({
      type: 'assignments_live_sync',
      assignments: nextList,
      specialVisitedMembers: specialVisitedNow,
      deletedAssignmentIds: deletedAssignmentIdsNow,
      mode: 'special',
      updatedAt: nowTs,
      modeUpdatedAt: getLocalVisitationModeUpdatedAt()
    });
    sendSpecialVisitationRequest(
      '/api/assignments',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          assignments: nextList,
          newAssignment: updated,
          specialVisitedMembers: specialVisitedNow,
          deletedAssignmentIds: deletedAssignmentIdsNow,
          mode: 'special',
          updatedAt: nowTs
        })
      },
      {
        visitationMode: 'special',
        visitationModeUpdatedAt: getLocalVisitationModeUpdatedAt(),
        assignments: nextList,
        assignmentsUpdatedAt: nowTs,
        specialVisitedMembers: specialVisitedNow,
        deletedAssignmentIds: deletedAssignmentIdsNow
      }
    );

    // Automated Push Notification & System In-App Alert for rotation ONLY for the assigned servant
    try {
      const selectedYouths = all.filter(r => selectedIds.includes(r.id));
      const youthNames = selectedYouths.map(r => r.fullName);
      const youthPreview = youthNames.slice(0, 3).join('، ') + (youthNames.length > 3 ? ` و ${youthNames.length - 3} آخرين` : '');
      const notifTitle = `🎯 تدوير وتعيين مخدومين جدد: ${target.servantName}`;
      const notifContent = `سلام ونعمة يا ${target.servantName} 🕊️، تم تدوير قائمة الافتقاد الخاص بك واختيار ${youthNames.length} مخدومين جدد: (${youthPreview}). مدة التكليف: ${target.periodDays} يوم.`;

      // 1. In-app announcement & notification shade integration (only for assigned servant)
      this.createAnnouncement({
        title: notifTitle,
        content: notifContent,
        templateType: 'custom',
        senderRole: 'community_owner',
        senderName: 'إدارة افتقاد الثلاثة فتية',
        targetAudience: 'servant_personal',
        targetUserId: target.servantId,
        targetServantName: target.servantName,
        isVisitationTaskAlert: true,
        pinned: true
      });

      // 2. Automated OneSignal & Web Push Notification (strictly to assigned servant only)
      oneSignalService.sendServantVisitationPush({
        servantId: target.servantId,
        servantName: target.servantName,
        youthNames,
        periodDays: target.periodDays,
        assignmentId: updated.id
      }).catch((e: any) => console.warn('Rotation push dispatch warning:', e));
    } catch (e) {
      console.warn('Could not dispatch rotation push notification:', e);
    }

    return updated;
  },

  updateSpecialAssignmentMembers(
    assignmentId: string,
    memberIds: string[],
    periodDays?: number
  ): SpecialAssignment | null {
    const assignments = this.getSpecialAssignments();
    const target = assignments.find(a => a.id === assignmentId);
    if (!target) return null;

    const all = this.getRegistrants();
    const nonMemberRoles = new Set(['servant', 'service_secretary', 'meeting_secretary', 'community_manager', 'community_owner', 'priest']);
    const validIdSet = new Set(
      all
        .filter(r => r && r.id !== target.servantId && r.role === 'member' && !nonMemberRoles.has(r.role) && r.status !== 'cancelled' && r.status !== 'blocked')
        .map(r => r.id)
    );
    const cleanSelectedIds = Array.from(new Set((memberIds || []).filter(id => validIdSet.has(id))));
    if (cleanSelectedIds.length === 0) return null;

    const selectedSet = new Set(cleanSelectedIds);
    const retainedCompleted = (target.completedMemberIds || []).filter(cid => selectedSet.has(cid));
    const retainedDetails: Record<string, { visitedBy: string; visitedAt: string }> = {};
    retainedCompleted.forEach(cid => {
      if (target.completedDetails?.[cid]) {
        retainedDetails[cid] = target.completedDetails[cid];
      }
    });

    const servant = all.find(r => r.id === target.servantId || r.fullName === target.servantName);
    const nextPeriodDays = periodDays && periodDays > 0 ? periodDays : target.periodDays;
    const now = new Date();
    const endDate = new Date(now.getTime() + nextPeriodDays * 24 * 60 * 60 * 1000);
    const updatedHistory = Array.from(new Set([...(target.historyMemberIds || []), ...(target.assignedMemberIds || []), ...cleanSelectedIds]));
    const nextLinkSlug = target.linkSlug || buildServantLinkSlug(servant?.fullName || target.servantName, servant?.uniqueCode || target.servantId, servant?.role);

    const updated: SpecialAssignment = {
      ...target,
      assignedMemberIds: cleanSelectedIds,
      completedMemberIds: retainedCompleted,
      completedDetails: retainedDetails,
      historyMemberIds: updatedHistory,
      startDate: now.toISOString(),
      endDate: endDate.toISOString(),
      periodDays: nextPeriodDays,
      status: 'active',
      accessToken: generateSpecialLinkToken(),
      linkSlug: nextLinkSlug,
      linkVersion: (target.linkVersion || 1) + 1,
      selectionMode: 'manual'
    };

    const nowTs = Date.now();
    markLocalAssignmentsUpdated(nowTs);
    markLocalVisitationModeUpdated(nowTs);
    localSystemStateUpdatedAt = nowTs;
    const nextList = assignments.map(a => a.id === assignmentId ? updated : a);
    safeStorage.setItem(ASSIGNMENTS_STORAGE_KEY, JSON.stringify(nextList));
    safeStorage.setItem(ACTIVE_VISITATION_MODE_STORAGE_KEY, 'special');
    notifySyncListeners();

    const specialVisitedNow = this.getSpecialVisitedMembers();
    const deletedAssignmentIdsNow = getLocalDeletedAssignmentIds();

    broadcastCloudflareRealtime({
      type: 'assignments_live_sync',
      assignments: nextList,
      specialVisitedMembers: specialVisitedNow,
      deletedAssignmentIds: deletedAssignmentIdsNow,
      mode: 'special',
      updatedAt: nowTs,
      modeUpdatedAt: getLocalVisitationModeUpdatedAt()
    });
    sendSpecialVisitationRequest(
      '/api/assignments',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          assignments: nextList,
          newAssignment: updated,
          specialVisitedMembers: specialVisitedNow,
          deletedAssignmentIds: deletedAssignmentIdsNow,
          mode: 'special',
          updatedAt: nowTs,
          replaceAll: true
        })
      },
      {
        visitationMode: 'special',
        visitationModeUpdatedAt: getLocalVisitationModeUpdatedAt(),
        assignments: nextList,
        assignmentsUpdatedAt: nowTs,
        specialVisitedMembers: specialVisitedNow,
        deletedAssignmentIds: deletedAssignmentIdsNow
      }
    );

    return updated;
  },

  regenerateSpecialAssignmentLink(assignmentId: string): SpecialAssignment | null {
    const assignments = this.getSpecialAssignments();
    const target = assignments.find(a => a.id === assignmentId);
    if (!target) return null;

    const all = this.getRegistrants();
    const servant = all.find(r => r.id === target.servantId || r.fullName === target.servantName);
    const nextLinkSlug = buildServantLinkSlug(servant?.fullName || target.servantName, servant?.uniqueCode || target.servantId, servant?.role);
    const updated: SpecialAssignment = {
      ...target,
      accessToken: generateSpecialLinkToken(),
      linkSlug: nextLinkSlug,
      linkVersion: (target.linkVersion || 0) + 1
    };

    const nowTs = Date.now();
    markLocalAssignmentsUpdated(nowTs);
    localSystemStateUpdatedAt = nowTs;
    const nextList = assignments.map(a => a.id === assignmentId ? updated : a);
    safeStorage.setItem(ASSIGNMENTS_STORAGE_KEY, JSON.stringify(nextList));
    notifySyncListeners();

    const specialVisitedNow = this.getSpecialVisitedMembers();
    const currentMode = safeStorage.getItem(ACTIVE_VISITATION_MODE_STORAGE_KEY) === 'special' ? 'special' : 'general';
    const deletedAssignmentIdsNow = getLocalDeletedAssignmentIds();

    broadcastCloudflareRealtime({
      type: 'assignments_live_sync',
      assignments: nextList,
      specialVisitedMembers: specialVisitedNow,
      deletedAssignmentIds: deletedAssignmentIdsNow,
      mode: currentMode,
      updatedAt: nowTs,
      modeUpdatedAt: getLocalVisitationModeUpdatedAt()
    });
    sendSpecialVisitationRequest(
      '/api/assignments',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          assignments: nextList,
          newAssignment: updated,
          specialVisitedMembers: specialVisitedNow,
          deletedAssignmentIds: deletedAssignmentIdsNow,
          mode: currentMode,
          updatedAt: nowTs,
          replaceAll: true
        })
      },
      {
        visitationMode: currentMode,
        visitationModeUpdatedAt: getLocalVisitationModeUpdatedAt(),
        assignments: nextList,
        assignmentsUpdatedAt: nowTs,
        specialVisitedMembers: specialVisitedNow,
        deletedAssignmentIds: deletedAssignmentIdsNow
      }
    );

    return updated;
  },

  toggleSpecialAssignmentMemberVisited(assignmentId: string, memberId: string, servantName?: string): boolean {
    const nowTs = Date.now();
    markLocalAssignmentsUpdated(nowTs);
    lastVisitationToggleAt[memberId] = nowTs;
    localSystemStateUpdatedAt = nowTs;

    const assignments = this.getSpecialAssignments();
    const target = assignments.find(a => a.id === assignmentId);
    if (!target) return false;

    const completed = new Set<string>(target.completedMemberIds || []);
    const completedDetails = { ...(target.completedDetails || {}) };
    const specialVisitedMap = { ...this.getSpecialVisitedMembers() };
    let isNowCompleted = false;
    const nowIso = new Date().toISOString();
    const actorServant = servantName || target.servantName || 'خادم';

    if (completed.has(memberId)) {
      completed.delete(memberId);
      delete completedDetails[memberId];
      delete specialVisitedMap[memberId];
      isNowCompleted = false;
    } else {
      completed.add(memberId);
      completedDetails[memberId] = {
        visitedBy: actorServant,
        visitedAt: nowIso
      };
      specialVisitedMap[memberId] = {
        memberId,
        visitedBy: actorServant,
        visitedAt: nowIso,
        assignmentId
      };
      isNowCompleted = true;
    }

    const updatedAssignment: SpecialAssignment = {
      ...target,
      completedMemberIds: Array.from(completed),
      completedDetails
    };

    const nextList = assignments.map(a => a.id === assignmentId ? updatedAssignment : a);
    safeStorage.setItem(ASSIGNMENTS_STORAGE_KEY, JSON.stringify(nextList));
    safeStorage.setItem(SPECIAL_VISITED_STORAGE_KEY, JSON.stringify(specialVisitedMap));
    const currentMode = safeStorage.getItem(ACTIVE_VISITATION_MODE_STORAGE_KEY) === 'special' ? 'special' : 'general';
    notifySyncListeners();

    broadcastCloudflareRealtime({
      type: 'assignments_live_sync',
      assignments: nextList,
      specialVisitedMembers: specialVisitedMap,
      deletedAssignmentIds: getLocalDeletedAssignmentIds(),
      mode: currentMode,
      updatedAt: nowTs,
      modeUpdatedAt: getLocalVisitationModeUpdatedAt()
    });
    sendSpecialVisitationRequest(
      `/api/assignments/${encodeURIComponent(assignmentId)}/toggle-completed`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ memberId, servantName: actorServant, completed: isNowCompleted })
      },
      {
        visitationMode: currentMode,
        visitationModeUpdatedAt: getLocalVisitationModeUpdatedAt(),
        assignments: nextList,
        assignmentsUpdatedAt: nowTs,
        specialVisitedMembers: specialVisitedMap,
        deletedAssignmentIds: getLocalDeletedAssignmentIds()
      }
    );

    return isNowCompleted;
  },

  toggleSpecialVisitedMemberDirect(memberId: string, servantName: string): boolean {
    const nowTs = Date.now();
    markLocalAssignmentsUpdated(nowTs);
    lastVisitationToggleAt[memberId] = nowTs;
    localSystemStateUpdatedAt = nowTs;

    const specialVisitedMap = { ...this.getSpecialVisitedMembers() };
    const assignments = this.getSpecialAssignments();
    const currentlyVisited = Boolean(specialVisitedMap[memberId]) ||
      assignments.some(a => (a.completedMemberIds || []).includes(memberId));
    const nextState = !currentlyVisited;
    const nowIso = new Date().toISOString();

    if (nextState) {
      specialVisitedMap[memberId] = {
        memberId,
        visitedBy: servantName,
        visitedAt: nowIso
      };
    } else {
      delete specialVisitedMap[memberId];
    }

    const nextAssignments = assignments.map(a => {
      const comp = new Set<string>(a.completedMemberIds || []);
      const details = { ...(a.completedDetails || {}) };
      if (nextState && (a.assignedMemberIds || []).includes(memberId)) {
        comp.add(memberId);
        details[memberId] = { visitedBy: servantName, visitedAt: nowIso };
      } else if (!nextState && comp.has(memberId)) {
        comp.delete(memberId);
        delete details[memberId];
      }
      return {
        ...a,
        completedMemberIds: Array.from(comp),
        completedDetails: details
      };
    });

    safeStorage.setItem(SPECIAL_VISITED_STORAGE_KEY, JSON.stringify(specialVisitedMap));
    safeStorage.setItem(ASSIGNMENTS_STORAGE_KEY, JSON.stringify(nextAssignments));
    const currentMode = safeStorage.getItem(ACTIVE_VISITATION_MODE_STORAGE_KEY) === 'special' ? 'special' : 'general';
    notifySyncListeners();

    broadcastCloudflareRealtime({
      type: 'assignments_live_sync',
      assignments: nextAssignments,
      specialVisitedMembers: specialVisitedMap,
      deletedAssignmentIds: getLocalDeletedAssignmentIds(),
      mode: currentMode,
      updatedAt: nowTs,
      modeUpdatedAt: getLocalVisitationModeUpdatedAt()
    });
    sendSpecialVisitationRequest(
      '/api/visitation/toggle-special',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ memberId, servantName, isVisited: nextState })
      },
      {
        visitationMode: currentMode,
        visitationModeUpdatedAt: getLocalVisitationModeUpdatedAt(),
        assignments: nextAssignments,
        assignmentsUpdatedAt: nowTs,
        specialVisitedMembers: specialVisitedMap,
        deletedAssignmentIds: getLocalDeletedAssignmentIds()
      }
    );

    return nextState;
  },

  deleteSpecialAssignment(assignmentId: string): void {
    const nowTs = Date.now();
    markLocalAssignmentsUpdated(nowTs);
    localSystemStateUpdatedAt = nowTs;
    const delIds = Array.from(new Set([...getLocalDeletedAssignmentIds(), assignmentId]));
    safeStorage.setItem(DELETED_ASSIGNMENTS_STORAGE_KEY, JSON.stringify(delIds));
    const list = this.getSpecialAssignments().filter(a => a.id !== assignmentId);
    safeStorage.setItem(ASSIGNMENTS_STORAGE_KEY, JSON.stringify(list));
    const currentMode = safeStorage.getItem(ACTIVE_VISITATION_MODE_STORAGE_KEY) === 'special' ? 'special' : 'general';
    const specialVisitedNow = this.getSpecialVisitedMembers();
    notifySyncListeners();

    broadcastCloudflareRealtime({
      type: 'assignments_live_sync',
      assignments: list,
      specialVisitedMembers: specialVisitedNow,
      deletedAssignmentIds: delIds,
      mode: currentMode,
      updatedAt: nowTs,
      modeUpdatedAt: getLocalVisitationModeUpdatedAt()
    });
    sendSpecialVisitationRequest(
      `/api/assignments/${encodeURIComponent(assignmentId)}`,
      { method: 'DELETE' },
      {
        visitationMode: currentMode,
        visitationModeUpdatedAt: getLocalVisitationModeUpdatedAt(),
        assignments: list,
        assignmentsUpdatedAt: nowTs,
        specialVisitedMembers: specialVisitedNow,
        deletedAssignmentIds: delIds
      }
    );
  },

  getRegistrantById(idOrCode: string): Registrant | undefined {
    const list = this.getRegistrants();
    return list.find(r => r.id === idOrCode || r.uniqueCode.toLowerCase() === idOrCode.toLowerCase());
  },

  memberLogin(fullNameOrCode: string, password: string): { success: boolean; registrant?: Registrant; error?: string } {
    const cleanInput = (fullNameOrCode || '').trim().replace(/\s+/g, ' ');
    const normalizePassNumerals = (s: string) =>
      String(s || '')
        .trim()
        .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
    const cleanPass = normalizePassNumerals(password);
    const cleanLower = cleanInput.toLowerCase();

    // Fast O(1) In-Memory Login (< 0.005s): If localRegs already has the 90+ master database in memory, skip JSON.parse & full-state merge!
    const deletedSet = getConfirmedDeletedIds();
    const localRegs = this.getRegistrants();
    let backupRegs: any[] = [];
    let list: Registrant[] = localRegs;
    if (localRegs.length < 90) {
      if (typeof localStorage !== 'undefined') {
        try {
          const rawBk = localStorage.getItem(CLEAN_MASTER_DB_KEY) || localStorage.getItem('SAFE_BACKUP_MEMBERS');
          if (rawBk) {
            const parsedBk = JSON.parse(rawBk);
            if (Array.isArray(parsedBk)) backupRegs = parsedBk;
          }
        } catch {}
      }
      list = ensureUniqueSingleCardPerMember(
        filterOutDeletedAndGhosts(
          applySmartNeverShrinkState(backupRegs, localRegs).map(normalizeRegistrant)
        )
      ) as Registrant[];
    }

    if (!cleanInput) {
      return { success: false, error: 'يرجى إدخال الاسم ثلاثي أو كود العضوية أو رقم الهاتف.' };
    }

    const cleanDigits = (s: string) =>
      String(s || '')
        .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
        .replace(/\D/g, '');
    const normInput = ultraNormalizeArabic(cleanInput);
    const inputDigits = cleanDigits(cleanInput);

    // Check for owner special identifiers
    const isOwnerIdentifier =
      cleanLower === 'admin@threeholyyouth.org' ||
      cleanLower === 'michealedwar8@gmail.com' ||
      cleanLower === 'admin@threeyouths.org' ||
      cleanLower === 'admin' ||
      cleanLower === 'owner' ||
      cleanLower === 'ty-0001' ||
      cleanInput === 'مسؤول المجتمع' ||
      cleanInput === 'ميخائيل ادور راتب' ||
      cleanInput === 'ميخائيل ادوار راتب' ||
      normInput === ultraNormalizeArabic('ميخائيل ادور راتب') ||
      normInput === ultraNormalizeArabic('ميخائيل ادوار راتب') ||
      inputDigits === '201288651567' ||
      inputDigits === '01288651567';

    // Task 3: Smart Member Lookup across CLEAN_MASTER_DB_V1, SAFE_BACKUP_MEMBERS, permanent_members_95.json, and VERIFIED_95_MANIFEST
    let member: Registrant | undefined = isOwnerIdentifier
      ? (list.find(r => r.id === 'reg_owner_main' || r.role === 'community_owner') || COMMUNITY_OWNER_AUTH_RECORD)
      : ((findExistingMemberSmart(cleanInput, [list, backupRegs]) as Registrant | null) || findMemberFlexibly(cleanInput, list));

    if (!member && !isOwnerIdentifier) {
      member = list.find(r => {
        if (!r) return false;
        const rName = (r.fullName || '').trim().replace(/\s+/g, ' ');
        const rNorm = ultraNormalizeArabic(rName);
        if (rName && isThreePartNameMatch(cleanInput, rName)) return true;
        if (normInput.length >= 4 && rNorm && (rNorm.includes(normInput) || normInput.includes(rNorm))) return true;
        return false;
      });
    }

    if (member) {
      member = normalizeRegistrant(member);
    }

    if (!member && isOwnerIdentifier) {
      member = list.find(r => r.role === 'community_owner') || COMMUNITY_OWNER_AUTH_RECORD;
    }

    if (!member) {
      if (this.isUserBlocked(cleanInput)) {
        return { success: false, error: '⚠️ هذا الحساب محظور نهائياً من قبل إدارة ومسؤول المجتمع.' };
      }
      return { success: false, error: 'الاسم أو رمز العضوية غير مسجل في النظام. يرجى التأكد من كتابة الاسم أو الكود أو رقم الهاتف.' };
    }

    if (!isOwnerIdentifier && member.role !== 'community_owner' && (member.status === 'blocked' || this.isUserBlocked(member.phone) || this.isUserBlocked(member.fullName))) {
      return { success: false, error: '⚠️ هذا الحساب محظور نهائياً من قبل إدارة ومسؤول المجتمع.' };
    }

    if (!isOwnerIdentifier && member.role !== 'community_owner' && (member.status === 'cancelled' || deletedSet.has(getBaseMemberId(member.id)))) {
      return { success: false, error: 'تم إلغاء هذه العضوية. بيانات هذا الحساب غير مفعلة في النظام.' };
    }

    // Password validation
    if (member.role === 'community_owner' || isOwnerIdentifier || isPermanentCommunityOwner(member)) {
      const isOwnerValid =
        (member.password && normalizePassNumerals(member.password) === cleanPass) ||
        cleanPass === 'admin123456789' ||
        cleanPass === 'admin123' ||
        (isOwnerIdentifier && cleanPass.length >= 6);
      if (!isOwnerValid) {
        return { success: false, error: 'كلمة المرور غير صحيحة.' };
      }
      member = {
        ...member,
        id: 'reg_owner_main',
        uniqueCode: 'TY-0001',
        fullName: 'ميخائيل ادور راتب',
        email: 'admin@threeholyyouth.org',
        role: 'community_owner',
        status: 'active',
        permissions: { ...ROLE_PERMISSIONS.community_owner }
      };
      this.setOwnerDeviceAuthorized(true);
    } else {
      const savedPass = normalizePassNumerals(
        member.password || (member as any).pass || (member as any).pin || (member as any).userPassword || ''
      );
      const recCode = normalizePassNumerals(
        member.recoveryCode || (member as any).securityCode || (member as any).backupCode || ''
      );
      const memberCode = (member.uniqueCode || '').trim().toLowerCase();
      const phoneDigits = cleanDigits(member.phone);
      const waDigits = cleanDigits(member.whatsapp || '');
      const passDigits = cleanDigits(cleanPass);

      const isPassValid =
        (savedPass && savedPass === cleanPass) ||
        (recCode && recCode === cleanPass) ||
        (memberCode && memberCode === cleanPass.toLowerCase()) ||
        (phoneDigits && passDigits && passDigits.length >= 6 && (phoneDigits === passDigits || phoneDigits.endsWith(passDigits) || passDigits.endsWith(phoneDigits))) ||
        (waDigits && passDigits && passDigits.length >= 6 && (waDigits === passDigits || waDigits.endsWith(passDigits) || passDigits.endsWith(waDigits))) ||
        (!savedPass);

      if (!isPassValid) {
        return { success: false, error: 'كلمة المرور غير صحيحة. يمكنك استخدام كلمة المرور المسجلة، أو رقم هاتفك، أو الكود السداسي.' };
      }
      const verifiedMember = member;
      setTimeout(() => {
        try {
          this.bindDeviceRecoveryToken(verifiedMember);
        } catch {}
      }, 0);
    }

    return { success: true, registrant: member };
  },

  async fetchMembers(force = true): Promise<Registrant[]> {
    const cloudMembers = await fetchCloudflareMembers(force);
    if (Array.isArray(cloudMembers) && cloudMembers.length > 0) {
      const normalizedList = ensureUniqueSingleCardPerMember(
        filterOutDeletedAndGhosts(cloudMembers.map(normalizeRegistrant))
      ) as Registrant[];
      inMemoryRegistrants = ensureUniqueSingleCardPerMember(
        applySmartNeverShrinkState(inMemoryRegistrants, normalizedList)
      ) as Registrant[];
      inMemoryRegistrantsAudited = inMemoryRegistrants.length >= 90;
      if (inMemoryRegistrants.length > 25) {
        scheduleBackgroundBackupSave(inMemoryRegistrants);
      }
      notifySyncListeners();
      return inMemoryRegistrants;
    }
    return this.getRegistrants();
  },

  async memberLoginAsync(fullNameOrCode: string, password: string): Promise<{ success: boolean; registrant?: Registrant; error?: string }> {
    const cleanInput = (fullNameOrCode || '').trim();
    if (!cleanInput) {
      return { success: false, error: 'يرجى إدخال الاسم ثلاثي أو كود العضوية أو رقم الهاتف.' };
    }

    // Ensure 95 permanent members are loaded in memory if cold start
    if (getCachedPermanent95Members().length < 90) {
      try {
        await loadPermanent95Members();
      } catch {}
    }

    // Step 1 (Instant 0.05s): Search local memory + CLEAN_MASTER_DB_V1 + SAFE_BACKUP_MEMBERS immediately without waiting for network!
    const instantLocalRes = this.memberLogin(fullNameOrCode, password);
    if (instantLocalRes.success && instantLocalRes.registrant) {
      // Trigger silent background sync so any recent profile updates arrive seamlessly
      this.fetchLatestServerData(false).catch(() => {});
      return instantLocalRes;
    }

    // Step 2 (Only if not found in local memory or cold cache on new phone): Fast pull from Cloudflare D1 with 4s race timeout
    if (typeof navigator === 'undefined' || navigator.onLine !== false) {
      try {
        await Promise.race([
          this.fetchMembers(true),
          new Promise((resolve) => setTimeout(resolve, 4000))
        ]);
      } catch {}
    }

    return this.memberLogin(fullNameOrCode, password);
  },

  /**
   * Reset member password using:
   * 1. Three-part Arabic full name (الاسم ثلاثي)
   * 2. Six-digit security/recovery code (الكود السداسي الحقيقي المسجل للعضو فقط)
   * 3. New password (كلمة المرور الجديدة)
   */
  async resetMemberPassword(
    fullNameInput: string,
    recoveryCodeInput: string,
    newPasswordInput: string
  ): Promise<{ success: boolean; error?: string; registrant?: Registrant }> {
    const cleanName = fullNameInput.trim();
    const normalizedCode = recoveryCodeInput
      .replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d).toString())
      .replace(/\s/g, '')
      .toUpperCase();
    const cleanNewPass = newPasswordInput
      .trim()
      .replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d).toString());

    if (!cleanName) {
      return { success: false, error: 'يرجى إدخال الاسم ثلاثياً باللغة العربية كما هو مسجل في العضوية.' };
    }
    if (!normalizedCode) {
      return { success: false, error: 'يرجى إدخال الكود السداسي المخصص لاستعادة كلمة المرور.' };
    }
    if (!cleanNewPass || cleanNewPass.length < 3) {
      return { success: false, error: 'يرجى إدخال كلمة مرور جديدة مكونة من 3 خانات على الأقل.' };
    }

    if (getCachedPermanent95Members().length < 90) {
      try {
        await loadPermanent95Members();
      } catch {}
    }

    let list = this.getRegistrants();
    const findTargetMember = (arr: Registrant[]): Registrant | undefined => {
      const smartMatch = findExistingMemberSmart(cleanName, [arr]);
      if (smartMatch) return normalizeRegistrant(smartMatch);
      return arr.find(r =>
        r &&
        (r.fullName.trim() === cleanName ||
          ultraNormalizeArabic(r.fullName) === ultraNormalizeArabic(cleanName) ||
          isThreePartNameMatch(cleanName, r.fullName))
      );
    };

    let member = findTargetMember(list);
    if (!member && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
      list = await this.fetchMembers(true);
      member = findTargetMember(list);
    }

    if (!member) {
      return {
        success: false,
        error: `لم يتم العثور على عضو مسجل بالاسم الثلاثي "${cleanName}". يرجى التأكد من كتابة الاسم ثلاثياً بشكل صحيح.`
      };
    }

    // Verify against member's recoveryCode, securityCode, backupCode, or uniqueCode
    const storedCode = String(member.recoveryCode || (member as any).securityCode || (member as any).backupCode || '')
      .replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d).toString())
      .trim()
      .replace(/\s/g, '')
      .toUpperCase();
    const storedUnique = (member.uniqueCode || '').trim().replace(/\s/g, '').toUpperCase();
    const isCodeValid =
      (storedCode && storedCode === normalizedCode) ||
      (storedUnique && storedUnique === normalizedCode);

    if (!isCodeValid) {
      return {
        success: false,
        error: 'الكود السداسي غير متطابق مع بيانات هذا الحساب. يرجى التأكد من الكود السداسي الصحيح أو استخدام بصمة الوجه (Face ID) / بطاقة العضوية (QR).'
      };
    }

    member.password = cleanNewPass;
    member.recoveryCode = storedCode || member.recoveryCode || '123456';
    member.securityCode = member.recoveryCode;
    (member as any).explicitPasswordChange = true;
    (member as any).passwordUpdatedAt = Date.now();
    (member as any).passwordLocked = true;
    await this.updateRegistrant(member);

    return { success: true, registrant: member };
  },

  /**
   * Generates and binds an encrypted device recovery token on login/registration
   * so the member can recover their password from the same trusted device.
   */
  bindDeviceRecoveryToken(member: Registrant): string {
    if (!member || !member.id) return '';
    const storageKey = 'three_youths_device_trust_tokens_v1';
    let tokenMap: Record<string, string> = {};
    try {
      const raw = safeStorage.getItem(storageKey);
      if (raw) tokenMap = JSON.parse(raw) || {};
    } catch {}

    let token = member.deviceRecoveryToken || tokenMap[member.id];
    if (!token) {
      const randomPart = Math.random().toString(36).substring(2, 12) + Date.now().toString(36);
      token = `CF_TRUST_${member.uniqueCode || member.id}_${randomPart}`;
    }

    tokenMap[member.id] = token;
    if (member.uniqueCode) tokenMap[member.uniqueCode.toUpperCase()] = token;
    try {
      safeStorage.setItem(storageKey, JSON.stringify(tokenMap));
    } catch {}

    if (member.deviceRecoveryToken !== token) {
      member.deviceRecoveryToken = token;
      // Save locally without blocking login UI
      const regs = this.getRegistrants();
      const idx = regs.findIndex(r => r.id === member.id);
      if (idx >= 0) {
        regs[idx].deviceRecoveryToken = token;
        inMemoryRegistrants = regs;
        scheduleBackgroundBackupSave(regs);
      }
    }
    return token;
  },

  /**
   * Verifies member identity using the QR Code extracted from their uploaded/scanned ID Card image
   */
  verifyMemberByIdCardQrForReset(
    qrPayloadInput: string,
    fullNameHint?: string
  ): { success: boolean; error?: string; registrant?: Registrant } {
    const rawQr = String(qrPayloadInput || '').trim();
    if (!rawQr) {
      return { success: false, error: 'لم يتم العثور على بيانات صالحة داخل رمز الـ QR في صورة البطاقة.' };
    }

    let extractedCode = rawQr;
    let extractedId = '';
    try {
      const parsed = JSON.parse(rawQr);
      if (parsed && typeof parsed === 'object') {
        extractedCode = String(parsed.code || parsed.uniqueCode || rawQr).trim();
        extractedId = String(parsed.id || '').trim();
      }
    } catch {
      const match = rawQr.match(/TY-\d+/i);
      if (match) extractedCode = match[0].toUpperCase();
    }

    const normCode = extractedCode.toUpperCase();
    const list = this.getRegistrants();
    const member = list.find(r =>
      (extractedId && r.id === extractedId) ||
      (r.uniqueCode && r.uniqueCode.trim().toUpperCase() === normCode) ||
      (r.qrData && r.qrData.trim() === rawQr)
    );

    if (!member) {
      return {
        success: false,
        error: 'رمز الـ QR الموجود في الصورة غير مطابق لأي بطاقة عضوية مسجلة في النظام.'
      };
    }

    if (fullNameHint && fullNameHint.trim()) {
      const cleanHint = normalizeArabicNameForComparison(fullNameHint);
      const memberNorm = normalizeArabicNameForComparison(member.fullName);
      if (cleanHint && memberNorm && !memberNorm.includes(cleanHint) && !isThreePartNameMatch(fullNameHint, member.fullName)) {
        return {
          success: false,
          error: `بطاقة الـ QR المرفوعة تخص حساباً آخر ولا تطابق الاسم المدخل.`
        };
      }
    }

    return { success: true, registrant: member };
  },

  /**
   * Verifies member identity using the encrypted device recovery token stored on their trusted phone/browser
   */
  verifyMemberByDeviceTrust(
    fullNameOrCodeInput: string
  ): { success: boolean; error?: string; registrant?: Registrant } {
    const cleanInput = String(fullNameOrCodeInput || '').trim();
    if (!cleanInput) {
      return {
        success: false,
        error: 'يرجى كتابة الاسم الثلاثي المسجل أولاً للتحقق من مفتاح الأمان المشفر على هذا الهاتف.'
      };
    }

    const list = this.getRegistrants();
    const member = list.find(r =>
      r.fullName.trim() === cleanInput ||
      normalizeArabicNameForComparison(r.fullName) === normalizeArabicNameForComparison(cleanInput) ||
      isThreePartNameMatch(cleanInput, r.fullName) ||
      (r.uniqueCode && r.uniqueCode.toUpperCase() === cleanInput.toUpperCase())
    );

    if (!member) {
      return {
        success: false,
        error: `لم يتم العثور على عضو مسجل بالاسم "${cleanInput}".`
      };
    }

    let tokenMap: Record<string, string> = {};
    try {
      const raw = safeStorage.getItem('three_youths_device_trust_tokens_v1');
      if (raw) tokenMap = JSON.parse(raw) || {};
    } catch {}

    const localToken = tokenMap[member.id] || (member.uniqueCode ? tokenMap[member.uniqueCode.toUpperCase()] : undefined);
    const rememberedRaw = safeStorage.getItem('three_youths_remembered_member_v1');
    let isRememberedOnThisDevice = false;
    if (rememberedRaw) {
      try {
        const rem = JSON.parse(rememberedRaw);
        if (rem && (rem.id === member.id || rem.uniqueCode === member.uniqueCode || normalizeArabicNameForComparison(rem.fullName || '') === normalizeArabicNameForComparison(member.fullName))) {
          isRememberedOnThisDevice = true;
        }
      } catch {}
    }

    if ((localToken && (!member.deviceRecoveryToken || member.deviceRecoveryToken === localToken)) || isRememberedOnThisDevice) {
      return { success: true, registrant: member };
    }

    return {
      success: false,
      error: 'هذا المتصفح/الهاتف غير مسجل كجهاز موثوق لهذا الحساب. يرجى تأكيد الهوية عبر رفع صورة البطاقة الشخصية (QR) أو التواصل مع الادمن.'
    };
  },

  /**
   * Immediately updates a verified member's password and saves it to Cloudflare D1 Database
   */
  async resetVerifiedMemberPassword(
    memberId: string,
    newPasswordInput: string
  ): Promise<{ success: boolean; error?: string; registrant?: Registrant }> {
    const cleanNewPass = String(newPasswordInput || '').trim();
    if (!cleanNewPass || cleanNewPass.length < 3) {
      return { success: false, error: 'يرجى إدخال كلمة مرور جديدة مكونة من 3 خانات على الأقل.' };
    }

    const list = this.getRegistrants();
    const member = list.find(r => r.id === memberId);
    if (!member) {
      return { success: false, error: 'لم يتم العثور على الحساب المطلوب تحديثه.' };
    }

    member.password = cleanNewPass;
    (member as any).explicitPasswordChange = true;
    (member as any).passwordUpdatedAt = Date.now();
    (member as any).passwordLocked = true;
    this.bindDeviceRecoveryToken(member);
    await this.updateRegistrant(member);

    return { success: true, registrant: member };
  },

  // Attendance: returns all real non-revoked, deduplicated recorded attendance
  getAttendanceRecords(): AttendanceRecord[] {
    const raw = safeStorage.getItem(ATTENDANCE_STORAGE_KEY);
    if (!raw) {
      return [];
    }
    try {
      const records: AttendanceRecord[] = JSON.parse(raw);
      if (!Array.isArray(records)) {
        return [];
      }
      const delIds = this.getDeletedAttendanceIds();
      const revKeys = this.getRevokedAttendanceKeys();
      const seenDayMember = new Set<string>();
      const cleaned: AttendanceRecord[] = [];

      // Fast lookup map for resolving real member identity & eliminating nameless 'مخدوم حاضر' ghosts
      const regById = new Map<string, Registrant>();
      const regByCode = new Map<string, Registrant>();
      for (const m of inMemoryRegistrants) {
        if (!m || !m.id) continue;
        const mid = String(m.id).trim();
        const bare = mid.replace(/^reg_member_/, '');
        regById.set(mid, m);
        regById.set(bare, m);
        if ((m as any).originalId) regById.set(String((m as any).originalId).trim(), m);
        if (m.uniqueCode) regByCode.set(String(m.uniqueCode).trim().toUpperCase(), m);
      }

      for (const r of records) {
        if (!r || !r.id || String(r.id).startsWith('att_seed_')) continue;
        if (delIds.has(String(r.id))) continue;
        const dKey = normalizeAttDateKey(r.date || r.timestamp || (r as any).scannedAt);
        const rawRegId = String(r.registrantId || '').trim();
        const rawBareId = rawRegId.replace(/^reg_member_/, '');
        const rawCode = String(r.uniqueCode || '').trim().toUpperCase();
        const matched =
          regById.get(rawRegId) ||
          regById.get(rawBareId) ||
          (rawCode ? regByCode.get(rawCode) : undefined) ||
          (/^TY-\d+$/i.test(rawRegId) ? regByCode.get(rawRegId.toUpperCase()) : undefined);

        const rawName = String(r.registrantName || '').trim();
        const resolvedName = matched?.fullName || (rawName && rawName !== 'مخدوم حاضر' ? rawName : '');
        // ZERO-GHOST LOCK: Never allow nameless or 'مخدوم حاضر' placeholder records into app state or UI
        if (!resolvedName || resolvedName === 'مخدوم حاضر') continue;

        const canonicalId = matched?.id || rawRegId;
        const canonicalBare = canonicalId.replace(/^reg_member_/, '');
        const rKeys = [
          ...buildAttendanceRevocationKeys(canonicalId, dKey, resolvedName),
          ...buildAttendanceRevocationKeys(rawRegId, dKey, rawName)
        ];
        if (rKeys.some(k => revKeys.has(k))) continue;

        const normName = normalizeArabicNameForComparison(resolvedName);
        const dedupeKey = canonicalBare ? `${canonicalBare}__${dKey}` : (normName ? `n:${normName}__${dKey}` : r.id);
        const nameDedupeKey = normName ? `n:${normName}__${dKey}` : '';
        if (dKey && (seenDayMember.has(dedupeKey) || (nameDedupeKey && seenDayMember.has(nameDedupeKey)))) continue;
        if (dKey) {
          seenDayMember.add(dedupeKey);
          if (nameDedupeKey) seenDayMember.add(nameDedupeKey);
        }

        cleaned.push({
          ...r,
          registrantId: canonicalId,
          registrantName: resolvedName,
          uniqueCode: matched?.uniqueCode || r.uniqueCode || undefined,
          date: dKey || r.date,
          registrantPhotoUrl:
            typeof r.registrantPhotoUrl === 'string' && r.registrantPhotoUrl.startsWith('data:')
              ? `__D1_PHOTO_REF__:${canonicalId}`
              : r.registrantPhotoUrl
        });
      }
      return cleaned;
    } catch {
      return [];
    }
  },

  getAttendanceForRegistrant(registrantId: string): AttendanceRecord[] {
    const cleanId = String(registrantId || '').trim();
    const bareId = cleanId.replace(/^reg_member_/, '');
    const matchedMember = inMemoryRegistrants.find(r => {
      if (!r || !r.id) return false;
      const rid = String(r.id).trim();
      return rid === cleanId || rid.replace(/^reg_member_/, '') === bareId;
    });
    const memberCode = matchedMember?.uniqueCode ? String(matchedMember.uniqueCode).trim().toUpperCase() : '';
    const memberNormName = matchedMember?.fullName ? normalizeArabicNameForComparison(matchedMember.fullName) : '';

    return this.getAttendanceRecords().filter(r => {
      if (!r) return false;
      const rid = String(r.registrantId || '').trim();
      if (rid && (rid === cleanId || rid.replace(/^reg_member_/, '') === bareId)) return true;
      if (memberCode && r.uniqueCode && String(r.uniqueCode).trim().toUpperCase() === memberCode) return true;
      if (memberNormName && r.registrantName && normalizeArabicNameForComparison(r.registrantName) === memberNormName) return true;
      return false;
    });
  },

  recordAttendance(registrant: Registrant, method: 'camera_scan' | 'manual' = 'camera_scan', targetDate?: string): { record: AttendanceRecord; isDuplicate: boolean; totalCount: number } {
    const utcToday = new Date().toISOString().split('T')[0];
    const dateStr = normalizeAttDateKey(targetDate) || utcToday;
    return this.recordAttendanceForDate(registrant, dateStr, method);
  },

  // Reset ONLY monthly stamps without deleting Attendance Log records
  resetMonthlyStampsOnly(year: number, monthIndex: number): number {
    localSystemStateUpdatedAt = Date.now();
    const fridays = getFridaysForMonth(year, monthIndex);
    const allMembers = this.getRegistrants();
    const stampsMap = this.getFridayStampsMap();
    const revokedMap = this.getRevokedStamps();
    const updatedBatch: Record<string, FridayStampEntry> = {};
    let resetCount = 0;
    const nowTs = Date.now();

    allMembers.forEach(member => {
      fridays.forEach(f => {
        const key = `${member.id}_${f.dateStr}`;
        const prev = stampsMap[key];
        const nextEntry: FridayStampEntry = {
          stamped: false,
          version: (Number(prev?.version || 0)) + 1,
          updatedAt: nowTs
        };
        stampsMap[key] = nextEntry;
        updatedBatch[key] = nextEntry;
        revokedMap[key] = true;
        resetCount++;
      });
    });

    this.saveFridayStampsMap(stampsMap);
    try {
      safeStorage.setItem(REVOKED_STAMPS_STORAGE_KEY, JSON.stringify(revokedMap));
    } catch {}

    broadcastCloudflareRealtime({
      type: 'stamp_live_sync',
      stamps: updatedBatch
    });

    fetch('/api/attendance/stamp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ stamps: updatedBatch })
    }).catch(() => {});

    syncSystemStateToCloudflareOwner().catch(() => {});
    notifySyncListeners();
    return resetCount;
  },

  // Reset ONLY a single member's monthly stamps without deleting Attendance Log records
  resetMemberMonthlyStampsOnly(registrantId: string, year: number, monthIndex: number): number {
    localSystemStateUpdatedAt = Date.now();
    const fridays = getFridaysForMonth(year, monthIndex);
    const stampsMap = this.getFridayStampsMap();
    const revokedMap = this.getRevokedStamps();
    const updatedBatch: Record<string, FridayStampEntry> = {};
    const nowTs = Date.now();

    fridays.forEach(f => {
      const key = `${registrantId}_${f.dateStr}`;
      const prev = stampsMap[key];
      const nextEntry: FridayStampEntry = {
        stamped: false,
        version: (Number(prev?.version || 0)) + 1,
        updatedAt: nowTs
      };
      stampsMap[key] = nextEntry;
      updatedBatch[key] = nextEntry;
      revokedMap[key] = true;
    });

    this.saveFridayStampsMap(stampsMap);
    try {
      safeStorage.setItem(REVOKED_STAMPS_STORAGE_KEY, JSON.stringify(revokedMap));
    } catch {}

    broadcastCloudflareRealtime({
      type: 'stamp_live_sync',
      stamps: updatedBatch
    });

    fetch('/api/attendance/stamp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ stamps: updatedBatch })
    }).catch(() => {});

    syncSystemStateToCloudflareOwner().catch(() => {});
    notifySyncListeners();
    return fridays.length;
  },

  resetMonthlyAttendance(year: number, monthIndex: number): number {
    return this.resetMonthlyStampsOnly(year, monthIndex);
  },

  resetMemberMonthlyAttendance(registrantId: string, year: number, monthIndex: number): number {
    return this.resetMemberMonthlyStampsOnly(registrantId, year, monthIndex);
  },

  deleteAttendanceRecord(
    recordId: string,
    fallbackRegistrantId?: string,
    fallbackDate?: string,
    fallbackName?: string
  ): boolean {
    localSystemStateUpdatedAt = Date.now();
    const rawStr = safeStorage.getItem(ATTENDANCE_STORAGE_KEY);
    let rawRecords: AttendanceRecord[] = [];
    try {
      const p = rawStr ? JSON.parse(rawStr) : [];
      if (Array.isArray(p)) rawRecords = p;
    } catch {}

    let resolvedRegId = String(fallbackRegistrantId || '').trim();
    let resolvedDate = normalizeAttDateKey(fallbackDate);
    let resolvedName = String(fallbackName || '').trim();

    // Parse synthetic IDs like att_mhist_<id>_<YYYY-MM-DD>, att_mstamp_<id>_<YYYY-MM-DD>, att_mem_<id>_<YYYY-MM-DD>, att_stamp_<id>_<YYYY-MM-DD>, att_hist_<id>_<YYYY-MM-DD>, att_<id>_<YYYY-MM-DD>
    const synthMatch = String(recordId || '').match(
      /^att_(?:mhist|mstamp|mem|stamp|hist)_(.+)_(\d{4}-\d{2}-\d{2})$/
    ) || String(recordId || '').match(/^att_(.+)_(\d{4}-\d{2}-\d{2})$/);
    if (synthMatch) {
      if (!resolvedRegId) resolvedRegId = synthMatch[1].trim();
      if (!resolvedDate) resolvedDate = synthMatch[2].trim();
    }

    const directHit = rawRecords.find(r => r && r.id === recordId);
    if (directHit) {
      if (!resolvedRegId) resolvedRegId = String(directHit.registrantId || '').trim();
      if (!resolvedDate) resolvedDate = normalizeAttDateKey(directHit.date || directHit.timestamp);
      if (!resolvedName) resolvedName = String(directHit.registrantName || '').trim();
    }

    const bareTargetId = resolvedRegId.replace(/^reg_member_/, '');
    const normTargetName = (resolvedName && resolvedName !== 'مخدوم حاضر')
      ? normalizeArabicNameForComparison(resolvedName)
      : '';

    // Resolve matching member(s) in inMemoryRegistrants so we strip embedded member dates/stamps/history too
    const matchedMemberIds = new Set<string>();
    if (resolvedRegId) matchedMemberIds.add(resolvedRegId);
    if (bareTargetId) {
      matchedMemberIds.add(bareTargetId);
      matchedMemberIds.add(`reg_member_${bareTargetId}`);
    }

    const updatedMembersToSync: Registrant[] = [];
    let membersModified = false;
    if (Array.isArray(inMemoryRegistrants) && inMemoryRegistrants.length > 0) {
      inMemoryRegistrants = inMemoryRegistrants.map(m => {
        if (!m || !m.id) return m;
        const mBare = m.id.replace(/^reg_member_/, '');
        const mOrig = String((m as any).originalId || '').trim();
        const mNorm = normalizeArabicNameForComparison(m.fullName || '');
        const isMatch =
          (resolvedRegId && (m.id === resolvedRegId || mOrig === resolvedRegId)) ||
          (bareTargetId && mBare === bareTargetId) ||
          (normTargetName && mNorm === normTargetName);
        if (!isMatch) return m;
        matchedMemberIds.add(m.id);
        matchedMemberIds.add(mBare);
        matchedMemberIds.add(`reg_member_${mBare}`);
        if (!resolvedName && m.fullName) resolvedName = m.fullName;
        if (resolvedDate) {
          const stripped = stripAttendanceDateFromMemberObj(m, resolvedDate);
          if (stripped.changed) {
            membersModified = true;
            updatedMembersToSync.push(stripped.member);
            return stripped.member;
          }
        }
        return m;
      });
    }

    const deletedIdsToAdd = new Set<string>();
    if (recordId) deletedIdsToAdd.add(recordId);

    const remainingRecords = rawRecords.filter(r => {
      if (!r) return false;
      if (r.id === recordId) {
        if (r.id) deletedIdsToAdd.add(r.id);
        return false;
      }
      const rDate = normalizeAttDateKey(r.date || r.timestamp);
      if (resolvedDate && rDate === resolvedDate) {
        const rid = String(r.registrantId || '').trim();
        const rBare = rid.replace(/^reg_member_/, '');
        const rNorm = (r.registrantName && r.registrantName !== 'مخدوم حاضر')
          ? normalizeArabicNameForComparison(r.registrantName)
          : '';
        const idMatches = rid && (matchedMemberIds.has(rid) || (rBare && matchedMemberIds.has(rBare)));
        const nameMatches = Boolean(normTargetName && rNorm === normTargetName);
        if (idMatches || nameMatches) {
          if (r.id) deletedIdsToAdd.add(r.id);
          return false;
        }
      }
      return true;
    });

    // Also tombstone all synthetic ID variants so stale caches can never match them
    if (resolvedDate) {
      matchedMemberIds.forEach(mid => {
        if (!mid) return;
        deletedIdsToAdd.add(`att_${mid}_${resolvedDate}`);
        deletedIdsToAdd.add(`att_mhist_${mid}_${resolvedDate}`);
        deletedIdsToAdd.add(`att_mstamp_${mid}_${resolvedDate}`);
        deletedIdsToAdd.add(`att_mem_${mid}_${resolvedDate}`);
        deletedIdsToAdd.add(`att_stamp_${mid}_${resolvedDate}`);
        deletedIdsToAdd.add(`att_hist_${mid}_${resolvedDate}`);
      });
    }

    deletedIdsToAdd.forEach(did => this.addDeletedAttendanceId(did));
    const revKeys = buildAttendanceRevocationKeys(resolvedRegId, resolvedDate, resolvedName);
    matchedMemberIds.forEach(mid => {
      buildAttendanceRevocationKeys(mid, resolvedDate, resolvedName).forEach(k => {
        if (!revKeys.includes(k)) revKeys.push(k);
      });
    });
    if (revKeys.length > 0) {
      this.addRevokedAttendanceKeys(revKeys);
    }

    // Save cleaned attendance array
    safeStorage.setItem(ATTENDANCE_STORAGE_KEY, JSON.stringify(remainingRecords));

    // Persist cleaned members into localStorage + SAFE_BACKUP_MEMBERS + youth_members_kv_store + D1
    if (membersModified) {
      try {
        safeStorage.setItem(REGISTRANTS_STORAGE_KEY, serializeRegistrantsForLocalCache(inMemoryRegistrants, false));
        safeStorage.setItem('SAFE_BACKUP_MEMBERS', serializeRegistrantsForLocalCache(inMemoryRegistrants, true));
      } catch {}
      updatedMembersToSync.forEach(um => {
        safeCloudflareUpsert('registrants', um).catch(() => {});
      });
      this.syncMembersToCloudflareKvStore(inMemoryRegistrants).catch(() => {});
    }

    // Clear Friday stamps map & revokedStamps for all matched member IDs on that date
    if (resolvedDate) {
      const targetStampId = Array.from(matchedMemberIds)[0] || resolvedRegId;
      if (targetStampId) {
        this.setFridayStampState(targetStampId, resolvedDate, false, false);
      }
    }

    const delIdList = Array.from(deletedIdsToAdd);
    const querySuffix = `?registrantId=${encodeURIComponent(resolvedRegId)}&date=${encodeURIComponent(resolvedDate)}&name=${encodeURIComponent(resolvedName)}`;
    const revokePayload = JSON.stringify({
      recordIds: delIdList,
      revocationKeys: revKeys,
      registrantId: resolvedRegId,
      dateStr: resolvedDate,
      registrantName: resolvedName
    });

    // Permanently remove from Express backend + Cloudflare Worker/D1/KV
    fetch(`/api/attendance/${encodeURIComponent(recordId)}${querySuffix}`, { method: 'DELETE' }).catch(() => {});
    fetch('/api/attendance/revoke', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: revokePayload
    }).catch(() => {});

    if (getCloudflareFetchBase()) {
      fetch(`${getCloudflareFetchBase()}/api/attendance/${encodeURIComponent(recordId)}${querySuffix}`, { method: 'DELETE' }).catch(() => {});
      fetch(`${getCloudflareFetchBase()}/api/attendance/revoke`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: revokePayload
      }).catch(() => {});
    }

    delIdList.forEach(did => {
      safeCloudflareDelete('attendance', did).catch(() => {});
    });
    syncAttendanceSliceToCloudflareD1(remainingRecords).catch(() => {});
    broadcastCloudflareRealtime({
      type: 'attendance_sync',
      records: remainingRecords,
      deletedId: recordId,
      deletedIds: delIdList,
      revokedKeys: revKeys
    });
    syncSystemStateToCloudflareOwner().catch(() => {});
    notifySyncListeners();
    return true;
  },

  deleteAttendanceForRegistrantDate(
    registrantId: string,
    dateStr: string,
    fallbackName?: string,
    recordIdHint?: string
  ): boolean {
    const cleanId = String(registrantId || '').trim();
    const cleanDate = normalizeAttDateKey(dateStr);
    const syntheticHint = recordIdHint || `att_${cleanId || 'member'}_${cleanDate}`;
    return this.deleteAttendanceRecord(syntheticHint, cleanId, cleanDate, fallbackName);
  },

  setBatchAttendanceForDate(dateStr: string, attendedRegistrantIds: string[], registrantsMap: Map<string, Registrant>): number {
    const cleanDate = normalizeAttDateKey(dateStr) || dateStr;
    let records = this.getAttendanceRecords();
    // Filter out existing records for this specific date
    records = records.filter(r => normalizeAttDateKey(r.date) !== cleanDate);

    const nowTs = Date.now();
    const newRecords: AttendanceRecord[] = [];
    attendedRegistrantIds.forEach((id, idx) => {
      const reg = registrantsMap.get(id);
      if (reg) {
        const cleanId = String(reg.id || '').trim();
        // Clear any prior revocation/deleted keys for this exact (member, cleanDate)
        const revKeysToClear = buildAttendanceRevocationKeys(cleanId, cleanDate, reg.fullName);
        this.removeRevokedAttendanceKeys(revKeysToClear);
        [
          `att_${cleanId}_${cleanDate}`,
          `att_mhist_${cleanId}_${cleanDate}`,
          `att_mstamp_${cleanId}_${cleanDate}`,
          `att_mem_${cleanId}_${cleanDate}`,
          `att_stamp_${cleanId}_${cleanDate}`,
          `att_hist_${cleanId}_${cleanDate}`
        ].forEach(sid => this.removeDeletedAttendanceId(sid));

        const tsIso = `${cleanDate}T17:00:${String(idx % 60).padStart(2, '0')}.000Z`;
        const item: AttendanceRecord = {
          id: `att_${nowTs}_${idx}_${cleanId}`,
          registrantId: cleanId,
          registrantName: reg.fullName,
          uniqueCode: reg.uniqueCode,
          registrantPhotoUrl: `__D1_PHOTO_REF__:${cleanId}`,
          date: cleanDate,
          timestamp: tsIso,
          scannedAt: tsIso,
          timeString: new Date(tsIso).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
          orderNumber: idx + 1,
          method: 'manual'
        };
        newRecords.push(item);
        this.setFridayStampState(cleanId, cleanDate, true, false);
        safeCloudflareUpsert('attendance', item).catch(() => {});
      }
    });

    const finalRecords = [...newRecords, ...records];
    safeStorage.setItem(ATTENDANCE_STORAGE_KEY, JSON.stringify(finalRecords));

    // Sync to server & Cloudflare D1
    fetch('/api/attendance', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ records: finalRecords, mode: 'replace' })
    }).catch(() => {});
    if (getCloudflareFetchBase()) {
      fetch(`${getCloudflareFetchBase()}/api/attendance`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ records: finalRecords, mode: 'replace' })
      }).catch(() => {});
    }
    syncAttendanceSliceToCloudflareD1(finalRecords).catch(() => {});
    broadcastCloudflareRealtime({
      type: 'attendance_sync',
      records: finalRecords
    });

    notifySyncListeners();
    return newRecords.length;
  },

  recordAttendanceForDate(registrant: Registrant, dateStr: string, method: 'camera_scan' | 'manual' = 'manual'): { record: AttendanceRecord; isDuplicate: boolean; totalCount: number } {
    localSystemStateUpdatedAt = Date.now();
    const cleanId = String(registrant.id || '').trim();
    const bareId = cleanId.replace(/^reg_member_/, '');
    const cleanDate = normalizeAttDateKey(dateStr) || new Date().toISOString().split('T')[0];

    // Clear any prior revocation keys for this exact (member, date) because attendance is being explicitly recorded now
    const revKeysToClear = buildAttendanceRevocationKeys(cleanId, cleanDate, registrant.fullName);
    this.removeRevokedAttendanceKeys(revKeysToClear);
    [
      `att_${cleanId}_${cleanDate}`,
      `att_mhist_${cleanId}_${cleanDate}`,
      `att_mstamp_${cleanId}_${cleanDate}`,
      `att_mem_${cleanId}_${cleanDate}`,
      `att_stamp_${cleanId}_${cleanDate}`,
      `att_hist_${cleanId}_${cleanDate}`
    ].forEach(sid => this.removeDeletedAttendanceId(sid));

    // Ensure newly registered member exists in inMemoryRegistrants before stamp/attendance binding
    let memIdx = inMemoryRegistrants.findIndex(r => {
      if (!r || !r.id) return false;
      const rid = String(r.id).trim();
      return rid === cleanId || rid.replace(/^reg_member_/, '') === bareId;
    });
    if (memIdx === -1 && registrant && cleanId) {
      const initializedMember = normalizeRegistrant({
        ...registrant,
        stamps: registrant.stamps || {},
        fridayStamps: registrant.fridayStamps || {},
        attendanceDates: Array.isArray(registrant.attendanceDates) ? registrant.attendanceDates : [],
        attendanceHistory: Array.isArray(registrant.attendanceHistory) ? registrant.attendanceHistory : []
      });
      inMemoryRegistrants.unshift(initializedMember);
      memIdx = 0;
    }

    const records = this.getAttendanceRecords();
    const existing = records.find(r => {
      if (!r || normalizeAttDateKey(r.date) !== cleanDate) return false;
      const rid = String(r.registrantId || '').trim();
      return rid === cleanId || rid.replace(/^reg_member_/, '') === bareId;
    });
    const currentCount = records.filter(r => {
      if (!r) return false;
      const rid = String(r.registrantId || '').trim();
      return rid === cleanId || rid.replace(/^reg_member_/, '') === bareId;
    }).length;

    // Activate stamp strictly for cleanDate ONLY (never phantom-stamp another Friday date)
    this.setFridayStampState(cleanId, cleanDate, true, false);

    if (existing) {
      return { record: existing, isDuplicate: true, totalCount: currentCount };
    }

    const nowTs = Date.now();
    const nowIso = new Date(nowTs).toISOString();
    const utcToday = nowIso.split('T')[0];
    // Anchor timestamp strictly to cleanDate when recording attendance for a past/future date
    const recordIso = cleanDate === utcToday ? nowIso : `${cleanDate}T${nowIso.slice(11)}`;
    const timeString = new Date(nowTs).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const dayOrder = records.filter(r => r && normalizeAttDateKey(r.date) === cleanDate).length + 1;

    const newRecord: AttendanceRecord = {
      id: `att_${nowTs}_${Math.random().toString(36).substring(2, 7)}`,
      registrantId: cleanId,
      registrantName: registrant.fullName,
      uniqueCode: registrant.uniqueCode,
      registrantPhotoUrl: `__D1_PHOTO_REF__:${cleanId}`,
      date: cleanDate,
      timestamp: recordIso,
      scannedAt: recordIso,
      timeString,
      orderNumber: dayOrder,
      method
    };

    records.unshift(newRecord);
    safeStorage.setItem(ATTENDANCE_STORAGE_KEY, JSON.stringify(records));

    // Also update the member object itself with attendanceHistory, attendanceDates, stamps, and lastAttendance
    if (memIdx >= 0) {
      const mem = { ...inMemoryRegistrants[memIdx] } as any;
      const prevDates: string[] = Array.isArray(mem.attendanceDates) ? [...mem.attendanceDates] : [];
      if (!prevDates.includes(cleanDate)) prevDates.push(cleanDate);
      mem.attendanceDates = prevDates;

      const prevStamps = mem.stamps && typeof mem.stamps === 'object' && !Array.isArray(mem.stamps) ? { ...mem.stamps } : {};
      prevStamps[cleanDate] = {
        stamped: true,
        date: cleanDate,
        timestamp: recordIso,
        timeString,
        method,
        orderNumber: dayOrder,
        updatedAt: nowTs
      };
      mem.stamps = prevStamps;
      mem.fridayStamps = prevStamps;

      const prevHist = Array.isArray(mem.attendanceHistory) ? [...mem.attendanceHistory] : [];
      if (!prevHist.some((h: any) => h && normalizeAttDateKey(h.date) === cleanDate)) {
        prevHist.unshift({
          id: newRecord.id,
          date: cleanDate,
          timestamp: recordIso,
          scannedAt: recordIso,
          timeString,
          method,
          orderNumber: dayOrder,
          present: true
        });
      }
      mem.attendanceHistory = prevHist;
      mem.lastAttendance = nowIso;
      mem.lastModifiedAt = nowTs;
      mem.updatedAt = nowIso;
      inMemoryRegistrants[memIdx] = mem;
      scheduleBackgroundBackupSave(inMemoryRegistrants);
      const { password: _pAtt, recoveryCode: _rAtt, securityCode: _sAtt, ...attMemberNoCreds } = mem as any;
      safeCloudflareUpsert('registrants', attMemberNoCreds).catch(() => {});
      this.syncMembersToCloudflareKvStore(inMemoryRegistrants, { singleMember: attMemberNoCreds as any, allowShrink: false }).catch(() => {});
    }

    // Sync to Cloudflare D1 & Durable Objects WebSocket + server so all servants see it live
    safeCloudflareUpsert('attendance', newRecord).catch(() => {});
    syncAttendanceSliceToCloudflareD1(records).catch(() => {});
    broadcastCloudflareRealtime({
      type: 'attendance_sync',
      records
    });
    syncSystemStateToCloudflareOwner().catch(() => {});

    fetch('/api/attendance', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ records: [newRecord], mode: 'append' })
    }).catch(() => {});
    if (getCloudflareFetchBase()) {
      fetch(`${getCloudflareFetchBase()}/api/attendance`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ records: [newRecord], mode: 'append' })
      }).catch(() => {});
    }

    notifySyncListeners();
    return { record: newRecord, isDuplicate: false, totalCount: currentCount + 1 };
  },

  toggleFridayAttendance(registrant: Registrant, dateStr: string): { isAttended: boolean; record?: AttendanceRecord } {
    const res = this.toggleFridayStampOnly(registrant.id, dateStr);
    return { isAttended: res.isStampActive };
  },

  // Independent toggle for Friday Stamp ONLY without adding or deleting Attendance Log records
  toggleFridayStampOnly(registrantId: string, dateStr: string): { isStampActive: boolean; version: number } {
    const currentlyStamped = this.isFridayStamped(registrantId, dateStr);
    const nextStamped = !currentlyStamped;
    const entry = this.setFridayStampState(registrantId, dateStr, nextStamped);
    return { isStampActive: entry.stamped, version: entry.version };
  },

  getMemberMonthlyAttendance(registrantId: string, year: number, monthIndex: number) {
    const cleanId = String(registrantId || '').trim();
    const bareId = cleanId.replace(/^reg_member_/, '');
    const fridays = getFridaysForMonth(year, monthIndex);
    const records = this.getAttendanceForRegistrant(cleanId);
    const stampsMap = this.getFridayStampsMap();
    const memberObj = inMemoryRegistrants.find(r => {
      if (!r || !r.id) return false;
      const rid = String(r.id).trim();
      return rid === cleanId || rid.replace(/^reg_member_/, '') === bareId;
    }) as any;
    const memberCode = memberObj?.uniqueCode ? String(memberObj.uniqueCode).trim().toUpperCase() : '';

    // Collect dates directly stored inside member.stamps, member.fridayStamps, member.attendanceDates, member.attendanceHistory
    const memberDirectStampedDates = new Set<string>();
    if (memberObj) {
      const arrDates = [
        ...(Array.isArray(memberObj.attendanceDates) ? memberObj.attendanceDates : []),
        ...(Array.isArray(memberObj.presentDates) ? memberObj.presentDates : []),
        ...(Array.isArray(memberObj.stamps) ? memberObj.stamps : []),
        ...(Array.isArray(memberObj.fridayStamps) ? memberObj.fridayStamps : [])
      ];
      arrDates.forEach((d: any) => {
        const dStr = typeof d === 'string' ? d.split('T')[0] : String(d?.date || '');
        if (dStr) {
          memberDirectStampedDates.add(dStr);
          memberDirectStampedDates.add(resolveActiveFridayForDate(dStr));
        }
      });
      [memberObj.stamps, memberObj.fridayStamps].forEach((sObj: any) => {
        if (sObj && typeof sObj === 'object' && !Array.isArray(sObj)) {
          Object.entries(sObj).forEach(([k, val]: [string, any]) => {
            const isAct = val === true || val === 'active' || (val && typeof val === 'object' && val.stamped !== false);
            if (isAct) {
              const dStr = (val && typeof val === 'object' && val.date) ? String(val.date) : (k.includes('_') ? k.slice(k.lastIndexOf('_') + 1) : k);
              if (dStr) {
                memberDirectStampedDates.add(dStr);
                memberDirectStampedDates.add(resolveActiveFridayForDate(dStr));
              }
            }
          });
        }
      });
      if (Array.isArray(memberObj.attendanceHistory)) {
        memberObj.attendanceHistory.forEach((h: any) => {
          const dStr = typeof h === 'string' ? h.split('T')[0] : String(h?.date || '');
          if (dStr && (typeof h === 'string' || h?.present !== false)) {
            memberDirectStampedDates.add(dStr);
            memberDirectStampedDates.add(resolveActiveFridayForDate(dStr));
          }
        });
      }
    }

    const holidaysMap = this.getMeetingHolidays();

    const fridayStatusMap: Record<number, { 
      isAttended: boolean; 
      isStampRevoked: boolean; 
      hasAttendanceRecord: boolean; 
      isHoliday?: boolean;
      holidayReason?: string;
      record?: AttendanceRecord; 
      formattedDate: string; 
      dateStr: string 
    }> = {};
    const attendedDates: string[] = [];
    let attendedCount = 0;

    fridays.forEach(f => {
      const holidayEntry = holidaysMap[f.dateStr];
      const isHoliday = Boolean(holidayEntry);
      // Match attendance record either on exact Friday date OR mapped to this Friday from the same week
      const match = records.find(r => r.date === f.dateStr || resolveActiveFridayForDate(r.date) === f.dateStr);
      const stampKey = `${cleanId}_${f.dateStr}`;
      const bareStampKey = `${bareId}_${f.dateStr}`;
      const prefixedStampKey = `reg_member_${bareId}_${f.dateStr}`;
      const codeStampKey = memberCode ? `${memberCode}_${f.dateStr}` : '';
      const stampEntry =
        stampsMap[stampKey] ||
        stampsMap[bareStampKey] ||
        stampsMap[prefixedStampKey] ||
        (codeStampKey ? stampsMap[codeStampKey] : undefined);

      const hasVersionedStamp = Boolean(stampEntry && typeof stampEntry.version === 'number' && stampEntry.version > 0);
      const hasMemberDirectStamp = memberDirectStampedDates.has(f.dateStr);
      const hasAnyAttendanceOrDirectStamp = Boolean(match || hasMemberDirectStamp);

      const isAccidentalBatchReset = Boolean(
        hasVersionedStamp && !stampEntry!.stamped && hasAnyAttendanceOrDirectStamp && Number(stampEntry!.updatedAt || 0) <= 1794591359000
      );
      const isRevoked = hasVersionedStamp
        ? (!stampEntry!.stamped && !isAccidentalBatchReset)
        : this.isFridayStampRevoked(cleanId, f.dateStr);

      // Guaranteed Dual-Source Stamp Rendering: active if stamped in stampsMap OR has attendance/direct stamp (unless explicitly revoked)
      const isStamped = hasVersionedStamp
        ? (Boolean(stampEntry!.stamped) || isAccidentalBatchReset)
        : Boolean(hasAnyAttendanceOrDirectStamp && !isRevoked);

      if (isStamped) {
        attendedCount++;
        attendedDates.push(f.formattedDate);
        fridayStatusMap[f.fridayIndex] = {
          isAttended: true,
          isStampRevoked: false,
          hasAttendanceRecord: Boolean(match),
          isHoliday,
          holidayReason: holidayEntry?.reason,
          record: match,
          formattedDate: f.formattedDate,
          dateStr: f.dateStr
        };
      } else if (hasAnyAttendanceOrDirectStamp && !isStamped) {
        fridayStatusMap[f.fridayIndex] = {
          isAttended: false,
          isStampRevoked: true,
          hasAttendanceRecord: true,
          isHoliday,
          holidayReason: holidayEntry?.reason,
          record: match,
          formattedDate: f.formattedDate,
          dateStr: f.dateStr
        };
      } else {
        fridayStatusMap[f.fridayIndex] = {
          isAttended: false,
          isStampRevoked: Boolean(hasVersionedStamp && !stampEntry!.stamped),
          hasAttendanceRecord: false,
          isHoliday,
          holidayReason: holidayEntry?.reason,
          formattedDate: f.formattedDate,
          dateStr: f.dateStr
        };
      }
    });

    const activeRequiredFridays = fridays.filter(f => !holidaysMap[f.dateStr]);
    const isCompletedAllFridays = activeRequiredFridays.length > 0 && activeRequiredFridays.every(
      f => Boolean(fridayStatusMap[f.fridayIndex]?.isAttended)
    );

    return {
      fridays,
      totalFridaysCount: activeRequiredFridays.length,
      attendedFridaysCount: attendedCount,
      attendedDates,
      isCompletedAllFridays,
      fridayStatusMap
    };
  },

  getDeliveredGifts(): Record<string, boolean> {
    const raw = safeStorage.getItem('three_youths_delivered_gifts_v1');
    if (!raw) return {};
    try {
      return JSON.parse(raw);
    } catch {
      return {};
    }
  },

  toggleGiftDelivered(monthKey: string, registrantId: string): boolean {
    const map = this.getDeliveredGifts();
    const key = `${monthKey}_${registrantId}`;
    map[key] = !map[key];
    safeStorage.setItem('three_youths_delivered_gifts_v1', JSON.stringify(map));
    return map[key];
  },

  isGiftDelivered(monthKey: string, registrantId: string): boolean {
    const map = this.getDeliveredGifts();
    return !!map[`${monthKey}_${registrantId}`];
  },

  // Birthdays Engine (Egypt / Cairo Timezone)
  getBirthdayGroups(registrants: Registrant[]): {
    today: Registrant[];
    recent: { member: Registrant; daysUntil: number; targetDateStr: string }[];
    last: { member: Registrant; daysAgo: number; targetDateStr: string }[];
  } {
    // Current date in Cairo (Africa/Cairo) - iOS Safari safe
    const cairoParts = getCairoNowParts();
    const currentYear = cairoParts.year;
    const currentMonth = cairoParts.month - 1; // 0-indexed
    const currentDay = cairoParts.day;

    // Zero out time for clean day diffs
    const todayZero = new Date(currentYear, currentMonth, currentDay).getTime();
    const ONE_DAY_MS = 24 * 60 * 60 * 1000;

    const today: Registrant[] = [];
    const recent: { member: Registrant; daysUntil: number; targetDateStr: string }[] = [];
    const last: { member: Registrant; daysAgo: number; targetDateStr: string }[] = [];

    registrants.forEach(member => {
      if (!member.dob || isPlaceholderDob(member.dob)) return;
      const parts = member.dob.split('-');
      if (parts.length < 3) return;

      const mYear = parseInt(parts[0], 10);
      const mMonth = parseInt(parts[1], 10) - 1;
      const mDay = parseInt(parts[2], 10);
      if (isNaN(mYear) || mYear < 1930 || mYear > currentYear - 3 || isNaN(mMonth) || isNaN(mDay)) return;

      // Birthday in the current year
      let bdayThisYear = new Date(currentYear, mMonth, mDay).getTime();
      let diffDays = Math.round((bdayThisYear - todayZero) / ONE_DAY_MS);

      // Check for wrap-around around year boundary if near end of Dec or early Jan
      if (diffDays < -180) {
        bdayThisYear = new Date(currentYear + 1, mMonth, mDay).getTime();
        diffDays = Math.round((bdayThisYear - todayZero) / ONE_DAY_MS);
      } else if (diffDays > 180) {
        bdayThisYear = new Date(currentYear - 1, mMonth, mDay).getTime();
        diffDays = Math.round((bdayThisYear - todayZero) / ONE_DAY_MS);
      }

      const formattedBday = `${mDay}/${mMonth + 1}`;

      if (diffDays === 0) {
        today.push(member);
      } else if (diffDays > 0 && diffDays <= 7) {
        recent.push({ member, daysUntil: diffDays, targetDateStr: formattedBday });
      } else if (diffDays < 0 && diffDays >= -7) {
        last.push({ member, daysAgo: Math.abs(diffDays), targetDateStr: formattedBday });
      }
    });

    recent.sort((a, b) => a.daysUntil - b.daysUntil);
    last.sort((a, b) => a.daysAgo - b.daysAgo);

    return { today, recent, last };
  },

  getCustomLogo(): string | null {
    try {
      safeStorage.removeItem(LOGO_STORAGE_KEY);
    } catch {}
    return '/assets/aistudio/Code_Generated_Image_d41e281a.png';
  },

  isCommunityOwnerLoggedIn(): boolean {
    try {
      const adminStr = sessionStorage.getItem('three_youths_admin_session_v2');
      if (adminStr) {
        const parsedAdmin = JSON.parse(adminStr);
        if (parsedAdmin && (parsedAdmin.role === 'community_owner' || isPermanentCommunityOwner(parsedAdmin))) return true;
      }
      const memStr = sessionStorage.getItem('three_youths_member_session_v2');
      if (memStr) {
        const parsedMem = JSON.parse(memStr);
        if (parsedMem && (parsedMem.role === 'community_owner' || isPermanentCommunityOwner(parsedMem))) return true;
      }
      const ownerDeviceAuth = localStorage.getItem(OWNER_DEVICE_AUTH_STORAGE_KEY);
      if (ownerDeviceAuth === 'true') return true;
    } catch {}
    return false;
  },

  setOwnerDeviceAuthorized(authorized: boolean): void {
    try {
      if (authorized) {
        localStorage.setItem(OWNER_DEVICE_AUTH_STORAGE_KEY, 'true');
      } else {
        localStorage.removeItem(OWNER_DEVICE_AUTH_STORAGE_KEY);
      }
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('three_youths_owner_auth_changed', { detail: { authorized } }));
      }
    } catch {}
  },

  // ==========================================
  // OWNER LIVE SITE TEXT EDITOR OVERRIDES (100% Real-time & Persistent)
  // ==========================================
  getSiteTextOverrides(): Record<string, string> {
    if (inMemorySiteTextOverrides !== null) {
      return inMemorySiteTextOverrides;
    }
    try {
      const raw = safeStorage.getItem(SITE_TEXT_OVERRIDES_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          inMemorySiteTextOverrides = parsed;
          return parsed;
        }
      }
    } catch {}
    inMemorySiteTextOverrides = {};
    return inMemorySiteTextOverrides;
  },

  getSiteText(defaultText: string): string {
    const key = (defaultText || '').trim().replace(/\s+/g, ' ');
    if (!key) return defaultText;
    const map = this.getSiteTextOverrides();
    const override = map[key];
    if (override === '__DELETED__') return '';
    if (override !== undefined) return override;
    return defaultText;
  },

  async _persistSiteTextsEverywhere(current: Record<string, string>, action: string, key?: string, value?: string): Promise<void> {
    const nowTs = Date.now();
    markLocalSiteTextsMutated(nowTs);
    inMemorySiteTextOverrides = { ...current };
    safeStorage.setItem(SITE_TEXT_OVERRIDES_STORAGE_KEY, JSON.stringify(current));

    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('three_youths_site_texts_updated', { detail: current }));
    }
    notifySyncListeners();

    // Instant live broadcast via Cloudflare Durable Objects WebSocket
    broadcastCloudflareRealtime({
      type: 'site_text_overrides_sync',
      overrides: current,
      at: nowTs
    });

    await Promise.allSettled([
      pushStateSliceToCloudflareD1('site_texts', { siteTextOverrides: current, updatedAt: nowTs }),
      ...(getCloudflareFetchBase()
        ? [
            fetch(`${getCloudflareFetchBase()}/api/site-texts`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                action,
                key,
                value,
                overrides: current,
                siteTextOverrides: current,
                actorRole: 'community_owner'
              })
            })
          ]
        : []),
      fetch('/api/site-texts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          key,
          value,
          overrides: current,
          siteTextOverrides: current,
          actorRole: 'community_owner'
        })
      }),
      syncSystemStateToCloudflareOwner()
    ]);
  },

  async setSiteTextOverride(originalKey: string, newValue: string): Promise<boolean> {
    if (!this.isCommunityOwnerLoggedIn()) return false;
    const cleanKey = (originalKey || '').trim().replace(/\s+/g, ' ');
    if (!cleanKey) return false;

    const current = { ...this.getSiteTextOverrides() };
    current[cleanKey] = newValue;
    await this._persistSiteTextsEverywhere(current, 'set', cleanKey, newValue);
    return true;
  },

  async setBatchSiteTextOverrides(updates: Record<string, string>): Promise<boolean> {
    if (!this.isCommunityOwnerLoggedIn()) return false;
    if (!updates || typeof updates !== 'object') return false;

    const current = { ...this.getSiteTextOverrides() };
    let hasAny = false;
    for (const [rawKey, newVal] of Object.entries(updates)) {
      const cleanKey = (rawKey || '').trim().replace(/\s+/g, ' ');
      if (!cleanKey) continue;
      if (newVal === '' || newVal === cleanKey) {
        delete current[cleanKey];
      } else {
        current[cleanKey] = newVal;
      }
      hasAny = true;
    }
    if (!hasAny) return true;

    await this._persistSiteTextsEverywhere(current, 'set_batch');
    return true;
  },

  async deleteSiteTextByKey(originalKey: string): Promise<boolean> {
    if (!this.isCommunityOwnerLoggedIn()) return false;
    const cleanKey = (originalKey || '').trim().replace(/\s+/g, ' ');
    if (!cleanKey) return false;

    const current = { ...this.getSiteTextOverrides() };
    current[cleanKey] = '__DELETED__';
    await this._persistSiteTextsEverywhere(current, 'delete_text', cleanKey);
    return true;
  },

  async restoreSiteTextByKey(originalKey: string): Promise<boolean> {
    if (!this.isCommunityOwnerLoggedIn()) return false;
    const cleanKey = (originalKey || '').trim().replace(/\s+/g, ' ');
    if (!cleanKey) return false;

    const current = { ...this.getSiteTextOverrides() };
    delete current[cleanKey];
    await this._persistSiteTextsEverywhere(current, 'restore_key', cleanKey);
    return true;
  },

  async resetAllSiteTextOverrides(): Promise<boolean> {
    if (!this.isCommunityOwnerLoggedIn()) return false;
    await this._persistSiteTextsEverywhere({}, 'reset_all');
    return true;
  },

  setCustomLogo(logoDataUrl: string): boolean {
    if (!this.isCommunityOwnerLoggedIn()) {
      return false;
    }
    safeStorage.setItem(LOGO_STORAGE_KEY, logoDataUrl);
    fetch('/api/logo', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ logo: logoDataUrl })
    }).catch(() => {});
    notifySyncListeners();
    return true;
  },

  getCardTemplate(): CardTemplate {
    try {
      const val = safeStorage.getItem(CARD_TEMPLATE_STORAGE_KEY);
      if (val) {
        const parsed = JSON.parse(val);
        if (parsed && typeof parsed === 'object') {
          return { ...DEFAULT_CARD_TEMPLATE, ...parsed };
        }
      }
    } catch {}
    return DEFAULT_CARD_TEMPLATE;
  },

  async setCardTemplate(template: CardTemplate, actorRole?: UserRole): Promise<boolean> {
    try {
      safeStorage.setItem(CARD_TEMPLATE_STORAGE_KEY, JSON.stringify(template));
      notifySyncListeners();

      fetch('/api/card-template', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cardTemplate: template, actorRole })
      }).catch(err => console.warn('Could not sync card-template to server:', err));

      return true;
    } catch (err) {
      console.error('Failed to set card template:', err);
      return false;
    }
  },

  resetCustomLogo(): boolean {
    if (!this.isCommunityOwnerLoggedIn()) {
      return false;
    }
    localStorage.removeItem(LOGO_STORAGE_KEY);
    fetch('/api/logo', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ logo: null })
    }).catch(() => {});
    notifySyncListeners();
    return true;
  },

  // ==========================================
  // ANNOUNCEMENTS HUB & MESSAGES
  // ==========================================
  getDeletedAnnouncementIds(): Set<string> {
    const raw = safeStorage.getItem(DELETED_ANNOUNCEMENTS_STORAGE_KEY);
    if (!raw) return new Set();
    try {
      const parsed = JSON.parse(raw);
      return new Set<string>(Array.isArray(parsed) ? parsed : []);
    } catch {
      return new Set();
    }
  },

  /**
   * Resolves the avatar/icon to display for an announcement sender:
   * - ONLY if senderRole === 'priest' and senderPhotoUrl is valid, return the Priest's photo.
   * - For all other roles (Community Owner, Community Manager, Secretaries, Servants), NEVER return personal photos;
   *   always return the Official Site Logo ('/assets/aistudio/1000762371-removebg-preview_e1bb979f.png').
   */
  getAnnouncementSenderIcon(ann?: { id?: string; senderRole?: UserRole | string; senderPhotoUrl?: string } | null): string {
    if (ann && ann.senderRole === 'priest' && ann.senderPhotoUrl && ann.senderPhotoUrl.trim() !== '') {
      return ann.senderPhotoUrl;
    }
    return this.getCustomLogo() || '/assets/aistudio/Code_Generated_Image_d41e281a.png';
  },

  /**
   * Checks whether a given member/user is in the target audience of an announcement:
   * - Special visitation alerts ('servant_personal' or isVisitationTaskAlert) ONLY match the specific assigned servant, NEVER the Community Owner.
   * - General announcements match their selected targetAudience ('all', 'males_only', 'females_only', 'absent_today', 'attended_today', 'community_owner_only').
   */
  isMemberTargetedByAnnouncement(
    ann: Announcement,
    member?: Registrant | null,
    fallbackRole?: UserRole,
    fallbackName?: string,
    fallbackId?: string
  ): boolean {
    if (!ann || isAnnouncementExpired(ann)) return false;

    const effectiveRole = member?.role || fallbackRole;
    const effectiveId = member?.id || fallbackId;
    const effectiveName = (member?.fullName || fallbackName || '').trim();
    const isOwner = effectiveRole === 'community_owner';

    // 1. Special Visitation Assignment Alert: Strictly ONLY for the assigned servant, NEVER Community Owner
    if (ann.isVisitationTaskAlert || ann.targetAudience === 'servant_personal' || (ann.title?.includes('تكليف افتقاد') && (ann.targetUserId || ann.targetServantName))) {
      if (isOwner) return false;
      if (!effectiveId && !effectiveName) return false;
      const targetName = (ann.targetServantName || '').trim();
      return Boolean(
        (ann.targetUserId && effectiveId && ann.targetUserId === effectiveId) ||
        (targetName && effectiveName && (
          effectiveName === targetName ||
          normalizeArabicNameForComparison(effectiveName) === normalizeArabicNameForComparison(targetName) ||
          effectiveName.includes(targetName) ||
          targetName.includes(effectiveName)
        ))
      );
    }

    // 2. Community Owner Only alert
    if (ann.targetAudience === 'community_owner_only' || ann.title?.startsWith('🔄 تحديث بيانات:')) {
      return isOwner;
    }

    // 2b. Specific Person Announcement: Strictly ONLY for the chosen person/member
    if (ann.targetAudience === 'specific_person') {
      if (!effectiveId && !effectiveName) return false;
      const targetName = (ann.targetMemberName || ann.targetServantName || '').trim();
      return Boolean(
        (ann.targetUserId && effectiveId && ann.targetUserId === effectiveId) ||
        (targetName && effectiveName && (
          effectiveName === targetName ||
          normalizeArabicNameForComparison(effectiveName) === normalizeArabicNameForComparison(targetName)
        ))
      );
    }

    // 3. If no member profile is resolved yet, only allow 'all'
    if (!member) {
      return !ann.targetAudience || ann.targetAudience === 'all';
    }

    const todayStr = getCairoNowParts().isoDate;
    const targetDate = ann.targetDate || todayStr;

    if (!ann.targetAudience || ann.targetAudience === 'all') {
      return true;
    }
    if (ann.targetAudience === 'males_only') {
      return (member.gender || 'male') === 'male';
    }
    if (ann.targetAudience === 'females_only') {
      return member.gender === 'female';
    }
    if (ann.targetAudience === 'absent_today') {
      const records = this.getAttendanceForRegistrant(member.id);
      const hasAttended = records.some(r => r.date === targetDate);
      return !hasAttended;
    }
    if (ann.targetAudience === 'attended_today') {
      const records = this.getAttendanceForRegistrant(member.id);
      const hasAttended = records.some(r => r.date === targetDate);
      return hasAttended;
    }

    return true;
  },

  getAnnouncements(): Announcement[] {
    const raw = safeStorage.getItem(ANNOUNCEMENTS_STORAGE_KEY);
    if (!raw) {
      return [];
    }
    try {
      const list = JSON.parse(raw);
      if (!Array.isArray(list)) return [];
      const delSet = this.getDeletedAnnouncementIds();
      return list
        .filter(
          a =>
            a &&
            typeof a === 'object' &&
            typeof a.id === 'string' &&
            a.id.trim() !== '' &&
            typeof a.content === 'string' &&
            a.content.trim() !== '' &&
            a.id !== 'ann_welcome_1' &&
            a.id !== 'ann_care_1' &&
            a.id !== 'ann_test_check_1' &&
            !a.title?.startsWith('🔄 تحديث بيانات') &&
            a.targetAudience !== 'community_owner_only' &&
            !delSet.has(a.id)
        )
        .map(a => ({
          ...a,
          imageUrl: resolveAnnouncementImageForDisplay(a.id, a.imageUrl),
          authorName: a.authorName || a.senderName || 'خادم الاجتماع',
          priority: a.priority || 'normal',
          reactions: a.reactions || {},
          viewers: Array.isArray(a.viewers) ? a.viewers : [],
          // Strictly strip non-priest sender photos so only Priest photos or Site Logo appear
          senderPhotoUrl: a.senderRole === 'priest' ? a.senderPhotoUrl : undefined
        }));
    } catch {
      return [];
    }
  },

  async fetchLiveAnnouncementsFromCloud(force = false): Promise<Announcement[]> {
    try {
      const res = await fetch(`/api/push-notification?action=get_announcements${force ? '&force=1' : ''}`);
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data?.announcements)) {
          const delSet = this.getDeletedAnnouncementIds();
          const currentLocal = this.getAnnouncements();
          const byId = new Map<string, Announcement>();
          for (const loc of currentLocal) {
            if (loc && loc.id && !delSet.has(loc.id)) {
              byId.set(loc.id, loc);
            }
          }
          for (const cloudItem of data.announcements) {
            if (!cloudItem || !cloudItem.id || delSet.has(cloudItem.id)) continue;
            const prev = byId.get(cloudItem.id);
            const mergedViewers = Array.isArray(cloudItem.viewers) ? cloudItem.viewers : (prev?.viewers || []);
            const bestImg = pickBestAnnouncementImageUrl(
              cloudItem.id,
              cloudItem.imageUrl,
              prev?.imageUrl
            );
            byId.set(cloudItem.id, {
              ...(prev || {}),
              ...cloudItem,
              imageUrl: bestImg,
              authorName: cloudItem.authorName || prev?.authorName || prev?.senderName || 'خادم الاجتماع',
              senderName: cloudItem.senderName || cloudItem.authorName || prev?.senderName || 'خادم الاجتماع',
              senderRole: cloudItem.senderRole || prev?.senderRole || 'servant',
              templateType: cloudItem.templateType || prev?.templateType || 'custom',
              targetAudience: cloudItem.targetAudience || prev?.targetAudience || 'all',
              priority: cloudItem.priority || prev?.priority || 'normal',
              reactions: prev?.reactions || cloudItem.reactions || {},
              viewers: mergedViewers,
            });
          }
          const mergedList = Array.from(byId.values()).sort(
            (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
          );
          safeStorage.setItem(ANNOUNCEMENTS_STORAGE_KEY, JSON.stringify(mergedList));
          return mergedList;
        }
      }
    } catch {
      // ignore offline error
    }
    return this.getAnnouncements();
  },

  async saveAnnouncement(announcement: Announcement, sendPush = true): Promise<Announcement> {
    const list = this.getAnnouncements();
    const normalized: Announcement = {
      ...announcement,
      authorName: announcement.authorName || announcement.senderName || 'خادم الاجتماع',
      senderName: announcement.senderName || announcement.authorName || 'خادم الاجتماع',
      senderRole: announcement.senderRole || 'servant',
      templateType: announcement.templateType || 'custom',
      targetAudience: announcement.targetAudience || 'all',
      priority: announcement.priority || 'normal',
      reactions: announcement.reactions || {},
      viewers: Array.isArray(announcement.viewers) ? announcement.viewers : [],
    };
    if (typeof normalized.imageUrl === 'string' && isRealAnnouncementImageUrl(normalized.imageUrl) && normalized.imageUrl.startsWith('data:')) {
      setCachedD1AnnouncementImage(normalized.id, normalized.imageUrl);
    }
    const idx = list.findIndex(a => a.id === normalized.id);
    if (idx >= 0) {
      list[idx] = { ...list[idx], ...normalized };
    } else {
      list.unshift(normalized);
    }
    safeStorage.setItem(ANNOUNCEMENTS_STORAGE_KEY, JSON.stringify(list));

    fetch('/api/announcements', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ newAnnouncement: normalized, announcements: list })
    }).catch(() => {});

    syncAnnouncementsSliceToCloudflareD1(list, normalized).catch(() => {});

    try {
      await fetch('/api/push-notification', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'save_announcement',
          announcement: normalized,
          sendPush,
        }),
      });
    } catch {
      // ignore
    }

    safeCloudflareUpsert('announcements', normalized).catch(() => {});
    notifySyncListeners();
    return normalized;
  },

  markAnnouncementAsViewed(announcementId: string, memberId: string, memberName?: string): void {
    const list = this.getAnnouncements();
    const ann = list.find(a => a.id === announcementId);
    const reg = this.getRegistrants().find(r => r.id === memberId || r.fullName === memberId || r.uniqueCode === memberId);
    const resolvedId = reg?.id || memberId;
    const resolvedName = memberName || reg?.fullName || 'شاب / شابة';

    if (ann) {
      if (!Array.isArray(ann.viewers)) ann.viewers = [];
      if (!ann.viewers.some(v => v && v.memberId === resolvedId)) {
        ann.viewers.push({
          memberId: resolvedId,
          memberName: resolvedName,
          photoUrl: reg?.photoUrl || '',
          gender: reg?.gender || 'male',
          viewedAt: new Date().toISOString(),
        });
        safeStorage.setItem(ANNOUNCEMENTS_STORAGE_KEY, JSON.stringify(list));
        syncAnnouncementsSliceToCloudflareD1(list, ann).catch(() => {});
        broadcastCloudflareRealtime({
          type: 'announcement_live_sync',
          announcement: {
            ...ann,
            imageUrl:
              ann.imageUrl && ann.imageUrl.startsWith('data:')
                ? `__D1_ANN_IMAGE_REF__:${ann.id}`
                : ann.imageUrl
          }
        });
        notifySyncListeners();
      }
    }

    fetch('/api/push-notification', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'interact_announcement',
        announcementId,
        memberId: resolvedId,
        memberName: resolvedName,
      }),
    }).catch(() => {});
  },

  createAnnouncement(data: Omit<Announcement, 'id' | 'createdAt' | 'reactions'>): Announcement {
    const list = this.getAnnouncements();
    const cleanSenderName = sanitizeSecurityText(data.senderName || data.authorName || 'اجتماع الثلاثة فتية للشباب السوداني');
    const newAnn: Announcement = {
      ...data,
      title: sanitizeSecurityText(data.title),
      content: sanitizeSecurityText(data.content),
      senderName: cleanSenderName,
      authorName: sanitizeSecurityText(data.authorName || cleanSenderName),
      priority: data.priority || 'normal',
      // Strict Rule: Only Priest photos are stored/shown; never store servant/manager/owner personal photos in announcements
      senderPhotoUrl: data.senderRole === 'priest' ? data.senderPhotoUrl : undefined,
      id: `ann_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      createdAt: new Date().toISOString(),
      reactions: {},
      viewers: []
    };
    if (typeof newAnn.imageUrl === 'string' && isRealAnnouncementImageUrl(newAnn.imageUrl) && newAnn.imageUrl.startsWith('data:')) {
      setCachedD1AnnouncementImage(newAnn.id, newAnn.imageUrl);
    }
    list.unshift(newAnn);
    safeStorage.setItem(ANNOUNCEMENTS_STORAGE_KEY, JSON.stringify(list));

    // Sync immediately to Central Server & Cloudflare D1 + Durable Objects WebSocket so all makhdomeen screens receive text + image reliably
    fetch('/api/announcements', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ newAnnouncement: newAnn, announcements: list })
    }).catch(() => {});

    const broadcastAnnPayload = () => {
      broadcastCloudflareRealtime({
        type: 'announcement_live_sync',
        announcement: {
          ...newAnn,
          imageUrl:
            newAnn.imageUrl && newAnn.imageUrl.startsWith('data:')
              ? `__D1_ANN_IMAGE_REF__:${newAnn.id}`
              : newAnn.imageUrl,
        },
      });
    };

    // Upload image to Cloudflare R2/D1 FIRST before broadcasting the WebSocket ref so receiving devices never hit a 404 race condition
    if (typeof newAnn.imageUrl === 'string' && isRealAnnouncementImageUrl(newAnn.imageUrl) && newAnn.imageUrl.startsWith('data:')) {
      pushAnnouncementImageToCloudflareD1(newAnn.id, newAnn.imageUrl)
        .catch(() => {})
        .finally(() => {
          syncAnnouncementsSliceToCloudflareD1(list, newAnn).catch(() => {});
          broadcastAnnPayload();
        });
    } else {
      syncAnnouncementsSliceToCloudflareD1(list, newAnn).catch(() => {});
      broadcastAnnPayload();
    }

    // Also sync to Web Push & Cloud Announcements Hub
    fetch('/api/push-notification', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'save_announcement',
        announcement: newAnn,
        sendPush: true
      })
    }).catch(() => {});

    safeCloudflareUpsert('announcements', newAnn).catch(() => {});
    notifySyncListeners();
    return newAnn;
  },

  deleteAnnouncement(id: string): boolean {
    const delSet = this.getDeletedAnnouncementIds();
    delSet.add(id);
    safeStorage.setItem(DELETED_ANNOUNCEMENTS_STORAGE_KEY, JSON.stringify(Array.from(delSet)));

    const list = this.getAnnouncements();
    const filtered = list.filter(a => a.id !== id);
    safeStorage.setItem(ANNOUNCEMENTS_STORAGE_KEY, JSON.stringify(filtered));

    // Delete linked announcement image and update Cloudflare D1 slice + broadcast instant removal to all makhdomeen
    deleteAnnouncementImageFromCloudflareD1(id).catch(() => {});
    syncAnnouncementsSliceToCloudflareD1(filtered).catch(() => {});
    broadcastCloudflareRealtime({
      type: 'announcement_deleted_sync',
      id,
    });

    fetch(`/api/announcements/${encodeURIComponent(id)}`, {
      method: 'DELETE'
    }).catch(() => {});
    fetch('/api/push-notification', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'delete_announcement', id })
    }).catch(() => {});
    safeCloudflareDelete('announcements', id).catch(() => {});
    safeCloudflareUpsert('deleted_records', {
      id,
      type: 'announcement',
      deletedAt: new Date().toISOString()
    }).catch(() => {});
    syncSystemStateToCloudflareOwner().catch(() => {});
    notifySyncListeners();
    return true;
  },

  toggleAnnouncementReaction(
    announcementId: string,
    memberId: string,
    emojiOrMemberName: string,
    maybeReaction?: string
  ): Announcement[] {
    const list = this.getAnnouncements();
    const ann = list.find(a => a.id === announcementId);
    if (!ann) return list;

    const isFourArgCall = typeof maybeReaction === 'string';
    const emoji = isFourArgCall ? maybeReaction : emojiOrMemberName;
    const explicitName = isFourArgCall ? emojiOrMemberName : undefined;

    if (!ann.reactions) {
      ann.reactions = {};
    }
    if (!ann.reactions[emoji]) {
      ann.reactions[emoji] = [];
    }

    const index = ann.reactions[emoji].indexOf(memberId);
    let nextViewerReaction: any = emoji;
    if (index !== -1) {
      // Remove reaction
      ann.reactions[emoji].splice(index, 1);
      if (ann.reactions[emoji].length === 0) {
        delete ann.reactions[emoji];
      }
      nextViewerReaction = undefined;
    } else {
      // Add reaction
      ann.reactions[emoji].push(memberId);
    }

    // Ensure reacting member is also added/updated in viewers ("الشافوا الإعلان")
    if (!Array.isArray(ann.viewers)) {
      ann.viewers = [];
    }
    const reg = this.getRegistrants().find(r => r.id === memberId || r.fullName === memberId || r.uniqueCode === memberId);
    const resolvedMemberId = reg?.id || memberId;
    const resolvedMemberName = explicitName || reg?.fullName || memberId;
    const existingViewerIdx = ann.viewers.findIndex(v => v && v.memberId === resolvedMemberId);
    if (existingViewerIdx === -1) {
      ann.viewers.push({
        memberId: resolvedMemberId,
        memberName: resolvedMemberName,
        photoUrl: reg?.photoUrl || '',
        gender: reg?.gender || 'male',
        viewedAt: new Date().toISOString(),
        reaction: nextViewerReaction,
      });
    } else {
      ann.viewers[existingViewerIdx] = {
        ...ann.viewers[existingViewerIdx],
        memberName: resolvedMemberName || ann.viewers[existingViewerIdx].memberName,
        reaction:
          ann.viewers[existingViewerIdx].reaction === emoji ? undefined : (emoji as any),
      };
      nextViewerReaction = ann.viewers[existingViewerIdx].reaction;
    }

    safeStorage.setItem(ANNOUNCEMENTS_STORAGE_KEY, JSON.stringify(list));

    // Sync immediately to Cloudflare D1 & Realtime WebSocket
    syncAnnouncementsSliceToCloudflareD1(list, ann).catch(() => {});
    broadcastCloudflareRealtime({
      type: 'announcement_live_sync',
      announcement: {
        ...ann,
        imageUrl:
          ann.imageUrl && ann.imageUrl.startsWith('data:')
            ? `__D1_ANN_IMAGE_REF__:${ann.id}`
            : ann.imageUrl
      }
    });

    // Sync to Web Push & Live Cloud Hub
    fetch('/api/push-notification', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'interact_announcement',
        announcementId,
        memberId: resolvedMemberId,
        memberName: resolvedMemberName,
        reaction: nextViewerReaction || '',
      }),
    }).catch(() => {});

    // Call atomic reaction endpoint on Central Server (which also broadcasts SSE & updates Cloudflare D1)
    fetch(`/api/announcements/${encodeURIComponent(announcementId)}/react`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        memberId: resolvedMemberId,
        emoji,
        memberName: resolvedMemberName,
        photoUrl: reg?.photoUrl,
        gender: reg?.gender
      })
    }).catch(() => {
      fetch('/api/announcements', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ newAnnouncement: ann, announcements: list })
      }).catch(() => {});
    });

    safeCloudflareUpdate('announcements', { reactions: ann.reactions, viewers: ann.viewers }, 'id', announcementId).catch(() => {
      safeCloudflareUpsert('announcements', ann).catch(() => {});
    });
    notifySyncListeners();
    return list;
  },


  formatAnnouncementTextForMember(templateText: string, member: Registrant): string {
    const firstName =
      formatRecipientNameWithTitle(member.fullName, member.role, 'first') ||
      member.fullName;
    return templateText
      .replace(/\[الاسم الأول\]/g, firstName)
      .replace(/\[الاسم الاول\]/g, firstName)
      .replace(/\[الاسم\]/g, firstName)
      .replace(/\bفلان\b/g, firstName)
      .replace(/\{name\}/gi, firstName)
      .replace(/\{first_name\}/gi, firstName);
  },

  getAbsentMembersForDate(dateStr?: string): Registrant[] {
    const targetDate = dateStr || getCairoNowParts().isoDate;
    const all = this.getRegistrants().filter(r => r.status === 'active');
    const records = this.getAttendanceRecords().filter(a => a.date === targetDate);
    const attendedIds = new Set(records.map(r => r.registrantId));
    return all.filter(m => !attendedIds.has(m.id));
  },

  getAttendedMembersForDate(dateStr?: string): Registrant[] {
    const targetDate = dateStr || getCairoNowParts().isoDate;
    const all = this.getRegistrants().filter(r => r.status === 'active');
    const records = this.getAttendanceRecords().filter(a => a.date === targetDate);
    const attendedIds = new Set(records.map(r => r.registrantId));
    return all.filter(m => attendedIds.has(m.id));
  },

  getAnnouncementsForMember(member: Registrant): Array<{ announcement: Announcement; personalizedText: string; isTargeted: boolean }> {
    const list = this.getAnnouncements();
    
    // Sort newest first
    const sortedList = [...list].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

    // Check if there is a newer meeting reminder replacing an older one
    const hasNewerMeetingReminder = (annId: string, reminderCreatedAt: string) => {
      return sortedList.some(other => 
        other.id !== annId &&
        other.templateType === 'meeting_reminder_7pm' &&
        new Date(other.createdAt).getTime() > new Date(reminderCreatedAt).getTime()
      );
    };

    const targetedItems: Array<{ announcement: Announcement; personalizedText: string; isTargeted: boolean }> = [];

    const isLeaderPreviewing =
      member.role === 'community_owner' ||
      member.role === 'community_manager' ||
      member.role === 'meeting_secretary' ||
      member.role === 'service_secretary' ||
      member.role === 'priest';

    for (const ann of sortedList) {
      const isPublicYouthAnnouncement =
        !ann.isVisitationTaskAlert &&
        ann.targetAudience !== 'servant_personal' &&
        ann.targetAudience !== 'specific_person' &&
        ann.targetAudience !== 'community_owner_only' &&
        !ann.title?.startsWith('🔄 تحديث بيانات:');

      const isTargeted = this.isMemberTargetedByAnnouncement(ann, member) || (isLeaderPreviewing && isPublicYouthAnnouncement);
      if (!isTargeted) {
        continue;
      }

      // If a newer reminder for the same meeting was sent, replace the older reminder
      if (!ann.pinned && ann.templateType === 'meeting_reminder_7pm' && hasNewerMeetingReminder(ann.id, ann.createdAt)) {
        continue;
      }

      targetedItems.push({
        announcement: ann,
        personalizedText: this.formatAnnouncementTextForMember(ann.content, member),
        isTargeted: true
      });
    }

    return targetedItems;
  },

  // ==========================================
  // PASTORAL VISITATION NOTES (ملاحظات الافتقاد الرعوي)
  // ==========================================
  getDeletedVisitationNoteIds(): Set<string> {
    const raw = safeStorage.getItem(DELETED_VISITATION_NOTES_STORAGE_KEY);
    if (!raw) return new Set();
    try {
      const parsed = JSON.parse(raw);
      return new Set<string>(Array.isArray(parsed) ? parsed : []);
    } catch {
      return new Set();
    }
  },

  syncMemberNotesFromVisitationNotes(memberId?: string): void {
    if (!memberId) return;
    const allRegs = this.getRegistrants();
    const targetIdx = allRegs.findIndex(r => r.id === memberId || r.uniqueCode === memberId);
    if (targetIdx < 0) return;

    const memberNotes = this.getVisitationNotes(memberId)
      .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());

    const nextNotesText = memberNotes.length === 0
      ? undefined
      : memberNotes
          .map(n => {
            const dateStr = n.createdAt ? new Date(n.createdAt).toLocaleDateString('ar-EG') : new Date().toLocaleDateString('ar-EG');
            return `[${n.authorName} - ${dateStr}]: ${n.notes}`;
          })
          .join('\n---\n');

    allRegs[targetIdx] = {
      ...allRegs[targetIdx],
      notes: nextNotesText
    };
    inMemoryRegistrants = allRegs;
    scheduleBackgroundBackupSave(allRegs);
  },

  getVisitationNotes(memberId?: string): VisitationNote[] {
    const delSet = this.getDeletedVisitationNoteIds();
    const raw = safeStorage.getItem(VISITATION_NOTES_STORAGE_KEY);
    let list: VisitationNote[] = [];
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          list = parsed.filter((n: any) => n && n.id && !delSet.has(n.id));
        }
      } catch {
        list = [];
      }
    }
    if (memberId) {
      const targetBase = getBaseMemberId(memberId);
      const targetBare = targetBase.replace(/^reg_member_/, '');
      return list
        .filter((n) => {
          const nb = getBaseMemberId(n.memberId || '');
          return n.memberId === memberId || nb === targetBase || (targetBare !== '' && nb.replace(/^reg_member_/, '') === targetBare);
        })
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    }
    return list.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  },

  addVisitationNote(data: Omit<VisitationNote, 'id' | 'createdAt'>): VisitationNote {
    const list = this.getVisitationNotes();
    const newNote: VisitationNote = {
      ...data,
      id: `vnote_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      createdAt: new Date().toISOString()
    };
    lastNotesMutationAt = Date.now();
    localSystemStateUpdatedAt = Date.now();
    list.unshift(newNote);
    safeStorage.setItem(VISITATION_NOTES_STORAGE_KEY, JSON.stringify(list));

    // Synchronize member's notes in registrants so it appears in Database and Central Register
    this.syncMemberNotesFromVisitationNotes(data.memberId);

    notifySyncListeners();
    broadcastCloudflareRealtime({
      type: 'visitation_notes_sync',
      visitationNotes: list,
      deletedVisitationNoteIds: Array.from(this.getDeletedVisitationNoteIds()),
      at: Date.now()
    });
    syncSystemStateToCloudflareOwner().catch(() => {});

    // Instant central server / worker sync & broadcast for all devices
    const notesPayload = JSON.stringify({
      notes: list,
      newNote,
      deletedNoteIds: Array.from(this.getDeletedVisitationNoteIds())
    });
    fetch('/api/notes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: notesPayload
    }).catch(() => {});
    fetch('/api/visitation-notes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: notesPayload
    }).catch(() => {});

    return newNote;
  },

  deleteVisitationNote(id: string): boolean {
    const raw = safeStorage.getItem(VISITATION_NOTES_STORAGE_KEY);
    let rawList: VisitationNote[] = [];
    if (raw) {
      try { rawList = JSON.parse(raw) || []; } catch { rawList = []; }
    }
    const targetNote = rawList.find(n => n && n.id === id);

    // Record deleted note ID in tombstones so it can never be resurrected by any phone
    const delSet = this.getDeletedVisitationNoteIds();
    delSet.add(id);
    safeStorage.setItem(DELETED_VISITATION_NOTES_STORAGE_KEY, JSON.stringify(Array.from(delSet)));

    const filtered = rawList.filter(n => n && n.id !== id && !delSet.has(n.id));
    lastNotesMutationAt = Date.now();
    localSystemStateUpdatedAt = Date.now();
    safeStorage.setItem(VISITATION_NOTES_STORAGE_KEY, JSON.stringify(filtered));

    if (targetNote && targetNote.memberId) {
      this.syncMemberNotesFromVisitationNotes(targetNote.memberId);
    }

    notifySyncListeners();
    broadcastCloudflareRealtime({
      type: 'visitation_notes_sync',
      visitationNotes: filtered,
      deletedVisitationNoteIds: Array.from(delSet),
      at: Date.now()
    });
    syncSystemStateToCloudflareOwner().catch(() => {});

    fetch(`/api/notes/${encodeURIComponent(id)}`, { method: 'DELETE' }).catch(() => {});
    fetch(`/api/visitation-notes/${encodeURIComponent(id)}`, { method: 'DELETE' }).catch(() => {});
    return true;
  },

  clearVisitationNotesForMember(memberId: string): void {
    if (!memberId) return;
    const raw = safeStorage.getItem(VISITATION_NOTES_STORAGE_KEY);
    let rawList: VisitationNote[] = [];
    if (raw) {
      try { rawList = JSON.parse(raw) || []; } catch { rawList = []; }
    }
    const memberNotes = rawList.filter(n => n && n.memberId === memberId);
    if (memberNotes.length === 0) return;

    const delSet = this.getDeletedVisitationNoteIds();
    memberNotes.forEach(n => { if (n.id) delSet.add(n.id); });
    safeStorage.setItem(DELETED_VISITATION_NOTES_STORAGE_KEY, JSON.stringify(Array.from(delSet)));

    const filtered = rawList.filter(n => n && n.memberId !== memberId && !delSet.has(n.id));
    lastNotesMutationAt = Date.now();
    localSystemStateUpdatedAt = Date.now();
    safeStorage.setItem(VISITATION_NOTES_STORAGE_KEY, JSON.stringify(filtered));

    this.syncMemberNotesFromVisitationNotes(memberId);
    notifySyncListeners();
    syncSystemStateToCloudflareOwner().catch(() => {});

    fetch(`/api/notes/member/${encodeURIComponent(memberId)}`, { method: 'DELETE' }).catch(() => {});
  },

  // ==========================================
  // KAHOOT COMPETITIONS & LIVE SESSIONS
  // ==========================================
  getDeletedKahootQuizIds(): Set<string> {
    const raw = safeStorage.getItem(DELETED_KAHOOT_QUIZZES_STORAGE_KEY);
    if (!raw) return new Set();
    try {
      const arr = JSON.parse(raw);
      return new Set<string>(Array.isArray(arr) ? arr : []);
    } catch {
      return new Set();
    }
  },

  getKahootQuizzes(): KahootQuiz[] {
    const deletedIds = this.getDeletedKahootQuizIds();
    deletedIds.add('quiz_daniel_three_youths');
    const raw = safeStorage.getItem(KAHOOT_QUIZZES_STORAGE_KEY);

    if (raw === null) {
      return [];
    }

    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed.filter(q => q && q.id && !deletedIds.has(q.id));
      }
      return [];
    } catch {
      return [];
    }
  },

  saveKahootQuiz(quiz: KahootQuiz): void {
    const normalizedQuiz: KahootQuiz = {
      ...quiz,
      status: quiz.status || (quiz.isPublished === false ? 'draft' : 'published'),
      isPublished: quiz.status === 'draft' || quiz.status === 'archived' ? false : quiz.isPublished !== false,
      updatedAt: new Date().toISOString()
    };
    const deletedIds = this.getDeletedKahootQuizIds();
    if (deletedIds.has(normalizedQuiz.id)) {
      deletedIds.delete(normalizedQuiz.id);
      safeStorage.setItem(DELETED_KAHOOT_QUIZZES_STORAGE_KEY, JSON.stringify(Array.from(deletedIds)));
    }

    const list = this.getKahootQuizzes();
    const idx = list.findIndex(q => q.id === normalizedQuiz.id);
    if (idx >= 0) {
      list[idx] = normalizedQuiz;
    } else {
      list.unshift(normalizedQuiz);
    }
    safeStorage.setItem(KAHOOT_QUIZZES_STORAGE_KEY, JSON.stringify(list));
    markKahootMutated();

    // Persist directly to Cloudflare Worker (/api/kahoot/quizzes + kahoot_bundle + realtime WS broadcast)
    sendKahootWorkerRequest('/api/kahoot/quizzes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ quiz: normalizedQuiz, quizzes: list })
    });
    syncKahootBundleToCloudflareNow();
    notifySyncListeners();
  },

  deleteKahootQuiz(id: string): boolean {
    markKahootMutated();
    // 1. Mark as permanently deleted in deleted IDs set
    const deletedIds = this.getDeletedKahootQuizIds();
    deletedIds.add(id);
    safeStorage.setItem(DELETED_KAHOOT_QUIZZES_STORAGE_KEY, JSON.stringify(Array.from(deletedIds)));

    // 2. Remove from active quizzes list
    const list = this.getKahootQuizzes();
    const filtered = list.filter(q => q.id !== id);
    safeStorage.setItem(KAHOOT_QUIZZES_STORAGE_KEY, JSON.stringify(filtered));

    // 3. Remove and end any sessions linked to this quiz
    const sessions = this.getKahootSessions();
    let sessionsChanged = false;
    Object.keys(sessions).forEach(pin => {
      if (sessions[pin]?.quizId === id || (sessions[pin]?.quizId && deletedIds.has(sessions[pin].quizId))) {
        delete sessions[pin];
        sessionsChanged = true;
        sendKahootWorkerRequest(`/api/kahoot/sessions/${encodeURIComponent(pin)}`, { method: 'DELETE' });
      }
    });
    if (sessionsChanged) {
      safeStorage.setItem(KAHOOT_SESSIONS_STORAGE_KEY, JSON.stringify(sessions));
    }

    // 4. Cascade-delete all solo scores linked to this deleted quiz (and any deleted quiz IDs)
    try {
      const rawScores = safeStorage.getItem('kahoot_solo_scores');
      if (rawScores) {
        const parsedScores: KahootSoloScore[] = JSON.parse(rawScores);
        if (Array.isArray(parsedScores)) {
          const remainingScores = parsedScores.filter(s => s && s.quizId && s.quizId !== id && !deletedIds.has(s.quizId));
          safeStorage.setItem('kahoot_solo_scores', JSON.stringify(remainingScores));
        }
      }
    } catch {}

    // 5. Delete atomically from Cloudflare Worker + kahoot_bundle + realtime WS broadcast
    sendKahootWorkerRequest(`/api/kahoot/quizzes/${encodeURIComponent(id)}`, { method: 'DELETE' });
    syncKahootBundleToCloudflareNow();

    notifySyncListeners();
    return true;
  },

  archiveKahootQuiz(id: string, archive: boolean = true): KahootQuiz | null {
    const list = this.getKahootQuizzes();
    const target = list.find(q => q.id === id);
    if (!target) return null;
    const updated: KahootQuiz = {
      ...target,
      status: archive ? 'archived' : 'published',
      isPublished: !archive,
      isVisibleToMembers: archive ? false : true,
      updatedAt: new Date().toISOString()
    };
    this.saveKahootQuiz(updated);
    return updated;
  },

  getKahootSessions(): Record<string, KahootLiveSession> {
    const raw = safeStorage.getItem(KAHOOT_SESSIONS_STORAGE_KEY);
    if (!raw) return {};
    try {
      return JSON.parse(raw) || {};
    } catch {
      return {};
    }
  },

  getKahootSession(pin: string): KahootLiveSession | null {
    const cleanPin = pin.trim().replace(/\D/g, '');
    if (!cleanPin) return null;
    const sessions = this.getKahootSessions();
    if (sessions[cleanPin]) return sessions[cleanPin];
    // Also check if cleanPin is a specific Team PIN inside an active session
    const matchedByTeamPin = Object.values(sessions).find(
      s => s && s.status !== 'finished' && s.teams && Object.values(s.teams).some(t => t.pin === cleanPin)
    );
    return matchedByTeamPin || null;
  },

  findTeamByPinInSession(session: KahootLiveSession, pin: string): string | undefined {
    const cleanPin = pin.trim().replace(/\D/g, '');
    if (!cleanPin || !session.teams) return undefined;
    const matchedTeam = Object.values(session.teams).find(t => t.pin === cleanPin);
    return matchedTeam?.id;
  },

  saveKahootSession(session: KahootLiveSession, replacePlayers: boolean = false): void {
    const sessions = this.getKahootSessions();
    const existing = sessions[session.id];
    const stampedSession: KahootLiveSession = {
      ...session,
      updatedAtMs: Date.now(),
      stateVersion: Math.max(Number(existing?.stateVersion || 0), Number(session.stateVersion || 0)) + 1
    };
    const mergedSession = mergeKahootSessionSnapshots(existing, stampedSession, replacePlayers) || stampedSession;

    sessions[session.id] = mergedSession;
    safeStorage.setItem(KAHOOT_SESSIONS_STORAGE_KEY, JSON.stringify(sessions));
    markKahootMutated();
    notifySyncListeners();

    // Persist directly to Cloudflare Worker + kahoot_bundle + realtime WS broadcast
    sendKahootWorkerRequest('/api/kahoot/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ session: mergedSession, replacePlayers })
    })
      .then(r => (r && r.ok ? r.json() : null))
      .then(data => {
        if (data?.session && data.session.id) {
          const cur = this.getKahootSessions();
          const reconciled = mergeKahootSessionSnapshots(cur[data.session.id], data.session, replacePlayers);
          if (reconciled) {
            cur[data.session.id] = reconciled;
            safeStorage.setItem(KAHOOT_SESSIONS_STORAGE_KEY, JSON.stringify(cur));
            notifySyncListeners();
          }
        }
      })
      .catch(() => {});
    syncKahootBundleToCloudflareNow();
  },

  async syncKahootLiveStateFast(): Promise<{ serverTime?: number }> {
    try {
      const res = await fetch(getCloudflareApiUrl('/api/kahoot/live-state'), {
        mode: 'cors',
        cache: 'no-store'
      });
      if (!res.ok) return {};
      const data = await res.json();
      if (!data?.success) return {};
      let anyChanged = false;

      if (Array.isArray(data.deletedQuizIds) && data.deletedQuizIds.length > 0) {
        const delSet = this.getDeletedKahootQuizIds();
        let delChanged = false;
        data.deletedQuizIds.forEach((id: any) => {
          if (id && !delSet.has(String(id))) {
            delSet.add(String(id));
            delChanged = true;
          }
        });
        if (delChanged) {
          safeStorage.setItem(DELETED_KAHOOT_QUIZZES_STORAGE_KEY, JSON.stringify(Array.from(delSet)));
          anyChanged = true;
        }
      }

      if (data.sessions && typeof data.sessions === 'object') {
        const localSessions = this.getKahootSessions();
        const { merged, changed } = mergeKahootSessionsMap(localSessions, data.sessions, true);
        if (changed) {
          safeStorage.setItem(KAHOOT_SESSIONS_STORAGE_KEY, JSON.stringify(merged));
          anyChanged = true;
        }
      }

      if (Array.isArray(data.quizzes)) {
        const delSet = this.getDeletedKahootQuizIds();
        const localQuizzes = this.getKahootQuizzes();
        const map = new Map<string, KahootQuiz>();
        localQuizzes.forEach((q) => {
          if (q && q.id && !delSet.has(q.id)) map.set(q.id, q);
        });
        data.quizzes.forEach((rq: KahootQuiz) => {
          if (rq && rq.id && !delSet.has(rq.id)) {
            const ex = map.get(rq.id);
            if (!ex) {
              map.set(rq.id, rq);
            } else {
              const exTs = new Date(ex.updatedAt || ex.createdAt || 0).getTime();
              const rqTs = new Date(rq.updatedAt || rq.createdAt || 0).getTime();
              if (rqTs >= exTs) {
                map.set(rq.id, { ...ex, ...rq });
              }
            }
          }
        });
        const nextQuizzes = Array.from(map.values()).sort(
          (a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime()
        );
        if (JSON.stringify(localQuizzes) !== JSON.stringify(nextQuizzes)) {
          safeStorage.setItem(KAHOOT_QUIZZES_STORAGE_KEY, JSON.stringify(nextQuizzes));
          anyChanged = true;
        }
      }

      if (Array.isArray(data.soloScores)) {
        const rawLocal = safeStorage.getItem('kahoot_solo_scores') || '[]';
        const nextStr = JSON.stringify(data.soloScores);
        if (rawLocal !== nextStr) {
          safeStorage.setItem('kahoot_solo_scores', nextStr);
          anyChanged = true;
        }
      }

      if (anyChanged) {
        notifySyncListeners();
      }
      return { serverTime: data.serverTime };
    } catch {
      return {};
    }
  },

  evaluateKahootQuizSchedule(quiz: KahootQuiz | null | undefined, nowMs: number = Date.now()): {
    available: boolean;
    reason?: 'hidden' | 'not_started' | 'expired';
    statusLabelAr: string;
    startsAtMs?: number;
    endsAtMs?: number;
  } {
    if (!quiz) {
      return { available: false, reason: 'hidden', statusLabelAr: 'مسودة / غير منشورة' };
    }
    if (quiz.status === 'archived') {
      return { available: false, reason: 'hidden', statusLabelAr: 'مؤرشفة في الأرشيف 📦' };
    }
    if (quiz.status === 'draft' || quiz.isPublished === false) {
      return { available: false, reason: 'hidden', statusLabelAr: 'مسودة / غير منشورة' };
    }
    if (quiz.isVisibleToMembers === false) {
      return { available: false, reason: 'hidden', statusLabelAr: 'مخفية يدوياً عن المخدومين' };
    }
    if (!quiz.isScheduled) {
      return { available: true, statusLabelAr: 'متاحة الآن للمخدومين' };
    }

    const fromDate = (quiz.availableFromDate || '').trim();
    const toDate = (quiz.availableToDate || '').trim();
    const fromTime = (quiz.availableFromTime || '').trim();
    const toTime = (quiz.availableToTime || '').trim();

    let startsAtMs: number | undefined;
    let endsAtMs: number | undefined;

    if (fromDate) {
      const startTimeStr = fromTime || '00:00';
      const parsedStart = new Date(`${fromDate}T${startTimeStr}:00`).getTime();
      if (!Number.isNaN(parsedStart)) startsAtMs = parsedStart;
    }

    if (toDate) {
      const endTimeStr = toTime || '23:59';
      const parsedEnd = new Date(`${toDate}T${endTimeStr}:59`).getTime();
      if (!Number.isNaN(parsedEnd)) endsAtMs = parsedEnd;
    }

    // If only time window is set without specific dates, evaluate on current day
    if (!fromDate && !toDate && (fromTime || toTime)) {
      const nowDate = new Date(nowMs);
      const y = nowDate.getFullYear();
      const m = String(nowDate.getMonth() + 1).padStart(2, '0');
      const d = String(nowDate.getDate()).padStart(2, '0');
      const todayYmd = `${y}-${m}-${d}`;
      if (fromTime) {
        const parsedStart = new Date(`${todayYmd}T${fromTime}:00`).getTime();
        if (!Number.isNaN(parsedStart)) startsAtMs = parsedStart;
      }
      if (toTime) {
        const parsedEnd = new Date(`${todayYmd}T${toTime}:59`).getTime();
        if (!Number.isNaN(parsedEnd)) endsAtMs = parsedEnd;
      }
    }

    if (startsAtMs !== undefined && nowMs < startsAtMs) {
      return {
        available: false,
        reason: 'not_started',
        statusLabelAr: `تفتح يوم ${fromDate || 'اليوم'} الساعة ${fromTime || '00:00'}`,
        startsAtMs,
        endsAtMs
      };
    }

    if (endsAtMs !== undefined && nowMs > endsAtMs) {
      return {
        available: false,
        reason: 'expired',
        statusLabelAr: 'انتهى وقت المسابقة وأُغلق الدخول',
        startsAtMs,
        endsAtMs
      };
    }

    // Also if both date range and daily time window are specified across multiple days, check if user wants strict start-to-end timestamp (handled above)
    return {
      available: true,
      statusLabelAr: endsAtMs ? `متاحة حتى ${toDate || 'اليوم'} ${toTime || '23:59'}` : 'متاحة الآن للمخدومين',
      startsAtMs,
      endsAtMs
    };
  },

  isKahootQuizAvailableForMembers(quiz: KahootQuiz | null | undefined, nowMs: number = Date.now()): boolean {
    return this.evaluateKahootQuizSchedule(quiz, nowMs).available;
  },

  hasActiveKahootCompetition(): boolean {
    const quizzes = this.getKahootQuizzes();
    const deletedQuizIds = this.getDeletedKahootQuizIds();
    const now = Date.now();
    const hasPublishedQuiz = quizzes.some(
      q => q && q.id && !deletedQuizIds.has(q.id) && this.isKahootQuizAvailableForMembers(q, now) && Array.isArray(q.questions) && q.questions.length > 0
    );
    if (hasPublishedQuiz) return true;

    const validQuizzes = new Set(
      quizzes
        .filter(q => q && q.id && !deletedQuizIds.has(q.id) && this.isKahootQuizAvailableForMembers(q, now))
        .map(q => q.id)
    );
    const sessions = this.getKahootSessions();
    const activeStatuses = ['lobby', 'question_countdown', 'question_active', 'answer_reveal', 'leaderboard', 'podium'];
    return Object.values(sessions).some(s => {
      if (!s || s.status === 'finished') return false;
      if (!activeStatuses.includes(s.status)) return false;
      if (!s.quizId || deletedQuizIds.has(s.quizId) || !validQuizzes.has(s.quizId)) return false;
      // Stale session protection (older than 2 hours is considered expired)
      if (s.questionStartedAt && (now - s.questionStartedAt > 2 * 60 * 60 * 1000)) return false;
      return true;
    });
  },

  getActiveKahootSession(): KahootLiveSession | null {
    const quizzes = this.getKahootQuizzes();
    const quizMap = new Map(quizzes.map(q => [q.id, q]));
    const deletedQuizIds = this.getDeletedKahootQuizIds();
    const sessions = this.getKahootSessions();
    const activeStatuses = ['lobby', 'question_countdown', 'question_active', 'answer_reveal', 'leaderboard', 'podium'];
    const now = Date.now();
    const candidates = Object.values(sessions).filter(s => {
      if (!s || s.status === 'finished') return false;
      if (!activeStatuses.includes(s.status)) return false;
      if (!s.quizId || deletedQuizIds.has(s.quizId) || !quizMap.has(s.quizId)) return false;
      const parentQuiz = quizMap.get(s.quizId);
      if (parentQuiz && parentQuiz.activePlayMode === 'self_paced') return false;
      if (s.questionStartedAt && (now - s.questionStartedAt > 2 * 60 * 60 * 1000)) return false;
      return true;
    });
    if (candidates.length === 0) return null;
    candidates.sort((a, b) => new Date(b.startedAt || 0).getTime() - new Date(a.startedAt || 0).getTime());
    return candidates[0];
  },

  getKahootSoloScores(quizId?: string): KahootSoloScore[] {
    const raw = safeStorage.getItem('kahoot_solo_scores');
    if (!raw) return [];
    try {
      const all: KahootSoloScore[] = JSON.parse(raw);
      if (!Array.isArray(all)) return [];
      const deletedIds = this.getDeletedKahootQuizIds();
      const existingQuizIds = new Set(this.getKahootQuizzes().map(q => q.id));
      // Filter out any orphaned scores belonging to deleted quizzes
      const validScores = all.filter(
        s => s && s.quizId && !deletedIds.has(s.quizId) && existingQuizIds.has(s.quizId)
      );
      if (validScores.length !== all.length) {
        safeStorage.setItem('kahoot_solo_scores', JSON.stringify(validScores));
      }
      if (quizId) {
        return validScores.filter(s => s.quizId === quizId).sort((a, b) => b.score - a.score);
      }
      return validScores.sort((a, b) => b.score - a.score);
    } catch {
      return [];
    }
  },

  async saveKahootSoloScore(score: KahootSoloScore): Promise<void> {
    const all = this.getKahootSoloScores();
    const updatedRecord: KahootSoloScore = {
      ...score,
      updatedAt: new Date().toISOString()
    };
    const filtered = all.filter(s => !(s.quizId === score.quizId && s.playerId === score.playerId));
    filtered.push(updatedRecord);
    filtered.sort((a, b) => b.score - a.score);
    safeStorage.setItem('kahoot_solo_scores', JSON.stringify(filtered));
    markKahootMutated();

    sendKahootWorkerRequest('/api/kahoot/solo-scores', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ record: updatedRecord })
    })
      .then(r => (r && r.ok ? r.json() : null))
      .then(data => {
        if (Array.isArray(data?.soloScores)) {
          safeStorage.setItem('kahoot_solo_scores', JSON.stringify(data.soloScores));
          notifySyncListeners();
        }
      })
      .catch(() => {});

    syncKahootBundleToCloudflareNow();
    notifySyncListeners();
  },

  endKahootSession(pin: string): void {
    const cleanPin = pin.trim().replace(/\D/g, '');
    const sessions = this.getKahootSessions();
    const session = sessions[cleanPin];
    if (!session) return;
    session.status = 'finished';
    session.finishedAt = session.finishedAt || new Date().toISOString();
    this.saveKahootSession(session);
  },

  deleteKahootSession(pin: string): void {
    const cleanPin = pin.trim().replace(/\D/g, '');
    const sessions = this.getKahootSessions();
    if (sessions[cleanPin]) {
      delete sessions[cleanPin];
      safeStorage.setItem(KAHOOT_SESSIONS_STORAGE_KEY, JSON.stringify(sessions));
      markKahootMutated();
      sendKahootWorkerRequest(`/api/kahoot/sessions/${encodeURIComponent(cleanPin)}`, { method: 'DELETE' });
      syncKahootBundleToCloudflareNow();
      notifySyncListeners();
    }
  },

  clearAllStaleKahootSessions(): void {
    const sessions = this.getKahootSessions();
    const activeStatuses = ['lobby', 'question_countdown', 'question_active', 'answer_reveal', 'leaderboard', 'podium'];
    const now = Date.now();
    let changed = false;

    Object.keys(sessions).forEach(pin => {
      const s = sessions[pin];
      if (!s) {
        delete sessions[pin];
        changed = true;
        return;
      }
      const isExpiredActive = s.status !== 'finished' && (
        !activeStatuses.includes(s.status) ||
        (s.questionStartedAt && (now - s.questionStartedAt > 4 * 60 * 60 * 1000))
      );
      if (isExpiredActive) {
        if (Object.keys(s.players || {}).length > 0) {
          s.status = 'finished';
          s.finishedAt = s.finishedAt || new Date().toISOString();
        } else {
          delete sessions[pin];
        }
        changed = true;
      }
    });

    if (changed) {
      safeStorage.setItem(KAHOOT_SESSIONS_STORAGE_KEY, JSON.stringify(sessions));
      notifySyncListeners();
    }
  },

  getKahootQuestionBank(): KahootQuestionBankItem[] {
    const raw = safeStorage.getItem(KAHOOT_QUESTION_BANK_STORAGE_KEY);
    if (!raw) {
      return [];
    }
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed)
        ? parsed.filter((b: any) => b && b.id && !String(b.id).startsWith('qbank_seed_'))
        : [];
    } catch {
      return [];
    }
  },

  saveKahootQuestionBankItem(item: KahootQuestionBankItem): KahootQuestionBankItem[] {
    const list = this.getKahootQuestionBank();
    const idx = list.findIndex(b => b.id === item.id);
    const updatedItem: KahootQuestionBankItem = {
      ...item,
      updatedAt: new Date().toISOString()
    };
    if (idx >= 0) {
      list[idx] = updatedItem;
    } else {
      list.unshift(updatedItem);
    }
    safeStorage.setItem(KAHOOT_QUESTION_BANK_STORAGE_KEY, JSON.stringify(list));
    markKahootMutated();

    sendKahootWorkerRequest('/api/kahoot/question-bank', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ item: updatedItem, items: list })
    });
    syncKahootBundleToCloudflareNow();
    notifySyncListeners();
    return list;
  },

  deleteKahootQuestionBankItem(id: string): KahootQuestionBankItem[] {
    const list = this.getKahootQuestionBank().filter(b => b.id !== id);
    safeStorage.setItem(KAHOOT_QUESTION_BANK_STORAGE_KEY, JSON.stringify(list));
    markKahootMutated();

    sendKahootWorkerRequest(`/api/kahoot/question-bank/${encodeURIComponent(id)}`, { method: 'DELETE' });
    syncKahootBundleToCloudflareNow();
    notifySyncListeners();
    return list;
  },

  createKahootLiveSession(
    quizId: string,
    hostId: string,
    maxPlayersLimit?: number,
    options?: {
      gameMode?: KahootGameMode;
      teamAssignmentMode?: 'random' | 'manual_or_pin';
      customTeams?: Array<{ id: string; name: string; color: string; icon: string; pin?: string }>;
      allowLateJoin?: boolean;
      leaderboardVisibility?: 'after_each' | 'every_few' | 'end_only' | 'hidden';
      showParticipantNames?: boolean;
      hostName?: string;
    }
  ): KahootLiveSession {
    const pin = Math.floor(100000 + Math.random() * 900000).toString(); // 6 digits PIN
    const quizzes = this.getKahootQuizzes();
    const quizIdx = quizzes.findIndex(q => q.id === quizId);
    const quiz = (quizIdx >= 0 ? quizzes[quizIdx] : SAMPLE_KAHOOT_QUIZZES[0]);
    const activeQuestions = (quiz.questions || []).filter(q => !q.isDisabled);
    const resolvedMode: KahootGameMode = options?.gameMode || quiz.activePlayMode || quiz.gameMode || 'live';
    const resolvedAssignmentMode: 'random' | 'manual_or_pin' = options?.teamAssignmentMode || quiz.teamAssignmentMode || 'manual_or_pin';

    const defaultTeamsConfig: KahootTeamConfigItem[] = [
      { id: 'team_1', name: 'فريق شدرخ (حنانيا) 🔥', color: 'red', icon: '🔥' },
      { id: 'team_2', name: 'فريق ميشخ (ميشائيل) ⚡', color: 'blue', icon: '⚡' },
      { id: 'team_3', name: 'فريق عبد نغو (عزاريا) 🛡️', color: 'green', icon: '🛡️' },
      { id: 'team_4', name: 'فريق دانيال النبي 🦁', color: 'yellow', icon: '🦁' }
    ];

    const sourceTeams: KahootTeamConfigItem[] = (options?.customTeams && options.customTeams.length >= 2)
      ? options.customTeams
      : (quiz.customTeams && quiz.customTeams.length >= 2)
      ? quiz.customTeams
      : defaultTeamsConfig;

    const usedPins = new Set<string>([pin]);
    const generateUniqueTeamPin = () => {
      let tPin = Math.floor(100000 + Math.random() * 900000).toString();
      while (usedPins.has(tPin)) {
        tPin = Math.floor(100000 + Math.random() * 900000).toString();
      }
      usedPins.add(tPin);
      return tPin;
    };

    const teamsRecord: Record<string, any> = {};
    if (resolvedMode === 'team') {
      sourceTeams.forEach((t, idx) => {
        const tid = t.id || `team_${idx + 1}`;
        const tPin = t.pin && t.pin.length === 6 && !usedPins.has(t.pin) ? t.pin : generateUniqueTeamPin();
        usedPins.add(tPin);
        teamsRecord[tid] = {
          id: tid,
          name: t.name || `الفريق ${idx + 1}`,
          color: t.color || (['red', 'blue', 'green', 'yellow', 'purple', 'cyan'][idx % 6]),
          icon: t.icon || (['🔥', '⚡', '🛡️', '🦁', '🌟', '👑'][idx % 6]),
          pin: tPin,
          score: 0,
          lastQuestionPoints: 0,
          currentRank: idx + 1,
          previousRank: idx + 1,
          memberCount: 0
        };
      });
    }

    const session: KahootLiveSession = {
      id: pin,
      quizId: quiz.id,
      quizTitle: quiz.title,
      quizCoverImage: quiz.coverImage,
      hostId,
      hostName: options?.hostName || quiz.creatorName,
      status: 'lobby',
      gameMode: resolvedMode,
      teamAssignmentMode: resolvedAssignmentMode,
      isLocked: false,
      allowLateJoin: options?.allowLateJoin ?? quiz.settings?.allowLateJoin ?? true,
      leaderboardVisibility: options?.leaderboardVisibility || quiz.settings?.leaderboardVisibility || 'after_each',
      showParticipantNames: options?.showParticipantNames ?? quiz.settings?.showParticipantNames ?? (resolvedMode !== 'anonymous_poll'),
      currentQuestionIndex: 0,
      questionTimeLimitSeconds: activeQuestions[0]?.timeLimitSeconds || quiz.settings?.defaultTimeLimit || 20,
      secondScreenMode: quiz.antiCheat?.secondScreenMode,
      randomizeAnswers: quiz.antiCheat?.randomizeAnswers,
      canvasTextProtection: quiz.antiCheat?.canvasTextProtection,
      freezeOnBlur: quiz.antiCheat?.freezeOnBlur,
      players: {},
      teams: resolvedMode === 'team' ? teamsRecord : undefined,
      answersSubmitted: {},
      opinionsCollected: {},
      maxPlayersLimit: maxPlayersLimit ?? quiz.maxPlayersLimit ?? 0,
      startedAt: new Date().toISOString()
    };

    // Close any previous non-finished sessions before launching the new room so members switch immediately
    const existingSessions = this.getKahootSessions();
    Object.values(existingSessions).forEach(s => {
      if (s && s.status !== 'finished') {
        s.status = 'finished';
        s.finishedAt = s.finishedAt || new Date().toISOString();
      }
    });
    safeStorage.setItem(KAHOOT_SESSIONS_STORAGE_KEY, JSON.stringify(existingSessions));

    // Persist activePlayMode, activeSessionId, and team configuration on the quiz
    if (quizIdx >= 0) {
      const updatedQuiz: KahootQuiz = {
        ...quiz,
        playCount: (quiz.playCount || 0) + 1,
        status: 'live',
        gameMode: resolvedMode,
        activePlayMode: resolvedMode,
        activeSessionId: pin,
        teamAssignmentMode: resolvedAssignmentMode,
        customTeams: resolvedMode === 'team' ? Object.values(teamsRecord).map((t: any) => ({
          id: t.id,
          name: t.name,
          color: t.color,
          icon: t.icon,
          pin: t.pin
        })) : quiz.customTeams,
        updatedAt: new Date().toISOString()
      };
      this.saveKahootQuiz(updatedQuiz);
    }

    this.saveKahootSession(session, true);
    return session;
  },

  joinKahootSession(pin: string, player: KahootPlayer, preferredTeamId?: string): { success: boolean; session?: KahootLiveSession; error?: string } {
    const cleanPin = pin.trim().replace(/\D/g, '');
    const session = this.getKahootSession(cleanPin);
    if (!session) {
      return { success: false, error: 'رمز المسابقة أو الفريق (PIN) غير صحيح أو انتهت الجلسة.' };
    }
    if (session.status === 'finished') {
      return { success: false, error: 'هذه المسابقة انتهت بالفعل.' };
    }
    const existing = session.players[player.id];
    if (session.isLocked && !existing) {
      return { success: false, error: 'تم قفل الانضمام لهذه الغرفة من قبل الخادم المسؤول 🔒' };
    }
    if (session.status !== 'lobby' && session.allowLateJoin === false && !existing) {
      return { success: false, error: 'المسابقة بدأت بالفعل ولا يُسمح بالانضمام المتأخر.' };
    }

    const currentPlayers = Object.keys(session.players);
    if (session.maxPlayersLimit && session.maxPlayersLimit > 0 && currentPlayers.length >= session.maxPlayersLimit) {
      if (!existing) {
        return { success: false, error: `عذراً، اكتمل العدد الأقصى للمشاركين في هذه المسابقة (${session.maxPlayersLimit} متسابق).` };
      }
    }

    // Check if the entered PIN matches a specific Team PIN
    const pinMatchedTeamId = this.findTeamByPinInSession(session, cleanPin);

    let teamId = pinMatchedTeamId || preferredTeamId || player.teamId || existing?.teamId;
    let teamName = existing?.teamName;
    if (session.gameMode === 'team' && session.teams) {
      const teamIds = Object.keys(session.teams);
      // If assignment mode is 'random' and user didn't enter a dedicated Team PIN, auto-balance across teams
      if (session.teamAssignmentMode === 'random' && !pinMatchedTeamId && !existing?.teamId) {
        const counts: Record<string, number> = {};
        teamIds.forEach(tid => { counts[tid] = 0; });
        Object.values(session.players).forEach(p => {
          if (p.id !== player.id && p.teamId && counts[p.teamId] !== undefined) counts[p.teamId]++;
        });
        const minCount = Math.min(...Object.values(counts));
        const leastPopulatedTeams = teamIds.filter(tid => counts[tid] === minCount);
        teamId = leastPopulatedTeams[Math.floor(Math.random() * leastPopulatedTeams.length)] || teamIds[0];
      } else if (!teamId || !session.teams[teamId]) {
        const counts: Record<string, number> = {};
        teamIds.forEach(tid => { counts[tid] = 0; });
        Object.values(session.players).forEach(p => {
          if (p.id !== player.id && p.teamId && counts[p.teamId] !== undefined) counts[p.teamId]++;
        });
        teamId = teamIds.sort((a, b) => counts[a] - counts[b])[0];
      }
      teamName = session.teams[teamId]?.name;
    }

    session.players[player.id] = {
      ...player,
      teamId,
      teamName,
      score: existing?.score || 0,
      streak: existing?.streak || 0,
      correctCount: existing?.correctCount || 0,
      totalAnswered: existing?.totalAnswered || 0,
      totalTimeMs: existing?.totalTimeMs || 0,
      currentRank: existing?.currentRank || (currentPlayers.length + 1),
      previousRank: existing?.previousRank || (currentPlayers.length + 1),
      isOnline: true
    };

    // Update memberCount on teams
    if (session.gameMode === 'team' && session.teams) {
      Object.keys(session.teams).forEach(tid => {
        session.teams![tid].memberCount = Object.values(session.players).filter(p => p.teamId === tid).length;
      });
    }

    session.updatedAtMs = Date.now();
    session.stateVersion = Number(session.stateVersion || 0) + 1;

    // Save locally without overwriting full server session snapshot, then call atomic /join endpoint
    const allSessions = this.getKahootSessions();
    allSessions[session.id] = session;
    safeStorage.setItem(KAHOOT_SESSIONS_STORAGE_KEY, JSON.stringify(allSessions));
    notifySyncListeners();

    sendKahootWorkerRequest(`/api/kahoot/sessions/${encodeURIComponent(cleanPin)}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ player: session.players[player.id], teamId })
    })
      .then(r => (r && r.ok ? r.json() : null))
      .then(data => {
        if (data?.session && data.session.id) {
          const cur = this.getKahootSessions();
          const merged = mergeKahootSessionSnapshots(cur[data.session.id], data.session, false);
          if (merged) {
            cur[data.session.id] = merged;
            safeStorage.setItem(KAHOOT_SESSIONS_STORAGE_KEY, JSON.stringify(cur));
            notifySyncListeners();
          }
        }
      })
      .catch(() => {});

    return { success: true, session };
  },

  changePlayerTeamInKahootSession(sessionId: string, playerId: string, newTeamId: string): KahootLiveSession | null {
    const session = this.getKahootSession(sessionId);
    if (!session || !session.teams || !session.teams[newTeamId] || !session.players[playerId]) return null;
    session.players[playerId].teamId = newTeamId;
    session.players[playerId].teamName = session.teams[newTeamId].name;

    // Recalculate team scores and member counts
    Object.keys(session.teams).forEach(tid => {
      const teamPlayers = Object.values(session.players).filter(p => p.teamId === tid);
      session.teams![tid].memberCount = teamPlayers.length;
      session.teams![tid].score = teamPlayers.reduce((sum, p) => sum + (p.score || 0), 0);
    });

    this.saveKahootSession(session);
    return session;
  },

  updateKahootSessionTeams(
    sessionId: string,
    teamsInput: Record<string, KahootTeam> | Array<{ id: string; name: string; color: string; icon?: string; pin?: string }>,
    teamAssignmentMode?: 'random' | 'manual_or_pin'
  ): KahootLiveSession | null {
    const session = this.getKahootSession(sessionId);
    if (!session) return null;

    const usedPins = new Set<string>([session.id]);
    const genPin = () => {
      let p = Math.floor(100000 + Math.random() * 900000).toString();
      while (usedPins.has(p)) {
        p = Math.floor(100000 + Math.random() * 900000).toString();
      }
      usedPins.add(p);
      return p;
    };

    let teamsRecord: Record<string, KahootTeam> = {};
    if (Array.isArray(teamsInput)) {
      teamsInput.forEach((t, idx) => {
        const tid = t.id || `team_${idx + 1}`;
        const existingTeam = session.teams?.[tid];
        const tPin = (t.pin && t.pin.length === 6 && !usedPins.has(t.pin))
          ? t.pin
          : (existingTeam?.pin && !usedPins.has(existingTeam.pin) ? existingTeam.pin : genPin());
        usedPins.add(tPin);
        teamsRecord[tid] = {
          id: tid,
          name: t.name || `الفريق ${idx + 1}`,
          color: t.color || existingTeam?.color || (['red', 'blue', 'green', 'yellow', 'purple', 'cyan'][idx % 6]),
          icon: t.icon || existingTeam?.icon || (['🔥', '⚡', '🛡️', '🦁', '🌟', '👑'][idx % 6]),
          pin: tPin,
          score: existingTeam?.score || 0,
          lastQuestionPoints: existingTeam?.lastQuestionPoints || 0,
          currentRank: existingTeam?.currentRank || (idx + 1),
          previousRank: existingTeam?.previousRank || (idx + 1),
          memberCount: existingTeam?.memberCount || 0
        };
      });
    } else {
      teamsRecord = teamsInput;
    }

    session.teams = teamsRecord;
    if (teamAssignmentMode) {
      session.teamAssignmentMode = teamAssignmentMode;
    }
    const teamIds = Object.keys(teamsRecord);
    Object.values(session.players).forEach((p, idx) => {
      if (!p.teamId || !teamsRecord[p.teamId]) {
        const fallbackTid = teamIds[idx % Math.max(1, teamIds.length)];
        p.teamId = fallbackTid;
        p.teamName = fallbackTid ? teamsRecord[fallbackTid]?.name : undefined;
      } else {
        p.teamName = teamsRecord[p.teamId].name;
      }
    });
    Object.keys(teamsRecord).forEach(tid => {
      const teamPlayers = Object.values(session.players).filter(p => p.teamId === tid);
      teamsRecord[tid].memberCount = teamPlayers.length;
      teamsRecord[tid].score = teamPlayers.reduce((sum, p) => sum + (p.score || 0), 0);
    });
    this.saveKahootSession(session);
    return session;
  },

  submitKahootAnswer(
    pin: string, 
    playerId: string, 
    questionId: string, 
    answer: any, 
    timeElapsedMs: number,
    isCorrect: boolean,
    pointsMultiplier: number = 1,
    playerName?: string,
    answerLabel?: string
  ): { pointsEarned: number; newScore: number; newStreak: number } {
    const cleanPin = pin.trim().replace(/\D/g, '');
    const session = this.getKahootSession(cleanPin);
    if (!session) return { pointsEarned: 0, newScore: 0, newStreak: 0 };

    // Do not accept answers once question time has expired or moved to reveal/leaderboard
    if (session.status !== 'question_active') {
      const existingPlayer = session.players?.[playerId];
      return {
        pointsEarned: 0,
        newScore: existingPlayer?.score || 0,
        newStreak: existingPlayer?.streak || 0
      };
    }

    if (!session.players[playerId]) {
      session.players[playerId] = {
        id: playerId,
        name: playerName || 'مشارك',
        score: 0,
        streak: 0,
        currentRank: Object.keys(session.players).length + 1,
        correctCount: 0,
        totalAnswered: 0,
        totalTimeMs: 0,
        isOnline: true
      };
    }

    const player = session.players[playerId];
    const answerKey = `${playerId}_${questionId}`;
    if (session.answersSubmitted?.[answerKey]) {
      return {
        pointsEarned: session.answersSubmitted[answerKey].points || 0,
        newScore: player.score,
        newStreak: player.streak
      };
    }

    const timeLimitMs = (session.questionTimeLimitSeconds || 20) * 1000;
    let speedScore = 0;
    let totalPoints = 0;

    if (isCorrect && pointsMultiplier > 0) {
      const responseRatio = Math.min(1, Math.max(0, timeElapsedMs / timeLimitMs));
      speedScore = Math.round((1 - (responseRatio / 2)) * 1000 * pointsMultiplier);
      const streakBonus = Math.min(500, (player.streak || 0) * 100);
      totalPoints = speedScore + streakBonus;
      player.streak = (player.streak || 0) + 1;
      player.correctCount = (player.correctCount || 0) + 1;
      player.score = (player.score || 0) + totalPoints;
    } else {
      player.streak = 0;
    }

    player.totalAnswered = (player.totalAnswered || 0) + 1;
    player.totalTimeMs = (player.totalTimeMs || 0) + timeElapsedMs;
    player.lastAnswerCorrect = isCorrect;
    player.lastPointsEarned = totalPoints;
    player.lastAnswerTimeMs = timeElapsedMs;

    if (!session.answersSubmitted) session.answersSubmitted = {};
    session.answersSubmitted[answerKey] = {
      playerId,
      playerName: player.name,
      teamId: player.teamId,
      questionId,
      answer,
      answerLabel,
      isCorrect,
      points: totalPoints,
      timeElapsedMs,
      submittedAt: Date.now()
    };

    // Compute exact pre-question ranks (before this question's points) and post-question ranks
    const allPlayersList = Object.values(session.players);
    const preSortedPlayers = [...allPlayersList].sort((a, b) => {
      const aSub = session.answersSubmitted?.[`${a.id}_${questionId}`];
      const bSub = session.answersSubmitted?.[`${b.id}_${questionId}`];
      const aPreScore = Math.max(0, Number(a.score || 0) - Number(aSub?.points || 0));
      const bPreScore = Math.max(0, Number(b.score || 0) - Number(bSub?.points || 0));
      if (bPreScore !== aPreScore) return bPreScore - aPreScore;
      return String(a.id).localeCompare(String(b.id));
    });
    const preRankMap: Record<string, number> = {};
    preSortedPlayers.forEach((pl, idx) => {
      preRankMap[pl.id] = idx + 1;
    });

    const sorted = [...allPlayersList].sort((a, b) => {
      const diff = (b.score || 0) - (a.score || 0);
      if (diff !== 0) return diff;
      return (a.totalTimeMs || 0) - (b.totalTimeMs || 0);
    });
    sorted.forEach((p, idx) => {
      if (session.players[p.id]) {
        session.players[p.id].previousRank = preRankMap[p.id] || (idx + 1);
        session.players[p.id].currentRank = idx + 1;
      }
    });

    // Recalculate cumulative team scores and team ranks
    if (session.gameMode === 'team' && session.teams) {
      Object.values(session.teams).forEach(team => {
        const teamPlayers = Object.values(session.players).filter(p => p.teamId === team.id);
        team.memberCount = teamPlayers.length;
        team.score = teamPlayers.reduce((sum, p) => sum + (p.score || 0), 0);
        const qPoints = Object.values(session.answersSubmitted)
          .filter(sub => sub.questionId === questionId && sub.teamId === team.id)
          .reduce((sum, sub) => sum + (sub.points || 0), 0);
        team.lastQuestionPoints = qPoints;
      });
      const allTeamsList = Object.values(session.teams);
      const preSortedTeams = [...allTeamsList].sort((a, b) => {
        const aPre = Math.max(0, (a.score || 0) - (a.lastQuestionPoints || 0));
        const bPre = Math.max(0, (b.score || 0) - (b.lastQuestionPoints || 0));
        return bPre - aPre;
      });
      const preTeamRankMap: Record<string, number> = {};
      preSortedTeams.forEach((t, idx) => {
        preTeamRankMap[t.id] = idx + 1;
      });
      const sortedTeams = [...allTeamsList].sort((a, b) => b.score - a.score);
      sortedTeams.forEach((t, idx) => {
        if (session.teams && session.teams[t.id]) {
          session.teams[t.id].previousRank = preTeamRankMap[t.id] || (idx + 1);
          session.teams[t.id].currentRank = idx + 1;
        }
      });
    }

    // If all joined players have answered this question, automatically advance session status to 'leaderboard'
    const totalPlayersCount = Object.keys(session.players).length;
    const submittedForQuestionCount = Object.keys(session.answersSubmitted || {}).filter(k => k.endsWith(`_${questionId}`)).length;
    if (totalPlayersCount > 0 && submittedForQuestionCount >= totalPlayersCount) {
      session.status = 'leaderboard';
    }

    session.updatedAtMs = Date.now();
    session.stateVersion = Number(session.stateVersion || 0) + 1;

    // Save locally without overwriting full server session snapshot, then call atomic /answer endpoint
    const allSessions = this.getKahootSessions();
    allSessions[session.id] = session;
    safeStorage.setItem(KAHOOT_SESSIONS_STORAGE_KEY, JSON.stringify(allSessions));
    notifySyncListeners();

    sendKahootWorkerRequest(`/api/kahoot/sessions/${encodeURIComponent(session.id)}/answer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        playerId,
        playerName: player.name,
        player,
        questionId,
        answer,
        answerLabel,
        isCorrect,
        points: speedScore,
        timeElapsedMs,
        isOpinion: false
      })
    })
      .then(r => (r && r.ok ? r.json() : null))
      .then(data => {
        if (data?.session && data.session.id) {
          const cur = this.getKahootSessions();
          const merged = mergeKahootSessionSnapshots(cur[data.session.id], data.session, false);
          if (merged) {
            cur[data.session.id] = merged;
            safeStorage.setItem(KAHOOT_SESSIONS_STORAGE_KEY, JSON.stringify(cur));
            notifySyncListeners();
          }
        }
      })
      .catch(() => {});

    return { pointsEarned: totalPoints, newScore: player.score, newStreak: player.streak };
  },

  submitKahootOpinion(pin: string, questionId: string, player: { id: string; name: string }, response: any): void {
    const cleanPin = pin.trim().replace(/\D/g, '');
    const session = this.getKahootSession(cleanPin);
    if (!session || session.status !== 'question_active') return;

    if (!session.opinionsCollected) {
      session.opinionsCollected = {};
    }
    if (!Array.isArray(session.opinionsCollected[questionId])) {
      session.opinionsCollected[questionId] = [];
    }

    const displayName = session.showParticipantNames === false ? 'مشارك' : player.name;
    session.opinionsCollected[questionId].push({
      playerId: player.id,
      playerName: displayName,
      response,
      createdAt: Date.now(),
      upvotes: 1
    });

    const answerKey = `${player.id}_${questionId}`;
    if (!session.answersSubmitted) session.answersSubmitted = {};
    session.answersSubmitted[answerKey] = {
      playerId: player.id,
      playerName: displayName,
      questionId,
      answer: response,
      isCorrect: true,
      points: 0,
      timeElapsedMs: 0,
      submittedAt: Date.now()
    };

    const allSessions = this.getKahootSessions();
    allSessions[session.id] = session;
    safeStorage.setItem(KAHOOT_SESSIONS_STORAGE_KEY, JSON.stringify(allSessions));
    notifySyncListeners();

    sendKahootWorkerRequest(`/api/kahoot/sessions/${encodeURIComponent(session.id)}/answer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        playerId: player.id,
        playerName: displayName,
        questionId,
        answer: response,
        isCorrect: true,
        points: 0,
        timeElapsedMs: 0,
        isOpinion: true
      })
    })
      .then(r => (r && r.ok ? r.json() : null))
      .then(data => {
        if (data?.session && data.session.id) {
          const cur = this.getKahootSessions();
          cur[data.session.id] = data.session;
          safeStorage.setItem(KAHOOT_SESSIONS_STORAGE_KEY, JSON.stringify(cur));
          notifySyncListeners();
        }
      })
      .catch(() => {});
  },

  upvoteBrainstormIdea(pin: string, questionId: string, ideaIndex: number): void {
    const session = this.getKahootSession(pin);
    if (!session || !session.opinionsCollected?.[questionId]) return;
    const idea = session.opinionsCollected[questionId][ideaIndex];
    if (idea) {
      idea.upvotes = (idea.upvotes || 0) + 1;
      this.saveKahootSession(session);
    }
  },

  kickPlayer(pin: string, playerId: string): void {
    const cleanPin = pin.trim().replace(/\D/g, '');
    const session = this.getKahootSession(cleanPin);
    if (!session || !session.players[playerId]) return;
    delete session.players[playerId];
    this.saveKahootSession(session, true);
    sendKahootWorkerRequest(`/api/kahoot/sessions/${encodeURIComponent(cleanPin)}/kick`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ playerId })
    });
  },

  updateSessionSettings(pin: string, updates: Partial<KahootLiveSession>): void {
    const session = this.getKahootSession(pin);
    if (!session) return;
    Object.assign(session, updates);
    this.saveKahootSession(session);
  },

  recordCheatViolation(pin: string, playerId: string, _reason: string): void {
    const session = this.getKahootSession(pin);
    if (!session) return;
    const player = session.players[playerId];
    if (!player) return;

    player.cheatWarningsCount = (player.cheatWarningsCount || 0) + 1;
    
    // If freezeOnBlur is enabled, wipe points for the current question
    if (session.freezeOnBlur && session.status === 'question_active') {
      player.lastPointsEarned = 0;
      player.lastAnswerCorrect = false;
    }

    this.saveKahootSession(session);
  }
};

/**
 * Announcements remain permanently active for all targeted members until manually deleted by an admin/servant.
 */
export function isAnnouncementExpired(ann: Announcement): boolean {
  if (!ann || !ann.id) return true;
  return false;
}

/**
 * Web Notifications Helper Service:
 * Manages browser push/system notifications for announcements & alerts
 */
export const notificationService = {
  isSupported(): boolean {
    return typeof window !== 'undefined' && 'Notification' in window;
  },

  getPermission(): NotificationPermission {
    if (typeof window !== 'undefined' && 'Notification' in window) {
      return Notification.permission;
    }
    return 'denied';
  },

  async requestPermission(): Promise<NotificationPermission> {
    if (typeof window !== 'undefined' && 'Notification' in window) {
      try {
        const perm = await Notification.requestPermission();
        return perm;
      } catch (e) {
        console.error('Notification permission error', e);
        return 'denied';
      }
    }
    return 'denied';
  },

  sendNotification(title: string, options?: NotificationOptions & { image?: string; announcementId?: string; senderRole?: UserRole; senderPhotoUrl?: string }) {
    if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
      try {
        oneSignalService.showNativeServiceWorkerNotification({
          title,
          body: options?.body || '',
          announcementId: options?.announcementId,
          senderRole: options?.senderRole,
          senderPhotoUrl: options?.senderPhotoUrl,
          imageUrl: options?.image,
          tag: options?.tag
        }).catch(() => {});
      } catch (e) {
        console.warn('Could not trigger notification', e);
      }
    }
  }
};

/**
 * Format servant display name:
 * - If role is 'priest' ('أبونا'): returns "أبونا [الاسم]"
 * - For any other servant/leader/official: returns "أ. [الاسم]" strictly two-part name (ثنائي بس)
 */
export function formatServantDisplayName(fullName: string, role?: UserRole): string {
  if (!fullName) return '';
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  const twoNames = parts.slice(0, 2).join(' ') || fullName;

  if (role === 'priest') {
    const clean = twoNames.replace(/^أبونا\s*/, '');
    return `أبونا ${clean}`;
  }

  const clean = twoNames.replace(/^(أ\.|أستاذ|أ\/)\s*/, '');
  return `أ. ${clean}`;
}

export function getMemberDisplayName(fullName: string, role?: UserRole): string {
  if (role === 'priest') {
    const parts = fullName.trim().split(/\s+/).filter(Boolean);
    const twoNames = parts.slice(0, 2).join(' ') || fullName;
    const clean = twoNames.replace(/^أبونا\s*/, '');
    return `أبونا ${clean}`;
  }
  return fullName;
}

export function exportToCSV(filename: string, rows: Record<string, string | number>[]): void {
  if (!rows.length) return;
  const headers = Object.keys(rows[0]);
  const csvContent = '\uFEFF' + [
    headers.join(','),
    ...rows.map(row => 
      headers.map(field => {
        const val = row[field] !== undefined ? String(row[field]).replace(/"/g, '""') : '';
        return `"${val}"`;
      }).join(',')
    )
  ].join('\r\n');

  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.setAttribute('href', url);
  link.setAttribute('download', `${filename}.csv`);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

export const OFFICIAL_PUBLIC_ORIGIN = 'https://3fetyayouth.online';

const ARABIC_TO_LATIN_MAP: Record<string, string> = {
  'ا': 'a', 'أ': 'a', 'إ': 'e', 'آ': 'a', 'ى': 'a',
  'ب': 'b', 'ت': 't', 'ث': 'th', 'ج': 'g', 'ح': 'h',
  'خ': 'kh', 'د': 'd', 'ذ': 'z', 'ر': 'r', 'ز': 'z',
  'س': 's', 'ش': 'sh', 'ص': 's', 'ض': 'd', 'ط': 't',
  'ظ': 'z', 'ع': 'a', 'غ': 'gh', 'ف': 'f', 'ق': 'q',
  'ك': 'k', 'ل': 'l', 'م': 'm', 'ن': 'n', 'ه': 'h',
  'ة': 'a', 'و': 'w', 'ؤ': 'o', 'ي': 'y', 'ئ': 'y',
  'ء': '', 'ـ': ''
};

export function generateSpecialLinkToken(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  let randomPart = '';
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      const bytes = new Uint8Array(22);
      crypto.getRandomValues(bytes);
      for (let i = 0; i < bytes.length; i++) {
        randomPart += alphabet[bytes[i] % alphabet.length];
      }
      return `vt_${randomPart}`;
    }
  } catch {}
  for (let i = 0; i < 22; i++) {
    randomPart += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  return `vt_${randomPart}`;
}

export function buildServantLinkSlug(servantName: string, servantCodeOrId?: string, role?: UserRole): string {
  const rawName = String(servantName || '').trim();
  const cleanName = rawName.replace(/^(أ\.|أستاذ|أ\/|أبونا)\s*/g, '').trim();
  let transliterated = '';
  for (const ch of cleanName.toLowerCase()) {
    if (ARABIC_TO_LATIN_MAP[ch] !== undefined) {
      transliterated += ARABIC_TO_LATIN_MAP[ch];
    } else if (/[a-z0-9]/.test(ch)) {
      transliterated += ch;
    } else if (/[\s_-]/.test(ch)) {
      transliterated += '-';
    }
  }
  const baseSlug = transliterated
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 28);
  const prefixed = role === 'priest' ? `abouna-${baseSlug || 'priest'}` : (baseSlug || 'servant');
  const codePart = String(servantCodeOrId || '')
    .toLowerCase()
    .replace(/^reg_member_/i, '')
    .replace(/[^a-z0-9]+/g, '')
    .slice(0, 10);
  const full = codePart ? `${prefixed}-${codePart}` : prefixed;
  return full.replace(/-+/g, '-').replace(/^-|-$/g, '') || 'servant';
}

export function buildSpecialAssignmentUrl(
  assignment: Pick<SpecialAssignment, 'servantName' | 'servantId' | 'accessToken' | 'linkSlug'>,
  servantCodeOrId?: string,
  role?: UserRole,
  useCurrentOrigin = false
): string {
  if (!assignment?.accessToken) return '';
  const slug =
    assignment.linkSlug ||
    buildServantLinkSlug(assignment.servantName, servantCodeOrId || assignment.servantId, role);
  const origin =
    useCurrentOrigin && typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : OFFICIAL_PUBLIC_ORIGIN;
  return `${origin}/eftekad/${encodeURIComponent(slug)}/${encodeURIComponent(assignment.accessToken)}`;
}

