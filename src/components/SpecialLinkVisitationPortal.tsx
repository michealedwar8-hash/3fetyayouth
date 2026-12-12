import React, { useState, useEffect, useCallback, useRef } from 'react';
import { MeetingHolidayEntry, SpecialAssignment, UserRole, VisitationNote } from '../types';
import {
  storageService,
  resolveSafePhotoUrl,
  getCairoNowParts
} from '../services/storageService';
import {
  CLOUDFLARE_WORKER_URL,
  isSameOriginCloudflareWorkerHost,
  getBaseMemberId,
  isCloudflareRealtimeConnected,
  broadcastCloudflareRealtime
} from '../cloudflareDb';
import { buildRegularityFromLastDate } from '../utils/attendanceRegularity';
import { WhatsAppSelectorModal } from './WhatsAppSelectorModal';
import {
  HeartHandshake,
  Phone,
  MessageCircle,
  FileText,
  CheckSquare,
  Square,
  CheckCircle2,
  Clock,
  RefreshCw,
  ShieldAlert,
  Edit3,
  Save,
  X,
  UserCheck,
  MapPin,
  Link2
} from 'lucide-react';

interface SpecialLinkMember {
  id: string;
  uniqueCode: string;
  fullName: string;
  gender: 'male' | 'female';
  phone: string;
  whatsapp?: string;
  address?: string;
  photoUrl?: string;
  lastAttendedDate?: string | null;
}

interface SpecialLinkServantInfo {
  id: string;
  fullName: string;
  displayName: string;
  role: UserRole;
  gender: 'male' | 'female';
  isResponsibleLeader?: boolean;
}

interface SpecialLinkResponse {
  success: boolean;
  revoked?: boolean;
  code?: string;
  error?: string;
  assignment?: SpecialAssignment;
  servant?: SpecialLinkServantInfo;
  members?: SpecialLinkMember[];
  notesCountsByMember?: Record<string, number>;
  notesByMemberForLeader?: Record<string, VisitationNote[]>;
  meetingHolidays?: Record<string, MeetingHolidayEntry>;
  attendanceBenchmarkDate?: string;
}

interface SpecialLinkVisitationPortalProps {
  token: string;
}

