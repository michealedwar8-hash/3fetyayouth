import { AttendanceRecord, MeetingHolidayEntry, Registrant } from '../types';
import {
  calculateAbsenceWithHolidays,
  getCairoNowParts,
  normalizeArabicNameForComparison
} from '../services/storageService';
import { getBaseMemberId } from '../cloudflareDb';

export type AttendanceRegularityStatus =
  | 'regular'
  | 'absent_1w'
  | 'absent_2w'
  | 'absent_3w'
  | 'absent_month_plus'
  | 'never_attended';

export interface MemberAttendanceRegularity {
  status: AttendanceRegularityStatus;
  label: string;
  tooltip: string;
  weeksAbsent: number;
  daysAbsent: number;
  hasAttendedBefore: boolean;
  lastAttendedDate: string | null;
  badgeClass: string;
  selectedBadgeClass: string;
  dotClass: string;
}

function normalizeDateKey(input: unknown): string {
  if (!input) return '';
  if (typeof input === 'number') {
    const d = new Date(input);
    return isNaN(d.getTime()) ? '' : d.toISOString().split('T')[0];
  }
  const str = String(input).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(str)) {
    return str.slice(0, 10);
  }
  const parsed = new Date(str);
  return isNaN(parsed.getTime()) ? '' : parsed.toISOString().split('T')[0];
}

function formatDateAr(dateStr: string): string {
  if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return dateStr;
  try {
    const [y, m, d] = dateStr.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d, 12, 0, 0)).toLocaleDateString('ar-EG', {
      day: 'numeric',
      month: 'numeric',
      year: 'numeric',
      timeZone: 'UTC'
    });
  } catch {
    return dateStr;
  }
}

export function getEffectiveRegularityBenchmarkDate(
  attendanceRecords: AttendanceRecord[],
  meetingHolidays?: Record<string, MeetingHolidayEntry> | null,
  isAttendanceSessionActive = false
): string {
  const cairo = getCairoNowParts();
  const cairoTodayStr = `${cairo.year}-${String(cairo.month).padStart(2, '0')}-${String(cairo.day).padStart(2, '0')}`;
  const dt = new Date(Date.UTC(cairo.year, cairo.month - 1, cairo.day, 12, 0, 0));
  const isFriday = dt.getUTCDay() === 5;

  // If today is Friday and the meeting hasn't started yet (no attendance records today and session inactive
  // and today isn't marked as a holiday), benchmark against yesterday so regular members from last Friday
  // stay "منتظم" until today's meeting actually begins.
  if (isFriday && !isAttendanceSessionActive && !(meetingHolidays && meetingHolidays[cairoTodayStr])) {
    const hasAnyAttendanceToday = attendanceRecords.some((r) => {
      if (!r) return false;
      const dk = normalizeDateKey(r.date || r.timestamp);
      return dk === cairoTodayStr;
    });
    if (!hasAnyAttendanceToday) {
      dt.setUTCDate(dt.getUTCDate() - 1);
      return dt.toISOString().split('T')[0];
    }
  }

  return cairoTodayStr;
}

