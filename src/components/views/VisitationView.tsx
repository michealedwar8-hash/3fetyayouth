import React, { useState, useEffect, useRef, useMemo } from 'react';
import { AttendanceRecord, MeetingHolidayEntry, Registrant, SpecialAssignment, SpecialVisitedRecord, UserRole, VisitationNote } from '../../types';
import { 
  storageService, 
  safeStorage, 
  normalizeArabicNameForComparison, 
  isThreePartNameMatch,
  isVisitationModeLocked,
  isAssignmentsLocked,
  ACTIVE_VISITATION_MODE_STORAGE_KEY,
  ASSIGNMENTS_STORAGE_KEY,
  VISITATION_NOTES_STORAGE_KEY,
  isPollingFrozen,
  buildSpecialAssignmentUrl
} from '../../services/storageService';
import { getBaseMemberId, isCloudflareRealtimeConnected } from '../../cloudflareDb';
import { computeMemberAttendanceRegularityMap } from '../../utils/attendanceRegularity';
import { WhatsAppSelectorModal } from '../WhatsAppSelectorModal';
import { 
  Phone, 
  MessageCircle, 
  CheckSquare, 
  Square, 
  Users, 
  Shuffle, 
  Clock, 
  Calendar, 
  CheckCircle2, 
  RefreshCw, 
  Plus, 
  Trash2, 
  UserCheck, 
  Filter, 
  Search,
  Sparkles,
  HeartHandshake,
  FileText,
  X,
  Lock,
  ShieldCheck,
  Edit3,
  Save,
  Eye,
  Copy,
  Check,
  Link2,
  ExternalLink,
  ListChecks,
  ArrowRight,
  ChevronLeft
} from 'lucide-react';

interface VisitationViewProps {
  registrants: Registrant[];
  currentServantName: string;
  currentServantId?: string;
  currentServantGender?: 'male' | 'female';
  currentUserRole: UserRole;
  onRefresh: () => void;
}

