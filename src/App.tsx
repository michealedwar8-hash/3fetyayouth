/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useMemo, useCallback, Suspense } from 'react';
import { MemberLogin } from './components/MemberLogin';
import { Registrant, AdminSession, Announcement, UserRole, getMemberGender } from './types';
import { ROLE_PERMISSIONS, storageService, notificationService, isPermanentCommunityOwner } from './services/storageService';
import { oneSignalService } from './services/oneSignalService';
import { formatRecipientNameWithTitle } from './utils/recipientNameFormatter';
import { lazyWithRetry } from './utils/lazyWithRetry';
import {
  clientToMasterPhotoAndDataShield,
  enforceNuclearStaleCacheReset,
  getBaseMemberId,
  invalidateCloudflareEdgeVersion,
  isCloudflareRealtimeConnected,
  isPollingFrozen,
  pingAndVerifyCloudflareRealtime,
  ultraNormalizeArabic
} from './cloudflareDb';
import { Crown, Edit3, ArrowRight, CheckCircle2, LayoutDashboard, User } from 'lucide-react';

const PENDING_EVENT_REGISTRATION_KEY = 'three_youths_pending_event_id';

const IMPERSONATION_ROLE_LABELS: Record<UserRole, string> = {
  community_owner: 'مسؤول المجتمع',
  community_manager: 'مدير مجتمع',
  priest: 'أبونا',
  meeting_secretary: 'أمين اجتماع',
  service_secretary: 'أمين خدمة',
  servant: 'خادم',
  member: 'مخدوم'
};

const WhatsAppPushToast = lazyWithRetry(() =>
  import('./components/WhatsAppPushToast').then(m => ({ default: m.WhatsAppPushToast }))
);
const AnnouncementModal = lazyWithRetry(() =>
  import('./components/AnnouncementModal').then(m => ({ default: m.AnnouncementModal }))
);
const RegistrationPortal = lazyWithRetry(() =>
  import('./components/RegistrationPortal').then(m => ({ default: m.RegistrationPortal }))
);
const MemberPortal = lazyWithRetry(() =>
  import('./components/MemberPortal').then(m => ({ default: m.MemberPortal }))
);
const AdminLogin = lazyWithRetry(() =>
  import('./components/AdminLogin').then(m => ({ default: m.AdminLogin }))
);
const AdminDashboard = lazyWithRetry(() =>
  import('./components/AdminDashboard').then(m => ({ default: m.AdminDashboard }))
);
const PublicEventRegistration = lazyWithRetry(() =>
  import('./components/PublicEventRegistration').then(m => ({ default: m.PublicEventRegistration }))
);
const OwnerTextEditor = lazyWithRetry(() =>
  import('./components/OwnerTextEditor').then(m => ({ default: m.OwnerTextEditor }))
);
const EditMemberModal = lazyWithRetry(() =>
  import('./components/EditMemberModal').then(m => ({ default: m.EditMemberModal }))
);
const SpecialLinkVisitationPortal = lazyWithRetry(() =>
  import('./components/SpecialLinkVisitationPortal').then(m => ({ default: m.SpecialLinkVisitationPortal }))
);

interface SpecialVisitationRouteParams {
  slug?: string;
  token: string;
}

function parseSpecialVisitationRoute(): SpecialVisitationRouteParams | null {
  try {
    if (typeof window === 'undefined') return null;
    const params = new URLSearchParams(window.location.search);
    const qToken = params.get('eftekad');
    if (qToken && qToken.trim()) {
      return { slug: params.get('s')?.trim() || undefined, token: qToken.trim() };
    }
    const twoPartMatch = window.location.pathname.match(/^\/eftekad\/([^/]+)\/([^/]+)\/?$/);
    if (twoPartMatch && twoPartMatch[2]) {
      return {
        slug: decodeURIComponent(twoPartMatch[1]),
        token: decodeURIComponent(twoPartMatch[2])
      };
    }
    const onePartMatch = window.location.pathname.match(/^\/eftekad\/([^/]+)\/?$/);
    if (onePartMatch && onePartMatch[1]) {
      return { token: decodeURIComponent(onePartMatch[1]) };
    }
    return null;
  } catch {
    return null;
  }
}

const PageSuspenseFallback = (
  <div className="min-h-screen flex items-center justify-center bg-slate-50 font-['Cairo',sans-serif]">
    <div className="flex flex-col items-center gap-3 text-slate-600">
      <div className="w-10 h-10 rounded-full border-4 border-emerald-200 border-t-emerald-600 animate-spin" />
      <span className="text-sm font-bold">جاري التحميل...</span>
    </div>
  </div>
);

const ADMIN_SESSION_STORAGE_KEY = 'three_youths_admin_session_v2';
const MEMBER_SESSION_STORAGE_KEY = 'three_youths_member_session_v2';