export function buildRegularityFromLastDate(
  lastAttendedDate: string | null | undefined,
  benchmarkDateStr: string,
  meetingHolidays?: Record<string, MeetingHolidayEntry> | null
): MemberAttendanceRegularity {
  const cleanLast = normalizeDateKey(lastAttendedDate);

  if (!cleanLast) {
    return {
      status: 'never_attended',
      label: 'لم يحضر بعد',
      tooltip: 'لا يوجد سجل حضور سابق لهذا المخدوم في الاجتماع',
      weeksAbsent: 0,
      daysAbsent: 0,
      hasAttendedBefore: false,
      lastAttendedDate: null,
      badgeClass: 'bg-slate-100 text-slate-600 border-slate-300/80',
      selectedBadgeClass: 'bg-white/15 text-slate-100 border-white/30',
      dotClass: 'bg-slate-400'
    };
  }

  const calc = calculateAbsenceWithHolidays(cleanLast, benchmarkDateStr, meetingHolidays);
  const weeks = calc.weeksAbsent;
  const days = calc.daysAbsent;
  const formattedLast = formatDateAr(cleanLast);
  const holidaySuffix =
    calc.excludedHolidayWeeks > 0
      ? ` (تم استثناء ${calc.excludedHolidayWeeks} ${calc.excludedHolidayWeeks === 1 ? 'إجازة' : 'إجازات'})`
      : '';

  if (weeks <= 0) {
    return {
      status: 'regular',
      label: 'منتظم',
      tooltip: `منتظم في الاجتماع — آخر حضور: ${formattedLast}${holidaySuffix}`,
      weeksAbsent: 0,
      daysAbsent: days,
      hasAttendedBefore: true,
      lastAttendedDate: cleanLast,
      badgeClass: 'bg-emerald-50 text-emerald-800 border-emerald-300/90',
      selectedBadgeClass: 'bg-emerald-400/25 text-emerald-50 border-emerald-300/60',
      dotClass: 'bg-emerald-500'
    };
  }

  if (weeks === 1) {
    return {
      status: 'absent_1w',
      label: 'غائب منذ أسبوع',
      tooltip: `غائب منذ أسبوع — آخر حضور: ${formattedLast}${holidaySuffix}`,
      weeksAbsent: 1,
      daysAbsent: days,
      hasAttendedBefore: true,
      lastAttendedDate: cleanLast,
      badgeClass: 'bg-amber-50 text-amber-800 border-amber-300/90',
      selectedBadgeClass: 'bg-amber-400/25 text-amber-50 border-amber-300/60',
      dotClass: 'bg-amber-500'
    };
  }

  if (weeks === 2) {
    return {
      status: 'absent_2w',
      label: 'غائب منذ أسبوعين',
      tooltip: `غائب منذ أسبوعين — آخر حضور: ${formattedLast}${holidaySuffix}`,
      weeksAbsent: 2,
      daysAbsent: days,
      hasAttendedBefore: true,
      lastAttendedDate: cleanLast,
      badgeClass: 'bg-orange-50 text-orange-800 border-orange-300/90',
      selectedBadgeClass: 'bg-orange-400/25 text-orange-50 border-orange-300/60',
      dotClass: 'bg-orange-500'
    };
  }

  if (weeks === 3) {
    return {
      status: 'absent_3w',
      label: 'غائب منذ 3 أسابيع',
      tooltip: `غائب منذ 3 أسابيع — آخر حضور: ${formattedLast}${holidaySuffix}`,
      weeksAbsent: 3,
      daysAbsent: days,
      hasAttendedBefore: true,
      lastAttendedDate: cleanLast,
      badgeClass: 'bg-rose-50 text-rose-800 border-rose-300/90',
      selectedBadgeClass: 'bg-rose-400/25 text-rose-50 border-rose-300/60',
      dotClass: 'bg-rose-500'
    };
  }

  // 4+ weeks => month / months / year
  let label = 'غائب منذ شهر';
  if (weeks >= 52) {
    const years = Math.floor(weeks / 52);
    label = years === 1 ? 'غائب منذ سنة' : years === 2 ? 'غائب منذ سنتين' : `غائب منذ ${years} سنوات`;
  } else if (weeks >= 8) {
    const months = Math.min(11, Math.floor(weeks / 4));
    label = months === 2 ? 'غائب منذ شهرين' : months <= 10 ? `غائب منذ ${months} أشهر` : `غائب منذ ${months} شهراً`;
  }

  return {
    status: 'absent_month_plus',
    label,
    tooltip: `${label} (${weeks} أسبوع) — آخر حضور: ${formattedLast}${holidaySuffix}`,
    weeksAbsent: weeks,
    daysAbsent: days,
    hasAttendedBefore: true,
    lastAttendedDate: cleanLast,
    badgeClass: 'bg-red-100/85 text-red-900 border-red-300',
    selectedBadgeClass: 'bg-red-500/35 text-red-50 border-red-300/60',
    dotClass: 'bg-red-600'
  };
}

/**
 * O(N + R) memoizable map computing live, holiday-aware attendance regularity
 * for every registrant by exact ID, base ID, bare ID, uniqueCode, and normalized Arabic name.
 */