export const VisitationView: React.FC<VisitationViewProps> = ({
  registrants,
  currentServantName,
  currentServantId,
  currentServantGender = 'male',
  currentUserRole,
  onRefresh,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  
  // Leadership roles
  const isResponsibleLeader = 
    currentUserRole === 'priest' ||
    currentUserRole === 'meeting_secretary' || 
    currentUserRole === 'community_manager' || 
    currentUserRole === 'community_owner' ||
    currentUserRole === 'service_secretary';

  // Permission: ONLY Community Owner and Community Manager can configure mode and create special assignments
  const isOwnerOrManager = 
    currentUserRole === 'community_owner' || 
    currentUserRole === 'community_manager';

  const canCreateSpecialAssignment = isOwnerOrManager;

  // Active community visitation mode chosen by Owner / Manager
  const [communityVisitationMode, setCommunityVisitationMode] = useState<'general' | 'special'>(() => storageService.getActiveVisitationMode());

  // Tab state:
  // For owner/manager, they can inspect general, special, or notes_log
  // For other roles, it strictly follows the communityVisitationMode (or notes_log for responsible leaders)
  const [activeTab, setActiveTab] = useState<'general' | 'special' | 'notes_log'>(() => storageService.getActiveVisitationMode());

  const effectiveTab: 'general' | 'special' | 'notes_log' = isOwnerOrManager
    ? activeTab
    : (activeTab === 'notes_log' && isResponsibleLeader ? 'notes_log' : communityVisitationMode);

  const handleSelectCommunityMode = (mode: 'general' | 'special') => {
    if (!isOwnerOrManager) return;
    // 1. Immediate UI update
    lastSyncedModeRef.current = mode;
    setCommunityVisitationMode(mode);
    setActiveTab(mode);
    if (mode === 'general') {
      lastSyncedAsgnSigRef.current = '[]';
      setSpecialAssignments([]);
    }
    // 2. Central mode persist & broadcast (atomically updates storage + Cloudflare D1 + WS)
    storageService.setActiveVisitationMode(mode);
    onRefresh();
  };

  const formatVisitDate = (isoString?: string) => {
    if (!isoString) return '';
    try {
      const d = new Date(isoString);
      return `${d.toLocaleDateString('ar-EG', { day: 'numeric', month: 'numeric', year: 'numeric' })} ${d.toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' })}`;
    } catch {
      return isoString;
    }
  };

  const NON_MEMBER_ROLES = new Set([
    'servant',
    'service_secretary',
    'meeting_secretary',
    'community_manager',
    'community_owner',
    'priest'
  ]);

  const [selectedMemberForNotes, setSelectedMemberForNotes] = useState<Registrant | null>(null);
  const [newNoteText, setNewNoteText] = useState('');
  const [noteSaveSuccess, setNoteSaveSuccess] = useState(false);
  const [visitationNotes, setVisitationNotes] = useState<VisitationNote[]>(() => storageService.getVisitationNotes());
  const [notesSearchQuery, setNotesSearchQuery] = useState('');
  
  const canServiceSecretaryViewAllGenders = Boolean(
    storageService.getRolePermissions('service_secretary')?.canViewAllGendersVisitation
  );
  const isGenderRestrictedUser =
    currentUserRole === 'servant' ||
    (currentUserRole === 'service_secretary' && !canServiceSecretaryViewAllGenders);

  // General visitation gender filter
  const [genderFilter, setGenderFilter] = useState<'servant_matched' | 'all' | 'male' | 'female'>(
    isGenderRestrictedUser ? 'servant_matched' : 'all'
  );
  const [visitedFilter, setVisitedFilter] = useState<'all' | 'unvisited' | 'visited'>('all');

  // Special Assignment creation & link management state
  const [showNewAssignmentModal, setShowNewAssignmentModal] = useState(false);
  const [selectedServantId, setSelectedServantId] = useState('');
  const [assignmentPeriodDays, setAssignmentPeriodDays] = useState(14);
  const [assignmentMemberCount, setAssignmentMemberCount] = useState(3);
  const [assignmentSelectionMode, setAssignmentSelectionMode] = useState<'random' | 'manual'>('random');
  const [manualSelectedIds, setManualSelectedIds] = useState<string[]>([]);
  const [manualSearchQuery, setManualSearchQuery] = useState('');

  // Edit existing special assignment members modal
  const [editingAssignment, setEditingAssignment] = useState<SpecialAssignment | null>(null);
  const [editAssignmentMemberIds, setEditAssignmentMemberIds] = useState<string[]>([]);
  const [editAssignmentPeriodDays, setEditAssignmentPeriodDays] = useState(14);
  const [editMemberSearchQuery, setEditMemberSearchQuery] = useState('');

  // Custom link UI feedback & WhatsApp forwarding
  const [copiedAssignmentLinkId, setCopiedAssignmentLinkId] = useState<string | null>(null);
  const [whatsAppServantModal, setWhatsAppServantModal] = useState<{
    phone: string;
    name: string;
    message: string;
  } | null>(null);

  // Visited youths modal state (strictly separated by 'general' vs 'special' mode)
  const [showVisitedYouthModal, setShowVisitedYouthModal] = useState(false);
  const [visitedModalMode, setVisitedModalMode] = useState<'general' | 'special'>('general');
  const [visitedModalSearchQuery, setVisitedModalSearchQuery] = useState('');

  // Special assignments & isolated Special Visitation database state
  const [specialAssignments, setSpecialAssignments] = useState<SpecialAssignment[]>(() => storageService.getSpecialAssignments());
  const [specialVisitedMap, setSpecialVisitedMap] = useState<Record<string, SpecialVisitedRecord>>(() => storageService.getSpecialVisitedMembers());
  // Live attendance & holidays state for real-time regularity badges
  const [attendanceRecords, setAttendanceRecords] = useState<AttendanceRecord[]>(() => storageService.getAttendanceRecords());
  const [meetingHolidays, setMeetingHolidays] = useState<Record<string, MeetingHolidayEntry>>(() => storageService.getMeetingHolidays());
  const [isAttendanceSessionActive, setIsAttendanceSessionActive] = useState<boolean>(() => Boolean(storageService.getAttendanceSession()?.isActive));
  // Master-Detail selection & mobile drill-down state for Special Visitation Assignments
  const [selectedSpecialAssignmentId, setSelectedSpecialAssignmentId] = useState<string | null>(null);
  const [mobileSpecialDetailOpen, setMobileSpecialDetailOpen] = useState<boolean>(false);
  // Optimistic visited state for instantaneous 0ms feedback in General Visitation
  const [optimisticGeneralVisited, setOptimisticGeneralVisited] = useState<Record<string, { isVisited: boolean; visitedBy?: string; visitedAt?: string }>>({});

  // 1. Compute youths visited strictly in GENERAL VISITATION (نظام الافتقاد العام فقط)
  const generalVisitedYouths = React.useMemo(() => {
    return registrants
      .filter(r => {
        if (r.role !== 'member' || NON_MEMBER_ROLES.has(r.role)) return false;
        if (r.status === 'cancelled' || r.status === 'blocked') return false;
        if (isGenderRestrictedUser && (r.gender || 'male') !== currentServantGender) return false;
        const opt = optimisticGeneralVisited[r.id];
        const isOptVisited = opt !== undefined ? opt.isVisited : Boolean(r.isVisitedGeneral);
        return isOptVisited;
      })
      .map(r => {
        const opt = optimisticGeneralVisited[r.id];
        return {
          ...r,
          visitedBy: (opt && opt.visitedBy) || r.lastVisitedBy || 'أحد الخدام',
          visitedAt: (opt && opt.visitedAt) || r.lastVisitedAt
        };
      })
      .sort((a, b) => (a.fullName || '').localeCompare(b.fullName || '', 'ar'));
  }, [registrants, optimisticGeneralVisited, isGenderRestrictedUser, currentServantGender]);

  // 2. Compute youths visited strictly in SPECIAL VISITATION (نظام الافتقاد الخاص فقط - منعزل تماماً عن العام)
  const specialVisitedYouths = React.useMemo(() => {
    const completedInSpecial = new Map<string, { visitedBy: string; visitedAt?: string; assignmentId?: string }>();
    const addSpecialRecord = (rawId: string, info: { visitedBy: string; visitedAt?: string; assignmentId?: string }) => {
      if (!rawId) return;
      completedInSpecial.set(rawId, info);
      const base = getBaseMemberId(rawId);
      if (base) completedInSpecial.set(base, info);
      const bare = base.replace(/^reg_member_/, '');
      if (bare) completedInSpecial.set(bare, info);
    };
    Object.entries(specialVisitedMap || {}).forEach(([memberId, rec]) => {
      if (rec && rec.memberId) {
        addSpecialRecord(memberId, {
          visitedBy: rec.visitedBy || 'أحد الخدام',
          visitedAt: rec.visitedAt,
          assignmentId: rec.assignmentId
        });
      }
    });
    specialAssignments.forEach(asgn => {
      (asgn.completedMemberIds || []).forEach(id => {
        const details = asgn.completedDetails?.[id] || asgn.completedDetails?.[getBaseMemberId(id)];
        addSpecialRecord(id, {
          visitedBy: details?.visitedBy || asgn.servantName || 'أحد الخدام',
          visitedAt: details?.visitedAt || asgn.startDate,
          assignmentId: asgn.id
        });
      });
    });

    const findSpecialInfo = (rId: string) => {
      const base = getBaseMemberId(rId);
      const bare = base.replace(/^reg_member_/, '');
      return completedInSpecial.get(rId) || completedInSpecial.get(base) || completedInSpecial.get(bare);
    };

    return registrants
      .filter(r => {
        if (r.role !== 'member' || NON_MEMBER_ROLES.has(r.role)) return false;
        if (r.status === 'cancelled' || r.status === 'blocked') return false;
        return Boolean(findSpecialInfo(r.id));
      })
      .map(r => {
        const specialInfo = findSpecialInfo(r.id);
        return {
          ...r,
          visitedBy: specialInfo?.visitedBy || 'أحد الخدام',
          visitedAt: specialInfo?.visitedAt,
          assignmentId: specialInfo?.assignmentId
        };
      })
      .sort((a, b) => (a.fullName || '').localeCompare(b.fullName || '', 'ar'));
  }, [registrants, specialAssignments, specialVisitedMap]);

  const onRefreshRef = useRef(onRefresh);
  useEffect(() => {
    onRefreshRef.current = onRefresh;
  }, [onRefresh]);

  const computeAttendanceSig = (records: AttendanceRecord[]) => {
    if (!records || records.length === 0) return '0';
    let hash = records.length;
    for (let i = 0; i < records.length; i++) {
      const r = records[i];
      const s = `${r?.registrantId || ''}|${r?.date || ''}`;
      for (let j = 0; j < s.length; j++) {
        hash = ((hash << 5) - hash + s.charCodeAt(j)) | 0;
      }
    }
    return `${records.length}:${hash}`;
  };

  const lastSyncedAsgnSigRef = useRef<string>(JSON.stringify(specialAssignments));
  const lastSyncedVisitedSigRef = useRef<string>(JSON.stringify(specialVisitedMap));
  const lastSyncedNotesSigRef = useRef<string>(JSON.stringify(visitationNotes));
  const lastSyncedModeRef = useRef<'general' | 'special'>(communityVisitationMode);
  const lastSyncedAttSigRef = useRef<string>(computeAttendanceSig(attendanceRecords));
  const lastSyncedHolidaysSigRef = useRef<string>(JSON.stringify(meetingHolidays));
  const lastSyncedSessionActiveRef = useRef<boolean>(isAttendanceSessionActive);

  // Sync state from localStorage ONLY when serialized snapshot actually changes (zero flicker / zero redundant renders)
  const syncLocalVisitationStateIfChanged = (allowTabAutoSwitch = false) => {
    const nextAssignments = storageService.getSpecialAssignments();
    const asgnSig = JSON.stringify(nextAssignments);
    if (asgnSig !== lastSyncedAsgnSigRef.current) {
      lastSyncedAsgnSigRef.current = asgnSig;
      setSpecialAssignments(nextAssignments);
    }

    const nextVisited = storageService.getSpecialVisitedMembers();
    const visitedSig = JSON.stringify(nextVisited);
    if (visitedSig !== lastSyncedVisitedSigRef.current) {
      lastSyncedVisitedSigRef.current = visitedSig;
      setSpecialVisitedMap(nextVisited);
    }

    const nextNotes = storageService.getVisitationNotes();
    const notesSig = JSON.stringify(nextNotes);
    if (notesSig !== lastSyncedNotesSigRef.current) {
      lastSyncedNotesSigRef.current = notesSig;
      setVisitationNotes(nextNotes);
    }

    const nextMode = storageService.getActiveVisitationMode();
    if (nextMode !== lastSyncedModeRef.current) {
      lastSyncedModeRef.current = nextMode;
      setCommunityVisitationMode(nextMode);
      if (allowTabAutoSwitch && !isOwnerOrManager) {
        setActiveTab(prev => (prev === 'notes_log' && isResponsibleLeader ? 'notes_log' : nextMode));
      }
    }

    const nextAttendance = storageService.getAttendanceRecords();
    const attSig = computeAttendanceSig(nextAttendance);
    if (attSig !== lastSyncedAttSigRef.current) {
      lastSyncedAttSigRef.current = attSig;
      setAttendanceRecords(nextAttendance);
    }

    const nextHolidays = storageService.getMeetingHolidays();
    const holSig = JSON.stringify(nextHolidays);
    if (holSig !== lastSyncedHolidaysSigRef.current) {
      lastSyncedHolidaysSigRef.current = holSig;
      setMeetingHolidays(nextHolidays);
    }

    const nextSessionActive = Boolean(storageService.getAttendanceSession()?.isActive);
    if (nextSessionActive !== lastSyncedSessionActiveRef.current) {
      lastSyncedSessionActiveRef.current = nextSessionActive;
      setIsAttendanceSessionActive(nextSessionActive);
    }
  };

  // Realtime storage subscription + lightweight (~2KB) adaptive cloud fallback polling (NO heavy 2s full-DB fetch)
  useEffect(() => {
    const unsub = storageService.subscribe(() => {
      syncLocalVisitationStateIfChanged(true);
    });

    // Immediate lightweight (~2KB) pull on mount to pick up latest special assignments without downloading the entire DB
    storageService.fetchLiveSpecialAssignmentsFromCloud(false)
      .then((res: { changed?: boolean }) => {
        if (!isAssignmentsLocked()) {
          syncLocalVisitationStateIfChanged(false);
        }
        if (res.changed) {
          onRefreshRef.current();
        }
      })
      .catch(() => {});

    // Calm adaptive fallback timer: 12s when WebSocket live, 5s when WS disconnected; paused when tab is hidden
    let timerId: ReturnType<typeof setTimeout> | null = null;
    let disposed = false;
    const scheduleNextPoll = () => {
      if (disposed) return;
      const delayMs = isCloudflareRealtimeConnected() ? 12000 : 5000;
      timerId = setTimeout(async () => {
        if (disposed) return;
        if (
          !isPollingFrozen() &&
          !isAssignmentsLocked() &&
          (typeof document === 'undefined' || !document.hidden)
        ) {
          try {
            const res = await storageService.fetchLiveSpecialAssignmentsFromCloud(false);
            if (!disposed && !isAssignmentsLocked()) {
              syncLocalVisitationStateIfChanged(false);
              if (res.changed) onRefreshRef.current();
            }
          } catch {}
        }
        scheduleNextPoll();
      }, delayMs);
    };
    scheduleNextPoll();

    return () => {
      disposed = true;
      unsub();
      if (timerId) clearTimeout(timerId);
    };
  }, [isOwnerOrManager, isResponsibleLeader]);

  // Reconcile optimistic visited state when registrants change (without wiping/flickering specialAssignments)
  useEffect(() => {
    if (!isAssignmentsLocked()) {
      syncLocalVisitationStateIfChanged(false);
    }
    setOptimisticGeneralVisited(prev => {
      let changed = false;
      const next = { ...prev };
      for (const [id, opt] of Object.entries(next)) {
        const found = registrants.find(r => r.id === id);
        if (found && Boolean(found.isVisitedGeneral) === Boolean(opt.isVisited)) {
          delete next[id];
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [registrants]);

  const servantsList = useMemo(
    () => registrants.filter(r => r.role === 'servant' || r.role === 'service_secretary' || r.role === 'meeting_secretary' || r.role === 'priest' || r.role === 'community_owner' || r.role === 'community_manager'),
    [registrants]
  );

  // O(1) lookup map for visitation notes count per member (matches exact + normalized base/bare IDs)
  const notesCountByMemberId = useMemo(() => {
    const map = new Map<string, number>();
    for (let i = 0; i < visitationNotes.length; i++) {
      const mid = visitationNotes[i]?.memberId;
      if (!mid) continue;
      const base = getBaseMemberId(mid);
      const bare = base.replace(/^reg_member_/, '');
      const keys = new Set([mid, base, bare, bare ? `reg_member_${bare}` : ''].filter(Boolean));
      keys.forEach((k) => map.set(k, (map.get(k) || 0) + 1));
    }
    return map;
  }, [visitationNotes]);

  // O(N + R) memoized live attendance regularity map (updates instantly on attendance/holiday changes)
  const attendanceRegularityMap = useMemo(
    () =>
      computeMemberAttendanceRegularityMap(
        registrants,
        attendanceRecords,
        meetingHolidays,
        isAttendanceSessionActive
      ),
    [registrants, attendanceRecords, meetingHolidays, isAttendanceSessionActive]
  );

  // Filter General Visitation list - STRICTLY makhdomeen only (never servants or leaders)
  const generalList = useMemo(() => {
    const q = searchQuery.toLowerCase().trim();
    return registrants.filter((member) => {
      if (member.role !== 'member' || NON_MEMBER_ROLES.has(member.role)) return false;
      if (member.status === 'cancelled' || member.status === 'blocked') return false;

      if (isGenderRestrictedUser) {
        if ((member.gender || 'male') !== currentServantGender) return false;
      } else if (genderFilter === 'servant_matched') {
        if (member.gender !== currentServantGender) return false;
      } else if (genderFilter === 'male') {
        if (member.gender !== 'male') return false;
      } else if (genderFilter === 'female') {
        if (member.gender !== 'female') return false;
      }

      const isVisited = optimisticGeneralVisited[member.id] !== undefined
        ? optimisticGeneralVisited[member.id].isVisited
        : Boolean(member.isVisitedGeneral);

      if (visitedFilter === 'unvisited' && isVisited) return false;
      if (visitedFilter === 'visited' && !isVisited) return false;

      if (q && !(member.fullName || '').toLowerCase().includes(q) && !(member.phone || '').includes(q) && !(member.uniqueCode || '').toLowerCase().includes(q)) return false;

      return true;
    }).sort((a, b) => {
      const aOpt = optimisticGeneralVisited[a.id];
      const bOpt = optimisticGeneralVisited[b.id];
      const aVisited = aOpt !== undefined ? aOpt.isVisited : Boolean(a.isVisitedGeneral);
      const bVisited = bOpt !== undefined ? bOpt.isVisited : Boolean(b.isVisitedGeneral);

      if (aVisited !== bVisited) {
        return aVisited ? 1 : -1;
      }
      return (a.fullName || '').localeCompare(b.fullName || '', 'ar');
    });
  }, [registrants, isGenderRestrictedUser, currentServantGender, genderFilter, optimisticGeneralVisited, visitedFilter, searchQuery]);

  // Toggle general visitation with instant optimistic zero-delay update (no hanging/freezing)
  const handleToggleGeneralVisit = (memberId: string) => {
    const youth = registrants.find(r => r.id === memberId);
    const currentlyVisited = optimisticGeneralVisited[memberId] !== undefined
      ? optimisticGeneralVisited[memberId].isVisited
      : Boolean(youth?.isVisitedGeneral);
    const nextState = !currentlyVisited;
    const nowIso = new Date().toISOString();

    // 1. Instant 0ms optimistic UI update (check icon toggles immediately!)
    setOptimisticGeneralVisited(prev => ({
      ...prev,
      [memberId]: {
        isVisited: nextState,
        visitedBy: nextState ? currentServantName : undefined,
        visitedAt: nextState ? nowIso : undefined
      }
    }));

    // 2. Persist in storage & cloud without blocking the UI
    try {
      storageService.toggleGeneralVisitation(memberId, currentServantName);
    } catch (e) {
      console.warn('Could not persist general visitation toggle:', e);
    }

    // 3. Notify parent
    onRefresh();
  };

  // Toggle special assignment member visited with instant optimistic zero-delay update (Isolated strictly to Special Visitation)
  const handleToggleSpecialVisit = (assignmentId: string, memberId: string) => {
    const nowIso = new Date().toISOString();
    let isNowCompleted = false;
    let actorName = currentServantName;

    // 1. Instant 0ms optimistic UI update for special assignments
    setSpecialAssignments(prevAssignments => 
      prevAssignments.map(asgn => {
        if (asgn.id !== assignmentId) return asgn;
        actorName = currentServantName || asgn.servantName || 'خادم';
        const currentCompleted = new Set(asgn.completedMemberIds || []);
        const nextDetails = { ...(asgn.completedDetails || {}) };
        if (currentCompleted.has(memberId)) {
          currentCompleted.delete(memberId);
          delete nextDetails[memberId];
          isNowCompleted = false;
        } else {
          currentCompleted.add(memberId);
          nextDetails[memberId] = { visitedBy: actorName, visitedAt: nowIso };
          isNowCompleted = true;
        }
        return {
          ...asgn,
          completedMemberIds: Array.from(currentCompleted),
          completedDetails: nextDetails
        };
      })
    );

    // 2. Optimistically update ONLY Special Visitation visited database (NEVER General Visitation)
    setSpecialVisitedMap(prev => {
      const next = { ...prev };
      if (isNowCompleted) {
        next[memberId] = {
          memberId,
          visitedBy: actorName,
          visitedAt: nowIso,
          assignmentId
        };
      } else {
        delete next[memberId];
      }
      return next;
    });

    // 3. Persist in storage & cloud via atomic Special Visitation endpoint
    try {
      storageService.toggleSpecialAssignmentMemberVisited(assignmentId, memberId, currentServantName);
    } catch (e) {
      console.warn('Could not persist special visitation toggle:', e);
    }

    // 4. Notify parent
    onRefresh();
  };

  // Toggle/uncheck a member directly from the "تم افتقادهم" modal (General or Special)
  const handleToggleVisitedFromModal = (memberId: string) => {
    if (visitedModalMode === 'general') {
      handleToggleGeneralVisit(memberId);
    } else {
      setSpecialVisitedMap(prev => {
        const next = { ...prev };
        delete next[memberId];
        return next;
      });
      setSpecialAssignments(prev =>
        prev.map(asgn => {
          if (!(asgn.completedMemberIds || []).includes(memberId)) return asgn;
          const nextDetails = { ...(asgn.completedDetails || {}) };
          delete nextDetails[memberId];
          return {
            ...asgn,
            completedMemberIds: (asgn.completedMemberIds || []).filter(id => id !== memberId),
            completedDetails: nextDetails
          };
        })
      );
      storageService.toggleSpecialVisitedMemberDirect(memberId, currentServantName);
      onRefresh();
    }
  };

  // Create Special Assignment (restricted to community_owner and community_manager)
  const handleCreateSpecialAssignment = () => {
    if (!canCreateSpecialAssignment) return;
    if (!selectedServantId) return;
    if (assignmentSelectionMode === 'manual' && manualSelectedIds.length === 0) return;
    const targetServant = registrants.find(r => r.id === selectedServantId);
    if (!targetServant) return;

    const newAsgn = storageService.createSpecialAssignment(
      selectedServantId,
      targetServant.fullName,
      assignmentSelectionMode === 'manual' ? manualSelectedIds.length : assignmentMemberCount,
      assignmentPeriodDays,
      assignmentSelectionMode === 'manual' ? manualSelectedIds : undefined
    );

    // createSpecialAssignment already atomically sets visitationMode='special' and syncs to D1 + WS
    lastSyncedModeRef.current = 'special';
    setCommunityVisitationMode('special');
    setActiveTab('special');
    setSpecialAssignments(prev => {
      const filtered = prev.filter(a => a.id !== newAsgn.id);
      const next = [newAsgn, ...filtered];
      lastSyncedAsgnSigRef.current = JSON.stringify(next);
      return next;
    });
    setSelectedSpecialAssignmentId(newAsgn.id);

    setShowNewAssignmentModal(false);
    setSelectedServantId('');
    setAssignmentSelectionMode('random');
    setManualSelectedIds([]);
    setManualSearchQuery('');
    onRefresh();
  };

  // Rotate special assignment (random new batch + automatically rotates custom link)
  const handleRotateAssignment = (assignmentId: string) => {
    const updated = storageService.rotateSpecialAssignment(assignmentId);
    if (updated) {
      setSpecialAssignments(prev => prev.map(a => a.id === assignmentId ? updated : a));
    } else {
      setSpecialAssignments(storageService.getSpecialAssignments());
    }
    onRefresh();
  };

  const handleOpenEditAssignment = (assignment: SpecialAssignment) => {
    setEditingAssignment(assignment);
    setEditAssignmentMemberIds([...(assignment.assignedMemberIds || [])]);
    setEditAssignmentPeriodDays(assignment.periodDays || 14);
    setEditMemberSearchQuery('');
  };

  const handleSaveEditAssignment = () => {
    if (!isOwnerOrManager || !editingAssignment || editAssignmentMemberIds.length === 0) return;
    const updated = storageService.updateSpecialAssignmentMembers(
      editingAssignment.id,
      editAssignmentMemberIds,
      editAssignmentPeriodDays
    );
    if (updated) {
      setSpecialAssignments(prev => prev.map(a => a.id === editingAssignment.id ? updated : a));
    }
    setEditingAssignment(null);
    setEditAssignmentMemberIds([]);
    setEditMemberSearchQuery('');
    onRefresh();
  };

  const handleRegenerateAssignmentLink = (assignmentId: string) => {
    if (!isOwnerOrManager) return;
    const updated = storageService.regenerateSpecialAssignmentLink(assignmentId);
    if (updated) {
      setSpecialAssignments(prev => prev.map(a => a.id === assignmentId ? updated : a));
    }
    onRefresh();
  };

  const handleCopyAssignmentLink = async (assignment: SpecialAssignment, servantRecord?: Registrant) => {
    const url = buildSpecialAssignmentUrl(
      assignment,
      servantRecord?.uniqueCode || assignment.servantId,
      servantRecord?.role,
      false
    );
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      try {
        const ta = document.createElement('textarea');
        ta.value = url;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      } catch {}
    }
    setCopiedAssignmentLinkId(assignment.id);
    setTimeout(() => {
      setCopiedAssignmentLinkId(prev => (prev === assignment.id ? null : prev));
    }, 2500);
  };

  const handleSendAssignmentLinkWhatsApp = (assignment: SpecialAssignment, servantRecord?: Registrant) => {
    const url = buildSpecialAssignmentUrl(
      assignment,
      servantRecord?.uniqueCode || assignment.servantId,
      servantRecord?.role,
      false
    );
    if (!url) return;
    const phone = servantRecord?.whatsapp || servantRecord?.phone || '';
    const msg = `سلام ونعمة يا ${assignment.servantName} 🕊️❤️\nتم تجهيز تكليف الافتقاد الخاص بك (${assignment.assignedMemberIds.length} مخدومين لمدة ${assignment.periodDays} يوم).\n\nتقدر تفتح قائمة مخدوميك وتسجل الافتقاد والملاحظات مباشرة من الرابط الخاص بك (بدون كلمة مرور):\n${url}`;
    setWhatsAppServantModal({
      phone,
      name: assignment.servantName,
      message: msg
    });
  };

  const handleDeleteAssignment = (assignmentId: string) => {
    setSpecialAssignments(prev => prev.filter(a => a.id !== assignmentId));
    storageService.deleteSpecialAssignment(assignmentId);
    onRefresh();
  };

  // Save manual note for member
  const handleSaveNote = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedMemberForNotes || !newNoteText.trim()) return;

    storageService.addVisitationNote({
      memberId: selectedMemberForNotes.id,
      memberName: selectedMemberForNotes.fullName,
      authorName: currentServantName,
      authorRole: currentUserRole,
      notes: newNoteText.trim()
    });

    setVisitationNotes(storageService.getVisitationNotes());
    setNewNoteText('');
    setNoteSaveSuccess(true);
    setTimeout(() => setNoteSaveSuccess(false), 4000);
    onRefresh();
  };

  const handleDeleteNote = (noteId: string) => {
    if (!isResponsibleLeader) return;
    storageService.deleteVisitationNote(noteId);
    setVisitationNotes(storageService.getVisitationNotes());
    onRefresh();
  };

  // Direct Phone Call handler: tel:...
  const getTelLink = (phone: string) => {
    const cleanDigits = phone.replace(/\D/g, '');
    return `tel:${cleanDigits.startsWith('+') ? cleanDigits : '+' + cleanDigits}`;
  };

  // WhatsApp chat greeting message
  const getWhatsAppGreeting = (memberName: string) =>
    `سلام ونعمة يا ${memberName.split(' ')[0]}، بفتقدك من اجتماع الثلاثة فتية للشباب السوداني.`;

  return (
    <div className="space-y-6">
      
      {/* Top Header Card */}
      <div className="bg-white p-5 rounded-3xl shadow-xs border border-slate-200/80 flex flex-col md:flex-row items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-xl font-black text-slate-900 flex items-center gap-2">
              <HeartHandshake className="w-6 h-6 text-emerald-600" />
              <span>نظام الافتقاد والمتابعة الرعوية</span>
            </h2>
            <span className="text-xs bg-emerald-100 text-emerald-800 font-bold px-2.5 py-0.5 rounded-full">
              الخادم الحالي: {currentServantName} ({currentServantGender === 'male' ? 'خادم' : 'خادمة'})
            </span>
          </div>
          <p className="text-xs text-slate-500 mt-1">
            الاتصال والتواصل المباشر مع المخدومين وتحديد الافتقاد لمنع التكرار بين الخدام، بالإضافة للافتقاد الخاص الدوري.
          </p>
        </div>

        {/* If Owner or Manager: They have the master switch to set the community-wide visitation system AND navigation tabs */}
        {isOwnerOrManager ? (
          <div className="flex flex-col sm:flex-row items-center gap-2 bg-slate-50 p-2.5 rounded-2xl border border-slate-200 text-xs font-bold">
            <div className="flex items-center gap-1.5 text-slate-600 pl-2 sm:border-l border-slate-200">
              <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" />
              <span>نظام الاجتماع:</span>
            </div>

            {/* مربع تصحيح: النظام العام */}
            <button
              type="button"
              onClick={() => handleSelectCommunityMode('general')}
              className={`px-3 py-1.5 rounded-xl transition flex items-center gap-1.5 cursor-pointer border shadow-2xs ${
                communityVisitationMode === 'general' 
                  ? 'bg-emerald-600 text-white border-emerald-600 shadow-xs' 
                  : 'bg-white text-slate-700 border-slate-200 hover:border-slate-300'
              }`}
              title="تفعيل النظام العام لجميع الخدام"
            >
              <div className={`w-4 h-4 rounded-md flex items-center justify-center border transition shrink-0 ${
                communityVisitationMode === 'general' ? 'bg-white text-emerald-600 border-white' : 'border-slate-400 bg-slate-50'
              }`}>
                {communityVisitationMode === 'general' ? (
                  <CheckSquare className="w-3.5 h-3.5 text-emerald-600 fill-emerald-600" />
                ) : (
                  <Square className="w-3.5 h-3.5 text-slate-400" />
                )}
              </div>
              <Users className="w-3.5 h-3.5" />
              <span>النظام العام</span>
            </button>
            
            {/* مربع تصحيح: النظام الخاص */}
            <button
              type="button"
              onClick={() => handleSelectCommunityMode('special')}
              className={`px-3 py-1.5 rounded-xl transition flex items-center gap-1.5 cursor-pointer border shadow-2xs ${
                communityVisitationMode === 'special' 
                  ? 'bg-emerald-600 text-white border-emerald-600 shadow-xs' 
                  : 'bg-white text-slate-700 border-slate-200 hover:border-slate-300'
              }`}
              title="تفعيل الافتقاد الخاص لجميع الخدام"
            >
              <div className={`w-4 h-4 rounded-md flex items-center justify-center border transition shrink-0 ${
                communityVisitationMode === 'special' ? 'bg-white text-emerald-600 border-white' : 'border-slate-400 bg-slate-50'
              }`}>
                {communityVisitationMode === 'special' ? (
                  <CheckSquare className="w-3.5 h-3.5 text-emerald-600 fill-emerald-600" />
                ) : (
                  <Square className="w-3.5 h-3.5 text-slate-400" />
                )}
              </div>
              <Shuffle className="w-3.5 h-3.5" />
              <span>الافتقاد الخاص</span>
            </button>

            {/* Notes Log */}
            <button
              type="button"
              onClick={() => setActiveTab('notes_log')}
              className={`px-3 py-1.5 rounded-xl transition flex items-center gap-1.5 cursor-pointer border shadow-2xs ${
                activeTab === 'notes_log' ? 'bg-purple-900 text-amber-300 border-purple-900 shadow-xs font-black' : 'bg-purple-50 text-purple-800 border-purple-200 hover:bg-purple-100'
              }`}
            >
              <FileText className="w-3.5 h-3.5" />
              <span>الملاحظات 🔒 ({visitationNotes.length})</span>
            </button>
          </div>
        ) : (
          /* For Servants & Non-Owner/Manager: Strictly NO switcher tabs! Show ONLY the active system badge */
          <div className="flex items-center gap-2 bg-emerald-50 border border-emerald-200/90 px-4 py-2.5 rounded-2xl shadow-2xs">
            <div className="w-8 h-8 rounded-xl bg-emerald-600 text-white flex items-center justify-center shrink-0">
              {communityVisitationMode === 'general' ? <Users className="w-4 h-4" /> : <Shuffle className="w-4 h-4" />}
            </div>
            <div>
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] text-emerald-800 font-bold">نظام الافتقاد المعتمد:</span>
                <span className="text-xs font-black text-slate-900 bg-white px-2 py-0.5 rounded-md border border-emerald-300">
                  {communityVisitationMode === 'general' ? 'النظام العام' : 'الافتقاد الخاص (تكليف محدد بفترة)'}
                </span>
              </div>
              <p className="text-[10px] text-slate-500 mt-0.5">
                معتمد حالياً بواسطة إدارة المجتمع (مسؤول ومدير المجتمع)
              </p>
            </div>

            {isResponsibleLeader && (
              <button
                type="button"
                onClick={() => setActiveTab(activeTab === 'notes_log' ? communityVisitationMode : 'notes_log')}
                className={`mr-2 px-3 py-1.5 rounded-xl transition flex items-center gap-1.5 cursor-pointer border text-xs font-bold ${
                  activeTab === 'notes_log' ? 'bg-purple-900 text-amber-300 border-purple-900 shadow-xs' : 'bg-purple-100 text-purple-900 border-purple-200 hover:bg-purple-200'
                }`}
                title="متابعة ملاحظات المخدومين"
              >
                <FileText className="w-3.5 h-3.5" />
                <span>متابعة الملاحظات 🔒</span>
              </button>
            )}
          </div>
        )}
      </div>

      {/* ========================================================
          TAB 1: الافتقاد العام (General Visitation)
          - Male servants see male youths, Female servants see female youths
          - Real-time checkmark: "خلاص تم افتقاده و يفتقدوا واحد غيره"
          - Direct Call and direct WhatsApp buttons
          ======================================================== */}
      {effectiveTab === 'general' && (
        <div className="space-y-4">
          
          {/* Controls Bar */}
          <div className="bg-white p-4 rounded-3xl border border-slate-200/80 flex flex-wrap items-center justify-between gap-3 text-xs">
            {!isGenderRestrictedUser && (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-slate-500 font-bold">عرض المخدومين:</span>

                <button
                  type="button"
                  onClick={() => setGenderFilter('all')}
                  className={`px-3 py-1.5 rounded-xl font-bold transition border cursor-pointer ${
                    genderFilter === 'all' 
                      ? 'bg-slate-900 text-white border-slate-900' 
                      : 'bg-white text-slate-600 border-slate-200 hover:border-slate-300'
                  }`}
                >
                  الكل (ذكور وإناث)
                </button>

                <button
                  type="button"
                  onClick={() => setGenderFilter('servant_matched')}
                  className={`px-3 py-1.5 rounded-xl font-bold transition border cursor-pointer ${
                    genderFilter === 'servant_matched' 
                      ? 'bg-emerald-50 text-emerald-800 border-emerald-300' 
                      : 'bg-white text-slate-600 border-slate-200 hover:border-slate-300'
                  }`}
                >
                  المطابق لرتبتك ({currentServantGender === 'male' ? 'ذكور فقط 👦' : 'إناث فقط 👧'})
                </button>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2">
              {/* زرار تم افتقادهم في النظام العام */}
              <button
                type="button"
                onClick={() => {
                  setVisitedModalMode('general');
                  setVisitedModalSearchQuery('');
                  setShowVisitedYouthModal(true);
                }}
                className="px-3.5 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-emerald-300 border border-slate-700 font-bold text-xs shadow-xs transition flex items-center justify-center gap-1.5 cursor-pointer"
                title="عرض المخدومين الذين تم افتقادهم في نظام الافتقاد العام"
              >
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                <span>تم افتقادهم ({generalVisitedYouths.length})</span>
              </button>

              {/* Visited / Unvisited filter */}
              <div className="flex items-center gap-1 bg-slate-100 p-1 rounded-xl">
                <button
                  type="button"
                  onClick={() => setVisitedFilter('all')}
                  className={`px-2.5 py-1 rounded-lg font-bold text-[11px] cursor-pointer ${visitedFilter === 'all' ? 'bg-white text-slate-900 shadow-2xs' : 'text-slate-500'}`}
                >
                  الكل ({generalList.length})
                </button>
                <button
                  type="button"
                  onClick={() => setVisitedFilter('unvisited')}
                  className={`px-2.5 py-1 rounded-lg font-bold text-[11px] cursor-pointer ${visitedFilter === 'unvisited' ? 'bg-amber-500 text-slate-950 shadow-2xs' : 'text-slate-500'}`}
                >
                  بانتظار الافتقاد
                </button>
                <button
                  type="button"
                  onClick={() => setVisitedFilter('visited')}
                  className={`px-2.5 py-1 rounded-lg font-bold text-[11px] cursor-pointer ${visitedFilter === 'visited' ? 'bg-emerald-600 text-white shadow-2xs' : 'text-slate-500'}`}
                >
                  تم افتقادهم ✓
                </button>
              </div>

              {/* Search */}
              <div className="relative w-48">
                <input
                  type="text"
                  placeholder="بحث بالاسم..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="w-full text-xs rounded-xl border border-slate-300 py-1.5 pr-7 pl-2 focus:outline-hidden focus:border-emerald-500"
                />
                <Search className="w-3.5 h-3.5 text-slate-400 absolute right-2 top-2" />
              </div>
            </div>
          </div>

          {/* Youths List for General Visitation */}
          <div className="bg-white rounded-3xl shadow-xs border border-slate-200/80 overflow-hidden">
            <div className="divide-y divide-slate-100">
              {generalList.length === 0 ? (
                <div className="p-12 text-center text-slate-400">
                  <Users className="w-12 h-12 mx-auto mb-2 opacity-30" />
                  <p className="text-sm font-bold">لا يوجد مخدومين مطابقين لمعايير الفلترة</p>
                </div>
              ) : (
                generalList.map((youth) => {
                  const opt = optimisticGeneralVisited[youth.id];
                  const isVisited = opt !== undefined ? opt.isVisited : Boolean(youth.isVisitedGeneral);
                  const visitedBy = opt !== undefined ? opt.visitedBy : (youth.lastVisitedBy || 'أحد الخدام');
                  const visitedAt = opt !== undefined ? opt.visitedAt : youth.lastVisitedAt;
                  const regularity = attendanceRegularityMap.get(youth.id) || attendanceRegularityMap.get(getBaseMemberId(youth.id));

                  return (
                    <div 
                      key={youth.id} 
                      className={`p-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 transition ${
                        isVisited ? 'bg-emerald-50/20' : 'hover:bg-slate-50/70'
                      }`}
                    >
                      {/* Member Info with Checkbox BEFORE the name */}
                      <div className="flex items-center gap-3.5">
                        {/* مربع تصحيح الافتقاد (قبل اسم المخدوم مباشرة) */}
                        <button
                          type="button"
                          onClick={() => handleToggleGeneralVisit(youth.id)}
                          className={`w-7 h-7 rounded-xl flex items-center justify-center transition shrink-0 cursor-pointer ${
                            isVisited 
                              ? 'bg-emerald-600 text-white shadow-xs ring-2 ring-emerald-500/30' 
                              : 'bg-white border-2 border-slate-300 hover:border-emerald-500 text-slate-400'
                          }`}
                          title={isVisited ? 'تم الافتقاد ✓ (اضغط للإلغاء)' : 'اضغط لوضع علامة صح (تم افتقاده)'}
                        >
                          {isVisited ? <CheckSquare className="w-4 h-4 text-white" /> : <Square className="w-4 h-4 text-slate-400" />}
                        </button>

                        <div className="w-11 h-13 rounded-xl overflow-hidden bg-slate-100 border border-slate-200 shrink-0 flex items-center justify-center">
                          {youth.photoUrl && youth.photoUrl.trim() !== '' ? (
                            <img src={youth.photoUrl} alt="" className="w-full h-full object-cover" />
                          ) : (
                            <span className="text-xs font-bold text-slate-400">{(youth.fullName || '?').charAt(0)}</span>
                          )}
                        </div>

                        {/* Details */}
                        <div>
                          <div className="flex items-center gap-2 flex-wrap">
                            {isVisited ? (
                              <del 
                                className="text-sm font-black text-slate-400 select-none block"
                                style={{ 
                                  textDecoration: 'line-through', 
                                  textDecorationColor: '#059669', 
                                  textDecorationThickness: '3px',
                                  color: '#94a3b8'
                                }}
                              >
                                {youth.fullName}
                              </del>
                            ) : (
                              <h4 className="text-sm font-black text-slate-900 select-none">
                                {youth.fullName}
                              </h4>
                            )}
                            {regularity && (
                              <span
                                title={regularity.tooltip}
                                className={`inline-flex items-center gap-1.5 text-[11px] font-bold px-2 py-0.5 rounded-lg border whitespace-nowrap ${regularity.badgeClass}`}
                              >
                                <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${regularity.dotClass}`} />
                                <span>{regularity.label}</span>
                              </span>
                            )}
                            {isVisited && (
                              <span className="text-[10px] bg-emerald-100 text-emerald-800 font-black px-2 py-0.5 rounded-full border border-emerald-300 shadow-2xs">
                                تم الافتقاد ✓
                              </span>
                            )}
                            <span className="text-[10px] bg-slate-100 text-slate-600 px-2 py-0.2 rounded-full font-bold">
                              {youth.gender === 'male' ? 'ولد 👦' : 'بنت 👧'}
                            </span>
                            <span className="text-[10px] font-mono bg-slate-50 border border-slate-200 text-slate-600 px-1.5 py-0.2 rounded-md">
                              {youth.uniqueCode}
                            </span>
                          </div>

                          <div className="flex items-center gap-3 text-xs text-slate-500 mt-0.5">
                            <span className="font-mono text-slate-700" dir="ltr">{youth.phone}</span>
                            <span>•</span>
                            <span>الميلاد: {youth.dob}</span>
                          </div>

                          {/* Visitation Status Label for other servants & all roles */}
                          {isVisited ? (
                            <div className="mt-1 flex items-center gap-1.5 text-[11px] text-emerald-950 font-bold bg-emerald-100/90 border border-emerald-300 px-2.5 py-1 rounded-xl inline-flex flex-wrap shadow-2xs">
                              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                              <span>تم الافتقاد بواسطة الخادم: <span className="underline decoration-emerald-500 font-black">{visitedBy}</span></span>
                              {visitedAt && (
                                <span className="text-[10px] text-emerald-800 font-mono">({formatVisitDate(visitedAt)})</span>
                              )}
                            </div>
                          ) : (
                            <span className="text-[10px] text-amber-700 font-bold block mt-0.5">
                              ⏳ بانتظار افتقاده من خادم
                            </span>
                          )}
                        </div>
                      </div>

                      {/* Contact Action Buttons (Direct Call, WhatsApp & Pastoral Notes) */}
                      <div className="flex items-center gap-2 w-full sm:w-auto justify-end pt-2 sm:pt-0 border-t sm:border-t-0 border-slate-100 flex-wrap">
                        {/* Direct Phone Call Button */}
                        <a
                          href={getTelLink(youth.phone)}
                          className="px-3.5 py-2 rounded-xl bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 font-bold text-xs transition flex items-center gap-1.5 shadow-2xs"
                          title="اتصال هاتفي مباشر"
                        >
                          <Phone className="w-3.5 h-3.5 text-blue-600" />
                          <span>اتصال</span>
                        </a>

                        {/* Direct WhatsApp Chat Button */}
                        <button
                          type="button"
                          onClick={() => setWhatsAppServantModal({
                            phone: youth.whatsapp || youth.phone,
                            name: youth.fullName,
                            message: getWhatsAppGreeting(youth.fullName)
                          })}
                          className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs transition flex items-center gap-1.5 shadow-2xs cursor-pointer"
                          title="اختر واتساب الرسمي أو واتساب بيزنس"
                        >
                          <MessageCircle className="w-3.5 h-3.5" />
                          <span>محادثة واتساب</span>
                        </button>

                        {/* Pastoral Notes Button (ملاحظات الحالة الرعوية) */}
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedMemberForNotes(youth);
                            setNewNoteText('');
                            setNoteSaveSuccess(false);
                          }}
                          className="px-3 py-2 rounded-xl bg-purple-50 hover:bg-purple-100 text-purple-800 border border-purple-200 font-bold text-xs transition flex items-center gap-1.5 shadow-2xs cursor-pointer"
                          title="تدوين ملاحظات يدوية عن حالة المخدوم"
                        >
                          <FileText className="w-3.5 h-3.5 text-purple-600" />
                          <span>ملاحظات الحالة</span>
                          {(notesCountByMemberId.get(youth.id) || 0) > 0 && (
                            <span className="bg-purple-600 text-white font-mono text-[10px] px-1.5 py-0.2 rounded-full font-bold">
                              {notesCountByMemberId.get(youth.id)}
                            </span>
                          )}
                        </button>
                      </div>

                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {/* ========================================================
          TAB 2: الافتقاد الخاص (Special Randomized Assignment)
          - Community Owner and system pick Servant
          - System randomly picks youths
          - Set custom period (e.g. 14 days)
          - Rotate youths and period when finished
          ======================================================== */}
      {effectiveTab === 'special' && (
        <div className="space-y-6">
          
          <div className="bg-white p-5 rounded-3xl border border-slate-200/80 flex flex-col md:flex-row items-center justify-between gap-4">
            <div>
              <h3 className="text-base font-black text-slate-900 flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-emerald-600" />
                <span>نظام الافتقاد الخاص العشوائي المحدد بفترة زمنية</span>
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                {isOwnerOrManager 
                  ? 'بصفتك مسؤول/مدير المجتمع، يمكنك تكليف خادم بمجموعة مخدومين عشوائياً لفترة محددة وتدويرهم.'
                  : 'قائمة المخدومين المخصصين لك عشوائياً بواسطة النظام وإدارة المجتمع لمتابعتهم خلال الفترة المحددة.'}
              </p>
            </div>

            {isOwnerOrManager ? (
              <div className="flex flex-col gap-2 shrink-0 w-full sm:w-auto">
                <button
                  type="button"
                  onClick={() => setShowNewAssignmentModal(true)}
                  className="px-4 py-2.5 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs shadow-xs transition flex items-center justify-center gap-2 cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  <span>إنشاء تكليف افتقاد خاص جديد</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setVisitedModalMode('special');
                    setVisitedModalSearchQuery('');
                    setShowVisitedYouthModal(true);
                  }}
                  className="px-4 py-2 rounded-2xl bg-slate-900 hover:bg-slate-800 text-emerald-300 border border-slate-700 font-bold text-xs shadow-xs transition flex items-center justify-center gap-2 cursor-pointer"
                  title="عرض المخدومين الذين تم افتقادهم في نظام الافتقاد الخاص"
                >
                  <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                  <span>تم افتقادهم ({specialVisitedYouths.length})</span>
                </button>
              </div>
            ) : (
              <div className="flex flex-col sm:flex-row items-center gap-2 shrink-0">
                <span className="text-xs bg-emerald-50 text-emerald-900 border border-emerald-200 px-3.5 py-2 rounded-xl font-bold flex items-center gap-1.5 shrink-0">
                  <UserCheck className="w-4 h-4 text-emerald-600" />
                  <span>الخادم: {currentServantName}</span>
                </span>
              </div>
            )}
          </div>

          {/* List of Special Assignments */}
          {(() => {
            const visibleSpecialAssignments = specialAssignments.filter((assignment) => {
              if (isOwnerOrManager) return true;

              const baseCurId = currentServantId ? getBaseMemberId(currentServantId) : '';
              const bareCurId = baseCurId.replace(/^reg_member_/, '');
              const baseAsgnId = assignment.servantId ? getBaseMemberId(assignment.servantId) : '';
              const bareAsgnId = baseAsgnId.replace(/^reg_member_/, '');

              // 1. Direct & Normalized ID match (handles reg_member_ prefix / restored IDs)
              if (
                currentServantId &&
                assignment.servantId &&
                (assignment.servantId === currentServantId ||
                  (baseCurId && baseAsgnId === baseCurId) ||
                  (bareCurId && bareAsgnId === bareCurId))
              ) {
                return true;
              }

              // 2. Exact, trimmed, or substring name match
              if (assignment.servantName && currentServantName) {
                const aName = assignment.servantName.trim();
                const sName = currentServantName.trim();
                if (aName === sName || aName.includes(sName) || sName.includes(aName)) return true;
              }

              // 3. Registered member lookup match (matching ID, bare ID, phone, uniqueCode, or name)
              const matchedServantReg = registrants.find(r =>
                (currentServantId && (r.id === currentServantId || getBaseMemberId(r.id) === baseCurId || getBaseMemberId(r.id).replace(/^reg_member_/, '') === bareCurId)) ||
                (r.fullName && r.fullName.trim() === currentServantName.trim()) ||
                (normalizeArabicNameForComparison(r.fullName) === normalizeArabicNameForComparison(currentServantName))
              );
              if (matchedServantReg && assignment.servantId) {
                const mrBase = getBaseMemberId(matchedServantReg.id);
                const mrBare = mrBase.replace(/^reg_member_/, '');
                if (
                  assignment.servantId === matchedServantReg.id ||
                  baseAsgnId === mrBase ||
                  (mrBare && bareAsgnId === mrBare)
                ) {
                  return true;
                }
              }
              if (matchedServantReg && assignment.servantName && normalizeArabicNameForComparison(assignment.servantName) === normalizeArabicNameForComparison(matchedServantReg.fullName)) return true;

              // 4. Normalized Arabic name matching (ignores prefixes and normalizes hamzas)
              const cleanServant = currentServantName.replace(/^(أ\.|أستاذ|أ\/|أبونا)\s*/, '');
              const cleanAssigned = (assignment.servantName || '').replace(/^(أ\.|أستاذ|أ\/|أبونا)\s*/, '');
              const normServant = normalizeArabicNameForComparison(cleanServant);
              const normAssigned = normalizeArabicNameForComparison(cleanAssigned);
              if (normServant && normAssigned) {
                if (normServant === normAssigned || isThreePartNameMatch(cleanServant, cleanAssigned)) {
                  return true;
                }
                const servantParts = normServant.split(/\s+/).filter(Boolean);
                const assignedParts = normAssigned.split(/\s+/).filter(Boolean);
                if (servantParts.length >= 2 && assignedParts.length >= 2) {
                  if (servantParts[0] === assignedParts[0] && servantParts[1] === assignedParts[1]) {
                    return true;
                  }
                }
              }

              return false;
            });

            if (visibleSpecialAssignments.length === 0) {
              if (isOwnerOrManager) {
                return (
                  <div className="bg-white rounded-3xl p-12 text-center text-slate-400 border border-slate-200">
                    <Shuffle className="w-12 h-12 mx-auto mb-2 opacity-30 text-emerald-600" />
                    <p className="text-sm font-bold text-slate-700">لا توجد تكليفات افتقاد خاص حالية</p>
                    <p className="text-xs text-slate-400 mt-1">
                      اضغط على زر الإنشاء أعلاه لاختيار خادم وتوليد مخدومين عشوائياً مختلفين كل مرة.
                    </p>
                  </div>
                );
              }

              // FOR SERVANTS WITH NO ASSIGNMENT: Show strictly "(بانتظار توزيع الافتقاد)"
              return (
                <div className="bg-amber-50/70 border-2 border-dashed border-amber-300 rounded-3xl p-12 text-center shadow-xs space-y-3">
                  <div className="w-16 h-16 rounded-full bg-amber-100 flex items-center justify-center text-amber-700 mx-auto">
                    <Clock className="w-8 h-8 animate-pulse" />
                  </div>
                  <h3 className="text-xl font-black text-amber-900 tracking-wide">
                    (بانتظار توزيع الافتقاد)
                  </h3>
                  <p className="text-xs text-amber-800 max-w-md mx-auto leading-relaxed">
                    لم يتم تحديد تكليف افتقاد خاص لك بعد من قبل مسؤول المجتمع أو مدير المجتمع. بمجرد قيام الإدارة بإنشاء التكليف ستظهر لك هنا أسماء المخدومين المخصصين لك وفترة الافتقاد.
                  </p>
                </div>
              );
            }

            // Precompute derived metrics for every visible assignment once
            const enrichedAssignments = visibleSpecialAssignments.map((assignment) => {
              const assignedIdSet = new Set<string>();
              (assignment.assignedMemberIds || []).forEach(aid => {
                const base = getBaseMemberId(aid);
                const bare = base.replace(/^reg_member_/, '');
                assignedIdSet.add(aid);
                if (base) assignedIdSet.add(base);
                if (bare) assignedIdSet.add(bare);
              });
              const assignedYouths = registrants.filter(r => {
                if (r.role !== 'member' || NON_MEMBER_ROLES.has(r.role) || r.status === 'cancelled') return false;
                const base = getBaseMemberId(r.id);
                const bare = base.replace(/^reg_member_/, '');
                const orig = (r as any).originalId ? getBaseMemberId(String((r as any).originalId)) : '';
                return assignedIdSet.has(r.id) || assignedIdSet.has(base) || assignedIdSet.has(bare) || (orig && assignedIdSet.has(orig));
              });
              const now = Date.now();
              const end = new Date(assignment.endDate).getTime();
              const diffDays = Math.ceil((end - now) / (1000 * 60 * 60 * 24));
              const isExpired = diffDays <= 0;
              const completedIds = assignment.completedMemberIds || [];
              const completedSet = new Set<string>();
              completedIds.forEach(cid => {
                const base = getBaseMemberId(cid);
                completedSet.add(cid);
                if (base) completedSet.add(base);
                if (base) completedSet.add(base.replace(/^reg_member_/, ''));
              });
              const completedCount = assignedYouths.filter(y => {
                const base = getBaseMemberId(y.id);
                const bare = base.replace(/^reg_member_/, '');
                return completedSet.has(y.id) || completedSet.has(base) || completedSet.has(bare);
              }).length;
              const progressPercent = assignedYouths.length > 0 ? Math.round((completedCount / assignedYouths.length) * 100) : 0;
              const servantRecord = registrants.find(
                r =>
                  r.id === assignment.servantId ||
                  getBaseMemberId(r.id) === getBaseMemberId(assignment.servantId) ||
                  (r.fullName && assignment.servantName && r.fullName.trim() === assignment.servantName.trim())
              );
              const officialSpecialUrl = buildSpecialAssignmentUrl(
                assignment,
                servantRecord?.uniqueCode || assignment.servantId,
                servantRecord?.role,
                false
              );
              const previewSpecialUrl = buildSpecialAssignmentUrl(
                assignment,
                servantRecord?.uniqueCode || assignment.servantId,
                servantRecord?.role,
                true
              );

              return {
                assignment,
                assignedYouths,
                diffDays,
                isExpired,
                completedSet,
                completedCount,
                progressPercent,
                servantRecord,
                officialSpecialUrl,
                previewSpecialUrl
              };
            });

            // Auto-select first servant when none is selected yet or when the previous selection was removed
            const activeItem =
              enrichedAssignments.find((item) => item.assignment.id === selectedSpecialAssignmentId) ||
              enrichedAssignments[0];
            const showMasterSidebar = isOwnerOrManager || enrichedAssignments.length > 1;

            const renderDetailPanel = (item: typeof enrichedAssignments[number]) => {
              const {
                assignment,
                assignedYouths,
                diffDays,
                isExpired,
                completedSet,
                completedCount,
                progressPercent,
                servantRecord,
                officialSpecialUrl,
                previewSpecialUrl
              } = item;

              return (
                <div
                  className={`bg-white rounded-2xl border shadow-xs overflow-hidden flex flex-col ${
                    isExpired ? 'border-amber-300' : 'border-slate-200/90'
                  }`}
                >
                  {/* Mobile Back Button Bar */}
                  {showMasterSidebar && (
                    <div className="lg:hidden px-4 py-3 bg-slate-50 border-b border-slate-200/80 flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => setMobileSpecialDetailOpen(false)}
                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white border border-slate-300 text-slate-800 hover:bg-slate-100 text-xs font-black transition cursor-pointer whitespace-nowrap shrink-0"
                      >
                        <ArrowRight className="w-4 h-4 text-emerald-700" />
                        <span>رجوع لقائمة الخدام</span>
                      </button>
                      <span className="text-xs font-bold text-slate-500 truncate">
                        تفاصيل تكليف {assignment.servantName}
                      </span>
                    </div>
                  )}

                  {/* Section 1: Organized Header */}
                  <div className={`p-4 sm:p-5 border-b border-slate-100 space-y-3.5 ${isExpired ? 'bg-amber-50/30' : 'bg-white'}`}>
                    <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                      <div className="flex items-start gap-3 min-w-0">
                        <div className="w-11 h-11 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-800 font-black text-base flex items-center justify-center shrink-0 overflow-hidden">
                          {servantRecord?.photoUrl && servantRecord.photoUrl.trim() !== '' ? (
                            <img
                              src={servantRecord.photoUrl}
                              alt={assignment.servantName}
                              referrerPolicy="no-referrer"
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <span>{(assignment.servantName || 'خ').charAt(0)}</span>
                          )}
                        </div>

                        <div className="min-w-0 space-y-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <h4 className="text-base sm:text-lg font-black text-slate-900 truncate">
                              {assignment.servantName}
                            </h4>
                            <span
                              className={`text-[11px] font-bold px-2 py-0.5 rounded-md ${
                                assignment.selectionMode === 'manual'
                                  ? 'bg-indigo-50 text-indigo-800 border border-indigo-200/80'
                                  : 'bg-teal-50 text-teal-800 border border-teal-200/80'
                              }`}
                            >
                              {assignment.selectionMode === 'manual' ? 'اختيار يدوي' : 'عشوائي بالسيستم'}
                            </span>
                          </div>

                          <div className="flex items-center flex-wrap gap-x-2 gap-y-1 text-xs text-slate-600 font-medium tabular-nums">
                            <span>المدة: <strong className="text-slate-800">{assignment.periodDays} يوم</strong></span>
                            <span aria-hidden="true" className="text-slate-300">·</span>
                            <span>ينتهي في: <strong className="text-slate-800">{new Date(assignment.endDate).toLocaleDateString('ar-EG')}</strong></span>
                            <span aria-hidden="true" className="text-slate-300">·</span>
                            {isExpired ? (
                              <span className="text-red-700 font-bold">انتهت الفترة (يرجى التدوير)</span>
                            ) : (
                              <span className="text-blue-700 font-bold inline-flex items-center gap-1">
                                <Clock className="w-3.5 h-3.5 shrink-0" />
                                <span>متبقي {diffDays} يوم</span>
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      {/* Owner / Manager Actions */}
                      {isOwnerOrManager && (
                        <div className="flex items-center gap-1.5 flex-wrap sm:flex-nowrap shrink-0">
                          <button
                            type="button"
                            onClick={() => handleOpenEditAssignment(assignment)}
                            className="px-3 py-2 rounded-xl bg-indigo-50 hover:bg-indigo-100 text-indigo-800 font-bold text-xs flex items-center gap-1.5 transition border border-indigo-200 cursor-pointer whitespace-nowrap shrink-0"
                            title="تعديل قائمة المخدومين أو المدة وتغيير الرابط تلقائياً"
                          >
                            <Edit3 className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                            <span>تعديل المخدومين</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => handleRotateAssignment(assignment.id)}
                            className="px-3 py-2 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-800 font-bold text-xs flex items-center gap-1.5 transition border border-emerald-200 cursor-pointer whitespace-nowrap shrink-0"
                            title="تدوير واختيار مخدومين جدد عشوائياً وتغيير الرابط"
                          >
                            <RefreshCw className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                            <span>تدوير عشوائي</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => {
                              handleDeleteAssignment(assignment.id);
                              if (enrichedAssignments.length <= 1) {
                                setMobileSpecialDetailOpen(false);
                              }
                            }}
                            className="p-2 rounded-xl text-slate-400 hover:text-red-600 hover:bg-red-50 border border-transparent hover:border-red-200 transition cursor-pointer shrink-0"
                            title="حذف وإلغاء هذا التكليف والرابط الخاص به"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      )}
                    </div>

                    {/* Completion Progress Row */}
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-xs tabular-nums">
                        <span className="font-bold text-slate-700">
                          نسبة الإنجاز: <strong className="text-slate-900">{completedCount} من {assignedYouths.length}</strong> مخدوم
                        </span>
                        <span
                          className={`font-black font-mono ${
                            completedCount === assignedYouths.length && assignedYouths.length > 0
                              ? 'text-emerald-700'
                              : 'text-slate-700'
                          }`}
                        >
                          {progressPercent}%
                        </span>
                      </div>
                      <div className="w-full bg-slate-100 rounded-full h-2 overflow-hidden">
                        <div
                          className={`h-2 rounded-full transition-all duration-300 ${
                            completedCount === assignedYouths.length && assignedYouths.length > 0
                              ? 'bg-emerald-600'
                              : 'bg-emerald-500'
                          }`}
                          style={{ width: `${progressPercent}%` }}
                        />
                      </div>
                    </div>
                  </div>

                  {/* Section 2: Compact Direct Servant Link Bar (Owner / Manager) */}
                  {isOwnerOrManager && (
                    <div className="px-4 sm:px-5 py-3 bg-slate-900 text-white border-b border-slate-800">
                      {officialSpecialUrl ? (
                        <div className="flex flex-col xl:flex-row xl:items-center gap-2.5">
                          <div className="flex items-center gap-2 flex-1 min-w-0">
                            <span className="inline-flex items-center gap-1.5 text-[11px] font-black text-emerald-300 whitespace-nowrap shrink-0">
                              <Link2 className="w-3.5 h-3.5 shrink-0" />
                              <span>الرابط المباشر</span>
                              {assignment.accessToken ? (
                                <span className="text-[10px] font-mono text-slate-400">#{assignment.linkVersion || 1}</span>
                              ) : null}
                            </span>
                            <div
                              className="bg-slate-950/90 border border-slate-700/80 rounded-xl px-2.5 py-1.5 text-[11px] font-mono text-emerald-200 truncate select-all flex-1 min-w-0"
                              dir="ltr"
                              title={officialSpecialUrl}
                            >
                              {officialSpecialUrl}
                            </div>
                          </div>

                          <div className="flex items-center gap-1.5 flex-wrap xl:flex-nowrap shrink-0 text-xs font-bold">
                            <button
                              type="button"
                              onClick={() => handleCopyAssignmentLink(assignment, servantRecord)}
                              className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white flex items-center gap-1.5 transition cursor-pointer whitespace-nowrap shrink-0"
                            >
                              {copiedAssignmentLinkId === assignment.id ? (
                                <>
                                  <Check className="w-3.5 h-3.5 shrink-0" />
                                  <span>تم النسخ!</span>
                                </>
                              ) : (
                                <>
                                  <Copy className="w-3.5 h-3.5 shrink-0" />
                                  <span>نسخ الرابط</span>
                                </>
                              )}
                            </button>

                            {servantRecord?.phone && (
                              <button
                                type="button"
                                onClick={() => handleSendAssignmentLinkWhatsApp(assignment, servantRecord)}
                                className="px-3 py-1.5 rounded-xl bg-teal-600 hover:bg-teal-500 text-white flex items-center gap-1.5 transition cursor-pointer whitespace-nowrap shrink-0"
                              >
                                <MessageCircle className="w-3.5 h-3.5 shrink-0" />
                                <span>إرسال للخادم واتساب</span>
                              </button>
                            )}

                            <a
                              href={previewSpecialUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="px-2.5 py-1.5 rounded-xl bg-white/10 hover:bg-white/20 border border-white/15 text-white flex items-center gap-1.5 transition whitespace-nowrap shrink-0"
                            >
                              <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                              <span>معاينة</span>
                            </a>

                            <button
                              type="button"
                              onClick={() => handleRegenerateAssignmentLink(assignment.id)}
                              className="px-2.5 py-1.5 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/40 text-amber-200 flex items-center gap-1 transition cursor-pointer whitespace-nowrap shrink-0"
                              title="توليد رابط جديد وإلغاء الرابط السابق فوراً"
                            >
                              <RefreshCw className="w-3.5 h-3.5 shrink-0" />
                              <span>تغيير الرابط</span>
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <span className="text-xs text-slate-300">
                            هذا التكليف أنشئ قبل تفعيل الروابط المباشرة.
                          </span>
                          <button
                            type="button"
                            onClick={() => handleRegenerateAssignmentLink(assignment.id)}
                            className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
                          >
                            <Link2 className="w-3.5 h-3.5" />
                            <span>توليد رابط خاص للخادم</span>
                          </button>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Section 3: Assigned Members 2-Column Grid */}
                  <div className="p-4 sm:p-5 bg-slate-50/50 space-y-3.5 flex-1">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <h5 className="text-xs sm:text-sm font-black text-slate-800">
                        المخدومون المخصصون لهذا الخادم ({assignedYouths.length} شباب)
                      </h5>
                      <span className="text-xs text-slate-500 font-semibold tabular-nums">
                        تم افتقاد {completedCount} · متبقي {Math.max(0, assignedYouths.length - completedCount)}
                      </span>
                    </div>

                    {assignedYouths.length === 0 ? (
                      <div className="bg-white rounded-2xl border border-slate-200/80 p-8 text-center text-xs text-slate-500 font-bold">
                        لا يوجد مخدومون نشطون في هذا التكليف حالياً.
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                        {assignedYouths.map((youth) => {
                          const yBase = getBaseMemberId(youth.id);
                          const yBare = yBase.replace(/^reg_member_/, '');
                          const isCompleted = completedSet.has(youth.id) || completedSet.has(yBase) || completedSet.has(yBare);
                          const compDetail =
                            assignment.completedDetails?.[youth.id] ||
                            assignment.completedDetails?.[yBase];
                          const youthNotesCount = notesCountByMemberId.get(youth.id) || notesCountByMemberId.get(yBase) || 0;
                          const regularity =
                            attendanceRegularityMap.get(youth.id) ||
                            attendanceRegularityMap.get(yBase) ||
                            attendanceRegularityMap.get(yBare);

                          return (
                            <div
                              key={youth.id}
                              className={`rounded-2xl p-3.5 border transition flex flex-col justify-between gap-3 ${
                                isCompleted
                                  ? 'bg-emerald-50/70 border-emerald-300/90'
                                  : 'bg-white border-slate-200/80 hover:border-slate-300'
                              }`}
                            >
                              {/* Youth Info & Photo */}
                              <div className="flex items-start gap-3 min-w-0">
                                <div className="w-11 h-12 rounded-xl overflow-hidden bg-slate-100 shrink-0 flex items-center justify-center border border-slate-200">
                                  {youth.photoUrl && youth.photoUrl.trim() !== '' ? (
                                    <img
                                      src={youth.photoUrl}
                                      alt={youth.fullName}
                                      referrerPolicy="no-referrer"
                                      className="w-full h-full object-cover"
                                    />
                                  ) : (
                                    <span className="text-xs font-black text-slate-400">
                                      {(youth.fullName || '?').charAt(0)}
                                    </span>
                                  )}
                                </div>

                                <div className="min-w-0 flex-1 space-y-1">
                                  <div className="flex items-center justify-between gap-1.5 flex-wrap">
                                    {isCompleted ? (
                                      <del
                                        className="text-xs sm:text-sm font-black text-slate-400 truncate block select-none"
                                        style={{
                                          textDecoration: 'line-through',
                                          textDecorationColor: '#059669',
                                          textDecorationThickness: '2.5px',
                                          color: '#94a3b8'
                                        }}
                                      >
                                        {youth.fullName}
                                      </del>
                                    ) : (
                                      <span className="text-xs sm:text-sm font-black text-slate-900 truncate block">
                                        {youth.fullName}
                                      </span>
                                    )}

                                    {regularity && (
                                      <span
                                        title={regularity.tooltip}
                                        className={`inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-md border whitespace-nowrap shrink-0 ${regularity.badgeClass}`}
                                      >
                                        <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${regularity.dotClass}`} />
                                        <span>{regularity.label}</span>
                                      </span>
                                    )}
                                  </div>

                                  <div className="flex items-center gap-2 text-[11px] text-slate-500 font-mono tabular-nums flex-wrap">
                                    <span className="text-slate-600 font-bold">{youth.uniqueCode || '—'}</span>
                                    <span aria-hidden="true" className="text-slate-300">·</span>
                                    <span dir="ltr">{youth.phone}</span>
                                  </div>

                                  {isCompleted && (
                                    <div className="pt-0.5 flex items-center gap-1 text-[10px] text-emerald-900 font-bold truncate">
                                      <CheckCircle2 className="w-3 h-3 text-emerald-600 shrink-0" />
                                      <span className="truncate">
                                        تم الافتقاد بواسطة: <strong className="font-black">{compDetail?.visitedBy || assignment.servantName}</strong>
                                      </span>
                                    </div>
                                  )}
                                </div>
                              </div>

                              {/* Youth Card Action Buttons */}
                              <div className="pt-2.5 border-t border-slate-200/70 flex items-center justify-between gap-1.5 flex-wrap">
                                <button
                                  type="button"
                                  onClick={() => handleToggleSpecialVisit(assignment.id, youth.id)}
                                  className={`px-2.5 py-1.5 rounded-xl border transition flex items-center gap-1.5 cursor-pointer text-xs font-bold whitespace-nowrap shrink-0 ${
                                    isCompleted
                                      ? 'bg-emerald-600 text-white border-emerald-600 shadow-2xs'
                                      : 'bg-slate-50 text-slate-700 border-slate-300 hover:border-emerald-500 hover:text-emerald-700'
                                  }`}
                                  title={isCompleted ? 'تم الافتقاد ✓ (اضغط للإلغاء)' : 'اضغط لوضع علامة صح (تم افتقاده)'}
                                >
                                  {isCompleted ? (
                                    <>
                                      <CheckSquare className="w-3.5 h-3.5 text-white shrink-0" />
                                      <span>تم الافتقاد ✓</span>
                                    </>
                                  ) : (
                                    <>
                                      <Square className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                                      <span>مربع التصحيح</span>
                                    </>
                                  )}
                                </button>

                                <div className="flex items-center gap-1.5 shrink-0">
                                  <a
                                    href={getTelLink(youth.phone)}
                                    className="px-2 py-1.5 rounded-xl bg-blue-50 text-blue-700 hover:bg-blue-100 border border-blue-200/70 transition flex items-center gap-1 font-bold text-[11px] whitespace-nowrap"
                                    title="اتصال هاتفي مباشر"
                                  >
                                    <Phone className="w-3.5 h-3.5 shrink-0" />
                                    <span className="sm:inline md:hidden 2xl:inline">اتصال</span>
                                  </a>

                                  <button
                                    type="button"
                                    onClick={() => setWhatsAppServantModal({
                                      phone: youth.whatsapp || youth.phone,
                                      name: youth.fullName,
                                      message: getWhatsAppGreeting(youth.fullName)
                                    })}
                                    className="px-2 py-1.5 rounded-xl bg-emerald-600 text-white hover:bg-emerald-700 transition flex items-center gap-1 font-bold text-[11px] whitespace-nowrap cursor-pointer"
                                    title="اختر واتساب الرسمي أو واتساب بيزنس"
                                  >
                                    <MessageCircle className="w-3.5 h-3.5 shrink-0" />
                                    <span className="sm:inline md:hidden 2xl:inline">واتساب</span>
                                  </button>

                                  <button
                                    type="button"
                                    onClick={() => {
                                      setSelectedMemberForNotes(youth);
                                      setNewNoteText('');
                                      setNoteSaveSuccess(false);
                                    }}
                                    className="px-2 py-1.5 rounded-xl bg-purple-50 text-purple-800 hover:bg-purple-100 border border-purple-200/80 transition cursor-pointer flex items-center gap-1 font-bold text-[11px] whitespace-nowrap"
                                    title="إرسال ملاحظات (تصل للمسؤولين الكبار فقط 🔒)"
                                  >
                                    <FileText className="w-3.5 h-3.5 text-purple-700 shrink-0" />
                                    <span className="sm:inline md:hidden 2xl:inline">ملاحظات</span>
                                    {youthNotesCount > 0 && (
                                      <span className="bg-purple-700 text-white font-mono text-[10px] px-1.5 rounded-full font-bold tabular-nums">
                                        {youthNotesCount}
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
                  </div>

                  {/* Subtle Footer Info */}
                  <div className="px-4 py-2.5 bg-white border-t border-slate-100 text-[11px] text-slate-400 text-center flex items-center justify-center gap-1.5">
                    <Sparkles className="w-3 h-3 text-emerald-500 shrink-0" />
                    <span>يتم اختيار مخدومين مختلفين عشوائياً في كل تدوير بدون تكرار نفس الأسماء.</span>
                  </div>
                </div>
              );
            };

            if (!showMasterSidebar && activeItem) {
              return <div className="w-full">{renderDetailPanel(activeItem)}</div>;
            }

            return (
              <div className="w-full grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
                {/* RIGHT COLUMN (RTL ~35%): Compact Scrollable Servants List */}
                <aside
                  className={`lg:col-span-4 lg:sticky lg:top-4 bg-white rounded-2xl border border-slate-200/90 shadow-xs overflow-hidden ${
                    mobileSpecialDetailOpen ? 'hidden lg:block' : 'block'
                  }`}
                >
                  <div className="px-4 py-3.5 border-b border-slate-100 bg-slate-50/70 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Users className="w-4 h-4 text-emerald-700 shrink-0" />
                      <h4 className="text-sm font-black text-slate-900">
                        الخدام المكلفون
                      </h4>
                    </div>
                    <span className="text-xs font-mono font-black text-emerald-800 bg-emerald-100/80 px-2.5 py-0.5 rounded-lg tabular-nums">
                      {enrichedAssignments.length}
                    </span>
                  </div>

                  <div className="p-2.5 space-y-2 max-h-[70vh] lg:max-h-[calc(100vh-220px)] overflow-y-auto">
                    {enrichedAssignments.map((item) => {
                      const { assignment, assignedYouths, diffDays, isExpired, completedCount, progressPercent } = item;
                      const isActive = activeItem?.assignment.id === assignment.id;

                      return (
                        <button
                          key={assignment.id}
                          type="button"
                          onClick={() => {
                            setSelectedSpecialAssignmentId(assignment.id);
                            setMobileSpecialDetailOpen(true);
                          }}
                          className={`w-full text-right p-3.5 rounded-xl border transition-all cursor-pointer focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-emerald-500/40 space-y-2.5 ${
                            isActive
                              ? 'bg-emerald-50/85 border-emerald-500 ring-1 ring-emerald-500/25 shadow-xs'
                              : isExpired
                              ? 'bg-amber-50/30 border-amber-200/90 hover:bg-amber-50/60 hover:border-amber-300'
                              : 'bg-white border-slate-200/80 hover:border-slate-300 hover:bg-slate-50/80'
                          }`}
                        >
                          {/* Row 1: Servant Name + Selection Mode Badge */}
                          <div className="flex items-center justify-between gap-2">
                            <span className={`text-sm font-black truncate ${isActive ? 'text-emerald-950' : 'text-slate-900'}`}>
                              {assignment.servantName}
                            </span>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <span
                                className={`text-[10px] font-bold px-2 py-0.5 rounded-md whitespace-nowrap ${
                                  assignment.selectionMode === 'manual'
                                    ? 'bg-indigo-50 text-indigo-800 border border-indigo-200/70'
                                    : 'bg-teal-50 text-teal-800 border border-teal-200/70'
                                }`}
                              >
                                {assignment.selectionMode === 'manual' ? 'يدوي' : 'عشوائي'}
                              </span>
                              <ChevronLeft className={`w-4 h-4 lg:hidden shrink-0 ${isActive ? 'text-emerald-700' : 'text-slate-400'}`} />
                            </div>
                          </div>

                          {/* Row 2: Progress Bar & Completion Ratio */}
                          <div className="space-y-1">
                            <div className="flex items-center justify-between text-[11px] tabular-nums">
                              <span className="font-bold text-slate-600">
                                {completedCount} من {assignedYouths.length}
                              </span>
                              <span className={`font-mono font-black ${progressPercent === 100 && assignedYouths.length > 0 ? 'text-emerald-700' : 'text-slate-700'}`}>
                                {progressPercent}%
                              </span>
                            </div>
                            <div className="w-full bg-slate-200/70 rounded-full h-1.5 overflow-hidden">
                              <div
                                className={`h-1.5 rounded-full transition-all duration-300 ${
                                  progressPercent === 100 && assignedYouths.length > 0 ? 'bg-emerald-600' : 'bg-emerald-500'
                                }`}
                                style={{ width: `${progressPercent}%` }}
                              />
                            </div>
                          </div>

                          {/* Row 3: Remaining Duration */}
                          <div className="flex items-center text-[11px] tabular-nums">
                            {isExpired ? (
                              <span className="font-bold text-red-700 flex items-center gap-1">
                                <Clock className="w-3 h-3 shrink-0" />
                                <span>انتهت الفترة</span>
                              </span>
                            ) : (
                              <span className={`font-bold flex items-center gap-1 ${isActive ? 'text-emerald-800' : 'text-blue-700'}`}>
                                <Clock className="w-3 h-3 shrink-0" />
                                <span>متبقي {diffDays} يوم</span>
                              </span>
                            )}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </aside>

                {/* LEFT COLUMN (RTL ~65%): Selected Servant Full Detail Panel */}
                <section
                  className={`lg:col-span-8 min-w-0 ${
                    mobileSpecialDetailOpen ? 'block' : 'hidden lg:block'
                  }`}
                >
                  {activeItem && renderDetailPanel(activeItem)}
                </section>
              </div>
            );
          })()}

        </div>
      )}

      {/* ========================================================
          TAB 3: سجل متابعة ملاحظات المخدومين (خاص بالمسؤولين فقط 🔒)
          Requirement: "وبعد ما تنزل تتحفظ وتظهر للمتابعة للخدام الموؤلين فقط (امين الاجتماع - community manager and owner)"
          ======================================================== */}
      {effectiveTab === 'notes_log' && isResponsibleLeader && (
        <div className="space-y-4 animate-fadeIn">
          {/* Header & Search */}
          <div className="bg-white p-5 rounded-3xl border border-slate-200/80 flex flex-col sm:flex-row items-center justify-between gap-4">
            <div>
              <div className="flex items-center gap-2">
                <div className="w-9 h-9 rounded-xl bg-purple-100 text-purple-800 flex items-center justify-center font-bold">
                  📋
                </div>
                <div>
                  <h3 className="text-base font-black text-slate-900 flex items-center gap-2">
                    <span>سجل متابعة ملاحظات الحالة الرعوية</span>
                    <span className="text-xs bg-purple-100 text-purple-900 font-bold px-2.5 py-0.5 rounded-full border border-purple-200">
                      خاص بالمسؤولين فقط 🔒
                    </span>
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    كشف ومتابعة الملاحظات المدونة يدوياً من كافة خدام الاجتماع عن ظروف وحالة كل مخدوم.
                  </p>
                </div>
              </div>
            </div>

            {/* Search Box */}
            <div className="relative w-full sm:w-64">
              <input
                type="text"
                placeholder="بحث باسم المخدوم أو الخادم..."
                value={notesSearchQuery}
                onChange={(e) => setNotesSearchQuery(e.target.value)}
                className="w-full text-xs rounded-xl border border-slate-300 py-2 pr-8 pl-3 focus:outline-hidden focus:border-purple-600"
              />
              <Search className="w-3.5 h-3.5 text-slate-400 absolute right-2.5 top-2.5" />
            </div>
          </div>

          {/* Notes Feed */}
          {visitationNotes.length === 0 ? (
            <div className="bg-white rounded-3xl p-12 text-center text-slate-400 border border-slate-200">
              <FileText className="w-12 h-12 mx-auto mb-2 opacity-30 text-purple-600" />
              <p className="text-sm font-bold text-slate-700">لا توجد ملاحظات رعوية مدونة حتى الآن</p>
              <p className="text-xs text-slate-400 mt-1">
                يمكن لأي خادم النقر على زر "ملاحظات الحالة" بجانب المخدوم في كشف الافتقاد لتدوين ملاحظة.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {visitationNotes
                .filter(note => {
                  if (!notesSearchQuery.trim()) return true;
                  const q = notesSearchQuery.toLowerCase().trim();
                  return note.memberName.toLowerCase().includes(q) || 
                         note.authorName.toLowerCase().includes(q) || 
                         note.notes.toLowerCase().includes(q);
                })
                .map((note) => {
                  const noteBase = getBaseMemberId(note.memberId || '');
                  const noteBare = noteBase.replace(/^reg_member_/, '');
                  const targetMember = registrants.find(r => {
                    const rb = getBaseMemberId(r.id || '');
                    return r.id === note.memberId || rb === noteBase || (noteBare !== '' && rb.replace(/^reg_member_/, '') === noteBare);
                  });

                  return (
                    <div 
                      key={note.id}
                      className="bg-white rounded-3xl p-4 sm:p-5 border border-purple-100 shadow-2xs hover:shadow-sm transition space-y-3 text-right"
                    >
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-2.5 border-b border-slate-100">
                        {/* Member & Author info */}
                        <div className="flex items-center gap-3">
                          <div className="w-10 h-11 rounded-xl overflow-hidden bg-slate-100 border border-slate-200 shrink-0">
                            {targetMember?.photoUrl && targetMember.photoUrl.trim() !== '' ? (
                              <img src={targetMember.photoUrl} alt="" className="w-full h-full object-cover" />
                            ) : (
                              <div className="w-full h-full flex items-center justify-center text-slate-400 text-xs">
                                👤
                              </div>
                            )}
                          </div>
                          <div>
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="text-sm font-black text-slate-900">
                                {note.memberName}
                              </span>
                              <span className="text-[10px] bg-slate-100 text-slate-600 px-2 py-0.5 rounded-full font-bold">
                                كود: {targetMember?.uniqueCode || '—'}
                              </span>
                            </div>
                            <div className="flex items-center gap-2 text-[11px] text-slate-500 mt-0.5">
                              <span>الخادم المدوّن: <strong>{note.authorName}</strong></span>
                              <span>•</span>
                              <span className="font-mono text-slate-400">
                                {new Date(note.createdAt).toLocaleDateString('ar-EG', {
                                  weekday: 'short',
                                  month: 'short',
                                  day: 'numeric',
                                  hour: '2-digit',
                                  minute: '2-digit'
                                })}
                              </span>
                            </div>
                          </div>
                        </div>

                        {/* Actions */}
                        <div className="flex items-center gap-2 self-start sm:self-auto">
                          {targetMember && (
                            <a
                              href={getTelLink(targetMember.phone)}
                              className="px-2.5 py-1 rounded-lg bg-blue-50 text-blue-700 hover:bg-blue-100 font-bold text-[11px] flex items-center gap-1"
                              title="اتصال هاتفي"
                            >
                              <Phone className="w-3 h-3 text-blue-600" />
                              <span>اتصال</span>
                            </a>
                          )}

                          <button
                            type="button"
                            onClick={() => handleDeleteNote(note.id)}
                            className="p-1.5 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 transition"
                            title="حذف الملاحظة"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>

                      {/* Note Content */}
                      <div className="bg-slate-50/80 p-3.5 rounded-2xl border border-slate-100">
                        <p className="text-xs sm:text-sm text-slate-800 leading-relaxed font-semibold whitespace-pre-wrap">
                          {note.notes}
                        </p>
                      </div>
                    </div>
                  );
                })}
            </div>
          )}
        </div>
      )}

      {/* ========================================================
          MEMBER PASTORAL NOTES MODAL (تدوين ومتابعة حالة المخدوم)
          - Any servant can type & save manual notes
          - Only responsible leaders (meeting secretary, owner, manager, priest) can read & follow up
          ======================================================== */}
      {selectedMemberForNotes && (
        <div className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 animate-fadeIn overflow-y-auto">
          <div className="bg-white rounded-3xl max-w-lg w-full p-5 sm:p-6 shadow-2xl border border-slate-200 my-auto space-y-4 max-h-[92vh] overflow-y-auto text-right">
            
            {/* Modal Header */}
            <div className="flex items-center justify-between pb-3.5 border-b border-slate-100">
              <div className="flex items-center gap-3">
                <div className="w-12 h-13 rounded-2xl overflow-hidden bg-slate-100 border-2 border-purple-200 shrink-0 shadow-xs flex items-center justify-center">
                  {selectedMemberForNotes.photoUrl && selectedMemberForNotes.photoUrl.trim() !== '' ? (
                    <img src={selectedMemberForNotes.photoUrl} alt="" className="w-full h-full object-cover" />
                  ) : (
                    <span className="text-sm font-bold text-slate-400">{(selectedMemberForNotes.fullName || '?').charAt(0)}</span>
                  )}
                </div>
                <div>
                  <h3 className="text-base font-black text-slate-900">
                    ملاحظات حالة: {selectedMemberForNotes.fullName}
                  </h3>
                  <div className="flex items-center gap-2 text-xs text-slate-500 mt-0.5">
                    <span className="font-mono text-slate-600" dir="ltr">{selectedMemberForNotes.phone}</span>
                    <span>•</span>
                    <span className="font-bold">{selectedMemberForNotes.gender === 'male' ? 'شاب 👦' : 'شابة 👧'}</span>
                  </div>
                </div>
              </div>

              <button
                type="button"
                onClick={() => setSelectedMemberForNotes(null)}
                className="w-8 h-8 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-500 flex items-center justify-center transition cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Section 1: Add New Note (Open to ANY servant) */}
            <form onSubmit={handleSaveNote} className="space-y-3 bg-purple-50/50 p-4 rounded-2xl border border-purple-100">
              <div className="flex items-center justify-between">
                <label className="block text-xs font-black text-purple-950 flex items-center gap-1.5">
                  <Edit3 className="w-3.5 h-3.5 text-purple-700" />
                  <span>تدوين ملاحظة جديدة عن حالة المخدوم (يدوياً):</span>
                </label>
                <span className="text-[10px] bg-purple-100 text-purple-800 font-bold px-2 py-0.5 rounded-full">
                  الخادم: {currentServantName}
                </span>
              </div>

              <textarea
                required
                rows={3}
                placeholder="اكتب هنا تفاصيل حالة المخدوم (مثال: كلمته بالهاتف وظروفه ممتازة، مسافر الأسبوع القادم، طلب الصلاة من أجل الامتحانات، سبب غيابه...)"
                value={newNoteText}
                onChange={(e) => setNewNoteText(e.target.value)}
                className="w-full rounded-xl border border-purple-200 bg-white p-3 text-xs text-slate-900 placeholder:text-slate-400 focus:outline-hidden focus:ring-2 focus:ring-purple-500/20"
              />

              {noteSaveSuccess && (
                <div className="p-2.5 rounded-xl bg-emerald-100 border border-emerald-300 text-emerald-900 text-xs font-bold flex items-center gap-2 animate-fadeIn">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                  <span>تم حفظ الملاحظة بنجاح، ومتاحة لمتابعة أمين الاجتماع والمسؤولين.</span>
                </div>
              )}

              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={!newNoteText.trim()}
                  className="px-4 py-2 rounded-xl bg-purple-700 hover:bg-purple-800 text-white font-black text-xs transition shadow-sm flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>حفظ الملاحظة الرعوية</span>
                </button>
              </div>
            </form>

            {/* Section 2: Previous Notes Log */}
            <div className="space-y-2.5 pt-2">
              <div className="flex items-center justify-between">
                <h4 className="text-xs font-black text-slate-800 flex items-center gap-1.5">
                  <span>سجل المتابعة للحالة</span>
                  <span className="font-mono text-purple-700 font-bold">
                    ({visitationNotes.filter(n => {
                      const nb = getBaseMemberId(n.memberId || '');
                      const sb = getBaseMemberId(selectedMemberForNotes.id || '');
                      return n.memberId === selectedMemberForNotes.id || nb === sb || nb.replace(/^reg_member_/, '') === sb.replace(/^reg_member_/, '');
                    }).length})
                  </span>
                </h4>

                {!isResponsibleLeader && (
                  <span className="text-[10px] text-amber-800 bg-amber-50 px-2 py-0.5 rounded-full border border-amber-200 font-bold flex items-center gap-1">
                    <Lock className="w-2.5 h-2.5" />
                    للمسؤولين فقط
                  </span>
                )}
              </div>

              {isResponsibleLeader ? (
                // Responsible Leaders can view all notes
                <div className="space-y-2.5 max-h-60 overflow-y-auto pr-1">
                  {visitationNotes.filter(n => {
                    const nb = getBaseMemberId(n.memberId || '');
                    const sb = getBaseMemberId(selectedMemberForNotes.id || '');
                    return n.memberId === selectedMemberForNotes.id || nb === sb || nb.replace(/^reg_member_/, '') === sb.replace(/^reg_member_/, '');
                  }).length === 0 ? (
                    <p className="text-xs text-slate-400 text-center py-4">
                      لا توجد ملاحظات سابقة مسجلة لهذا المخدوم بعد.
                    </p>
                  ) : (
                    visitationNotes
                      .filter(n => {
                        const nb = getBaseMemberId(n.memberId || '');
                        const sb = getBaseMemberId(selectedMemberForNotes.id || '');
                        return n.memberId === selectedMemberForNotes.id || nb === sb || nb.replace(/^reg_member_/, '') === sb.replace(/^reg_member_/, '');
                      })
                      .map((note) => (
                        <div key={note.id} className="bg-slate-50 p-3 rounded-2xl border border-slate-200/70 space-y-1.5">
                          <div className="flex items-center justify-between text-[11px] text-slate-500">
                            <span className="font-bold text-slate-800">
                              الخادم: {note.authorName} ({note.authorRole === 'priest' ? 'أبونا' : note.authorRole === 'community_owner' ? 'مسؤول المجتمع' : note.authorRole === 'meeting_secretary' ? 'أمين اجتماع' : 'خادم'})
                            </span>
                            <div className="flex items-center gap-2">
                              <span className="font-mono text-slate-400">
                                {new Date(note.createdAt).toLocaleDateString('ar-EG', {
                                  month: 'numeric',
                                  day: 'numeric',
                                  hour: '2-digit',
                                  minute: '2-digit'
                                })}
                              </span>
                              <button
                                type="button"
                                onClick={() => handleDeleteNote(note.id)}
                                className="text-slate-400 hover:text-red-600 transition"
                                title="حذف"
                              >
                                <Trash2 className="w-3 h-3" />
                              </button>
                            </div>
                          </div>
                          <p className="text-xs text-slate-700 leading-relaxed font-medium whitespace-pre-wrap">
                            {note.notes}
                          </p>
                        </div>
                      ))
                  )}
                </div>
              ) : (
                // Regular Servants see confidentially protected message
                <div className="p-3.5 bg-slate-50 rounded-2xl border border-slate-200 text-center space-y-1">
                  <div className="flex items-center justify-center gap-1.5 text-xs font-bold text-slate-700">
                    <Lock className="w-3.5 h-3.5 text-slate-500" />
                    <span>ملاحظات المتابعة المحفوظة مخصصة للمسؤولين فقط</span>
                  </div>
                  <p className="text-[11px] text-slate-500 leading-relaxed">
                    تظهر تفاصيل الملاحظات السابقة لأمين الاجتماع ومدير ومسؤول المجتمع فقط لضمان السرية والخصوصية الرعوية للمخدوم. أي ملاحظة تكتبها الآن يتم حفظها وتصل للمسؤولين مباشرة.
                  </p>
                </div>
              )}
            </div>

            {/* Modal Footer */}
            <div className="pt-2 border-t border-slate-100 flex justify-end">
              <button
                type="button"
                onClick={() => setSelectedMemberForNotes(null)}
                className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold transition cursor-pointer"
              >
                إغلاق
              </button>
            </div>

          </div>
        </div>
      )}
      {showNewAssignmentModal && (() => {
        const selectedServantObj = registrants.find(r => r.id === selectedServantId);
        const servantGenderForPick = selectedServantObj?.gender || 'male';
        const specialVisitedLookup = new Set<string>(Object.keys(specialVisitedMap || {}));
        specialAssignments.forEach(a => (a.completedMemberIds || []).forEach(cid => specialVisitedLookup.add(cid)));

        const eligibleYouthsForPicker = registrants
          .filter(r =>
            r.role === 'member' &&
            !NON_MEMBER_ROLES.has(r.role) &&
            r.status === 'active' &&
            r.id !== selectedServantId &&
            (!selectedServantObj || (r.gender || 'male') === servantGenderForPick)
          )
          .sort((a, b) => (a.fullName || '').localeCompare(b.fullName || '', 'ar'));

        const mq = manualSearchQuery.toLowerCase().trim();
        const filteredPickerYouths = eligibleYouthsForPicker.filter(y =>
          !mq ||
          (y.fullName || '').toLowerCase().includes(mq) ||
          (y.phone || '').includes(mq) ||
          (y.uniqueCode || '').toLowerCase().includes(mq)
        );

        return (
          <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 overflow-y-auto">
            <div className="bg-white rounded-3xl max-w-lg w-full p-5 sm:p-6 shadow-2xl border border-slate-200 animate-fadeIn space-y-4 my-auto max-h-[92vh] overflow-y-auto">
              
              <div className="flex items-center justify-between pb-3 border-b border-slate-100">
                <h3 className="text-base font-black text-slate-900 flex items-center gap-2">
                  <Shuffle className="w-5 h-5 text-emerald-600" />
                  <span>إنشاء تكليف افتقاد خاص + رابط مباشر للخادم</span>
                </h3>
                <button
                  type="button"
                  onClick={() => {
                    setShowNewAssignmentModal(false);
                    setAssignmentSelectionMode('random');
                    setManualSelectedIds([]);
                    setManualSearchQuery('');
                  }}
                  className="text-slate-400 hover:text-slate-600 cursor-pointer"
                >
                  ✕
                </button>
              </div>

              <div className="space-y-3.5 text-xs">
                {/* Select Servant */}
                <div>
                  <label className="block font-bold text-slate-700 mb-1">
                    اختر الخادم المسؤول عن الافتقاد:
                  </label>
                  <select
                    value={selectedServantId}
                    onChange={(e) => {
                      setSelectedServantId(e.target.value);
                      setManualSelectedIds([]);
                    }}
                    className="w-full rounded-xl border border-slate-300 p-2.5 text-xs text-slate-900 focus:outline-hidden focus:border-emerald-500"
                  >
                    <option value="">-- اضغط لاختيار خادم --</option>
                    {servantsList.map(s => (
                      <option key={s.id} value={s.id}>
                        {s.role === 'priest' ? ((s.fullName || '').startsWith('أبونا') ? s.fullName : `أبونا ${s.fullName}`) : s.fullName} ({s.role === 'priest' ? 'كاهن الاجتماع ✝️' : s.role === 'community_owner' ? 'مسؤول المجتمع' : s.role === 'meeting_secretary' ? 'أمين اجتماع' : s.role === 'service_secretary' ? 'أمين خدمة' : 'خادم'})
                      </option>
                    ))}
                  </select>
                </div>

                {/* Selection Mode Toggle: Random vs Manual */}
                <div>
                  <label className="block font-bold text-slate-700 mb-1.5">
                    طريقة اختيار المخدومين:
                  </label>
                  <div className="grid grid-cols-2 gap-2 bg-slate-100 p-1 rounded-2xl">
                    <button
                      type="button"
                      onClick={() => setAssignmentSelectionMode('random')}
                      className={`py-2 px-3 rounded-xl font-black text-xs flex items-center justify-center gap-1.5 transition cursor-pointer ${
                        assignmentSelectionMode === 'random'
                          ? 'bg-emerald-600 text-white shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      <Shuffle className="w-3.5 h-3.5" />
                      <span>عشوائي بالسيستم 🎲</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setAssignmentSelectionMode('manual')}
                      className={`py-2 px-3 rounded-xl font-black text-xs flex items-center justify-center gap-1.5 transition cursor-pointer ${
                        assignmentSelectionMode === 'manual'
                          ? 'bg-indigo-600 text-white shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      <ListChecks className="w-3.5 h-3.5" />
                      <span>اختيار يدوي ✋</span>
                    </button>
                  </div>
                </div>

                {assignmentSelectionMode === 'random' ? (
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">
                      عدد المخدومين العشوائيين المراد اختيارهم:
                    </label>
                    <input
                      type="number"
                      min="1"
                      max="15"
                      value={assignmentMemberCount}
                      onChange={(e) => setAssignmentMemberCount(parseInt(e.target.value, 10) || 3)}
                      className="w-full rounded-xl border border-slate-300 p-2.5 text-xs font-mono"
                    />
                    <p className="text-[10px] text-slate-400 mt-0.5">
                      السيستم سيختارهم عشوائياً من بين المخدومين النشطين المطابقين للنوع، وينشئ رابطاً خاصاً للخادم تلقائياً.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-2 bg-indigo-50/50 border border-indigo-200 rounded-2xl p-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-black text-indigo-950">
                        اختر المخدومين يدوياً ({manualSelectedIds.length} محدد):
                      </span>
                      {manualSelectedIds.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setManualSelectedIds([])}
                          className="text-[11px] text-red-600 hover:underline font-bold cursor-pointer"
                        >
                          مسح التحديد
                        </button>
                      )}
                    </div>

                    {!selectedServantId ? (
                      <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-xl p-2.5 font-bold">
                        يرجى اختيار الخادم أولاً لعرض المخدومين المناسبين له.
                      </p>
                    ) : (
                      <>
                        <div className="relative">
                          <input
                            type="text"
                            placeholder="ابحث بالاسم أو الكود أو الموبايل..."
                            value={manualSearchQuery}
                            onChange={(e) => setManualSearchQuery(e.target.value)}
                            className="w-full rounded-xl border border-indigo-200 bg-white py-2 pr-8 pl-3 text-xs focus:outline-hidden focus:border-indigo-500"
                          />
                          <Search className="w-3.5 h-3.5 text-slate-400 absolute right-2.5 top-2.5" />
                        </div>

                        <div className="max-h-48 overflow-y-auto space-y-1.5 pr-1">
                          {filteredPickerYouths.length === 0 ? (
                            <p className="text-center text-slate-400 py-4 text-[11px]">لا يوجد مخدومون مطابقون</p>
                          ) : (
                            filteredPickerYouths.map((y) => {
                              const checked = manualSelectedIds.includes(y.id);
                              const alreadyVisitedSpecial = specialVisitedLookup.has(y.id);
                              const regularity =
                                attendanceRegularityMap.get(y.id) ||
                                attendanceRegularityMap.get(getBaseMemberId(y.id));
                              return (
                                <button
                                  key={y.id}
                                  type="button"
                                  onClick={() =>
                                    setManualSelectedIds(prev =>
                                      prev.includes(y.id) ? prev.filter(id => id !== y.id) : [...prev, y.id]
                                    )
                                  }
                                  className={`w-full text-right p-2 rounded-xl border flex items-center justify-between gap-2 transition cursor-pointer ${
                                    checked
                                      ? 'bg-indigo-600 text-white border-indigo-600'
                                      : 'bg-white text-slate-800 border-slate-200 hover:border-indigo-300'
                                  }`}
                                >
                                  <div className="flex items-center gap-2 min-w-0">
                                    {checked ? (
                                      <CheckSquare className="w-4 h-4 shrink-0" />
                                    ) : (
                                      <Square className="w-4 h-4 text-slate-400 shrink-0" />
                                    )}
                                    <span className="font-bold truncate">{y.fullName}</span>
                                    <span className={`font-mono text-[10px] px-1.5 rounded-md shrink-0 ${checked ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-500'}`}>
                                      {y.uniqueCode}
                                    </span>
                                  </div>
                                  <div className="flex items-center gap-1.5 shrink-0">
                                    {regularity && (
                                      <span
                                        title={regularity.tooltip}
                                        className={`inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-md border whitespace-nowrap ${
                                          checked ? regularity.selectedBadgeClass : regularity.badgeClass
                                        }`}
                                      >
                                        <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${regularity.dotClass}`} />
                                        <span>{regularity.label}</span>
                                      </span>
                                    )}
                                    {alreadyVisitedSpecial && (
                                      <span className={`text-[10px] px-2 py-0.5 rounded-full font-bold shrink-0 ${
                                        checked ? 'bg-emerald-400 text-slate-950' : 'bg-emerald-100 text-emerald-800'
                                      }`}>
                                        مفتقد مسبقاً
                                      </span>
                                    )}
                                  </div>
                                </button>
                              );
                            })
                          )}
                        </div>
                      </>
                    )}
                  </div>
                )}

                {/* Duration Days */}
                <div>
                  <label className="block font-bold text-slate-700 mb-1">
                    مدة فترة الافتقاد (بالأيام):
                  </label>
                  <div className="flex gap-2">
                    {[7, 14, 21, 30].map(days => (
                      <button
                        key={days}
                        type="button"
                        onClick={() => setAssignmentPeriodDays(days)}
                        className={`flex-1 py-1.5 rounded-xl font-bold border transition cursor-pointer ${
                          assignmentPeriodDays === days 
                            ? 'bg-emerald-600 text-white border-emerald-600' 
                            : 'bg-slate-50 text-slate-700 border-slate-200'
                        }`}
                      >
                        {days} يوم
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="pt-3 border-t border-slate-100 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setShowNewAssignmentModal(false);
                    setAssignmentSelectionMode('random');
                    setManualSelectedIds([]);
                    setManualSearchQuery('');
                  }}
                  className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold cursor-pointer"
                >
                  إلغاء
                </button>

                <button
                  type="button"
                  disabled={!selectedServantId || (assignmentSelectionMode === 'manual' && manualSelectedIds.length === 0)}
                  onClick={handleCreateSpecialAssignment}
                  className="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-bold shadow-md shadow-emerald-600/20 cursor-pointer"
                >
                  {assignmentSelectionMode === 'manual'
                    ? `تأكيد التكليف (${manualSelectedIds.length}) + توليد الرابط`
                    : 'توليد التكليف والرابط بالسيستم'}
                </button>
              </div>

            </div>
          </div>
        );
      })()}

      {/* EDIT EXISTING ASSIGNMENT MEMBERS MODAL (Rotates Link Automatically) */}
      {editingAssignment && (() => {
        const targetServantObj = registrants.find(
          r => r.id === editingAssignment.servantId || r.fullName === editingAssignment.servantName
        );
        const servantGenderForEdit = targetServantObj?.gender || 'male';
        const eligibleForEdit = registrants
          .filter(r =>
            r.role === 'member' &&
            !NON_MEMBER_ROLES.has(r.role) &&
            r.status === 'active' &&
            r.id !== editingAssignment.servantId &&
            (!targetServantObj || (r.gender || 'male') === servantGenderForEdit)
          )
          .sort((a, b) => (a.fullName || '').localeCompare(b.fullName || '', 'ar'));

        const eq = editMemberSearchQuery.toLowerCase().trim();
        const filteredEditYouths = eligibleForEdit.filter(y =>
          !eq ||
          (y.fullName || '').toLowerCase().includes(eq) ||
          (y.phone || '').includes(eq) ||
          (y.uniqueCode || '').toLowerCase().includes(eq)
        );

        return (
          <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 overflow-y-auto">
            <div className="bg-white rounded-3xl max-w-lg w-full p-5 sm:p-6 shadow-2xl border border-slate-200 animate-fadeIn space-y-4 my-auto max-h-[92vh] overflow-y-auto text-right">
              <div className="flex items-center justify-between pb-3 border-b border-slate-100">
                <div>
                  <h3 className="text-base font-black text-slate-900 flex items-center gap-2">
                    <Edit3 className="w-5 h-5 text-indigo-600" />
                    <span>تعديل تكليف: {editingAssignment.servantName}</span>
                  </h3>
                  <p className="text-[11px] text-amber-700 font-bold mt-0.5">
                    سيتم تلقائياً إلغاء الرابط القديم وتوليد رابط خاص محدث للخادم عند الحفظ.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setEditingAssignment(null)}
                  className="text-slate-400 hover:text-slate-600 cursor-pointer"
                >
                  ✕
                </button>
              </div>

              <div className="space-y-3 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-slate-700">
                    المخدومون المختارون ({editAssignmentMemberIds.length}):
                  </span>
                </div>

                <div className="relative">
                  <input
                    type="text"
                    placeholder="ابحث بالاسم أو الكود أو الموبايل..."
                    value={editMemberSearchQuery}
                    onChange={(e) => setEditMemberSearchQuery(e.target.value)}
                    className="w-full rounded-xl border border-slate-300 py-2 pr-8 pl-3 text-xs focus:outline-hidden focus:border-indigo-500"
                  />
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute right-2.5 top-2.5" />
                </div>

                <div className="max-h-56 overflow-y-auto space-y-1.5 bg-slate-50 p-2.5 rounded-2xl border border-slate-200">
                  {filteredEditYouths.map((y) => {
                    const checked = editAssignmentMemberIds.includes(y.id);
                    const regularity =
                      attendanceRegularityMap.get(y.id) ||
                      attendanceRegularityMap.get(getBaseMemberId(y.id));
                    return (
                      <button
                        key={y.id}
                        type="button"
                        onClick={() =>
                          setEditAssignmentMemberIds(prev =>
                            prev.includes(y.id) ? prev.filter(id => id !== y.id) : [...prev, y.id]
                          )
                        }
                        className={`w-full text-right p-2 rounded-xl border flex items-center justify-between gap-2 transition cursor-pointer ${
                          checked
                            ? 'bg-indigo-600 text-white border-indigo-600'
                            : 'bg-white text-slate-800 border-slate-200 hover:border-indigo-300'
                        }`}
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          {checked ? (
                            <CheckSquare className="w-4 h-4 shrink-0" />
                          ) : (
                            <Square className="w-4 h-4 text-slate-400 shrink-0" />
                          )}
                          <span className="font-bold truncate">{y.fullName}</span>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {regularity && (
                            <span
                              title={regularity.tooltip}
                              className={`inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-md border whitespace-nowrap ${
                                checked ? regularity.selectedBadgeClass : regularity.badgeClass
                              }`}
                            >
                              <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${regularity.dotClass}`} />
                              <span>{regularity.label}</span>
                            </span>
                          )}
                          <span className={`font-mono text-[10px] px-1.5 rounded-md ${checked ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-500'}`}>
                            {y.uniqueCode}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>

                <div>
                  <label className="block font-bold text-slate-700 mb-1">مدة التكليف:</label>
                  <div className="flex gap-2">
                    {[7, 14, 21, 30].map(days => (
                      <button
                        key={days}
                        type="button"
                        onClick={() => setEditAssignmentPeriodDays(days)}
                        className={`flex-1 py-1.5 rounded-xl font-bold border transition cursor-pointer ${
                          editAssignmentPeriodDays === days
                            ? 'bg-indigo-600 text-white border-indigo-600'
                            : 'bg-slate-50 text-slate-700 border-slate-200'
                        }`}
                      >
                        {days} يوم
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="pt-3 border-t border-slate-100 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setEditingAssignment(null)}
                  className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold cursor-pointer"
                >
                  إلغاء
                </button>
                <button
                  type="button"
                  disabled={editAssignmentMemberIds.length === 0}
                  onClick={handleSaveEditAssignment}
                  className="px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-bold cursor-pointer"
                >
                  حفظ التعديل وتحديث الرابط
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* ========================================================
          VISITED YOUTHS MODAL ("تم افتقادهم" - منفصل للعام وللخاص)
          ======================================================== */}
      {showVisitedYouthModal && (() => {
        const activeModalList = visitedModalMode === 'special' ? specialVisitedYouths : generalVisitedYouths;
        return (
          <div className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 overflow-y-auto animate-fadeIn select-none" dir="rtl">
            <div className="bg-white rounded-3xl max-w-2xl w-full p-4 sm:p-6 shadow-2xl border border-slate-200 my-auto space-y-4 max-h-[90vh] flex flex-col">
              
              {/* Header */}
              <div className="flex items-center justify-between pb-3 border-b border-slate-100 shrink-0">
                <div className="flex items-center gap-2.5">
                  <div className="w-10 h-10 rounded-2xl bg-emerald-100 text-emerald-800 flex items-center justify-center shrink-0 shadow-xs">
                    <CheckCircle2 className="w-5 h-5 text-emerald-600" />
                  </div>
                  <div>
                    <h3 className="text-base font-black text-slate-900">
                      {visitedModalMode === 'special'
                        ? `تم افتقادهم في نظام الافتقاد الخاص (${activeModalList.length})`
                        : `تم افتقادهم في نظام الافتقاد العام (${activeModalList.length})`}
                    </h3>
                    <p className="text-xs text-slate-500">
                      {visitedModalMode === 'special'
                        ? 'قائمة المخدومين الذين تم افتقادهم في النظام الخاص فقط (يتم استبعادهم تلقائياً عند إنشاء تكليف خاص جديد)'
                        : 'قائمة المخدومين الذين تمت زيارتهم في نظام الافتقاد العام فقط (بالترتيب الأبجدي)'}
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => setShowVisitedYouthModal(false)}
                  className="w-8 h-8 rounded-full bg-slate-100 hover:bg-slate-200 text-slate-500 hover:text-slate-800 flex items-center justify-center transition cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Search within Visited Youths */}
              <div className="relative shrink-0">
                <input
                  type="text"
                  placeholder="بحث في المفتقدين بالاسم، الكود، أو الخادم..."
                  value={visitedModalSearchQuery}
                  onChange={(e) => setVisitedModalSearchQuery(e.target.value)}
                  className="w-full text-xs rounded-xl border border-slate-300 py-2.5 pr-8 pl-3 focus:outline-hidden focus:border-emerald-500"
                />
                <Search className="w-4 h-4 text-slate-400 absolute right-2.5 top-3" />
              </div>

              {/* List */}
              <div className="overflow-y-auto space-y-2.5 flex-1 pr-1">
                {(() => {
                  const q = visitedModalSearchQuery.toLowerCase().trim();
                  const filteredVisited = activeModalList.filter(y => {
                    if (!q) return true;
                    return (
                      (y.fullName || '').toLowerCase().includes(q) ||
                      (y.phone || '').includes(q) ||
                      (y.uniqueCode || '').toLowerCase().includes(q) ||
                      (y.visitedBy || '').toLowerCase().includes(q)
                    );
                  });

                  if (filteredVisited.length === 0) {
                    return (
                      <div className="p-10 text-center text-slate-400 space-y-2">
                        <Users className="w-10 h-10 mx-auto text-slate-300" />
                        <p className="text-xs font-bold">
                          {visitedModalMode === 'special'
                            ? 'لا يوجد مخدومين تم افتقادهم في نظام الافتقاد الخاص حتى الآن'
                            : 'لا يوجد مخدومين تم افتقادهم في نظام الافتقاد العام حالياً'}
                        </p>
                      </div>
                    );
                  }

                  return filteredVisited.map(youth => (
                    <div 
                      key={youth.id}
                      className="p-3.5 rounded-2xl bg-slate-50/80 border border-slate-200/80 hover:bg-emerald-50/30 transition flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3"
                    >
                      <div className="flex items-center gap-3">
                        <button
                          type="button"
                          onClick={() => handleToggleVisitedFromModal(youth.id)}
                          className="w-7 h-7 rounded-xl bg-emerald-600 hover:bg-red-600 text-white flex items-center justify-center transition shrink-0 cursor-pointer shadow-2xs"
                          title="اضغط لإلغاء علامة الافتقاد وإعادته لقائمة غير المفتقدين"
                        >
                          <CheckSquare className="w-4 h-4 text-white" />
                        </button>

                        <div className="w-11 h-12 rounded-xl overflow-hidden bg-slate-200 shrink-0 border border-slate-300 flex items-center justify-center">
                          {youth.photoUrl && youth.photoUrl.trim() !== '' ? (
                            <img src={youth.photoUrl} alt="" className="w-full h-full object-cover" />
                          ) : (
                            <span className="text-xs font-bold text-slate-500">{(youth.fullName || '?').charAt(0)}</span>
                          )}
                        </div>

                        <div>
                          <div className="flex items-center gap-2 flex-wrap">
                            <del 
                              className="text-xs sm:text-sm font-black text-slate-500 select-none"
                              style={{ 
                                textDecoration: 'line-through', 
                                textDecorationColor: '#059669', 
                                textDecorationThickness: '2.5px'
                              }}
                            >
                              {youth.fullName}
                            </del>
                            <span className="text-[10px] bg-emerald-100 text-emerald-800 font-black px-2 py-0.5 rounded-full border border-emerald-300">
                              {visitedModalMode === 'special' ? 'تم الافتقاد (خاص) ✓' : 'تم الافتقاد (عام) ✓'}
                            </span>
                            <span className="text-[10px] bg-white border border-slate-200 text-slate-600 px-1.5 py-0.2 rounded-md font-mono">
                              {youth.uniqueCode}
                            </span>
                          </div>

                          <div className="mt-1 flex items-center gap-1.5 text-[11px] text-emerald-950 font-bold bg-emerald-100/70 border border-emerald-200/80 px-2 py-0.5 rounded-lg inline-flex flex-wrap">
                            <CheckCircle2 className="w-3 h-3 text-emerald-600 shrink-0" />
                            <span>بواسطة: <span className="underline decoration-emerald-500 font-black">{youth.visitedBy || 'أحد الخدام'}</span></span>
                            {youth.visitedAt && (
                              <span className="text-[10px] text-emerald-800 font-mono">({formatVisitDate(youth.visitedAt)})</span>
                            )}
                          </div>
                        </div>
                      </div>

                      {/* Contact Actions */}
                      <div className="flex items-center gap-1.5 w-full sm:w-auto justify-end pt-2 sm:pt-0 border-t sm:border-t-0 border-slate-200/60 shrink-0">
                        <a
                          href={getTelLink(youth.phone)}
                          className="px-3 py-1.5 rounded-xl bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 font-bold text-xs transition flex items-center gap-1"
                          title="اتصال هاتفي"
                        >
                          <Phone className="w-3.5 h-3.5 text-blue-600" />
                          <span>اتصال</span>
                        </a>

                        <button
                          type="button"
                          onClick={() => setWhatsAppServantModal({
                            phone: youth.whatsapp || youth.phone,
                            name: youth.fullName,
                            message: getWhatsAppGreeting(youth.fullName)
                          })}
                          className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs transition flex items-center gap-1 shadow-2xs cursor-pointer"
                          title="اختر واتساب الرسمي أو واتساب بيزنس"
                        >
                          <MessageCircle className="w-3.5 h-3.5" />
                          <span>واتساب</span>
                        </button>
                      </div>
                    </div>
                  ));
                })()}
              </div>

              {/* Footer */}
              <div className="pt-3 border-t border-slate-100 flex items-center justify-between gap-2 shrink-0">
                <span className="text-xs text-slate-500 font-bold">
                  {visitedModalMode === 'special' ? 'إجمالي المفتقدين (النظام الخاص): ' : 'إجمالي المفتقدين (النظام العام): '}
                  <span className="font-mono text-emerald-700 font-black">{activeModalList.length}</span> عضو
                </span>
                <button
                  type="button"
                  onClick={() => setShowVisitedYouthModal(false)}
                  className="px-5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold transition cursor-pointer"
                >
                  إغلاق
                </button>
              </div>

            </div>
          </div>
        );
      })()}

      {/* WhatsApp Forward Modal for Sending Servant's Custom Link */}
      {whatsAppServantModal && (
        <WhatsAppSelectorModal
          isOpen={true}
          onClose={() => setWhatsAppServantModal(null)}
          phoneNumber={whatsAppServantModal.phone}
          recipientName={whatsAppServantModal.name}
          defaultMessage={whatsAppServantModal.message}
        />
      )}

    </div>
  );
};