export default function App() {
  const [specialVisitationRoute, setSpecialVisitationRoute] = useState<SpecialVisitationRouteParams | null>(() =>
    parseSpecialVisitationRoute()
  );
  const [currentPage, setCurrentPage] = useState<
    'member_login' | 'register' | 'member_portal' | 'admin_login' | 'admin_dashboard' | 'event_register' | 'special_visitation_link'
  >(() => (parseSpecialVisitationRoute() ? 'special_visitation_link' : 'member_login'));
  const [activeEventRegistrationId, setActiveEventRegistrationId] = useState<string | null>(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      const evParam = params.get('eventRegister') || params.get('eventId');
      if (evParam && evParam.trim()) {
        return evParam.trim();
      }
      const pathMatch = window.location.pathname.match(/\/events\/([^/]+)\/register/);
      if (pathMatch && pathMatch[1]) {
        return decodeURIComponent(pathMatch[1]);
      }
      return null;
    } catch {
      return null;
    }
  });
  const [loggedInMember, setLoggedInMember] = useState<Registrant | null>(null);
  const [adminSession, setAdminSession] = useState<AdminSession | null>(null);
  const [impersonatedMemberId, setImpersonatedMemberId] = useState<string | null>(null);
  const [impersonatedFallbackMember, setImpersonatedFallbackMember] = useState<Registrant | null>(null);
  const [impersonatedViewMode, setImpersonatedViewMode] = useState<'role_default' | 'member_portal'>('role_default');
  const [impersonationTick, setImpersonationTick] = useState(0);
  const [isImpersonatedEditOpen, setIsImpersonatedEditOpen] = useState(false);
  const [impersonationToast, setImpersonationToast] = useState<string | null>(null);
  const [prefilledLoginName, setPrefilledLoginName] = useState<string>('');
  const [activePushAnnouncement, setActivePushAnnouncement] = useState<Announcement | null>(null);
  const [selectedModalAnnouncement, setSelectedModalAnnouncement] = useState<Announcement | null>(null);
  const [pendingQuizId, setPendingQuizId] = useState<string | null>(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      const qId = params.get('quizId');
      if (qId && qId.trim()) {
        sessionStorage.setItem('three_youths_pending_quiz_id', qId.trim());
        return qId.trim();
      }
      return sessionStorage.getItem('three_youths_pending_quiz_id');
    } catch {
      return null;
    }
  });

  // Hook 1: Startup initialization, deferred maintenance shield, and session restoration
  useEffect(() => {
    // 1. Defer heavy maintenance/migration shield until browser is idle so initial render is instant
    const runDeferredShield = () => {
      clientToMasterPhotoAndDataShield();
      enforceNuclearStaleCacheReset();
      storageService.migrateLocalPhotosToCloudflareD1().catch(() => {});
    };
    let idleTimer: ReturnType<typeof setTimeout> | null = null;
    if (typeof window !== 'undefined' && typeof (window as any).requestIdleCallback === 'function') {
      (window as any).requestIdleCallback(runDeferredShield, { timeout: 3500 });
    } else {
      idleTimer = setTimeout(runDeferredShield, 2500);
    }

    try {
      const isStandalone =
        (window.navigator as any).standalone === true ||
        (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
      if (isStandalone && 'caches' in window) {
        caches.keys().then(names => names.forEach(name => caches.delete(name))).catch(() => {});
      }
    } catch {}

    // Single deduplicated real-time init (non-blocking)
    storageService.initRealtimeSync();

    // Smart Phone Guard: If local list has <= 2 members (incomplete hydration), retry up to 5 times every 4s then stop
    let hydrationRetries = 0;
    const hydrationGuardTimer = setInterval(() => {
      if (isPollingFrozen()) return;
      if (storageService.getRegistrants().length <= 2 && hydrationRetries < 5) {
        hydrationRetries += 1;
        storageService.fetchLatestServerData(true).catch(() => {});
      } else {
        clearInterval(hydrationGuardTimer);
      }
    }, 4000);

    // Check URL parameters for direct link to registration or shared quiz
    const params = new URLSearchParams(window.location.search);
    const sharedQuizId = params.get('quizId');
    if (sharedQuizId && sharedQuizId.trim()) {
      try {
        sessionStorage.setItem('three_youths_pending_quiz_id', sharedQuizId.trim());
        setPendingQuizId(sharedQuizId.trim());
      } catch {}
    }

    const cleanupStartup = () => {
      if (idleTimer) clearTimeout(idleTimer);
      clearInterval(hydrationGuardTimer);
    };

    const directSpecialRoute = parseSpecialVisitationRoute();
    if (directSpecialRoute?.token) {
      setSpecialVisitationRoute(directSpecialRoute);
      setCurrentPage('special_visitation_link');
      return cleanupStartup;
    }

    if (params.get('view') === 'register' || params.get('page') === 'register') {
      setCurrentPage('register');
      return cleanupStartup;
    }

    const evParam = params.get('eventRegister') || params.get('eventId');
    const pathMatch = window.location.pathname.match(/\/events\/([^/]+)\/register/);
    const resolvedEventId =
      (evParam && evParam.trim()) ||
      (pathMatch && pathMatch[1] ? decodeURIComponent(pathMatch[1]) : null);

    if (resolvedEventId) {
      setActiveEventRegistrationId(resolvedEventId);
      try {
        const savedMem = sessionStorage.getItem(MEMBER_SESSION_STORAGE_KEY);
        if (savedMem) {
          const parsed = JSON.parse(savedMem);
          const fresh = storageService.getRegistrants().find(r => r.id === parsed.id);
          if (fresh) setLoggedInMember(fresh);
        }
      } catch {}
      setCurrentPage('event_register');
      return cleanupStartup;
    }

    const savedMember = sessionStorage.getItem(MEMBER_SESSION_STORAGE_KEY);
    if (savedMember) {
      try {
        let mem = JSON.parse(savedMember);
        const currentRegs = storageService.getRegistrants();
        const deletedIds = storageService.getDeletedRegistrantIds();
        const baseMemId = getBaseMemberId(mem.id);
        const normMemName = ultraNormalizeArabic(mem.fullName || '');

        if (mem.role !== 'community_owner' && (deletedIds.has(mem.id) || (baseMemId && deletedIds.has(baseMemId)))) {
          sessionStorage.removeItem(MEMBER_SESSION_STORAGE_KEY);
          localStorage.removeItem('three_youths_last_login');
          localStorage.removeItem('three_youths_remembered_user');
          setLoggedInMember(null);
          setCurrentPage('member_login');
          return cleanupStartup;
        }

        const freshMember = currentRegs.find(
          r =>
            r.id === mem.id ||
            getBaseMemberId(r.id) === baseMemId ||
            (mem.uniqueCode && r.uniqueCode === mem.uniqueCode) ||
            (normMemName && ultraNormalizeArabic(r.fullName || '') === normMemName)
        );
        if (freshMember) {
          if (
            freshMember.status === 'cancelled' ||
            freshMember.status === 'blocked' ||
            storageService.isUserBlocked(freshMember.phone)
          ) {
            sessionStorage.removeItem(MEMBER_SESSION_STORAGE_KEY);
            localStorage.removeItem('three_youths_last_login');
            localStorage.removeItem('three_youths_remembered_user');
            setLoggedInMember(null);
            setCurrentPage('member_login');
            return cleanupStartup;
          }
          mem = freshMember;
          sessionStorage.setItem(MEMBER_SESSION_STORAGE_KEY, JSON.stringify(mem));
        }

        if (mem.role === 'community_owner' || isPermanentCommunityOwner(mem)) {
          storageService.setOwnerDeviceAuthorized(true);
          const freshOwner = storageService.getRegistrants().find(r => r.id === 'reg_owner_main' || r.role === 'community_owner');
          mem = {
            ...(freshOwner || mem),
            id: 'reg_owner_main',
            uniqueCode: 'TY-0001',
            fullName: 'ميخائيل ادور راتب',
            email: 'admin@threeholyyouth.org',
            role: 'community_owner',
            permissions: { ...ROLE_PERMISSIONS.community_owner }
          };
          sessionStorage.setItem(MEMBER_SESSION_STORAGE_KEY, JSON.stringify(mem));
        }
        setLoggedInMember(mem);

        const existingAdminStr = sessionStorage.getItem(ADMIN_SESSION_STORAGE_KEY);
        if (existingAdminStr && mem.role !== 'member') {
          try {
            const parsedAdm = JSON.parse(existingAdminStr);
            if (mem.role === 'community_owner' || isPermanentCommunityOwner(parsedAdm)) {
              parsedAdm.id = 'reg_owner_main';
              parsedAdm.role = 'community_owner';
              parsedAdm.name = 'ميخائيل ادور راتب';
              parsedAdm.email = 'admin@threeholyyouth.org';
              parsedAdm.permissions = { ...ROLE_PERMISSIONS.community_owner };
              sessionStorage.setItem(ADMIN_SESSION_STORAGE_KEY, JSON.stringify(parsedAdm));
            }
            setAdminSession(parsedAdm);
            setCurrentPage('admin_dashboard');
            return cleanupStartup;
          } catch {}
        }

        setCurrentPage('member_portal');
        return cleanupStartup;
      } catch {
        sessionStorage.removeItem(MEMBER_SESSION_STORAGE_KEY);
      }
    }

    const savedAdmin = sessionStorage.getItem(ADMIN_SESSION_STORAGE_KEY);
    if (savedAdmin) {
      try {
        let adm = JSON.parse(savedAdmin);
        if (adm.role === 'community_owner' || isPermanentCommunityOwner(adm)) {
          storageService.setOwnerDeviceAuthorized(true);
          const freshOwner = storageService.getRegistrants().find(r => r.id === 'reg_owner_main' || r.role === 'community_owner');
          adm = {
            ...adm,
            id: 'reg_owner_main',
            name: freshOwner?.fullName || 'ميخائيل ادور راتب',
            email: 'admin@threeholyyouth.org',
            role: 'community_owner',
            permissions: { ...ROLE_PERMISSIONS.community_owner }
          };
          sessionStorage.setItem(ADMIN_SESSION_STORAGE_KEY, JSON.stringify(adm));
        }
        setAdminSession(adm);
        setCurrentPage('admin_dashboard');
      } catch {
        sessionStorage.removeItem(ADMIN_SESSION_STORAGE_KEY);
      }
    }

    return cleanupStartup;
  }, []);

  // Hook 2: ALWAYS-ON global realtime role/permission/session listeners & background wake-up sync
  // (Separated from session restoration so early returns NEVER disable live permission updates!)
  useEffect(() => {
    let lastAppWakeAt = 0;
    const handleGlobalVisibilityOrFocus = () => {
      if (isPollingFrozen()) return;
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        const now = Date.now();
        if (now - lastAppWakeAt < 2500) return;
        lastAppWakeAt = now;
        invalidateCloudflareEdgeVersion();
        pingAndVerifyCloudflareRealtime();
        storageService.fetchLatestServerData(false).catch(() => {});
      }
    };

    const handlePageShow = () => {
      if (isPollingFrozen()) return;
      lastAppWakeAt = Date.now();
      invalidateCloudflareEdgeVersion();
      pingAndVerifyCloudflareRealtime();
      storageService.fetchLatestServerData(true).catch(() => {});
    };

    const refreshLiveSessionState = () => {
      if (parseSpecialVisitationRoute()?.token) return;
      try {
        const rawAdmin = sessionStorage.getItem(ADMIN_SESSION_STORAGE_KEY);
        if (rawAdmin) {
          const parsedAdmin = JSON.parse(rawAdmin);
          const isAdminOwner =
            parsedAdmin?.role === 'community_owner' ||
            isPermanentCommunityOwner(parsedAdmin) ||
            parsedAdmin?.id === 'reg_owner_main';

          if (!isAdminOwner) {
            const liveRegs = storageService.getRegistrants();
            const liveRecord = liveRegs.find(
              (r: Registrant) =>
                r &&
                ((parsedAdmin?.id && (r.id === parsedAdmin.id || getBaseMemberId(r.id) === getBaseMemberId(parsedAdmin.id))) ||
                  (parsedAdmin?.name && r.fullName && r.fullName.trim() === String(parsedAdmin.name).trim()))
            );
            if (liveRecord && liveRecord.role === 'member') {
              sessionStorage.removeItem(ADMIN_SESSION_STORAGE_KEY);
              sessionStorage.setItem(MEMBER_SESSION_STORAGE_KEY, JSON.stringify(liveRecord));
              setAdminSession(null);
              setLoggedInMember(liveRecord);
              setCurrentPage('member_portal');
              return;
            }
          }

          setAdminSession(prev => {
            if (!prev) return parsedAdmin;
            const isOwner = prev.role === 'community_owner' || isPermanentCommunityOwner(prev) || isPermanentCommunityOwner(parsedAdmin);
            const nextRole = isOwner ? 'community_owner' : parsedAdmin.role;
            const nextPerms = isOwner ? ROLE_PERMISSIONS.community_owner : parsedAdmin.permissions;
            if (
              prev.role !== nextRole ||
              JSON.stringify(prev.permissions || {}) !== JSON.stringify(nextPerms || {})
            ) {
              return { ...prev, ...parsedAdmin, role: nextRole, permissions: nextPerms };
            }
            return prev;
          });
        }
        const rawMem = sessionStorage.getItem(MEMBER_SESSION_STORAGE_KEY);
        if (rawMem) {
          const parsedMem = JSON.parse(rawMem);
          const deletedIds = storageService.getDeletedRegistrantIds();
          const currentRegs = storageService.getRegistrants();
          const baseParsedId = getBaseMemberId(parsedMem.id);
          const cancelledExplicitly = currentRegs.some(
            r => (r.id === parsedMem.id || getBaseMemberId(r.id) === baseParsedId) && r.status === 'cancelled'
          );
          const isOwner = parsedMem.role === 'community_owner' || isPermanentCommunityOwner(parsedMem) || parsedMem.id === 'reg_owner_main';
          if (!isOwner && (deletedIds.has(parsedMem.id) || (baseParsedId && deletedIds.has(baseParsedId)) || cancelledExplicitly)) {
            storageService.purgeLocalMemberData(parsedMem.id);
            setLoggedInMember(null);
            setCurrentPage(prevPage => (prevPage === 'member_portal' ? 'member_login' : prevPage));
            return;
          }
          setLoggedInMember(prev => {
            if (!prev) return parsedMem;
            const ownerFlag = prev.role === 'community_owner' || isPermanentCommunityOwner(prev) || isPermanentCommunityOwner(parsedMem);
            const nextRole = ownerFlag ? 'community_owner' : parsedMem.role;
            const nextPerms = ownerFlag ? ROLE_PERMISSIONS.community_owner : parsedMem.permissions;
            if (
              prev.role !== nextRole ||
              JSON.stringify(prev.permissions || {}) !== JSON.stringify(nextPerms || {})
            ) {
              return { ...prev, ...parsedMem, role: nextRole, permissions: nextPerms };
            }
            return prev;
          });
        } else {
          setLoggedInMember(prev => {
            if (!prev) return null;
            const isOwner = prev.role === 'community_owner' || isPermanentCommunityOwner(prev) || prev.id === 'reg_owner_main';
            if (!isOwner && storageService.getDeletedRegistrantIds().has(prev.id)) {
              setCurrentPage(prevPage => (prevPage === 'member_portal' ? 'member_login' : prevPage));
              return null;
            }
            return prev;
          });
        }
      } catch {}
    };

    const unsubStorage = storageService.subscribe(() => {
      storageService.syncCurrentSession();
      refreshLiveSessionState();
    });

    window.addEventListener('three_youths_session_updated', refreshLiveSessionState);
    document.addEventListener('visibilitychange', handleGlobalVisibilityOrFocus);
    window.addEventListener('focus', handleGlobalVisibilityOrFocus);
    window.addEventListener('pageshow', handlePageShow);
    window.addEventListener('online', handlePageShow);

    // Adaptive fallback poll: 25s when WebSocket live, 7s when iOS WebSocket is reconnecting
    let lastFallbackTickAt = Date.now();
    const globalSyncInterval = setInterval(() => {
      if (isPollingFrozen()) return;
      if (typeof document !== 'undefined' && (document.hidden || document.visibilityState !== 'visible')) return;
      const now = Date.now();
      const targetGap = isCloudflareRealtimeConnected() ? 25000 : 7000;
      if (now - lastFallbackTickAt < targetGap) return;
      lastFallbackTickAt = now;
      storageService.fetchLatestServerData(false).catch(() => {});
    }, 7000);

    return () => {
      unsubStorage();
      window.removeEventListener('three_youths_session_updated', refreshLiveSessionState);
      document.removeEventListener('visibilitychange', handleGlobalVisibilityOrFocus);
      window.removeEventListener('focus', handleGlobalVisibilityOrFocus);
      window.removeEventListener('pageshow', handlePageShow);
      window.removeEventListener('online', handlePageShow);
      clearInterval(globalSyncInterval);
    };
  }, []);

  // Unified Login Handler for all users (Community Owner, Managers, Servants, Members)
  const handleMemberLoginSuccess = (member: Registrant) => {
    const isOwner = member.role === 'community_owner' || isPermanentCommunityOwner(member);
    const lockedRole = isOwner ? 'community_owner' : member.role;
    const resolvedPermissions = isOwner
      ? { ...ROLE_PERMISSIONS.community_owner }
      : storageService.resolvePermissions(lockedRole, member.permissions);
    const syncedMember: Registrant = {
      ...member,
      id: isOwner ? 'reg_owner_main' : member.id,
      uniqueCode: isOwner ? 'TY-0001' : member.uniqueCode,
      fullName: isOwner ? 'ميخائيل ادور راتب' : member.fullName,
      email: isOwner ? 'admin@threeholyyouth.org' : member.email,
      role: lockedRole,
      permissions: resolvedPermissions
    };
    sessionStorage.setItem(MEMBER_SESSION_STORAGE_KEY, JSON.stringify(syncedMember));
    setLoggedInMember(syncedMember);
    storageService.setOwnerDeviceAuthorized(isOwner);

    // If the logged in user is community_owner, community_manager, meeting_secretary, service_secretary, or servant:
    if (lockedRole !== 'member') {
      const admSession: AdminSession = {
        id: syncedMember.id,
        email: isOwner ? 'admin@threeholyyouth.org' : (syncedMember.phone || `${syncedMember.uniqueCode}@threeyouths.org`),
        name: syncedMember.fullName,
        role: lockedRole,
        gender: syncedMember.gender,
        permissions: resolvedPermissions,
        token: `adm_${Date.now()}`
      };
      sessionStorage.setItem(ADMIN_SESSION_STORAGE_KEY, JSON.stringify(admSession));
      setAdminSession(admSession);
      setCurrentPage('admin_dashboard');
    } else {
      // Regular youth member opens personal member portal (ID card & stamps)
      setCurrentPage('member_portal');
    }
  };

  // Synchronize logged-in user identity with OneSignal tags for targeted push delivery
  useEffect(() => {
    const list = storageService.getRegistrants();
    const activeMember = loggedInMember || (adminSession ? list.find(r =>
      r.id === adminSession.id ||
      r.fullName === adminSession.name ||
      (adminSession.email && (r.phone === adminSession.email || r.email === adminSession.email)) ||
      (adminSession.role === 'community_owner' && r.role === 'community_owner')
    ) : null);

    if (activeMember) {
      oneSignalService.syncUserIdentity({
        id: activeMember.id,
        fullName: activeMember.fullName,
        role: activeMember.role,
        gender: activeMember.gender,
        uniqueCode: activeMember.uniqueCode
      }).catch(() => {});
    }
  }, [loggedInMember, adminSession]);

  // Listen for Service Worker notification click or ?annId= query parameter
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const annIdParam = params.get('annId');
    if (annIdParam) {
      const targetAnn = storageService.getAnnouncements().find(a => a.id === annIdParam);
      if (targetAnn) {
        setSelectedModalAnnouncement(targetAnn);
      }
    }

    const handleSwMessage = (event: MessageEvent) => {
      if (event.data && event.data.type === 'FORCE_CLOUDFLARE_SYNC') {
        storageService.fetchLatestServerData(true).catch(() => {});
      }
      if (event.data && event.data.type === 'NOTIFICATION_CLICKED') {
        const clickedId = event.data.announcementId;
        if (clickedId) {
          storageService.fetchLatestServerData(true).finally(() => {
            const targetAnn = storageService.getAnnouncements().find(a => a.id === clickedId);
            if (targetAnn) {
              handleOpenAnnouncementFromPush(targetAnn);
            }
          });
        }
      }
    };

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', handleSwMessage);
      return () => navigator.serviceWorker.removeEventListener('message', handleSwMessage);
    }
  }, [loggedInMember, adminSession]);

  // Listen for announcements and trigger WhatsApp-style push toast & native Service Worker notifications
  useEffect(() => {
    if (currentPage === 'special_visitation_link' || parseSpecialVisitationRoute()?.token) return;
    const checkLatestAnnouncements = () => {
      if (parseSpecialVisitationRoute()?.token) return;
      let announcements = storageService.getAnnouncements();
      if (!announcements || announcements.length === 0) return;

      const allRegs = storageService.getRegistrants();
      const resolvedMember: Registrant | null = loggedInMember || (adminSession ? allRegs.find(r =>
        (adminSession.id && r.id === adminSession.id) ||
        (adminSession.name && r.fullName === adminSession.name) ||
        (adminSession.email && (r.phone === adminSession.email || r.email === adminSession.email)) ||
        (adminSession.role === 'community_owner' && r.role === 'community_owner')
      ) || null : null);

      announcements = announcements.filter(a =>
        storageService.isMemberTargetedByAnnouncement(
          a,
          resolvedMember,
          adminSession?.role,
          adminSession?.name,
          adminSession?.id
        )
      );

      if (announcements.length === 0) return;

      const nowMs = Date.now();
      const firstName =
        formatRecipientNameWithTitle(
          resolvedMember?.fullName || adminSession?.name || 'أخي الحبيب',
          resolvedMember?.role || adminSession?.role || 'member',
          'first'
        ) || 'أخي الحبيب';
      const currentActorName = (resolvedMember?.fullName || adminSession?.name || '').trim();

      for (const ann of announcements) {
        if (!ann || !ann.id) continue;
        const createdMs = ann.createdAt ? new Date(ann.createdAt).getTime() : 0;
        if (createdMs > 0 && nowMs - createdMs > 3600000) continue;

        const seenKey = `three_youths_seen_ann_${ann.id}`;
        const notifiedKey = `three_youths_notified_ann_${ann.id}`;
        const isAlreadySeen = localStorage.getItem(seenKey);
        const isAlreadyNotified = localStorage.getItem(notifiedKey);

        if (!isAlreadySeen && !isAlreadyNotified) {
          try {
            localStorage.setItem(notifiedKey, 'true');
          } catch {}

          if (!(currentActorName && ann.senderName && currentActorName === ann.senderName.trim())) {
            setActivePushAnnouncement(ann);
          }

          if (
            oneSignalService.isPushEnabled() ||
            (notificationService.isSupported() && notificationService.getPermission() === 'granted')
          ) {
            try {
              const formattedBody = (ann.content || '')
                .replace(/\[الاسم الأول\]/g, firstName)
                .replace(/\[الاسم الاول\]/g, firstName)
                .replace(/\[الاسم\]/g, firstName)
                .replace(/\{name\}/gi, firstName)
                .replace(/\{first_name\}/gi, firstName)
                .replace(/\bفلان\b/g, firstName);

              oneSignalService.showNativeServiceWorkerNotification({
                title: 'الثلاثة فتية - اجتماع الشباب السوداني',
                body: formattedBody,
                announcementId: ann.id,
                senderRole: ann.senderRole,
                senderPhotoUrl: ann.senderRole === 'priest' ? ann.senderPhotoUrl : undefined,
                imageUrl: ann.imageUrl,
                tag: `ann_${ann.id}`
              }).catch(() => {});
            } catch {}
          }
        }
      }
    };

    checkLatestAnnouncements();

    const unsub = storageService.subscribe(() => {
      const currentAnnouncements = storageService.getAnnouncements();
      const activeAnnIds = new Set(currentAnnouncements.map(a => a.id));
      setActivePushAnnouncement(prev => (prev && !activeAnnIds.has(prev.id) ? null : prev));
      setSelectedModalAnnouncement(prev => (prev && !activeAnnIds.has(prev.id) ? null : prev));

      checkLatestAnnouncements();

      // Self-heal loggedInMember session on background sync (NEVER auto-logout currentUser in background!)
      if (loggedInMember && loggedInMember.role !== 'community_owner') {
        const baseLoggedId = getBaseMemberId(loggedInMember.id);
        const normLoggedName = ultraNormalizeArabic(loggedInMember.fullName || '');
        const fresh = storageService.getRegistrants().find(
          r =>
            r.id === loggedInMember.id ||
            getBaseMemberId(r.id) === baseLoggedId ||
            (loggedInMember.uniqueCode && r.uniqueCode === loggedInMember.uniqueCode) ||
            (normLoggedName && ultraNormalizeArabic(r.fullName || '') === normLoggedName)
        );
        if (fresh && fresh.status !== 'cancelled' && fresh.status !== 'blocked') {
          const resolvedFreshPerms = storageService.resolvePermissions(fresh.role, fresh.permissions);
          if (
            fresh.id !== loggedInMember.id ||
            fresh.role !== loggedInMember.role ||
            fresh.uniqueCode !== loggedInMember.uniqueCode ||
            JSON.stringify(resolvedFreshPerms) !== JSON.stringify(loggedInMember.permissions || {})
          ) {
            const nextLoggedMember: Registrant = {
              ...fresh,
              permissions: resolvedFreshPerms
            };
            sessionStorage.setItem(MEMBER_SESSION_STORAGE_KEY, JSON.stringify(nextLoggedMember));
            setLoggedInMember(nextLoggedMember);
          }
        }
      }

      // Check and live-sync admin/servant permissions in real time
      if (adminSession) {
        const isOwnerAdmin = adminSession.role === 'community_owner' || isPermanentCommunityOwner(adminSession);
        if (isOwnerAdmin) {
          if (
            adminSession.role !== 'community_owner' ||
            JSON.stringify(adminSession.permissions) !== JSON.stringify(ROLE_PERMISSIONS.community_owner)
          ) {
            const lockedOwnerSession: AdminSession = {
              ...adminSession,
              id: 'reg_owner_main',
              role: 'community_owner',
              permissions: { ...ROLE_PERMISSIONS.community_owner }
            };
            sessionStorage.setItem(ADMIN_SESSION_STORAGE_KEY, JSON.stringify(lockedOwnerSession));
            setAdminSession(lockedOwnerSession);
          }
          return;
        }
        const list = storageService.getRegistrants();
        const baseAdminId = adminSession.id ? getBaseMemberId(adminSession.id) : '';
        const normAdminName = ultraNormalizeArabic(adminSession.name || '');
        const match = list.find(r => 
          (adminSession.id && (r.id === adminSession.id || getBaseMemberId(r.id) === baseAdminId)) ||
          (adminSession.email && (r.phone === adminSession.email || r.email === adminSession.email)) ||
          (normAdminName && ultraNormalizeArabic(r.fullName || '') === normAdminName)
        );
        if (match) {
          if (match.status === 'cancelled' || match.status === 'blocked' || storageService.isUserBlocked(match.phone)) {
            sessionStorage.removeItem(ADMIN_SESSION_STORAGE_KEY);
            setAdminSession(null);
            setCurrentPage('member_login');
            return;
          }
          const resolvedPerms = storageService.resolvePermissions(match.role, match.permissions);
          if (
            match.id !== adminSession.id ||
            match.role !== adminSession.role ||
            JSON.stringify(resolvedPerms) !== JSON.stringify(adminSession.permissions)
          ) {
            const updatedSession: AdminSession = {
              ...adminSession,
              id: match.id,
              role: match.role,
              permissions: resolvedPerms
            };
            sessionStorage.setItem(ADMIN_SESSION_STORAGE_KEY, JSON.stringify(updatedSession));
            setAdminSession(updatedSession);
          }
        }
      }
    });

    const handleSessionUpdated = (e: Event) => {
      const customEvt = e as CustomEvent;
      if (customEvt.detail) {
        setAdminSession(prev => {
          if (!prev) return prev;
          const isOwner = prev.role === 'community_owner' || isPermanentCommunityOwner(prev);
          const newRole = isOwner ? 'community_owner' : (customEvt.detail.role || prev.role);
          const newPerms = isOwner ? { ...ROLE_PERMISSIONS.community_owner } : (customEvt.detail.permissions || prev.permissions);
          if (prev.role === newRole && JSON.stringify(prev.permissions) === JSON.stringify(newPerms)) {
            return prev;
          }
          const updated: AdminSession = {
            ...prev,
            role: newRole,
            permissions: newPerms
          };
          sessionStorage.setItem(ADMIN_SESSION_STORAGE_KEY, JSON.stringify(updated));
          return updated;
        });
        setLoggedInMember(prev => {
          const incomingMember = customEvt.detail.member;
          if (
            !prev ||
            !incomingMember ||
            (incomingMember.id !== prev.id && getBaseMemberId(incomingMember.id) !== getBaseMemberId(prev.id))
          ) {
            return prev;
          }
          const isOwner = prev.role === 'community_owner' || isPermanentCommunityOwner(prev);
          const nextMem = isOwner
            ? { ...incomingMember, role: 'community_owner' as const, permissions: { ...ROLE_PERMISSIONS.community_owner } }
            : { ...incomingMember };
          if (JSON.stringify(prev) === JSON.stringify(nextMem)) {
            return prev;
          }
          return nextMem;
        });
      }
    };
    window.addEventListener('three_youths_session_updated', handleSessionUpdated);

    return () => {
      unsub();
      window.removeEventListener('three_youths_session_updated', handleSessionUpdated);
    };
  }, [currentPage, loggedInMember?.id, loggedInMember?.role, adminSession?.id, adminSession?.role]);

  // Online presence & Last Seen tracking for active member or admin
  useEffect(() => {
    const resolveActiveId = (): string | null => {
      if (loggedInMember?.id) return loggedInMember.id;
      if (adminSession?.id) return adminSession.id;
      if (!adminSession) return null;
      if (adminSession.role === 'community_owner') return 'reg_owner_main';
      const list = storageService.getRegistrants();
      const found = list.find(
        r =>
          (adminSession.name && r.fullName === adminSession.name) ||
          (adminSession.email && (r.phone === adminSession.email || r.email === adminSession.email))
      );
      return found?.id || null;
    };

    const pingOnline = () => {
      const id = resolveActiveId();
      if (id && (typeof document === 'undefined' || document.visibilityState === 'visible')) {
        storageService.updateUserPresence(id, true);
      }
    };

    // Ping presence immediately
    pingOnline();

    const heartbeat = setInterval(pingOnline, 45000);

    const handleOffline = () => {
      const id = resolveActiveId();
      if (id) {
        storageService.updateUserPresence(id, false);
      }
    };

    window.addEventListener('beforeunload', handleOffline);
    window.addEventListener('pagehide', handleOffline);

    const handleVisibility = () => {
      const id = resolveActiveId();
      if (!id) return;
      if (document.visibilityState === 'hidden') {
        storageService.updateUserPresence(id, false);
      } else if (document.visibilityState === 'visible') {
        storageService.updateUserPresence(id, true);
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      clearInterval(heartbeat);
      window.removeEventListener('beforeunload', handleOffline);
      window.removeEventListener('pagehide', handleOffline);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [loggedInMember?.id, adminSession?.id, adminSession?.email, adminSession?.name, adminSession?.role]);

  // Handle clicking WhatsApp push notification banner / toast with verified auto-login
  const handleOpenAnnouncementFromPush = (ann: Announcement) => {
    try {
      localStorage.setItem(`three_youths_seen_ann_${ann.id}`, 'true');
      localStorage.setItem(`three_youths_notified_ann_${ann.id}`, 'true');
    } catch {}
    setActivePushAnnouncement(null);

    const allRegs = storageService.getRegistrants();
    const activeViewer = loggedInMember || (adminSession ? allRegs.find(r =>
      (adminSession.id && r.id === adminSession.id) ||
      (adminSession.name && r.fullName === adminSession.name) ||
      (adminSession.email && (r.phone === adminSession.email || r.email === adminSession.email)) ||
      (adminSession.role === 'community_owner' && r.role === 'community_owner')
    ) : null);

    if (activeViewer) {
      storageService.recordAnnouncementView(ann.id, activeViewer).catch(() => {});
    }

    // If user is NOT currently logged in, execute auto-login only if credentials are valid on server
    if (!loggedInMember && !adminSession) {
      try {
        const savedLast = localStorage.getItem('three_youths_last_login');
        const savedRemembered = localStorage.getItem('three_youths_remembered_user');
        let candidate: Registrant | null = null;
        if (savedLast) {
          candidate = JSON.parse(savedLast);
        } else if (savedRemembered) {
          const rem = JSON.parse(savedRemembered);
          const list = storageService.getRegistrants();
          candidate = list.find(r => r.fullName === rem.fullName || r.phone === rem.phone || r.uniqueCode === rem.uniqueCode) || null;
        }

        if (candidate) {
          const deletedIds = storageService.getDeletedRegistrantIds();
          if (deletedIds.has(candidate.id)) {
            localStorage.removeItem('three_youths_last_login');
            localStorage.removeItem('three_youths_remembered_user');
            return;
          }
          const fresh = storageService.getRegistrants().find(r => r.id === candidate!.id || r.fullName === candidate!.fullName);
          if (fresh && fresh.status !== 'blocked' && fresh.status !== 'cancelled' && !storageService.isUserBlocked(fresh.phone)) {
            handleMemberLoginSuccess(fresh);
          } else {
            // Cancelled or deleted: wipe saved data
            localStorage.removeItem('three_youths_last_login');
            localStorage.removeItem('three_youths_remembered_user');
          }
        }
      } catch (err) {
        console.warn('Auto-login on push click error:', err);
      }
    }

    // Open full announcement modal
    setSelectedModalAnnouncement(ann);
  };

  const handleMemberLogout = () => {
    if (loggedInMember?.id) {
      storageService.updateUserPresence(loggedInMember.id, false);
    }
    storageService.setOwnerDeviceAuthorized(false);
    sessionStorage.removeItem(MEMBER_SESSION_STORAGE_KEY);
    sessionStorage.removeItem(ADMIN_SESSION_STORAGE_KEY);
    try {
      localStorage.removeItem('three_youths_last_login');
      localStorage.removeItem('three_youths_remembered_user');
      localStorage.removeItem('three_youths_member_session');
    } catch {}
    setLoggedInMember(null);
    setAdminSession(null);
    setImpersonatedMemberId(null);
    setImpersonatedFallbackMember(null);
    setIsImpersonatedEditOpen(false);
    setCurrentPage('member_login');
  };

  // Admin Login Handler (legacy support)
  const handleAdminLoginSuccess = (session: AdminSession) => {
    sessionStorage.setItem(ADMIN_SESSION_STORAGE_KEY, JSON.stringify(session));
    storageService.setOwnerDeviceAuthorized(session.role === 'community_owner');
    setAdminSession(session);
    setImpersonatedMemberId(null);
    setImpersonatedFallbackMember(null);
    setIsImpersonatedEditOpen(false);
    setCurrentPage('admin_dashboard');
  };

  const handleAdminLogout = () => {
    if (adminSession?.email) {
      const list = storageService.getRegistrants();
      const match = list.find(r => r.fullName === adminSession.name || r.phone === adminSession.email);
      if (match?.id) {
        storageService.updateUserPresence(match.id, false);
      }
    }
    storageService.setOwnerDeviceAuthorized(false);
    sessionStorage.removeItem(ADMIN_SESSION_STORAGE_KEY);
    sessionStorage.removeItem(MEMBER_SESSION_STORAGE_KEY);
    try {
      localStorage.removeItem('three_youths_last_login');
      localStorage.removeItem('three_youths_remembered_user');
      localStorage.removeItem('three_youths_member_session');
    } catch {}
    setAdminSession(null);
    setLoggedInMember(null);
    setImpersonatedMemberId(null);
    setImpersonatedFallbackMember(null);
    setIsImpersonatedEditOpen(false);
    setCurrentPage('member_login');
  };

  const handleSwitchLeaderToMemberPortal = () => {
    setImpersonatedMemberId(null);
    setImpersonatedFallbackMember(null);
    setIsImpersonatedEditOpen(false);
    const allRegs = storageService.getRegistrants();
    let targetMember: Registrant | undefined = loggedInMember || undefined;
    if (!targetMember && adminSession) {
      targetMember = allRegs.find(r =>
        (adminSession.id && r.id === adminSession.id) ||
        (adminSession.name && r.fullName === adminSession.name) ||
        (adminSession.email && (r.phone === adminSession.email || r.email === adminSession.email)) ||
        (adminSession.role === 'community_owner' && r.role === 'community_owner')
      );
      if (!targetMember) {
        targetMember = {
          id: adminSession.id || 'reg_owner_main',
          uniqueCode: 'TY-0001',
          fullName: adminSession.name || 'ميخائيل ادور راتب',
          gender: adminSession.gender || 'male',
          phone: adminSession.email || '+20 1288651567',
          whatsapp: adminSession.email || '+20 1288651567',
          dob: '1995-01-01',
          address: '',
          photoUrl: '/owner_portrait.jpg',
          registeredAt: new Date().toISOString(),
          qrData: 'TY-0001',
          role: adminSession.role || 'community_owner',
          permissions: adminSession.permissions,
          status: 'active'
        };
      }
    }
    if (targetMember) {
      sessionStorage.setItem(MEMBER_SESSION_STORAGE_KEY, JSON.stringify(targetMember));
      setLoggedInMember(targetMember);
      setCurrentPage('member_portal');
    } else {
      setCurrentPage('member_login');
    }
  };

  const isOwnerAuthenticated = Boolean(
    loggedInMember?.role === 'community_owner' ||
    adminSession?.role === 'community_owner' ||
    storageService.isCommunityOwnerLoggedIn()
  );

  // Live subscription ONLY while Community Owner is actively impersonating a member
  useEffect(() => {
    if (!impersonatedMemberId) return;
    const unsub = storageService.subscribe(() => {
      setImpersonationTick((t) => t + 1);
    });
    return () => unsub();
  }, [impersonatedMemberId]);

  const isActiveOwnerDashboardSession = Boolean(
    currentPage === 'admin_dashboard' &&
    adminSession &&
    (adminSession.role === 'community_owner' || isPermanentCommunityOwner(adminSession))
  );

  const impersonatedMember: Registrant | null = useMemo(() => {
    if (!isActiveOwnerDashboardSession || !impersonatedMemberId) return null;
    const allRegs = storageService.getRegistrants();
    const baseTargetId = getBaseMemberId(impersonatedMemberId);
    const liveMatch = allRegs.find(
      (r: Registrant) => r.id === impersonatedMemberId || (baseTargetId && getBaseMemberId(r.id) === baseTargetId)
    );
    return liveMatch || impersonatedFallbackMember;
  }, [isActiveOwnerDashboardSession, impersonatedMemberId, impersonatedFallbackMember, impersonationTick]);

  const impersonatedRole: UserRole = impersonatedMember?.role || 'member';
  const impersonatedIsDashboardRole = Boolean(impersonatedMember && impersonatedRole !== 'member');

  const impersonatedAdminSession: AdminSession | null = useMemo(() => {
    if (!impersonatedMember || !impersonatedIsDashboardRole) return null;
    const resolvedPerms = storageService.resolvePermissions(impersonatedRole, impersonatedMember.permissions);
    return {
      id: impersonatedMember.id,
      email: impersonatedMember.phone || impersonatedMember.email || `${impersonatedMember.uniqueCode}@threeyouths.org`,
      name: impersonatedMember.fullName,
      role: impersonatedRole,
      gender: getMemberGender(impersonatedMember),
      permissions: resolvedPerms,
      token: `imp_${impersonatedMember.id}`
    };
  }, [impersonatedMember, impersonatedIsDashboardRole, impersonatedRole, impersonationTick]);

  const handleStartImpersonation = useCallback((member: Registrant) => {
    const fresh = storageService.getRegistrants().find((r: Registrant) => r.id === member.id) || member;
    setImpersonatedFallbackMember(fresh);
    setImpersonatedMemberId(fresh.id);
    setImpersonatedViewMode('role_default');
    setIsImpersonatedEditOpen(false);
    try {
      window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
    } catch {
      window.scrollTo(0, 0);
    }
  }, []);

  const handleExitImpersonation = useCallback(() => {
    setImpersonatedMemberId(null);
    setImpersonatedFallbackMember(null);
    setImpersonatedViewMode('role_default');
    setIsImpersonatedEditOpen(false);
  }, []);

  const showImpersonationToast = useCallback((msg: string) => {
    setImpersonationToast(msg);
    setTimeout(() => {
      setImpersonationToast((prev) => (prev === msg ? null : prev));
    }, 4500);
  }, []);

  return (
    <div className="min-h-screen bg-slate-50 font-['Cairo',sans-serif]">
      {/* 0. Isolated Special Visitation Custom Link Portal */}
      {currentPage === 'special_visitation_link' && specialVisitationRoute && (
        <Suspense fallback={PageSuspenseFallback}>
          <SpecialLinkVisitationPortal token={specialVisitationRoute.token} />
        </Suspense>
      )}

      {/* 1. Default Landing Page: Unified Login (دخول لجميع الأعضاء والخدام والإدارة والمالك) */}
      {currentPage === 'member_login' && (
        <MemberLogin
          onLoginSuccess={(mem) => {
            setPrefilledLoginName('');
            handleMemberLoginSuccess(mem);
          }}
          onGoToRegister={() => {
            setPrefilledLoginName('');
            setCurrentPage('register');
          }}
          pendingQuizId={pendingQuizId}
          initialFullName={prefilledLoginName}
        />
      )}

      {/* 2. Dedicated Registration Page with separate link/view */}
      {currentPage === 'register' && (
        <Suspense fallback={PageSuspenseFallback}>
          <RegistrationPortal
            onBackToLogin={() => setCurrentPage('member_login')}
            onRedirectToLoginWithName={(dupName) => {
              setPrefilledLoginName(dupName);
              setCurrentPage('member_login');
            }}
            pendingEventId={activeEventRegistrationId}
            onReturnToEventRegistration={(evId, newMember) => {
              sessionStorage.setItem(MEMBER_SESSION_STORAGE_KEY, JSON.stringify(newMember));
              setLoggedInMember(newMember);
              setActiveEventRegistrationId(evId);
              setCurrentPage('event_register');
            }}
            onOpenAdminLogin={() => {
              if (adminSession) {
                setCurrentPage('admin_dashboard');
              } else {
                setCurrentPage('admin_login');
              }
            }}
          />
        </Suspense>
      )}

      {/* 2.5 Public Event Registration Flow */}
      {currentPage === 'event_register' && activeEventRegistrationId && (
        <Suspense fallback={PageSuspenseFallback}>
          <PublicEventRegistration
            eventId={activeEventRegistrationId}
            initialMember={loggedInMember}
            onRedirectToSiteRegistration={(evId) => {
              try {
                sessionStorage.setItem(PENDING_EVENT_REGISTRATION_KEY, evId);
              } catch {}
              setActiveEventRegistrationId(evId);
              setCurrentPage('register');
            }}
            onBackToHome={() => {
              if (loggedInMember) {
                setCurrentPage('member_portal');
              } else if (adminSession) {
                setCurrentPage('admin_dashboard');
              } else {
                setCurrentPage('member_login');
              }
            }}
          />
        </Suspense>
      )}

      {/* 3. Member Personal Portal & ID Card (with 4 Friday stamps) */}
      {currentPage === 'member_portal' && loggedInMember && (
        <Suspense fallback={PageSuspenseFallback}>
          <MemberPortal
            member={loggedInMember}
            onLogout={handleMemberLogout}
            onOpenEventRegistration={(evId) => {
              setActiveEventRegistrationId(evId);
              setCurrentPage('event_register');
            }}
            onOpenServantDashboard={() => {
              const servSession: AdminSession = {
                id: loggedInMember.id,
                email: loggedInMember.phone,
                name: loggedInMember.fullName,
                role: loggedInMember.role,
                gender: loggedInMember.gender,
                permissions: loggedInMember.permissions,
                token: `serv_${Date.now()}`
              };
              sessionStorage.setItem(ADMIN_SESSION_STORAGE_KEY, JSON.stringify(servSession));
              setAdminSession(servSession);
              setCurrentPage('admin_dashboard');
            }}
          />
        </Suspense>
      )}

      {/* 4. Admin Login Portal */}
      {currentPage === 'admin_login' && (
        <Suspense fallback={PageSuspenseFallback}>
          <AdminLogin
            onLoginSuccess={handleAdminLoginSuccess}
            onBackToPublic={() => setCurrentPage('member_login')}
          />
        </Suspense>
      )}

      {/* 5. Strictly Private Admin Dashboard + Community Owner Real Role-Aware Impersonation Mode */}
      {currentPage === 'admin_dashboard' && adminSession && (
        <>
          <div className={isActiveOwnerDashboardSession && impersonatedMember ? 'hidden' : ''}>
            <Suspense fallback={PageSuspenseFallback}>
              <AdminDashboard
                session={adminSession}
                onLogout={handleAdminLogout}
                onViewPublicPortal={handleSwitchLeaderToMemberPortal}
                onInspectMember={isActiveOwnerDashboardSession ? handleStartImpersonation : undefined}
              />
            </Suspense>
          </div>

          {isActiveOwnerDashboardSession && impersonatedMember && (
            <div className="min-h-screen w-full flex flex-col">
              {/* Unified Sticky Top Impersonation Bar (Always visible across Dashboard & Member Portal) */}
              <div className="no-print sticky top-0 z-50 bg-gradient-to-r from-slate-950 via-emerald-950 to-slate-950 border-b-2 border-amber-400/80 text-white px-3 sm:px-4 py-2.5 shadow-xl">
                <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2 text-xs font-bold min-w-0">
                    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-xl bg-amber-400 text-slate-950 font-black text-[11px] shrink-0">
                      <Crown className="w-3.5 h-3.5" />
                      <span>معاينة حقيقية</span>
                    </span>
                    <span className="text-slate-100 leading-snug">
                      وضع المعاينة الحقيقية: تشاهد الموقع تماماً كـ{' '}
                      <strong className="text-amber-300">{impersonatedMember.fullName}</strong> — الرتبة:{' '}
                      <strong className="text-emerald-300">
                        {IMPERSONATION_ROLE_LABELS[impersonatedRole] || impersonatedRole}
                      </strong>
                    </span>
                    <span className="font-mono text-[10px] bg-white/10 border border-white/20 text-emerald-200 px-2 py-0.5 rounded-lg shrink-0">
                      {impersonatedMember.uniqueCode}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {impersonatedIsDashboardRole && (
                      <button
                        type="button"
                        onClick={() =>
                          setImpersonatedViewMode((prev) =>
                            prev === 'role_default' ? 'member_portal' : 'role_default'
                          )
                        }
                        className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-600 text-slate-100 font-bold text-xs shadow-sm transition flex items-center gap-1.5 cursor-pointer"
                      >
                        {impersonatedViewMode === 'role_default' ? (
                          <>
                            <User className="w-3.5 h-3.5 text-cyan-300" />
                            <span>الصفحة الشخصية والـ QR</span>
                          </>
                        ) : (
                          <>
                            <LayoutDashboard className="w-3.5 h-3.5 text-emerald-300" />
                            <span>لوحة التحكم (الداشبورد)</span>
                          </>
                        )}
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => setIsImpersonatedEditOpen(true)}
                      className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-black text-xs shadow-sm transition flex items-center gap-1.5 cursor-pointer"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                      <span>تعديل بيانات هذا العضو</span>
                    </button>

                    <button
                      type="button"
                      onClick={handleExitImpersonation}
                      className="px-3.5 py-1.5 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 font-black text-xs shadow-sm transition flex items-center gap-1.5 cursor-pointer"
                    >
                      <ArrowRight className="w-3.5 h-3.5" />
                      <span>العودة لحساب مسؤول المجتمع</span>
                    </button>
                  </div>
                </div>
              </div>

              {/* Live Impersonated Interface Matching Actual Member Role */}
              <div className="flex-1 min-w-0">
                <Suspense fallback={PageSuspenseFallback}>
                  {impersonatedIsDashboardRole && impersonatedAdminSession && impersonatedViewMode === 'role_default' ? (
                    <AdminDashboard
                      key={`imp_dash_${impersonatedMember.id}_${impersonatedRole}`}
                      session={impersonatedAdminSession}
                      isImpersonatedView={true}
                      onLogout={handleExitImpersonation}
                      onViewPublicPortal={() => setImpersonatedViewMode('member_portal')}
                    />
                  ) : (
                    <MemberPortal
                      key={`imp_portal_${impersonatedMember.id}`}
                      member={impersonatedMember}
                      isOwnerInspectMode={true}
                      hideInspectTopBanner={true}
                      onExitInspectMode={handleExitImpersonation}
                      onLogout={handleExitImpersonation}
                      onOpenServantDashboard={
                        impersonatedIsDashboardRole
                          ? () => setImpersonatedViewMode('role_default')
                          : undefined
                      }
                      onOpenEventRegistration={(evId) => {
                        handleExitImpersonation();
                        setActiveEventRegistrationId(evId);
                        setCurrentPage('event_register');
                      }}
                    />
                  )}
                </Suspense>
              </div>

              {/* Direct Owner Edit Modal for ANY impersonated member/servant/secretary/manager */}
              {isImpersonatedEditOpen && (
                <Suspense fallback={null}>
                  <EditMemberModal
                    key={`imp_edit_${impersonatedMember.id}_${impersonatedMember.updatedAt || impersonationTick}`}
                    member={impersonatedMember}
                    currentUserRole="community_owner"
                    isOpen={isImpersonatedEditOpen}
                    onClose={() => setIsImpersonatedEditOpen(false)}
                    onSaveSuccess={(updated) => {
                      setImpersonatedFallbackMember(updated);
                      setImpersonationTick((t) => t + 1);
                      showImpersonationToast('تم تحديث البيانات بنسبة 100%');
                    }}
                    onNotification={(msg) => showImpersonationToast(msg)}
                  />
                </Suspense>
              )}

              {/* Live Confirmation Toast */}
              {impersonationToast && (
                <div className="no-print fixed bottom-5 left-1/2 -translate-x-1/2 z-50 bg-emerald-600 text-white px-5 py-3 rounded-2xl shadow-2xl border border-emerald-400 flex items-center gap-2.5 text-xs sm:text-sm font-black animate-fadeIn">
                  <CheckCircle2 className="w-4 h-4 text-emerald-100 shrink-0" />
                  <span>{impersonationToast}</span>
                </div>
              )}
            </div>
          )}
        </>
      )}

      {/* WhatsApp-Style Push Toast (Lazy-loaded ONLY when an active announcement toast exists) */}
      {currentPage !== 'special_visitation_link' && activePushAnnouncement && (
        <Suspense fallback={null}>
          <WhatsAppPushToast
            announcement={activePushAnnouncement}
            onOpenAnnouncement={handleOpenAnnouncementFromPush}
            onDismiss={() => {
              if (activePushAnnouncement) {
                try {
                  localStorage.setItem(`three_youths_seen_ann_${activePushAnnouncement.id}`, 'true');
                } catch {}
                if (
                  activePushAnnouncement.isVisitationTaskAlert || 
                  activePushAnnouncement.targetAudience === 'servant_personal' || 
                  activePushAnnouncement.title?.includes('تكليف افتقاد')
                ) {
                  storageService.deleteAnnouncement(activePushAnnouncement.id);
                }
              }
              setActivePushAnnouncement(null);
            }}
            memberFirstName={
              loggedInMember?.fullName
                ? formatRecipientNameWithTitle(loggedInMember.fullName, loggedInMember.role, 'first')
                : adminSession?.name
                  ? formatRecipientNameWithTitle(adminSession.name, adminSession.role, 'first')
                  : undefined
            }
            memberRole={loggedInMember?.role || adminSession?.role}
          />
        </Suspense>
      )}

      {/* Full Announcement Modal (Lazy-loaded ONLY when opened) */}
      {currentPage !== 'special_visitation_link' && selectedModalAnnouncement && (() => {
        const allRegs = storageService.getRegistrants();
        const resolvedViewer = loggedInMember || (adminSession ? allRegs.find(r =>
          (adminSession.id && r.id === adminSession.id) ||
          (adminSession.name && r.fullName === adminSession.name) ||
          (adminSession.email && (r.phone === adminSession.email || r.email === adminSession.email)) ||
          (adminSession.role === 'community_owner' && r.role === 'community_owner')
        ) : undefined);
        const resolvedViewerRole = resolvedViewer?.role || loggedInMember?.role || adminSession?.role;
        const resolvedViewerRawName = resolvedViewer?.fullName || loggedInMember?.fullName || adminSession?.name || '';

        return (
          <Suspense fallback={null}>
            <AnnouncementModal
              announcement={selectedModalAnnouncement}
              onClose={() => {
                if (
                  selectedModalAnnouncement.isVisitationTaskAlert ||
                  selectedModalAnnouncement.targetAudience === 'servant_personal' ||
                  selectedModalAnnouncement.title?.includes('تكليف افتقاد')
                ) {
                  storageService.deleteAnnouncement(selectedModalAnnouncement.id);
                }
                setSelectedModalAnnouncement(null);
              }}
              currentUserId={resolvedViewer?.id || loggedInMember?.id || adminSession?.id}
              memberFirstName={
                resolvedViewerRawName
                  ? formatRecipientNameWithTitle(resolvedViewerRawName, resolvedViewerRole, 'first')
                  : undefined
              }
              memberRole={resolvedViewerRole}
            />
          </Suspense>
        );
      })()}

      {/* Global Live Site Text Editor (Lazy-loaded ONLY for Community Owner — zero bundle/DOM cost for regular users!) */}
      {currentPage !== 'special_visitation_link' && isOwnerAuthenticated && (
        <Suspense fallback={null}>
          <OwnerTextEditor
            isOwner={isOwnerAuthenticated}
            currentPage={currentPage}
            onNavigatePage={(targetPage) => {
              if (targetPage === 'member_portal') {
                handleSwitchLeaderToMemberPortal();
              } else if (targetPage === 'admin_dashboard') {
                if (!adminSession) {
                  const ownerReg = storageService.getRegistrants().find(r => r.role === 'community_owner');
                  if (ownerReg) {
                    const sess: AdminSession = {
                      id: ownerReg.id,
                      email: ownerReg.phone,
                      name: ownerReg.fullName,
                      role: 'community_owner',
                      gender: ownerReg.gender || 'male',
                      permissions: ownerReg.permissions,
                      token: `own_${Date.now()}`
                    };
                    sessionStorage.setItem(ADMIN_SESSION_STORAGE_KEY, JSON.stringify(sess));
                    setAdminSession(sess);
                  }
                }
                setCurrentPage('admin_dashboard');
              } else {
                setCurrentPage(targetPage);
              }
            }}
          />
        </Suspense>
      )}

    </div>
  );
}