export function computeMemberAttendanceRegularityMap(
  registrants: Registrant[],
  attendanceRecords: AttendanceRecord[],
  meetingHolidays?: Record<string, MeetingHolidayEntry> | null,
  isAttendanceSessionActive = false
): Map<string, MemberAttendanceRegularity> {
  const result = new Map<string, MemberAttendanceRegularity>();
  const safeRecords = Array.isArray(attendanceRecords) ? attendanceRecords : [];
  const safeRegistrants = Array.isArray(registrants) ? registrants : [];

  const benchmarkDateStr = getEffectiveRegularityBenchmarkDate(
    safeRecords,
    meetingHolidays,
    isAttendanceSessionActive
  );

  const latestByKey = new Map<string, string>();
  const recordDateForKey = (key: string, dateStr: string) => {
    if (!key || !dateStr) return;
    const prev = latestByKey.get(key);
    if (!prev || dateStr > prev) {
      latestByKey.set(key, dateStr);
    }
  };

  for (let i = 0; i < safeRecords.length; i++) {
    const rec = safeRecords[i];
    if (!rec) continue;
    const dateStr = normalizeDateKey(rec.date || rec.timestamp);
    if (!dateStr) continue;

    const rawId = String(rec.registrantId || '').trim();
    if (rawId) {
      const base = getBaseMemberId(rawId);
      const bare = base.replace(/^reg_member_/, '');
      recordDateForKey(`id:${rawId}`, dateStr);
      if (base) recordDateForKey(`base:${base}`, dateStr);
      if (bare) recordDateForKey(`bare:${bare}`, dateStr);
    }

    const rawCode = String(rec.uniqueCode || '').trim().toUpperCase();
    if (rawCode) {
      recordDateForKey(`code:${rawCode}`, dateStr);
    }

    const rawName = String(rec.registrantName || '').trim();
    if (rawName && rawName !== 'مخدوم حاضر') {
      const normName = normalizeArabicNameForComparison(rawName);
      if (normName) {
        recordDateForKey(`name:${normName}`, dateStr);
      }
    }
  }

  for (let i = 0; i < safeRegistrants.length; i++) {
    const member = safeRegistrants[i];
    if (!member || !member.id) continue;

    const mid = String(member.id).trim();
    const base = getBaseMemberId(mid);
    const bare = base.replace(/^reg_member_/, '');
    const origId = String((member as unknown as { originalId?: string }).originalId || '').trim();
    const code = String(member.uniqueCode || '').trim().toUpperCase();
    const normName = member.fullName ? normalizeArabicNameForComparison(member.fullName) : '';

    let latestDate = '';
    const consider = (d?: string) => {
      if (d && (!latestDate || d > latestDate)) {
        latestDate = d;
      }
    };

    consider(latestByKey.get(`id:${mid}`));
    if (base) consider(latestByKey.get(`base:${base}`));
    if (bare) consider(latestByKey.get(`bare:${bare}`));
    if (origId) {
      consider(latestByKey.get(`id:${origId}`));
      const origBase = getBaseMemberId(origId);
      if (origBase) consider(latestByKey.get(`base:${origBase}`));
    }
    if (code) consider(latestByKey.get(`code:${code}`));
    if (normName) consider(latestByKey.get(`name:${normName}`));

    // Also inspect any direct attendance date arrays stored on the member record itself
    const memAny = member as unknown as {
      attendanceDates?: unknown[];
      presentDates?: unknown[];
      attendanceHistory?: unknown[];
    };
    const directArrays = [
      ...(Array.isArray(memAny.attendanceDates) ? memAny.attendanceDates : []),
      ...(Array.isArray(memAny.presentDates) ? memAny.presentDates : [])
    ];
    for (let j = 0; j < directArrays.length; j++) {
      const item = directArrays[j];
      const dk = typeof item === 'string'
        ? normalizeDateKey(item)
        : normalizeDateKey((item as { date?: unknown })?.date);
      consider(dk);
    }
    if (Array.isArray(memAny.attendanceHistory)) {
      for (let j = 0; j < memAny.attendanceHistory.length; j++) {
        const h = memAny.attendanceHistory[j] as string | { date?: unknown; present?: boolean };
        if (typeof h === 'string') {
          consider(normalizeDateKey(h));
        } else if (h && h.present !== false) {
          consider(normalizeDateKey(h.date));
        }
      }
    }

    const regularity = buildRegularityFromLastDate(latestDate || null, benchmarkDateStr, meetingHolidays);
    result.set(mid, regularity);
    if (base) result.set(base, regularity);
    if (bare) result.set(bare, regularity);
  }

  return result;
}