export const SpecialLinkVisitationPortal: React.FC<SpecialLinkVisitationPortalProps> = ({ token }) => {
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [revokedError, setRevokedError] = useState<string | null>(null);
  const [assignment, setAssignment] = useState<SpecialAssignment | null>(null);
  const [servant, setServant] = useState<SpecialLinkServantInfo | null>(null);
  const [members, setMembers] = useState<SpecialLinkMember[]>([]);
  const [notesCountsByMember, setNotesCountsByMember] = useState<Record<string, number>>({});
  const [notesByMemberForLeader, setNotesByMemberForLeader] = useState<Record<string, VisitationNote[]>>({});
  const [meetingHolidays, setMeetingHolidays] = useState<Record<string, MeetingHolidayEntry>>({});
  const [attendanceBenchmarkDate, setAttendanceBenchmarkDate] = useState<string>(() => {
    const c = getCairoNowParts();
    return `${c.year}-${String(c.month).padStart(2, '0')}-${String(c.day).padStart(2, '0')}`;
  });

  const [togglingMemberId, setTogglingMemberId] = useState<string | null>(null);
  const [whatsAppModalData, setWhatsAppModalData] = useState<{ phone: string; name: string } | null>(null);
  const [selectedNoteMember, setSelectedNoteMember] = useState<SpecialLinkMember | null>(null);
  const [newNoteText, setNewNoteText] = useState('');
  const [isSavingNote, setIsSavingNote] = useState(false);
  const [noteSaveSuccess, setNoteSaveSuccess] = useState(false);
  const [actionErrorToast, setActionErrorToast] = useState<string | null>(null);

  const apiBaseRef = useRef<string>('');
  const hasLoadedSuccessRef = useRef<boolean>(false);
  const fetchSeqRef = useRef<number>(0);
  const lastLocalMutationAtRef = useRef<number>(0);
  const pendingToggleMapRef = useRef<
    Map<string, { desired: boolean; until: number; visitedBy: string; visitedAt: string }>
  >(new Map());

  const mergePendingTogglesOntoAssignment = useCallback((rawAsgn: SpecialAssignment | null): SpecialAssignment | null => {
    if (!rawAsgn) return null;
    const now = Date.now();
    const map = pendingToggleMapRef.current;
    for (const [key, entry] of Array.from(map.entries())) {
      if (now >= entry.until) {
        map.delete(key);
      }
    }
    if (map.size === 0) return rawAsgn;

    const compSet = new Set<string>(Array.isArray(rawAsgn.completedMemberIds) ? rawAsgn.completedMemberIds : []);
    const details = { ...(rawAsgn.completedDetails || {}) };

    for (const [mid, entry] of Array.from(map.entries())) {
      const mBase = getBaseMemberId(mid);
      const mBare = mBase.replace(/^reg_member_/, '');
      const matches = (cid: string) => {
        const cb = getBaseMemberId(cid);
        return cid === mid || cb === mBase || (mBare !== '' && cb.replace(/^reg_member_/, '') === mBare);
      };
      for (const cid of Array.from(compSet)) {
        if (matches(cid)) compSet.delete(cid);
      }
      for (const k of Object.keys(details)) {
        if (matches(k)) delete details[k];
      }
      if (entry.desired) {
        compSet.add(mid);
        details[mid] = { visitedBy: entry.visitedBy, visitedAt: entry.visitedAt };
      }
    }

    return {
      ...rawAsgn,
      completedMemberIds: Array.from(compSet),
      completedDetails: details
    };
  }, []);

  const applyPayload = useCallback((data: SpecialLinkResponse) => {
    setRevokedError(null);
    setAssignment(mergePendingTogglesOntoAssignment(data.assignment || null));
    setServant(data.servant || null);
    setMembers(Array.isArray(data.members) ? data.members : []);
    setNotesCountsByMember(data.notesCountsByMember || {});
    setNotesByMemberForLeader(data.notesByMemberForLeader || {});
    if (data.meetingHolidays && typeof data.meetingHolidays === 'object') {
      setMeetingHolidays(data.meetingHolidays);
    }
    if (data.attendanceBenchmarkDate && /^\d{4}-\d{2}-\d{2}$/.test(data.attendanceBenchmarkDate)) {
      setAttendanceBenchmarkDate(data.attendanceBenchmarkDate);
    }
    hasLoadedSuccessRef.current = true;
  }, [mergePendingTogglesOntoAssignment]);

  const triggerRevoked = useCallback((msg?: string) => {
    setAssignment(null);
    setServant(null);
    setMembers([]);
    setSelectedNoteMember(null);
    setWhatsAppModalData(null);
    setRevokedError(
      msg || 'تم إلغاء هذا التكليف أو تغييره برابط جديد ولم تعد هذه الصفحة متاحة.'
    );
  }, []);

  const fetchSpecialLinkData = useCallback(async (showSpinner = false) => {
    const cleanToken = String(token || '').trim();
    if (!cleanToken) {
      triggerRevoked('رابط التكليف غير صالح.');
      setIsLoading(false);
      return;
    }

    const mySeq = ++fetchSeqRef.current;
    if (showSpinner) setIsRefreshing(true);

    const encodedToken = encodeURIComponent(cleanToken);
    const cacheBuster = `t=${Date.now()}`;
    const sameOriginUrl = `/api/special-link/${encodedToken}?${cacheBuster}`;
    const workerUrl = `${CLOUDFLARE_WORKER_URL}/api/special-link/${encodedToken}?${cacheBuster}`;

    const attemptFetch = async (url: string): Promise<{ status: number; data: SpecialLinkResponse | null; networkError: boolean }> => {
      try {
        const res = await fetch(url, {
          method: 'GET',
          cache: 'no-store',
          headers: { 'Cache-Control': 'no-cache, no-store' }
        });
        const data = (await res.json().catch(() => null)) as SpecialLinkResponse | null;
        return { status: res.status, data, networkError: false };
      } catch {
        return { status: 0, data: null, networkError: true };
      }
    };

    try {
      const preferredBase = apiBaseRef.current;
      const primaryUrl = preferredBase
        ? `${preferredBase}/api/special-link/${encodedToken}?${cacheBuster}`
        : sameOriginUrl;
      let res = await attemptFetch(primaryUrl);

      if (
        !isSameOriginCloudflareWorkerHost() &&
        !preferredBase &&
        !hasLoadedSuccessRef.current &&
        (res.networkError || res.status >= 500 || (res.status === 404 && res.data?.code === 'ASSIGNMENT_NOT_FOUND'))
      ) {
        const fallback = await attemptFetch(workerUrl);
        if (fallback.status === 200 && fallback.data?.success) {
          apiBaseRef.current = CLOUDFLARE_WORKER_URL;
          res = fallback;
        }
      }

      // Discard stale GET responses if a newer local toggle/note mutation or newer fetch occurred while in flight
      if (mySeq !== fetchSeqRef.current) {
        return;
      }

      if (res.status === 200 && res.data?.success && res.data.assignment) {
        applyPayload(res.data);
      } else if (res.data?.revoked || res.status === 404 || res.status === 403) {
        triggerRevoked(res.data?.error);
      } else if (!hasLoadedSuccessRef.current) {
        triggerRevoked('تعذر التحقق من رابط التكليف في الوقت الحالي. يرجى التأكد من الرابط والمحاولة مرة أخرى.');
      }
    } finally {
      setIsLoading(false);
      setIsRefreshing(false);
    }
  }, [token, applyPayload, triggerRevoked]);

  const isFetchingLinkRef = useRef<boolean>(false);
  const lastLinkFetchAtRef = useRef<number>(0);

  const safeFetchSpecialLink = useCallback(async (isManualRefresh = false) => {
    if (isFetchingLinkRef.current) return;
    if (!isManualRefresh && Date.now() - lastLocalMutationAtRef.current < 3500) return;
    isFetchingLinkRef.current = true;
    lastLinkFetchAtRef.current = Date.now();
    try {
      await fetchSpecialLinkData(isManualRefresh);
    } finally {
      isFetchingLinkRef.current = false;
    }
  }, [fetchSpecialLinkData]);

  useEffect(() => {
    hasLoadedSuccessRef.current = false;
    apiBaseRef.current = '';
    pendingToggleMapRef.current.clear();
    setIsLoading(true);
    safeFetchSpecialLink(true);

    let disposed = false;
    let pollTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleNext = () => {
      if (disposed) return;
      const delayMs = isCloudflareRealtimeConnected() ? 10000 : 5000;
      pollTimer = setTimeout(() => {
        if (disposed) return;
        if (typeof document === 'undefined' || document.visibilityState === 'visible') {
          safeFetchSpecialLink(false);
        }
        scheduleNext();
      }, delayMs);
    };
    scheduleNext();

    const handleWake = () => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        if (Date.now() - lastLinkFetchAtRef.current >= 1500 && Date.now() - lastLocalMutationAtRef.current >= 3500) {
          safeFetchSpecialLink(false);
        }
      }
    };

    const unsubStorage = storageService.subscribe(() => {
      if (Date.now() - lastLinkFetchAtRef.current >= 1800 && Date.now() - lastLocalMutationAtRef.current >= 3500) {
        safeFetchSpecialLink(false);
      }
    });

    window.addEventListener('focus', handleWake);
    document.addEventListener('visibilitychange', handleWake);

    return () => {
      disposed = true;
      if (pollTimer) clearTimeout(pollTimer);
      unsubStorage();
      window.removeEventListener('focus', handleWake);
      document.removeEventListener('visibilitychange', handleWake);
    };
  }, [safeFetchSpecialLink]);

  const showTempToast = (msg: string) => {
    setActionErrorToast(msg);
    setTimeout(() => {
      setActionErrorToast((prev) => (prev === msg ? null : prev));
    }, 4000);
  };

  const handleToggleCompleted = async (memberId: string) => {
    if (!assignment || togglingMemberId) return;
    setTogglingMemberId(memberId);

    const prevAssignment = assignment;
    const actorServant = servant?.displayName || servant?.fullName || assignment.servantName || 'خادم';
    const nowTs = Date.now();
    const nowIso = new Date(nowTs).toISOString();

    const mBase = getBaseMemberId(memberId);
    const mBare = mBase.replace(/^reg_member_/, '');
    const matchesMember = (cid: string) => {
      const cb = getBaseMemberId(cid);
      return cid === memberId || cb === mBase || (mBare !== '' && cb.replace(/^reg_member_/, '') === mBare);
    };

    const curSet = new Set<string>(assignment.completedMemberIds || []);
    const nextDetails = { ...(assignment.completedDetails || {}) };
    const currentlyCompleted = Array.from(curSet).some(matchesMember);
    const nextCompleted = !currentlyCompleted;

    for (const cid of Array.from(curSet)) {
      if (matchesMember(cid)) curSet.delete(cid);
    }
    for (const k of Object.keys(nextDetails)) {
      if (matchesMember(k)) delete nextDetails[k];
    }
    if (nextCompleted) {
      curSet.add(memberId);
      nextDetails[memberId] = { visitedBy: actorServant, visitedAt: nowIso };
    }

    // Invalidate any in-flight GET poll and protect this member's state from stale overwrites
    fetchSeqRef.current += 1;
    lastLocalMutationAtRef.current = nowTs;
    pendingToggleMapRef.current.set(memberId, {
      desired: nextCompleted,
      until: nowTs + 10000,
      visitedBy: actorServant,
      visitedAt: nowIso
    });

    setAssignment({
      ...assignment,
      completedMemberIds: Array.from(curSet),
      completedDetails: nextDetails
    });

    const encodedToken = encodeURIComponent(token.trim());
    const primaryUrl = `${apiBaseRef.current}/api/special-link/${encodedToken}/toggle-completed`;
    const payloadJson = JSON.stringify({ memberId, completed: nextCompleted });

    try {
      const res = await fetch(primaryUrl, {
        method: 'POST',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache, no-store' },
        body: payloadJson
      });
      const data = await res.json().catch(() => null);
      if (res.status === 404 || res.status === 403 || data?.revoked) {
        pendingToggleMapRef.current.delete(memberId);
        triggerRevoked(data?.error);
        return;
      }
      if (!res.ok || !data?.success) {
        pendingToggleMapRef.current.delete(memberId);
        setAssignment(prevAssignment);
        showTempToast(data?.error || 'تعذر حفظ حالة الافتقاد، حاول مرة أخرى.');
        return;
      }

      const confirmedCompleted = typeof data.isCompleted === 'boolean' ? data.isCompleted : nextCompleted;
      const confirmedAt = Date.now();
      lastLocalMutationAtRef.current = confirmedAt;
      pendingToggleMapRef.current.set(memberId, {
        desired: confirmedCompleted,
        until: confirmedAt + 4000,
        visitedBy: actorServant,
        visitedAt: nowIso
      });

      if (data.assignment) {
        setAssignment(mergePendingTogglesOntoAssignment(data.assignment));
      }

      // Belt-and-suspenders instant realtime push on top of Worker's awaited rpcBroadcast
      if (Array.isArray(data.assignments)) {
        try {
          broadcastCloudflareRealtime({
            type: 'assignments_live_sync',
            source: 'special_link',
            assignments: data.assignments,
            specialVisitedMembers: data.specialVisitedMembers || {},
            mode: data.mode || 'special',
            updatedAt: Number(data.updatedAt || confirmedAt),
            modeUpdatedAt: Number(data.modeUpdatedAt || confirmedAt),
            at: confirmedAt
          });
        } catch {}
      }

      if (!isSameOriginCloudflareWorkerHost() && apiBaseRef.current === '') {
        fetch(`${CLOUDFLARE_WORKER_URL}/api/special-link/${encodedToken}/toggle-completed`, {
          method: 'POST',
          cache: 'no-store',
          headers: { 'Content-Type': 'application/json' },
          body: payloadJson
        }).catch(() => {});
      }
    } catch {
      pendingToggleMapRef.current.delete(memberId);
      setAssignment(prevAssignment);
      showTempToast('تعذر الاتصال بالخادم، تأكد من اتصال الإنترنت.');
    } finally {
      setTogglingMemberId(null);
    }
  };

  const handleSaveNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedNoteMember || !newNoteText.trim() || isSavingNote) return;

    const noteContent = newNoteText.trim();
    const noteId = `vnote_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    setIsSavingNote(true);
    fetchSeqRef.current += 1;
    lastLocalMutationAtRef.current = Date.now();

    const encodedToken = encodeURIComponent(token.trim());
    const primaryUrl = `${apiBaseRef.current}/api/special-link/${encodedToken}/notes`;
    const notePayloadJson = JSON.stringify({
      memberId: selectedNoteMember.id,
      notes: noteContent,
      noteId
    });

    try {
      const res = await fetch(primaryUrl, {
        method: 'POST',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache, no-store' },
        body: notePayloadJson
      });
      const data = await res.json().catch(() => null);
      if (res.status === 404 || res.status === 403 || data?.revoked) {
        triggerRevoked(data?.error);
        return;
      }
      if (!res.ok || !data?.success) {
        showTempToast(data?.error || 'تعذر حفظ الملاحظة، حاول مرة أخرى.');
        return;
      }

      lastLocalMutationAtRef.current = Date.now();
      setNotesCountsByMember((prev) => ({
        ...prev,
        [selectedNoteMember.id]:
          typeof data.notesCount === 'number'
            ? data.notesCount
            : (prev[selectedNoteMember.id] || 0) + 1
      }));
      if (Array.isArray(data.leaderNotes)) {
        setNotesByMemberForLeader((prev) => ({
          ...prev,
          [selectedNoteMember.id]: data.leaderNotes
        }));
      }

      // Belt-and-suspenders instant realtime push so leader dashboards update immediately
      if (Array.isArray(data.visitationNotes)) {
        try {
          broadcastCloudflareRealtime({
            type: 'visitation_notes_sync',
            source: 'special_link',
            targetMemberId: selectedNoteMember.id,
            visitationNotes: data.visitationNotes,
            deletedVisitationNoteIds: Array.isArray(data.deletedVisitationNoteIds) ? data.deletedVisitationNoteIds : [],
            at: Date.now()
          });
        } catch {}
      }

      setNewNoteText('');
      setNoteSaveSuccess(true);
      setTimeout(() => setNoteSaveSuccess(false), 4000);

      if (!isSameOriginCloudflareWorkerHost() && apiBaseRef.current === '') {
        fetch(`${CLOUDFLARE_WORKER_URL}/api/special-link/${encodedToken}/notes`, {
          method: 'POST',
          cache: 'no-store',
          headers: { 'Content-Type': 'application/json' },
          body: notePayloadJson
        }).catch(() => {});
      }
    } catch {
      showTempToast('تعذر الاتصال بالخادم لحفظ الملاحظة.');
    } finally {
      setIsSavingNote(false);
    }
  };

  const getTelLink = (phone: string) => {
    const cleanDigits = (phone || '').replace(/\D/g, '');
    return `tel:${cleanDigits.startsWith('+') ? cleanDigits : '+' + cleanDigits}`;
  };

  const formatVisitDate = (isoString?: string) => {
    if (!isoString) return '';
    try {
      const d = new Date(isoString);
      return `${d.toLocaleDateString('ar-EG', { day: 'numeric', month: 'numeric', year: 'numeric' })} ${d.toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' })}`;
    } catch {
      return '';
    }
  };

  if (isLoading) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4 font-['Cairo',sans-serif]" dir="rtl">
        <div className="bg-white rounded-3xl border border-slate-200 shadow-lg p-8 flex flex-col items-center gap-3 max-w-sm w-full text-center">
          <div className="w-12 h-12 rounded-2xl bg-emerald-50 border border-emerald-200 flex items-center justify-center">
            <div className="w-7 h-7 rounded-full border-4 border-emerald-200 border-t-emerald-600 animate-spin" />
          </div>
          <h1 className="text-base font-black text-slate-900">جاري تحميل تكليف الافتقاد الخاص</h1>
          <p className="text-xs text-slate-500">يتم التحقق من صلاحية الرابط ومزامنة قائمة المخدومين...</p>
        </div>
      </div>
    );
  }

  if (revokedError || !assignment || !servant) {
    return (
      <div className="min-h-screen bg-slate-950 flex items-center justify-center p-4 font-['Cairo',sans-serif]" dir="rtl">
        <div className="bg-white rounded-3xl border-2 border-red-200 shadow-2xl p-7 sm:p-9 max-w-md w-full text-center space-y-4">
          <div className="w-16 h-16 rounded-2xl bg-red-50 border border-red-200 text-red-600 flex items-center justify-center mx-auto">
            <ShieldAlert className="w-9 h-9" />
          </div>
          <div className="space-y-2">
            <span className="inline-block text-[11px] font-black bg-red-100 text-red-800 px-3 py-1 rounded-full border border-red-200">
              الرابط غير متاح (404)
            </span>
            <h1 className="text-xl font-black text-slate-900">
              عذراً، هذه الصفحة لم تعد تعمل
            </h1>
            <p className="text-xs sm:text-sm text-slate-600 leading-relaxed font-semibold">
              {revokedError || 'تم إلغاء هذا التكليف أو تعديله برابط جديد ولم يعد بإمكانك الوصول عبر هذا الرابط.'}
            </p>
          </div>
          <div className="bg-slate-50 rounded-2xl p-3.5 border border-slate-200 text-xs text-slate-600 font-bold leading-relaxed">
            للحصول على التكليف المحدث، يرجى مراجعة مسؤول المجتمع أو مدير المجتمع لإرسال الرابط الخاص الجديد لك.
          </div>
        </div>
      </div>
    );
  }

  const completedSet = new Set<string>();
  (assignment.completedMemberIds || []).forEach((cid) => {
    const base = getBaseMemberId(cid);
    completedSet.add(cid);
    if (base) completedSet.add(base);
    if (base) completedSet.add(base.replace(/^reg_member_/, ''));
  });

  const isMemberCompleted = (youthId: string) => {
    const base = getBaseMemberId(youthId);
    const bare = base.replace(/^reg_member_/, '');
    return completedSet.has(youthId) || completedSet.has(base) || completedSet.has(bare);
  };

  const completedCount = members.filter((m) => isMemberCompleted(m.id)).length;
  const progressPercent = members.length > 0 ? Math.round((completedCount / members.length) * 100) : 0;
  const diffDays = Math.ceil((new Date(assignment.endDate).getTime() - Date.now()) / (1000 * 60 * 60 * 24));
  const isExpired = diffDays <= 0;

  return (
    <div className="min-h-screen bg-slate-50 font-['Cairo',sans-serif] pb-12" dir="rtl">
      {/* Standalone Top Header Banner */}
      <header className="bg-gradient-to-l from-emerald-950 via-emerald-900 to-slate-950 text-white border-b border-emerald-800/70 shadow-lg">
        <div className="max-w-5xl mx-auto px-4 py-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-3.5">
            <div className="w-12 h-12 rounded-2xl bg-emerald-500/20 border border-emerald-400/40 text-emerald-300 flex items-center justify-center shrink-0">
              <HeartHandshake className="w-6 h-6" />
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-[11px] font-black bg-emerald-400/20 text-emerald-200 border border-emerald-400/30 px-2.5 py-0.5 rounded-full flex items-center gap-1">
                  <Link2 className="w-3 h-3" />
                  <span>صفحة تكليف الافتقاد الخاص المباشر</span>
                </span>
                <span className="text-[10px] font-mono bg-white/10 text-slate-200 px-2 py-0.5 rounded-full border border-white/15">
                  نسخة #{assignment.linkVersion || 1}
                </span>
              </div>
              <h1 className="text-lg sm:text-xl font-black text-white mt-1">
                تكليف الخادم: {servant.displayName}
              </h1>
              <p className="text-xs text-emerald-100/80">
                اجتماع الثلاثة فتية للشباب السوداني — كل ما تسجله هنا يُحفظ فوراً باسمك في حسابك وقاعدة بيانات الاجتماع.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => fetchSpecialLinkData(true)}
            disabled={isRefreshing}
            className="px-4 py-2.5 rounded-2xl bg-white/10 hover:bg-white/20 border border-white/20 text-white text-xs font-bold flex items-center justify-center gap-2 transition cursor-pointer shrink-0 disabled:opacity-60"
          >
            <RefreshCw className={`w-4 h-4 ${isRefreshing ? 'animate-spin' : ''}`} />
            <span>{isRefreshing ? 'جاري التحديث...' : 'تحديث الحالة'}</span>
          </button>
        </div>
      </header>

      <main className="max-w-5xl mx-auto px-4 mt-6 space-y-5">
        {/* Assignment Progress Summary Card */}
        <section className="bg-white rounded-3xl p-5 border border-emerald-200/80 shadow-xs space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="space-y-1.5">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-xs bg-emerald-50 text-emerald-900 border border-emerald-200 px-3 py-1 rounded-full font-black flex items-center gap-1.5">
                  <UserCheck className="w-3.5 h-3.5 text-emerald-600" />
                  <span>المسؤول عن التنفيذ: {servant.displayName}</span>
                </span>
                {isExpired ? (
                  <span className="text-xs bg-red-100 text-red-700 font-bold px-2.5 py-1 rounded-full">
                    انتهت فترة التكليف المحددة
                  </span>
                ) : (
                  <span className="text-xs bg-blue-50 text-blue-800 border border-blue-200 font-bold px-2.5 py-1 rounded-full flex items-center gap-1">
                    <Clock className="w-3.5 h-3.5" />
                    <span>متبقي {diffDays} يوم ({assignment.periodDays} يوم إجمالاً)</span>
                  </span>
                )}
                <span className={`text-xs font-black px-3 py-1 rounded-full ${
                  completedCount === members.length && members.length > 0
                    ? 'bg-emerald-600 text-white'
                    : 'bg-purple-100 text-purple-900'
                }`}>
                  اكتمل {completedCount} من {members.length} ({progressPercent}%)
                </span>
              </div>
              <p className="text-xs text-slate-500">
                ينتهي التكليف بتاريخ: {new Date(assignment.endDate).toLocaleDateString('ar-EG')} — تواصل مع كل مخدوم وضع علامة الصح بعد افتقاده.
              </p>
            </div>
          </div>

          <div className="w-full bg-slate-100 rounded-full h-2.5 overflow-hidden">
            <div
              className="bg-emerald-500 h-2.5 rounded-full transition-all duration-300"
              style={{ width: `${progressPercent}%` }}
            />
          </div>
        </section>

        {/* Assigned Members Grid */}
        {members.length === 0 ? (
          <div className="bg-white rounded-3xl p-10 text-center border border-slate-200 text-slate-500 text-sm font-bold">
            لا يوجد مخدومون نشطون مدرجون في هذا التكليف حالياً.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {members.map((youth) => {
              const isCompleted = isMemberCompleted(youth.id);
              const detail =
                assignment.completedDetails?.[youth.id] ||
                assignment.completedDetails?.[getBaseMemberId(youth.id)];
              const photoSrc = resolveSafePhotoUrl(youth.photoUrl, youth.id);
              const notesCount = notesCountsByMember[youth.id] || 0;
              const isBusy = togglingMemberId === youth.id;

              return (
                <div
                  key={youth.id}
                  className={`p-4 rounded-3xl border transition duration-200 flex flex-col justify-between gap-4 shadow-xs ${
                    isCompleted
                      ? 'bg-emerald-50/70 border-emerald-300 ring-2 ring-emerald-500/20'
                      : 'bg-white border-slate-200 hover:shadow-md'
                  }`}
                >
                  <div className="space-y-3">
                    <div className="flex items-start gap-3">
                      <div className="w-13 h-15 rounded-2xl overflow-hidden bg-slate-100 shrink-0 border border-slate-200 flex items-center justify-center">
                        {photoSrc ? (
                          <img src={photoSrc} alt="" className="w-full h-full object-cover" />
                        ) : (
                          <span className="text-sm font-black text-slate-400">
                            {(youth.fullName || '?').charAt(0)}
                          </span>
                        )}
                      </div>

                      <div className="flex-1 min-w-0">
                        <div className="flex items-center justify-between gap-1.5 flex-wrap">
                          <span className="font-mono text-[10px] bg-slate-100 border border-slate-200 text-slate-600 px-1.5 py-0.5 rounded-md font-bold">
                            {youth.uniqueCode || '—'}
                          </span>
                          {isCompleted && (
                            <span className="text-[10px] bg-emerald-100 text-emerald-800 font-black px-2 py-0.5 rounded-full border border-emerald-300">
                              تم الافتقاد ✓
                            </span>
                          )}
                        </div>

                        {isCompleted ? (
                          <del
                            className="text-sm font-black text-slate-500 block mt-1 truncate"
                            style={{
                              textDecoration: 'line-through',
                              textDecorationColor: '#059669',
                              textDecorationThickness: '2.5px'
                            }}
                          >
                            {youth.fullName}
                          </del>
                        ) : (
                          <h2 className="text-sm font-black text-slate-900 mt-1 truncate">
                            {youth.fullName}
                          </h2>
                        )}

                        {(() => {
                          const reg = buildRegularityFromLastDate(
                            youth.lastAttendedDate,
                            attendanceBenchmarkDate,
                            meetingHolidays
                          );
                          return (
                            <div className="mt-1">
                              <span
                                title={reg.tooltip}
                                className={`inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-md border whitespace-nowrap ${reg.badgeClass}`}
                              >
                                <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${reg.dotClass}`} />
                                <span>{reg.label}</span>
                              </span>
                            </div>
                          );
                        })()}

                        <p className="text-xs font-mono text-slate-600 mt-1" dir="ltr">
                          {youth.phone}
                        </p>

                        {youth.address && youth.address.trim() !== '' && (
                          <p className="text-[11px] text-slate-500 flex items-center gap-1 mt-1 truncate">
                            <MapPin className="w-3 h-3 text-slate-400 shrink-0" />
                            <span className="truncate">{youth.address}</span>
                          </p>
                        )}
                      </div>
                    </div>

                    {isCompleted && (
                      <div className="flex items-center gap-1.5 text-[11px] text-emerald-950 font-bold bg-emerald-100/90 border border-emerald-300 px-2.5 py-1.5 rounded-xl flex-wrap">
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                        <span>
                          تم الافتقاد بواسطة: <strong className="underline decoration-emerald-500">{detail?.visitedBy || servant.displayName}</strong>
                        </span>
                        {detail?.visitedAt && (
                          <span className="text-[10px] font-mono text-emerald-800">
                            ({formatVisitDate(detail.visitedAt)})
                          </span>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Card Actions */}
                  <div className="pt-3 border-t border-slate-200/70 flex items-center justify-between gap-2 flex-wrap">
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => handleToggleCompleted(youth.id)}
                      className={`px-3 py-1.5 rounded-xl border transition flex items-center gap-1.5 cursor-pointer text-xs font-black disabled:opacity-60 ${
                        isCompleted
                          ? 'bg-emerald-600 text-white border-emerald-600 shadow-xs'
                          : 'bg-slate-50 text-slate-700 border-slate-300 hover:border-emerald-500 hover:text-emerald-700'
                      }`}
                    >
                      {isCompleted ? (
                        <>
                          <CheckSquare className="w-4 h-4 text-white shrink-0" />
                          <span>تم الافتقاد ✓</span>
                        </>
                      ) : (
                        <>
                          <Square className="w-4 h-4 text-slate-400 shrink-0" />
                          <span>مربع التصحيح</span>
                        </>
                      )}
                    </button>

                    <div className="flex items-center gap-1.5">
                      <a
                        href={getTelLink(youth.phone)}
                        className="p-2 rounded-xl bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 transition flex items-center gap-1 font-bold text-xs"
                        title="اتصال هاتفي مباشر"
                      >
                        <Phone className="w-3.5 h-3.5" />
                        <span>اتصال</span>
                      </a>

                      <button
                        type="button"
                        onClick={() =>
                          setWhatsAppModalData({
                            phone: youth.whatsapp || youth.phone,
                            name: youth.fullName
                          })
                        }
                        className="p-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white transition flex items-center gap-1 font-bold text-xs cursor-pointer"
                        title="محادثة واتساب"
                      >
                        <MessageCircle className="w-3.5 h-3.5" />
                        <span>واتساب</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setSelectedNoteMember(youth);
                          setNewNoteText('');
                          setNoteSaveSuccess(false);
                        }}
                        className="p-2 rounded-xl bg-purple-100 hover:bg-purple-200 text-purple-800 border border-purple-200 transition flex items-center gap-1 font-bold text-xs cursor-pointer"
                        title="ملاحظات رعوية 🔒"
                      >
                        <FileText className="w-3.5 h-3.5" />
                        <span>ملاحظات 🔒</span>
                        {notesCount > 0 && (
                          <span className="bg-purple-700 text-white font-mono text-[10px] px-1.5 rounded-full">
                            {notesCount}
                          </span>
                        )}
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </main>

      {/* Pastoral Notes Modal */}
      {selectedNoteMember && (
        <div className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 overflow-y-auto">
          <div className="bg-white rounded-3xl max-w-lg w-full p-5 sm:p-6 shadow-2xl border border-slate-200 my-auto space-y-4 max-h-[92vh] overflow-y-auto text-right">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div>
                <h3 className="text-base font-black text-slate-900">
                  ملاحظات حالة: {selectedNoteMember.fullName}
                </h3>
                <p className="text-xs text-slate-500 font-mono mt-0.5" dir="ltr">
                  {selectedNoteMember.phone}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedNoteMember(null)}
                className="w-8 h-8 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-500 flex items-center justify-center cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveNote} className="space-y-3 bg-purple-50/50 p-4 rounded-2xl border border-purple-100">
              <div className="flex items-center justify-between flex-wrap gap-1.5">
                <label className="text-xs font-black text-purple-950 flex items-center gap-1.5">
                  <Edit3 className="w-3.5 h-3.5 text-purple-700" />
                  <span>تدوين ملاحظة:</span>
                </label>
                <span className="text-[10px] bg-purple-100 text-purple-800 font-bold px-2.5 py-0.5 rounded-full">
                  تُسجل باسم: {servant.displayName}
                </span>
              </div>

              <textarea
                required
                rows={3}
                placeholder="اكتب تفاصيل الافتقاد أو حالة المخدوم هنا..."
                value={newNoteText}
                onChange={(e) => setNewNoteText(e.target.value)}
                className="w-full rounded-xl border border-purple-200 bg-white p-3 text-xs text-slate-900 placeholder:text-slate-400 focus:outline-hidden focus:ring-2 focus:ring-purple-500/20"
              />

              {noteSaveSuccess && (
                <div className="p-2.5 rounded-xl bg-emerald-100 border border-emerald-300 text-emerald-900 text-xs font-bold flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                  <span>تم حفظ الملاحظة باسمك بنجاح ومزامنتها مع قاعدة بيانات الاجتماع.</span>
                </div>
              )}

              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={!newNoteText.trim() || isSavingNote}
                  className="px-4 py-2 rounded-xl bg-purple-700 hover:bg-purple-800 text-white font-black text-xs transition shadow-sm flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>{isSavingNote ? 'جاري الحفظ...' : 'حفظ الملاحظة'}</span>
                </button>
              </div>
            </form>

            {/* Recorded Notes Count (details visible strictly to responsible leaders only) */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <h4 className="text-xs font-black text-slate-800 flex items-center gap-1.5">
                  <span>الملاحظات المسجلة</span>
                  <span className="font-mono text-purple-700 font-black">
                    ({notesCountsByMember[selectedNoteMember.id] || 0})
                  </span>
                </h4>
              </div>

              {servant.isResponsibleLeader && (
                <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
                  {(notesByMemberForLeader[selectedNoteMember.id] || []).length === 0 ? (
                    <p className="text-xs text-slate-400 text-center py-3">
                      لا توجد ملاحظات سابقة لهذا المخدوم بعد.
                    </p>
                  ) : (
                    (notesByMemberForLeader[selectedNoteMember.id] || []).map((note) => (
                      <div key={note.id} className="bg-slate-50 p-3 rounded-2xl border border-slate-200/80 space-y-1">
                        <div className="flex items-center justify-between text-[11px] text-slate-500">
                          <span className="font-bold text-slate-800">{note.authorName}</span>
                          <span className="font-mono text-slate-400">
                            {new Date(note.createdAt).toLocaleDateString('ar-EG', {
                              month: 'numeric',
                              day: 'numeric',
                              hour: '2-digit',
                              minute: '2-digit'
                            })}
                          </span>
                        </div>
                        <p className="text-xs text-slate-700 font-medium whitespace-pre-wrap">{note.notes}</p>
                      </div>
                    ))
                  )}
                </div>
              )}
            </div>

            <div className="pt-2 border-t border-slate-100 flex justify-end">
              <button
                type="button"
                onClick={() => setSelectedNoteMember(null)}
                className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold cursor-pointer"
              >
                إغلاق
              </button>
            </div>
          </div>
        </div>
      )}

      {/* WhatsApp App Selector Modal */}
      {whatsAppModalData && (
        <WhatsAppSelectorModal
          isOpen={true}
          onClose={() => setWhatsAppModalData(null)}
          phoneNumber={whatsAppModalData.phone}
          recipientName={whatsAppModalData.name}
          defaultMessage={`سلام ونعمة يا ${whatsAppModalData.name.split(' ')[0]} 🕊️❤️ معاك ${servant.displayName} من اجتماع الثلاثة فتية للشباب السوداني، حبيت أطمن عليك وأفتقدك.`}
        />
      )}

      {actionErrorToast && (
        <div className="fixed bottom-5 left-1/2 -translate-x-1/2 z-50 bg-red-600 text-white px-4 py-2.5 rounded-2xl shadow-xl text-xs font-bold">
          {actionErrorToast}
        </div>
      )}
    </div>
  );
};
