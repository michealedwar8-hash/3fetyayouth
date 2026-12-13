import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import {
  Sparkles,
  Send,
  Bell,
  CheckCircle2,
  X,
  Image as ImageIcon,
  Upload,
  Trash2,
  ZoomIn,
  Eye,
  MessageCircle,
  RefreshCw,
  Settings,
  AlertTriangle,
  Wifi,
  WifiOff,
  Phone,
  Save,
  UserPlus,
  QrCode,
  Loader2,
  Search,
  User,
  Pause,
  Play,
  ShieldCheck,
  Pencil,
  RotateCcw,
} from 'lucide-react';
import {
  Announcement,
  AnnouncementTargetAudience,
  Registrant,
  UserRole,
} from '../../types';
import {
  storageService,
  isAnnouncementExpired as checkAnnouncementExpired,
} from '../../services/storageService';
import { oneSignalService } from '../../services/oneSignalService';
import {
  localWhatsAppService,
  LocalWhatsAppStatus,
  LocalWhatsAppBulkUser,
  normalizeTemplateForWhatsAppServer,
} from '../../services/localWhatsAppService';
import {
  formatRecipientNameWithTitle,
  RecipientNameFormatMode,
} from '../../utils/recipientNameFormatter';

export type AnnouncementTemplateType =
  | 'meeting_reminder_7pm'
  | 'absence_care_9pm'
  | 'attendance_thanks'
  | 'spiritual_word'
  | 'specific_person'
  | 'custom';

type WhatsAppNameFormat = RecipientNameFormatMode;

function formatMemberNameForWhatsApp(
  fullName: string,
  mode: WhatsAppNameFormat,
  role?: UserRole
): string {
  return formatRecipientNameWithTitle(fullName, role, mode);
}

const WA_COUNTRY_OPTIONS = [
  { code: '249', name: 'السودان', flag: '🇸🇩', example: '912345678' },
  { code: '20', name: 'مصر', flag: '🇪🇬', example: '1012345678' },
] as const;

function normalizeWaCountryCode(code?: string): '249' | '20' {
  const digits = String(code || '').replace(/\D/g, '');
  return digits === '20' ? '20' : '249';
}

function parsePhoneWithCountryCode(
  rawPhone: string,
  fallbackCode?: string
): { countryCode: '249' | '20'; localPhone: string } {
  const fallback = normalizeWaCountryCode(fallbackCode);
  const digits = String(rawPhone || '').replace(/\D/g, '').replace(/^00/, '');
  if (!digits) return { countryCode: fallback, localPhone: '' };
  if (digits.startsWith('249') && digits.length >= 11) {
    return { countryCode: '249', localPhone: digits.slice(3) };
  }
  if (digits.startsWith('20') && digits.length >= 11) {
    return { countryCode: '20', localPhone: digits.slice(2) };
  }
  return { countryCode: fallback, localPhone: digits.replace(/^0+/, '') };
}

function buildFullInternationalPhone(countryCode: string, localPhoneInput: string): string {
  const code = normalizeWaCountryCode(countryCode);
  const digits = String(localPhoneInput || '').replace(/\D/g, '').replace(/^00/, '');
  if (!digits) return '';
  if (digits.startsWith(code) && digits.length >= code.length + 8) {
    return digits;
  }
  const trimmedLocal = digits.replace(/^0+/, '');
  if (!trimmedLocal) return '';
  return `${code}${trimmedLocal}`;
}

export interface AnnouncementsDashboardProps {
  currentUserRole: UserRole;
  currentUserName: string;
  registrants: Registrant[];
  onRefresh?: () => void;
}

const ANNOUNCEMENT_TEMPLATES: {
  id: AnnouncementTemplateType;
  name: string;
  title: string;
  content: string;
  target: AnnouncementTargetAudience;
  description: string;
}[] = [
  {
    id: 'meeting_reminder_7pm',
    name: 'تذكير موعد الاجتماع (7:00 م) 🕊️',
    title: 'تذكير بموعد اجتماع الشباب الليلة 🕊️',
    content: '[الاسم الأول] ! ما تنسى تجي الاجتماع الليلة الساعة 7 منتظرينك ❤️🕊️✨',
    target: 'all',
    description:
      'يُرسل قبل الاجتماع لتذكير كافة الشباب بالحضور، ويتم استبدال [الاسم الأول] باسم كل مخدوم تلقائياً.',
  },
  {
    id: 'absence_care_9pm',
    name: 'افتقاد الغائبين بعد الاجتماع (9:00 م) ✝️',
    title: 'افتقاد ومحبة بعد انتهاء الاجتماع ✝️',
    content:
      'الليلة افتقدناك يا [الاسم الأول]، ما تكسل ومنتظرينك الأسبوع الجاي! ❤️🕊️🙏',
    target: 'absent_today',
    description:
      'يُرسل بعد انتهاء الاجتماع للشباب الذين لم يسجلوا حضور اليوم لتشجيعهم وافتقادهم.',
  },
  {
    id: 'attendance_thanks',
    name: 'شكر للشباب الحضور الليلة 🎉❤️',
    title: 'شكراً لحضورك ومشاركتك معنا الليلة 💖✨',
    content:
      'شكراً يا [الاسم الأول] إنك كنت معانا الليلة وفرحنا جداً بوجودك! ❤️🕊️✨🙏🌹',
    target: 'attended_today',
    description:
      'يُرسل للشباب الذين حضروا وسجلوا حضور الليلة لشكرهم والتعبير عن الفرحة والامتنان بوجودهم.',
  },
  {
    id: 'spiritual_word',
    name: 'كلمة روحية وآية الأسبوع 📖',
    title: 'آية الأسبوع وبركة اليوم ✝️',
    content:
      'يا [الاسم الأول]، تذكر قول الرب: «فَرِحْتُ بِالْقَائِلِينَ لِي: إِلَى بَيْتِ الرَّبِّ نَذْهَبُ» (مز 122:1). يومك مبارك ومليان سلام! 🕊️✨',
    target: 'all',
    description: 'آية تشجيعية وبركة روحية لجميع الشباب.',
  },
  {
    id: 'specific_person',
    name: 'رسالة أو تنبيه خاص لشخص محدد 👤',
    title: 'رسالة خاصة لك من اجتماع الشباب 🕊️',
    content:
      'أهلاً يا {name}، نرسل لك هذه الرسالة الخاصة من اجتماع الثلاثة فتية... نرجو منك التواصل أو المراجعة معنا بمحبة! ❤️🕊️',
    target: 'specific_person',
    description:
      'اختيار مخدوم معين أو أي شخص في الموقع لإرسال الإعلان أو رسالة الواتساب له وحده فقط.',
  },
  {
    id: 'custom',
    name: 'إعلان مخصص (كتابة نص حر) ✍️',
    title: 'إعلان هام لشباب الاجتماع 📢',
    content:
      'أحبائي شباب الثلاثة فتية، [اكتب نص الإعلان هنا]... منتظرين مشاركتكم محبتنا! 🕊️✨',
    target: 'all',
    description: 'صياغة رسالة حرة مخصصة لجميع الشباب أو لمجموعة محددة.',
  },
];

const CUSTOM_TEMPLATES_STORAGE_KEY = 'three_youths_custom_announcement_templates_v1';

interface SavedTemplateOverride {
  title: string;
  content: string;
}

function loadSavedCustomTemplates(): Partial<Record<AnnouncementTemplateType, SavedTemplateOverride>> {
  try {
    if (typeof localStorage === 'undefined') return {};
    const raw = localStorage.getItem(CUSTOM_TEMPLATES_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return {};
    return parsed as Partial<Record<AnnouncementTemplateType, SavedTemplateOverride>>;
  } catch {
    return {};
  }
}

const REACTION_EMOJIS = ['❤️', '🙏', '🕊️', '👍', '🎉', '🔥'];

function compressImageDataUrl(
  dataUrl: string,
  maxWidth = 1440,
  quality = 0.9,
  maxBytes = 480_000
): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const render = (targetMaxWidth: number, targetQuality: number): string => {
        const canvas = document.createElement('canvas');
        let w = img.width;
        let h = img.height;
        if (w > targetMaxWidth) {
          h = Math.max(1, Math.round((h * targetMaxWidth) / w));
          w = targetMaxWidth;
        }
        if (h > targetMaxWidth * 1.8) {
          const maxH = Math.round(targetMaxWidth * 1.8);
          w = Math.max(1, Math.round((w * maxH) / h));
          h = maxH;
        }
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) return dataUrl;
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        // Fill white background so transparent PNGs never turn black in JPEG
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        return canvas.toDataURL('image/jpeg', targetQuality);
      };

      let out = render(maxWidth, quality);
      if (maxBytes > 0 && out.length > maxBytes) {
        const steps: Array<[number, number]> = [
          [Math.min(maxWidth, 1600), 0.92],
          [Math.min(maxWidth, 1440), 0.9],
          [Math.min(maxWidth, 1280), 0.88],
          [Math.min(maxWidth, 1120), 0.85],
          [Math.min(maxWidth, 960), 0.82],
          [Math.min(maxWidth, 840), 0.78],
          [Math.min(maxWidth, 720), 0.72],
          [Math.min(maxWidth, 600), 0.65],
          [Math.min(maxWidth, 480), 0.56],
          [Math.min(maxWidth, 360), 0.46],
          [Math.min(maxWidth, 260), 0.36],
          [Math.min(maxWidth, 180), 0.28],
        ];
        for (const [sw, sq] of steps) {
          out = render(sw, sq);
          if (out.length <= maxBytes) break;
        }
        // Final dynamic fallback in case image is extremely noisy/dense
        let dynW = 160;
        let dynQ = 0.25;
        while (out.length > maxBytes && dynW >= 90) {
          out = render(dynW, dynQ);
          dynW = Math.round(dynW * 0.8);
          dynQ = Math.max(0.18, dynQ - 0.03);
        }
      }
      resolve(out);
    };
    img.onerror = reject;
    img.src = dataUrl;
  });
}

/**
 * Prepares the image for WhatsApp Media Caption at 100% ORIGINAL FULL QUALITY
 * AND generates the tiny WhatsApp-native blurred preview thumbnail (`jpegThumbnail`, 48px JPEG)
 * plus exact original `width` & `height` right in the browser (0ms server work, no sharp/jimp needed):
 * - JPEGs up to ~15MB raw (20M base64 chars) keep their BIT-FOR-BIT UNTOUCHED ORIGINAL bytes.
 * - PNG/WebP images are rendered at 100% exact native width x height (NO downscaling) at 0.97 JPEG quality.
 * - Only gigantic (>15MB) raw camera files exceeding WhatsApp's 16MB photo limit are gently capped to 2560px.
 */
function prepareOriginalQualityWhatsAppImage(
  dataUrl: string,
  fileMimeType?: string
): Promise<{
  dataUrl: string;
  mimeType: string;
  jpegThumbnail?: string;
  width?: number;
  height?: number;
}> {
  const MAX_ORIGINAL_DATAURL_CHARS = 20_000_000; // ~15MB raw image (fits WhatsApp's 16MB limit & 25MB local server)
  const isJpeg =
    /^image\/jpe?g$/i.test(fileMimeType || '') ||
    /^data:image\/jpe?g;base64,/i.test(dataUrl);

  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const naturalW = img.naturalWidth || img.width;
        const naturalH = img.naturalHeight || img.height;

        // 1) Generate WhatsApp-standard tiny blurred preview thumbnail (48px wide JPEG, ~1-2KB pure base64)
        let jpegThumbnail: string | undefined;
        try {
          const thumbW = Math.min(48, Math.max(16, naturalW));
          const thumbH = Math.max(16, Math.round((naturalH * thumbW) / Math.max(1, naturalW)));
          const thumbCanvas = document.createElement('canvas');
          thumbCanvas.width = thumbW;
          thumbCanvas.height = thumbH;
          const tCtx = thumbCanvas.getContext('2d');
          if (tCtx) {
            tCtx.fillStyle = '#ffffff';
            tCtx.fillRect(0, 0, thumbW, thumbH);
            tCtx.drawImage(img, 0, 0, thumbW, thumbH);
            const thumbDataUrl = thumbCanvas.toDataURL('image/jpeg', 0.55);
            const rawB64 = thumbDataUrl.replace(/^data:[^;]+;base64,/i, '').trim();
            if (rawB64.length > 32) {
              jpegThumbnail = rawB64;
            }
          }
        } catch {}

        // 2) Exact bit-for-bit original JPEG (zero re-encoding, 100% original bytes + blurred thumbnail!)
        if (isJpeg && dataUrl.length <= MAX_ORIGINAL_DATAURL_CHARS) {
          resolve({
            dataUrl,
            mimeType: 'image/jpeg',
            jpegThumbnail,
            width: naturalW,
            height: naturalH,
          });
          return;
        }

        // 3) PNG/WebP or >15MB raw file -> render at full native dimensions (or 2560px if >15MB)
        const canvas = document.createElement('canvas');
        let w = naturalW;
        let h = naturalH;
        if (dataUrl.length > MAX_ORIGINAL_DATAURL_CHARS) {
          const maxEdge = 2560;
          if (w > maxEdge || h > maxEdge) {
            const ratio = Math.min(maxEdge / w, maxEdge / h);
            w = Math.max(1, Math.round(w * ratio));
            h = Math.max(1, Math.round(h * ratio));
          }
        }
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve({
            dataUrl,
            mimeType: fileMimeType || 'image/jpeg',
            jpegThumbnail,
            width: naturalW,
            height: naturalH,
          });
          return;
        }
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        const quality = dataUrl.length > MAX_ORIGINAL_DATAURL_CHARS ? 0.94 : 0.97;
        const hdJpeg = canvas.toDataURL('image/jpeg', quality);
        resolve({
          dataUrl: hdJpeg,
          mimeType: 'image/jpeg',
          jpegThumbnail,
          width: w,
          height: h,
        });
      } catch {
        resolve({ dataUrl, mimeType: fileMimeType || 'image/jpeg' });
      }
    };
    img.onerror = () => resolve({ dataUrl, mimeType: fileMimeType || 'image/jpeg' });
    img.src = dataUrl;
  });
}

function isAnnouncementExpired(ann: Announcement): boolean {
  return checkAnnouncementExpired(ann);
}

function formatSenderDisplayName(senderName?: string, senderRole?: UserRole): string {
  const clean = (senderName || 'إدارة الاجتماع').trim();
  if (senderRole === 'priest' && !clean.startsWith('أبونا')) {
    return `أبونا ${clean}`;
  }
  return clean;
}

export const AnnouncementsDashboard: React.FC<AnnouncementsDashboardProps> = ({
  currentUserRole,
  currentUserName,
  registrants,
  onRefresh,
}) => {
  const [announcements, setAnnouncements] = useState<Announcement[]>(() =>
    storageService.getAnnouncements()
  );
  const [liveSyncTick, setLiveSyncTick] = useState(0);
  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
  const [filterMode, setFilterMode] = useState<'today_active' | 'all'>('today_active');

  useEffect(() => {
    const unsub = storageService.subscribe(() => {
      setAnnouncements(storageService.getAnnouncements());
      setLiveSyncTick((t) => t + 1);
    });
    const onCustom = () => {
      setAnnouncements(storageService.getAnnouncements());
      setLiveSyncTick((t) => t + 1);
    };
    window.addEventListener('three_youths_announcements_updated', onCustom);
    storageService
      .fetchLiveAnnouncementsFromCloud(true)
      .then(() => setAnnouncements(storageService.getAnnouncements()))
      .catch(() => {});
    return () => {
      unsub();
      window.removeEventListener('three_youths_announcements_updated', onCustom);
    };
  }, []);

  const [customTemplates, setCustomTemplates] = useState<
    Partial<Record<AnnouncementTemplateType, SavedTemplateOverride>>
  >(() => loadSavedCustomTemplates());
  const [templateSaveFeedback, setTemplateSaveFeedback] = useState<string | null>(null);

  const resolvedTemplates = useMemo(
    () =>
      ANNOUNCEMENT_TEMPLATES.map((tpl) => {
        const override = customTemplates[tpl.id];
        const effectiveTitle =
          override && typeof override.title === 'string' && override.title.trim()
            ? override.title
            : tpl.title;
        const effectiveContent =
          override && typeof override.content === 'string' && override.content.trim()
            ? override.content
            : tpl.content;
        const isCustomized =
          Boolean(override) &&
          (effectiveTitle !== tpl.title || effectiveContent !== tpl.content);
        return {
          ...tpl,
          title: effectiveTitle,
          content: effectiveContent,
          defaultTitle: tpl.title,
          defaultContent: tpl.content,
          isCustomized,
        };
      }),
    [customTemplates]
  );

  const [templateType, setTemplateType] =
    useState<AnnouncementTemplateType>('meeting_reminder_7pm');
  const [title, setTitle] = useState(() => {
    const saved = loadSavedCustomTemplates()['meeting_reminder_7pm'];
    return saved?.title?.trim() || ANNOUNCEMENT_TEMPLATES[0].title;
  });
  const [content, setContent] = useState(() => {
    const saved = loadSavedCustomTemplates()['meeting_reminder_7pm'];
    return saved?.content?.trim() || ANNOUNCEMENT_TEMPLATES[0].content;
  });
  const [imageUrl, setImageUrl] = useState('');
  const [waHdImageUrl, setWaHdImageUrl] = useState('');
  const [waImageMeta, setWaImageMeta] = useState<{
    filename: string;
    mimeType: string;
    jpegThumbnail?: string;
    width?: number;
    height?: number;
  } | null>(null);
  const [isCompressingImage, setIsCompressingImage] = useState(false);
  const [targetAudience, setTargetAudience] =
    useState<AnnouncementTargetAudience>('all');
  const [selectedTargetUserId, setSelectedTargetUserId] = useState<string>('');
  const [targetPersonSearch, setTargetPersonSearch] = useState<string>('');
  const [senderIdentityMode, setSenderIdentityMode] = useState<'personal' | 'meeting'>('personal');
  const [successBanner, setSuccessBanner] = useState<string | null>(null);
  const [zoomedImage, setZoomedImage] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const contentTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  // Local WhatsApp Server Integration State (http://localhost:3001)
  const [waStatus, setWaStatus] = useState<LocalWhatsAppStatus | null>(null);
  const [isCheckingWaStatus, setIsCheckingWaStatus] = useState(false);
  const [isSendingWhatsApp, setIsSendingWhatsApp] = useState(false);
  const [isControllingBulk, setIsControllingBulk] = useState(false);
  const [waNameFormat, setWaNameFormat] = useState<WhatsAppNameFormat>('first');
  const [waSendContactCard, setWaSendContactCard] = useState<boolean>(false);
  const [waSendFeedback, setWaSendFeedback] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);

  // WhatsApp Settings & Change Number Modal State
  const [isWaSettingsModalOpen, setIsWaSettingsModalOpen] = useState(false);
  const [waMeetingName, setWaMeetingName] = useState(
    () => localWhatsAppService.getCachedSettings().meetingName || 'اجتماع الثلاثة فتية للشباب السوداني'
  );
  const [waCountryCode, setWaCountryCode] = useState<'249' | '20'>(() => {
    const cached = localWhatsAppService.getCachedSettings();
    return parsePhoneWithCountryCode(cached.meetingPhone, cached.countryCode).countryCode;
  });
  const [waMeetingPhone, setWaMeetingPhone] = useState(() => {
    const cached = localWhatsAppService.getCachedSettings();
    return parsePhoneWithCountryCode(cached.meetingPhone, cached.countryCode).localPhone;
  });
  const [waResetContactsOnChange, setWaResetContactsOnChange] = useState(true);
  const [isSavingWaSettings, setIsSavingWaSettings] = useState(false);
  const [isChangingWaNumber, setIsChangingWaNumber] = useState(false);
  const [waSettingsFeedback, setWaSettingsFeedback] = useState<{
    type: 'success' | 'error' | 'qr_prompt';
    message: string;
  } | null>(null);

  const [inspectingAnnouncement, setInspectingAnnouncement] =
    useState<Announcement | null>(null);
  const [selectedEmojiFilter, setSelectedEmojiFilter] = useState<string>('all');
  const [inspectorTab, setInspectorTab] = useState<'reactions' | 'viewers'>('reactions');

  const canManage =
    currentUserRole === 'priest' ||
    currentUserRole === 'community_owner' ||
    currentUserRole === 'community_manager' ||
    currentUserRole === 'meeting_secretary' ||
    currentUserRole === 'service_secretary' ||
    currentUserRole === 'servant';

  const fetchWhatsAppStatus = useCallback(async (syncSettingsFields = false) => {
    setIsCheckingWaStatus(true);
    const res = await localWhatsAppService.getStatus();
    if (res.ok && res.data) {
      setWaStatus(res.data);
      if (syncSettingsFields) {
        const nextName =
          res.data.settings.meetingName || res.data.connectedAccountName || '';
        const nextPhone =
          res.data.settings.meetingPhone || res.data.connectedAccountPhone || '';
        const nextCountry = res.data.settings.countryCode || '';
        if (nextName) setWaMeetingName(nextName);
        if (nextPhone || nextCountry) {
          const parsedPhone = parsePhoneWithCountryCode(nextPhone, nextCountry);
          setWaCountryCode(parsedPhone.countryCode);
          if (nextPhone) setWaMeetingPhone(parsedPhone.localPhone);
        }
      }
    } else {
      setWaStatus(null);
    }
    setIsCheckingWaStatus(false);
    return res;
  }, []);

  // Automatically check local WhatsApp server status on mount
  useEffect(() => {
    if (!canManage) return;
    fetchWhatsAppStatus(true);
  }, [canManage, fetchWhatsAppStatus]);

  // While a background WhatsApp send is running, calmly refresh /status every 3s until finished
  useEffect(() => {
    if (!canManage || !waStatus?.isSending) return;
    const timer = setInterval(() => {
      fetchWhatsAppStatus(false);
    }, 3000);
    return () => clearInterval(timer);
  }, [canManage, waStatus?.isSending, fetchWhatsAppStatus]);

  const handleStopWhatsAppBulk = async (clearPending = false) => {
    if (isControllingBulk) return;
    setIsControllingBulk(true);
    const res = await localWhatsAppService.stopBulk(clearPending);
    setIsControllingBulk(false);
    if (res.ok) {
      await fetchWhatsAppStatus(false);
      setSuccessBanner(
        clearPending
          ? 'تم إلغاء دفعة الإرسال المتبقية بنجاح.'
          : 'تم إيقاف الإرسال مؤقتاً وحفظ المتبقي — يمكنك الاستكمال لاحقاً من نفس النقطة دون تكرار.'
      );
      setTimeout(() => setSuccessBanner(null), 6000);
    }
  };

  const handleResumeWhatsAppBulk = async () => {
    if (isControllingBulk || !waStatus?.connected) return;
    setIsControllingBulk(true);
    const res = await localWhatsAppService.resumeBulk();
    setIsControllingBulk(false);
    if (res.ok) {
      await fetchWhatsAppStatus(false);
      setSuccessBanner('تم استكمال إرسال الدفعة المتبقية بأمان مع حماية ضد الحظر.');
      setTimeout(() => setSuccessBanner(null), 6000);
    }
  };

  const handleOpenWaSettingsModal = async () => {
    setWaSettingsFeedback(null);
    setIsWaSettingsModalOpen(true);
    const res = await fetchWhatsAppStatus(true);
    if (!res.ok && waStatus?.settings) {
      if (waStatus.settings.meetingName) setWaMeetingName(waStatus.settings.meetingName);
      if (waStatus.settings.meetingPhone || waStatus.settings.countryCode) {
        const parsedPhone = parsePhoneWithCountryCode(
          waStatus.settings.meetingPhone,
          waStatus.settings.countryCode
        );
        setWaCountryCode(parsedPhone.countryCode);
        if (waStatus.settings.meetingPhone) setWaMeetingPhone(parsedPhone.localPhone);
      }
    }
  };

  const handleOpenCreateModal = () => {
    setWaSendFeedback(null);
    setTargetPersonSearch('');
    setIsCreateModalOpen(true);
    fetchWhatsAppStatus(false);
  };

  const cairoNow = new Date(
    new Date().toLocaleString('en-US', { timeZone: 'Africa/Cairo' })
  );
  const todayStr = `${cairoNow.getFullYear()}-${String(
    cairoNow.getMonth() + 1
  ).padStart(2, '0')}-${String(cairoNow.getDate()).padStart(2, '0')}`;

  const activeRegistrants = useMemo(
    () => registrants.filter((r) => r.status === 'active'),
    [registrants]
  );

  const absentMembersToday = useMemo(
    () => storageService.getAbsentMembersForDate(todayStr),
    [registrants, todayStr, liveSyncTick]
  );
  const attendedMembersToday = useMemo(
    () => storageService.getAttendedMembersForDate(todayStr),
    [registrants, todayStr, liveSyncTick]
  );
  const maleRegistrants = useMemo(
    () =>
      activeRegistrants.filter((r) => (r.gender || 'male') === 'male'),
    [activeRegistrants]
  );
  const femaleRegistrants = useMemo(
    () => activeRegistrants.filter((r) => r.gender === 'female'),
    [activeRegistrants]
  );

  const selectablePeopleList = useMemo(
    () =>
      [...activeRegistrants].sort((a, b) =>
        (a.fullName || '').localeCompare(b.fullName || '', 'ar')
      ),
    [activeRegistrants]
  );

  const selectedTargetMember = useMemo(
    () => activeRegistrants.find((r) => r.id === selectedTargetUserId) || null,
    [activeRegistrants, selectedTargetUserId]
  );

  const filteredSelectablePeople = useMemo(() => {
    const q = targetPersonSearch.trim().toLowerCase();
    if (!q) return selectablePeopleList;
    const qDigits = q.replace(/\D/g, '');
    return selectablePeopleList.filter((person) => {
      const nameMatch = (person.fullName || '').toLowerCase().includes(q);
      const codeMatch = (person.uniqueCode || '').toLowerCase().includes(q);
      const phoneStr = `${person.whatsapp || ''} ${person.phone || ''}`;
      const phoneMatch =
        qDigits.length >= 2 && phoneStr.replace(/\D/g, '').includes(qDigits);
      return nameMatch || codeMatch || phoneMatch;
    });
  }, [selectablePeopleList, targetPersonSearch]);

  // Exact list of real members matching the currently selected target audience
  const targetMembersList = useMemo<Registrant[]>(() => {
    if (targetAudience === 'all') return activeRegistrants;
    if (targetAudience === 'absent_today') return absentMembersToday;
    if (targetAudience === 'attended_today') return attendedMembersToday;
    if (targetAudience === 'males_only') return maleRegistrants;
    if (targetAudience === 'females_only') return femaleRegistrants;
    if (targetAudience === 'specific_person') {
      return selectedTargetMember ? [selectedTargetMember] : [];
    }
    return activeRegistrants;
  }, [
    targetAudience,
    activeRegistrants,
    absentMembersToday,
    attendedMembersToday,
    maleRegistrants,
    femaleRegistrants,
    selectedTargetMember,
  ]);

  const targetCount = targetMembersList.length;

  // Deduplicated { name, phone } payload array for the local WhatsApp server
  const targetWhatsAppUsers = useMemo<LocalWhatsAppBulkUser[]>(() => {
    const seenPhones = new Set<string>();
    const list: LocalWhatsAppBulkUser[] = [];
    for (let i = 0; i < targetMembersList.length; i++) {
      const m = targetMembersList[i];
      if (!m) continue;
      const name = formatMemberNameForWhatsApp(m.fullName || '', waNameFormat, m.role);
      const rawPhone = String(m.whatsapp || m.phone || '').trim();
      const digitsOnly = rawPhone.replace(/\D/g, '');
      if (!name || digitsOnly.length < 7) continue;
      if (seenPhones.has(digitsOnly)) continue;
      seenPhones.add(digitsOnly);
      list.push({ name, phone: rawPhone });
    }
    return list;
  }, [targetMembersList, waNameFormat]);

  const currentViewerMember = useMemo(
    () =>
      registrants.find(
        (r) =>
          r.fullName &&
          currentUserName &&
          r.fullName.trim() === currentUserName.trim()
      ) || registrants.find((r) => r.role === currentUserRole),
    [registrants, currentUserName, currentUserRole]
  );

  useEffect(() => {
    if (currentViewerMember && currentViewerMember.id) {
      announcements.forEach((ann) => {
        if (
          ann &&
          ann.id &&
          !isAnnouncementExpired(ann) &&
          !(ann.viewers || []).some((v) => v.memberId === currentViewerMember.id)
        ) {
          storageService
            .recordAnnouncementView(ann.id, currentViewerMember)
            .catch(() => {});
        }
      });
    }
  }, [announcements.length, currentViewerMember?.id]);

  // Live preview always reflects the FIRST person in the currently selected target audience
  const previewSampleMember = useMemo<Registrant>(
    () =>
      targetMembersList[0] ||
      activeRegistrants[0] || {
        id: 'preview',
        fullName: 'مارك يوسف حنا',
        uniqueCode: 'TY-1001',
        phone: '01234567890',
        whatsapp: '01234567890',
        gender: 'male',
        photoUrl: '',
        role: 'member',
        status: 'active',
        registeredAt: new Date().toISOString(),
        qrData: 'TY-1001',
        dob: '2000-01-01',
      },
    [targetMembersList, activeRegistrants]
  );

  const normalizedWhatsAppTemplate = useMemo(
    () => normalizeTemplateForWhatsAppServer(content),
    [content]
  );

  const previewFormattedText = useMemo(
    () =>
      storageService.formatAnnouncementTextForMember(content, previewSampleMember),
    [content, previewSampleMember]
  );

  const previewWhatsAppName = useMemo(
    () =>
      formatMemberNameForWhatsApp(
        previewSampleMember.fullName,
        waNameFormat,
        previewSampleMember.role
      ),
    [previewSampleMember.fullName, previewSampleMember.role, waNameFormat]
  );

  const previewWhatsAppText = useMemo(() => {
    return normalizedWhatsAppTemplate.replace(/\{name\}/gi, previewWhatsAppName);
  }, [normalizedWhatsAppTemplate, previewWhatsAppName]);

  const activeTemplateObj = useMemo(
    () => resolvedTemplates.find((t) => t.id === templateType) || resolvedTemplates[0],
    [resolvedTemplates, templateType]
  );

  const isCurrentTemplateDirty = useMemo(() => {
    if (!activeTemplateObj) return false;
    return (
      title.trim() !== activeTemplateObj.title.trim() ||
      content.trim() !== activeTemplateObj.content.trim()
    );
  }, [activeTemplateObj, title, content]);

  const isCurrentTemplateDifferentFromDefault = useMemo(() => {
    if (!activeTemplateObj) return false;
    return (
      activeTemplateObj.isCustomized ||
      title.trim() !== activeTemplateObj.defaultTitle.trim() ||
      content.trim() !== activeTemplateObj.defaultContent.trim()
    );
  }, [activeTemplateObj, title, content]);

  const handleSelectTemplate = (tplId: AnnouncementTemplateType, focusEditor = false) => {
    setTemplateType(tplId);
    setTemplateSaveFeedback(null);
    const tpl = resolvedTemplates.find((t) => t.id === tplId);
    if (tpl) {
      setTitle(tpl.title);
      setContent(tpl.content);
      setTargetAudience(tpl.target);
    }
    if (focusEditor) {
      requestAnimationFrame(() => {
        const textarea = contentTextareaRef.current;
        if (textarea) {
          textarea.scrollIntoView({ behavior: 'smooth', block: 'center' });
          textarea.focus();
          const len = textarea.value.length;
          textarea.setSelectionRange(len, len);
        }
      });
    }
  };

  const handleSaveCurrentTemplate = () => {
    const cleanTitle = title.trim();
    const cleanContent = content.trim();
    if (!cleanTitle || !cleanContent) return;
    setCustomTemplates((prev) => {
      const next = {
        ...prev,
        [templateType]: {
          title: cleanTitle,
          content: cleanContent,
        },
      };
      try {
        localStorage.setItem(CUSTOM_TEMPLATES_STORAGE_KEY, JSON.stringify(next));
      } catch {}
      return next;
    });
    setTemplateSaveFeedback('تم حفظ تعديل نص القالب بنجاح ✓');
    setTimeout(() => setTemplateSaveFeedback(null), 3500);
  };

  const handleResetCurrentTemplate = () => {
    const defaultTpl = ANNOUNCEMENT_TEMPLATES.find((t) => t.id === templateType);
    if (!defaultTpl) return;
    setTitle(defaultTpl.title);
    setContent(defaultTpl.content);
    setCustomTemplates((prev) => {
      if (!prev[templateType]) return prev;
      const next = { ...prev };
      delete next[templateType];
      try {
        localStorage.setItem(CUSTOM_TEMPLATES_STORAGE_KEY, JSON.stringify(next));
      } catch {}
      return next;
    });
    setTemplateSaveFeedback('تمت استعادة النص الأصلي للقالب ✓');
    setTimeout(() => setTemplateSaveFeedback(null), 3500);
  };

  // Inserts `{name}` at the exact cursor position in the message editor
  const handleInsertNameAtCursor = () => {
    const token = '{name}';
    const textarea = contentTextareaRef.current;
    if (textarea) {
      const start = textarea.selectionStart ?? content.length;
      const end = textarea.selectionEnd ?? content.length;
      const before = content.slice(0, start);
      const after = content.slice(end);
      const needsLeadingSpace = before.length > 0 && !/\s$/.test(before);
      const needsTrailingSpace = after.length > 0 && !/^\s/.test(after);
      const inserted = `${needsLeadingSpace ? ' ' : ''}${token}${needsTrailingSpace ? ' ' : ''}`;
      const nextValue = `${before}${inserted}${after}`;
      const nextCursor = start + inserted.length;
      setContent(nextValue);
      requestAnimationFrame(() => {
        textarea.focus();
        textarea.setSelectionRange(nextCursor, nextCursor);
      });
    } else {
      setContent((prev) => (prev.trim() ? `${prev} ${token}` : token));
    }
  };

  const handleSendWhatsAppBulk = async () => {
    if (
      !waStatus?.connected ||
      waStatus.isSending ||
      isSendingWhatsApp ||
      isCompressingImage ||
      targetWhatsAppUsers.length === 0 ||
      (!content.trim() && !imageUrl)
    ) {
      return;
    }

    setIsSendingWhatsApp(true);
    setWaSendFeedback(null);

    const countryCodeToUse =
      waStatus.settings.countryCode?.trim() || waCountryCode.trim() || '249';

    const trimmedImage = (waHdImageUrl || imageUrl || '').trim() || undefined;

    const res = await localWhatsAppService.sendBulk({
      users: targetWhatsAppUsers,
      template: normalizedWhatsAppTemplate,
      countryCode: countryCodeToUse,
      sendContactCard: waSendContactCard,
      imageUrl: trimmedImage,
      imageMimeType: waImageMeta?.mimeType,
      imageFilename: waImageMeta?.filename,
      jpegThumbnail: waImageMeta?.jpegThumbnail,
      imageWidth: waImageMeta?.width,
      imageHeight: waImageMeta?.height,
      compressImageForBudget: trimmedImage?.startsWith('data:image/')
        ? (maxDataUrlChars: number) =>
            compressImageDataUrl(trimmedImage, 2048, 0.92, maxDataUrlChars)
        : undefined,
    });

    setIsSendingWhatsApp(false);

    if (res.ok) {
      setWaStatus((prev) => (prev ? { ...prev, isSending: true } : prev));
      if (trimmedImage && res.usedSizeFallback && !res.mediaAcknowledged) {
        const warnMsg =
          'استقبل خادم الواتساب المحلي الطلب لكنه ما زال يعمل بالحد القديم (100KB) ولم يؤكد دعم إرسال الصور كـ Media Caption؛ يرجى التأكد من تحديث ملف server.ts في خادم الواتساب المحلي وإعادة تشغيله.';
        setWaSendFeedback({ type: 'error', message: warnMsg });
      } else {
        const withImgSuffix = trimmedImage ? ' (بالجودة الأصلية + Media Caption في رسالة واحدة)' : '';
        const msg =
          targetAudience === 'specific_person' && selectedTargetMember
            ? `بدأ إرسال رسالة الواتساب الخاصة${withImgSuffix} إلى ${selectedTargetMember.fullName} بنجاح عبر خادم الواتساب المحلي.`
            : `بدأ إرسال الرسائل عبر واتساب${withImgSuffix} في الخلفية بأمان إلى ${targetWhatsAppUsers.length} شخص مع الفاصل الزمني.`;
        setWaSendFeedback({ type: 'success', message: msg });
        setSuccessBanner(msg);
        setTimeout(() => setSuccessBanner(null), 8000);
      }
    } else {
      if (res.unreachable) {
        setWaStatus(null);
      }
      setWaSendFeedback({
        type: 'error',
        message:
          res.error ||
          'تعذر الوصول لخادم الواتساب المحلي. يرجى التأكد من تشغيل خادم الواتساب على جهاز اللابتوب.',
      });
    }
  };

  const fullFormattedWaPhone = useMemo(
    () => buildFullInternationalPhone(waCountryCode, waMeetingPhone),
    [waCountryCode, waMeetingPhone]
  );

  const handleSaveWaSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSavingWaSettings || isChangingWaNumber) return;
    const cleanCountryCode = normalizeWaCountryCode(waCountryCode);
    const fullPhone = buildFullInternationalPhone(cleanCountryCode, waMeetingPhone);
    if (!fullPhone || fullPhone.length < 10) {
      setWaSettingsFeedback({
        type: 'error',
        message: 'يرجى اختيار رمز الدولة وإدخال رقم هاتف صحيح للاجتماع.',
      });
      return;
    }

    setIsSavingWaSettings(true);
    setWaSettingsFeedback(null);

    const nextSettings = {
      meetingName: waMeetingName.trim(),
      meetingPhone: fullPhone,
      countryCode: cleanCountryCode,
    };

    const res = await localWhatsAppService.updateSettings(nextSettings);

    setIsSavingWaSettings(false);
    if (res.ok) {
      setWaStatus((prev) =>
        prev
          ? {
              ...prev,
              settings: nextSettings,
            }
          : prev
      );
      setWaSettingsFeedback({
        type: 'success',
        message: 'تم حفظ بيانات الاجتماع في خادم الواتساب بنجاح دون فصل الجلسة الحالية.',
      });
      await fetchWhatsAppStatus(true);
    } else {
      if (res.unreachable) {
        setWaStatus(null);
      }
      setWaSettingsFeedback({
        type: 'error',
        message:
          res.error ||
          'تعذر الاتصال بخادم الواتساب المحلي. يرجى التأكد من تشغيله على جهاز اللابتوب.',
      });
    }
  };

  const handleChangeWaNumber = async () => {
    if (isChangingWaNumber || isSavingWaSettings) return;
    const cleanCountryCode = normalizeWaCountryCode(waCountryCode);
    const fullPhone = buildFullInternationalPhone(cleanCountryCode, waMeetingPhone);
    if (!fullPhone || fullPhone.length < 10) {
      setWaSettingsFeedback({
        type: 'error',
        message: 'يرجى اختيار رمز الدولة وإدخال رقم هاتف صحيح للاجتماع قبل تغيير رقم الواتساب المربوط.',
      });
      return;
    }

    setIsChangingWaNumber(true);
    setWaSettingsFeedback(null);

    const nextSettings = {
      meetingName: waMeetingName.trim(),
      meetingPhone: fullPhone,
      countryCode: cleanCountryCode,
    };

    const res = await localWhatsAppService.changeNumber({
      ...nextSettings,
      resetContacts: waResetContactsOnChange,
    });

    setIsChangingWaNumber(false);
    if (res.ok) {
      setWaStatus((prev) =>
        prev
          ? {
              ...prev,
              settings: nextSettings,
            }
          : prev
      );
      setWaSettingsFeedback({
        type: 'qr_prompt',
        message:
          'تم فصل الجلسة القديمة وحفظ بيانات الرقم الجديد بنجاح. يرجى فتح نافذة خادم الواتساب على جهاز اللابتوب الآن ومسح الرمز المربع (QR Code) الجديد بالرقم الجديد لإتمام الربط.',
      });
      await fetchWhatsAppStatus(true);
    } else {
      if (res.unreachable) {
        setWaStatus(null);
      }
      setWaSettingsFeedback({
        type: 'error',
        message:
          res.error ||
          'تعذر الوصول لخادم الواتساب المحلي. يرجى تشغيل خادم الواتساب على جهاز اللابتوب.',
      });
    }
  };

  const handleImageUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    // Reset input value so selecting the same file again triggers onChange
    e.target.value = '';
    if (!file || !file.type.startsWith('image/')) return;
    setIsCompressingImage(true);
    const reader = new FileReader();
    reader.onload = async (ev) => {
      const res = ev.target?.result;
      if (!res || typeof res !== 'string') {
        setIsCompressingImage(false);
        return;
      }
      try {
        // 1) 100% ORIGINAL FULL-QUALITY copy for WhatsApp Media Caption (stored only in memory, never in D1/localStorage -> zero site impact)
        // 2) Crisp HD copy (up to 1440px / ~480KB) for fast, lag-free in-site announcements inside Cloudflare D1's 1MB row limit
        const [waOriginal, siteCrisp] = await Promise.all([
          prepareOriginalQualityWhatsAppImage(res, file.type),
          compressImageDataUrl(res, 1440, 0.9, 480_000),
        ]);
        setWaHdImageUrl(waOriginal.dataUrl);
        setWaImageMeta({
          filename: file.name || 'announcement.jpg',
          mimeType: waOriginal.mimeType || 'image/jpeg',
          jpegThumbnail: waOriginal.jpegThumbnail,
          width: waOriginal.width,
          height: waOriginal.height,
        });
        setImageUrl(siteCrisp);
      } catch {
        setWaHdImageUrl(res);
        setWaImageMeta({
          filename: file.name || 'announcement.jpg',
          mimeType: file.type || 'image/jpeg',
        });
        setImageUrl(res);
      } finally {
        setIsCompressingImage(false);
      }
    };
    reader.onerror = () => {
      setIsCompressingImage(false);
      setWaSendFeedback({
        type: 'error',
        message: 'تعذر قراءة الصورة المختارة، يرجى اختيار صورة أخرى بصيغة JPG أو PNG.',
      });
    };
    reader.readAsDataURL(file);
  };

  const MEETING_OFFICIAL_SENDER_NAME = 'اجتماع الثلاثة فتية للشباب السوداني';
  const resolvedPreviewSenderName =
    senderIdentityMode === 'meeting'
      ? MEETING_OFFICIAL_SENDER_NAME
      : formatSenderDisplayName(currentUserName, currentUserRole);

  const handlePublish = (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !content.trim()) return;
    if (targetAudience === 'specific_person' && !selectedTargetMember) {
      setWaSendFeedback({
        type: 'error',
        message: 'يرجى اختيار المخدوم أو الشخص المستهدف من القائمة قبل نشر الإعلان الخاص.',
      });
      return;
    }
    const senderPhotoUrl =
      currentUserRole === 'priest' && senderIdentityMode === 'personal'
        ? currentViewerMember?.photoUrl
        : undefined;
    const chosenSenderName =
      senderIdentityMode === 'meeting'
        ? MEETING_OFFICIAL_SENDER_NAME
        : currentUserName;

    const created = storageService.createAnnouncement({
      title: title.trim(),
      content: content.trim(),
      imageUrl: imageUrl || undefined,
      templateType,
      senderRole: currentUserRole,
      senderName: chosenSenderName,
      authorName: chosenSenderName,
      senderPhotoUrl,
      targetAudience,
      targetUserId:
        targetAudience === 'specific_person' ? selectedTargetMember?.id : undefined,
      targetMemberName:
        targetAudience === 'specific_person' ? selectedTargetMember?.fullName : undefined,
      targetDate: todayStr,
      pinned: true,
    });

    oneSignalService.sendAnnouncementPush(created).catch(() => {});
    setAnnouncements(storageService.getAnnouncements());
    setImageUrl('');
    setWaHdImageUrl('');
    setWaImageMeta(null);
    setIsCreateModalOpen(false);
    setSuccessBanner(
      targetAudience === 'specific_person' && selectedTargetMember
        ? `تم نشر وتوجيه الإعلان الخاص إلى ${selectedTargetMember.fullName} وحده وإرسال إشعار الهاتف الفوري بنجاح! 🚀`
        : `تم نشر وتوجيه الإعلان إلى ${targetCount} مخدوم وإرسال إشعار الهاتف الفوري بنجاح! 🚀`
    );
    setTimeout(() => setSuccessBanner(null), 4000);
    onRefresh?.();
  };

  const handleDelete = (id: string) => {
    storageService.deleteAnnouncement(id);
    setAnnouncements(storageService.getAnnouncements());
    onRefresh?.();
  };

  const getRoleLabel = (role?: UserRole) => {
    switch (role) {
      case 'priest':
        return 'أبونا ✝️';
      case 'community_owner':
        return 'مسؤول المجتمع (Owner)';
      case 'community_manager':
        return 'مدير المجتمع';
      case 'meeting_secretary':
        return 'أمين الاجتماع';
      case 'service_secretary':
        return 'أمين الخدمة';
      case 'servant':
        return 'خادم الاجتماع';
      default:
        return 'عضو الاجتماع';
    }
  };

  const visibleAnnouncements = useMemo(
    () =>
      announcements.filter((ann) => {
        if (
          ann.isVisitationTaskAlert ||
          ann.targetAudience === 'servant_personal' ||
          (ann.title?.includes('تكليف افتقاد') &&
            (ann.targetUserId || ann.targetServantName))
        ) {
          return storageService.isMemberTargetedByAnnouncement(
            ann,
            currentViewerMember,
            currentUserRole,
            currentUserName,
            currentViewerMember?.id
          );
        }
        if (ann.targetAudience === 'specific_person' && !canManage) {
          return storageService.isMemberTargetedByAnnouncement(
            ann,
            currentViewerMember,
            currentUserRole,
            currentUserName,
            currentViewerMember?.id
          );
        }
        return true;
      }),
    [announcements, currentViewerMember, currentUserRole, currentUserName, canManage]
  );

  const todayActiveAnnouncements = useMemo(
    () => visibleAnnouncements.filter((ann) => !isAnnouncementExpired(ann)),
    [visibleAnnouncements]
  );

  const displayedAnnouncements = useMemo(
    () =>
      filterMode === 'today_active'
        ? todayActiveAnnouncements
        : visibleAnnouncements,
    [filterMode, todayActiveAnnouncements, visibleAnnouncements]
  );

  const totalReactionsCount = useMemo(() => {
    let count = 0;
    visibleAnnouncements.forEach((ann) => {
      Object.values(ann.reactions || {}).forEach((arr) => {
        count += arr.length;
      });
    });
    return count;
  }, [visibleAnnouncements]);

  return (
    <div className="space-y-6 pb-12 animate-fadeIn select-none">
      {/* Header Banner */}
      <div className="bg-gradient-to-r from-blue-900 via-indigo-900 to-slate-900 rounded-3xl p-6 text-white shadow-xl relative overflow-hidden">
        <div className="absolute -right-8 -top-8 w-48 h-48 rounded-full bg-blue-500/10 blur-2xl pointer-events-none" />
        <div className="absolute left-1/3 -bottom-10 w-60 h-60 rounded-full bg-cyan-500/15 blur-3xl pointer-events-none" />
        <div className="relative z-10 flex flex-col md:flex-row md:items-center justify-between gap-5">
          <div>
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-white/10 backdrop-blur-md text-cyan-200 text-xs font-bold mb-2.5 border border-white/15">
              <Sparkles className="w-3.5 h-3.5 text-cyan-300" />
              <span>نظام البث والتنبيهات المباشرة • موقع الثلاثة فتية</span>
            </div>
            <h2 className="text-2xl sm:text-3xl font-black flex items-center gap-3">
              <span>لوحة الإعلانات والتذكيرات</span>
              <span className="text-2xl">📢</span>
            </h2>
            <p className="text-slate-300 text-xs sm:text-sm mt-1 max-w-2xl font-medium leading-relaxed">
              إرسال إعلانات وتذكيرات موجهة لجميع شباب ومخدومي الاجتماع؛ تظهر مباشرة في حساب المخدوم مرسلة من{' '}
              <strong>«موقع الثلاثة فتية»</strong> وتتضمن اسم ورتبة المسؤول، مع دعم استبدال الاسم الأول وتفاعل الإيموجيز.
            </p>
          </div>
          {canManage && (
            <button
              type="button"
              onClick={handleOpenCreateModal}
              className="px-5 py-3 rounded-2xl bg-gradient-to-r from-blue-500 to-cyan-500 hover:from-blue-600 hover:to-cyan-600 text-white font-black text-sm shadow-lg shadow-blue-500/30 flex items-center gap-2 transition shrink-0 transform hover:scale-[1.02] active:scale-95 cursor-pointer"
            >
              <Send className="w-4 h-4" />
              <span>إرسال إعلان جديد 🚀</span>
            </button>
          )}
        </div>
      </div>

      {/* Local WhatsApp Server Status Bar (http://localhost:3001) */}
      {canManage && (
        <div className="bg-white rounded-3xl p-4 sm:p-5 border border-slate-200/90 shadow-xs space-y-3">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="flex items-start sm:items-center gap-3.5 min-w-0">
              <div
                className={`w-11 h-11 rounded-2xl flex items-center justify-center shrink-0 border ${
                  waStatus?.connected && waStatus.isSending
                    ? 'bg-blue-50 text-blue-700 border-blue-200'
                    : waStatus?.connected
                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                    : 'bg-rose-50 text-rose-700 border-rose-200'
                }`}
              >
                {waStatus?.connected ? (
                  <Wifi className="w-5 h-5" />
                ) : (
                  <WifiOff className="w-5 h-5" />
                )}
              </div>

              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-sm font-black text-slate-900">
                    خادم الواتساب المحلي
                  </span>

                  {waStatus?.connected && waStatus.isSending ? (
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-lg text-[11px] font-bold bg-blue-50 text-blue-800 border border-blue-200">
                      <Loader2 className="w-3 h-3 animate-spin shrink-0" />
                      <span>جاري الإرسال حالياً</span>
                    </span>
                  ) : waStatus?.connected ? (
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-lg text-[11px] font-bold bg-emerald-50 text-emerald-800 border border-emerald-300/90">
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-600 shrink-0" />
                      <span>متصل بواتساب</span>
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-lg text-[11px] font-bold bg-rose-50 text-rose-800 border border-rose-300/90">
                      <span className="w-1.5 h-1.5 rounded-full bg-rose-600 shrink-0" />
                      <span>غير متصل</span>
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-x-4 gap-y-1 flex-wrap text-xs text-slate-600">
                  {(() => {
                    const displayedWaName =
                      waStatus?.settings?.meetingName || waStatus?.connectedAccountName || '';
                    const displayedWaPhone =
                      waStatus?.settings?.meetingPhone || waStatus?.connectedAccountPhone || '';
                    const displayedWaCountry = waStatus?.settings?.countryCode || '';

                    return (
                      <>
                        <span className="font-bold">
                          الاجتماع:{' '}
                          {displayedWaName ? (
                            <strong className="text-slate-900">{displayedWaName}</strong>
                          ) : waStatus?.connected ? (
                            <button
                              type="button"
                              onClick={handleOpenWaSettingsModal}
                              className="text-indigo-700 hover:text-indigo-900 underline decoration-indigo-300 underline-offset-2 font-black cursor-pointer"
                            >
                              تحديد اسم الاجتماع
                            </button>
                          ) : (
                            <strong className="text-slate-900">غير محدد</strong>
                          )}
                        </span>
                        <span className="text-slate-300 hidden sm:inline">•</span>
                        <span className="font-bold inline-flex items-center gap-1">
                          <Phone className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                          <span>الرقم المربوط:</span>
                          {displayedWaPhone ? (
                            <strong className="font-mono tabular-nums text-slate-900" dir="ltr">
                              {displayedWaPhone}
                            </strong>
                          ) : waStatus?.connected ? (
                            <button
                              type="button"
                              onClick={handleOpenWaSettingsModal}
                              className="text-emerald-700 hover:text-emerald-900 underline decoration-emerald-300 underline-offset-2 font-black cursor-pointer"
                            >
                              متصل — اضغط لتسجيل الرقم
                            </button>
                          ) : (
                            <strong className="font-mono tabular-nums text-slate-900" dir="ltr">
                              غير مربوط
                            </strong>
                          )}
                        </span>
                        {displayedWaCountry && (
                          <>
                            <span className="text-slate-300 hidden sm:inline">•</span>
                            <span className="font-bold">
                              رمز الدولة:{' '}
                              <strong className="font-mono tabular-nums text-slate-800" dir="ltr">
                                +{displayedWaCountry}
                              </strong>
                            </span>
                          </>
                        )}
                      </>
                    );
                  })()}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2 flex-wrap shrink-0">
              <button
                type="button"
                onClick={() => fetchWhatsAppStatus(true)}
                disabled={isCheckingWaStatus}
                className="px-3.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 border border-slate-200 font-bold text-xs flex items-center gap-1.5 transition cursor-pointer disabled:opacity-60 whitespace-nowrap"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${isCheckingWaStatus ? 'animate-spin' : ''}`}
                />
                <span>{isCheckingWaStatus ? 'جاري الفحص...' : 'تحديث الحالة'}</span>
              </button>

              <button
                type="button"
                onClick={handleOpenWaSettingsModal}
                className="px-3.5 py-2 rounded-xl bg-indigo-50 hover:bg-indigo-100 text-indigo-800 border border-indigo-200 font-bold text-xs flex items-center gap-1.5 transition cursor-pointer whitespace-nowrap"
              >
                <Settings className="w-3.5 h-3.5" />
                <span>إعدادات وتغيير رقم الاجتماع</span>
              </button>

              <button
                type="button"
                onClick={handleOpenCreateModal}
                className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs flex items-center gap-1.5 transition cursor-pointer shadow-xs whitespace-nowrap"
              >
                <MessageCircle className="w-3.5 h-3.5" />
                <span>إرسال جماعي عبر واتساب</span>
              </button>
            </div>
          </div>

          {/* Live Anti-Ban Bulk Progress / Cooldown / Resume Strip */}
          {waStatus?.isSending && waStatus.progress && waStatus.progress.total > 0 && (
            <div className="p-3.5 rounded-2xl bg-blue-50/80 border border-blue-200/90 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2 font-black text-blue-950 flex-wrap">
                  <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" />
                  <span>
                    تقدم الإرسال الآمن:{' '}
                    <span className="font-mono tabular-nums text-blue-800">
                      {waStatus.progress.sent + waStatus.progress.skipped + waStatus.progress.failed} / {waStatus.progress.total}
                    </span>
                  </span>
                  <span className="text-[11px] font-bold text-emerald-700">
                    (تم: {waStatus.progress.sent}
                    {waStatus.progress.skipped > 0 ? ` • متخطى: ${waStatus.progress.skipped}` : ''}
                    {waStatus.progress.failed > 0 ? ` • فشل: ${waStatus.progress.failed}` : ''})
                  </span>
                  {waStatus.progress.inCooldown ? (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-amber-100 text-amber-900 border border-amber-300 text-[11px] font-bold">
                      <span>استراحة حماية ضد الحظر • يُستأنف خلال {waStatus.progress.cooldownSecondsLeft} ث</span>
                    </span>
                  ) : waStatus.progress.currentUserName ? (
                    <span className="text-[11px] font-bold text-slate-600">
                      • جاري الإرسال إلى: {waStatus.progress.currentUserName}
                    </span>
                  ) : null}
                </div>

                <button
                  type="button"
                  onClick={() => handleStopWhatsAppBulk(false)}
                  disabled={isControllingBulk}
                  className="px-3 py-1.5 rounded-xl bg-amber-100 hover:bg-amber-200 text-amber-950 border border-amber-300 font-bold text-[11px] inline-flex items-center gap-1.5 transition cursor-pointer disabled:opacity-60"
                >
                  <Pause className="w-3.5 h-3.5" />
                  <span>إيقاف مؤقت وحفظ المتبقي</span>
                </button>
              </div>

              <div className="w-full h-2 rounded-full bg-blue-100 overflow-hidden">
                <div
                  className="h-full bg-emerald-600 rounded-full transition-all duration-500"
                  style={{
                    width: `${Math.min(
                      100,
                      Math.round(
                        ((waStatus.progress.sent +
                          waStatus.progress.skipped +
                          waStatus.progress.failed) /
                          Math.max(1, waStatus.progress.total)) *
                          100
                      )
                    )}%`,
                  }}
                />
              </div>
            </div>
          )}

          {!waStatus?.isSending &&
            waStatus?.progress?.canResume &&
            waStatus.progress.remaining > 0 && (
              <div className="p-3.5 rounded-2xl bg-amber-50/90 border border-amber-200 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2 text-xs font-bold text-amber-950">
                  <ShieldCheck className="w-4 h-4 text-amber-700 shrink-0" />
                  <span>
                    توجد دفعة إرسال محفوظة — تم إرسال{' '}
                    <strong className="font-mono">{waStatus.progress.sent}</strong> ومتبقي{' '}
                    <strong className="font-mono">{waStatus.progress.remaining}</strong> من{' '}
                    <strong className="font-mono">{waStatus.progress.total}</strong> شخص (دون تكرار).
                  </span>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={handleResumeWhatsAppBulk}
                    disabled={isControllingBulk || !waStatus.connected}
                    className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-[11px] inline-flex items-center gap-1.5 transition cursor-pointer disabled:opacity-50"
                  >
                    <Play className="w-3.5 h-3.5" />
                    <span>استكمال الإرسال المتبقي</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleStopWhatsAppBulk(true)}
                    disabled={isControllingBulk}
                    className="px-3 py-1.5 rounded-xl bg-white hover:bg-rose-50 text-rose-700 border border-rose-200 font-bold text-[11px] inline-flex items-center gap-1.5 transition cursor-pointer disabled:opacity-50"
                  >
                    <X className="w-3.5 h-3.5" />
                    <span>إلغاء الدفعة</span>
                  </button>
                </div>
              </div>
            )}
        </div>
      )}

      {/* Feedback Banner */}
      {successBanner && (
        <div className="p-4 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-900 font-bold text-xs flex items-center justify-between animate-fadeIn shadow-xs">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
            <span>{successBanner}</span>
          </div>
          <button
            onClick={() => setSuccessBanner(null)}
            className="text-emerald-700 hover:text-emerald-900"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* 4 KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <div className="bg-white rounded-3xl p-4 sm:p-5 border border-slate-200 shadow-xs flex items-center justify-between">
          <div>
            <span className="text-xs font-bold text-slate-500 block mb-1">
              الإعلانات المنشورة
            </span>
            <span className="text-2xl sm:text-3xl font-black text-slate-900 font-mono">
              {visibleAnnouncements.length}
            </span>
          </div>
          <div className="w-12 h-12 rounded-2xl bg-blue-100 text-blue-700 flex items-center justify-center text-xl">
            📢
          </div>
        </div>

        <div className="bg-white rounded-3xl p-4 sm:p-5 border border-slate-200 shadow-xs flex items-center justify-between">
          <div>
            <span className="text-xs font-bold text-slate-500 block mb-1">
              تفاعلات المخدومين
            </span>
            <span className="text-2xl sm:text-3xl font-black text-rose-600 font-mono">
              {totalReactionsCount}
            </span>
          </div>
          <div className="w-12 h-12 rounded-2xl bg-rose-100 text-rose-600 flex items-center justify-center text-xl">
            ❤️
          </div>
        </div>

        <div className="bg-white rounded-3xl p-4 sm:p-5 border border-slate-200 shadow-xs flex items-center justify-between">
          <div>
            <span className="text-xs font-bold text-slate-500 block mb-1">
              غائبون لم يسجلوا اليوم
            </span>
            <span className="text-2xl sm:text-3xl font-black text-amber-600 font-mono">
              {absentMembersToday.length}
            </span>
          </div>
          <div className="w-12 h-12 rounded-2xl bg-amber-100 text-amber-800 flex items-center justify-center text-xl">
            ⚠️
          </div>
        </div>

        <div className="bg-white rounded-3xl p-4 sm:p-5 border border-slate-200 shadow-xs flex items-center justify-between">
          <div>
            <span className="text-xs font-bold text-slate-500 block mb-1">
              قاعدة شباب الاجتماع
            </span>
            <span className="text-2xl sm:text-3xl font-black text-emerald-600 font-mono">
              {registrants.filter((r) => r.status === 'active').length}
            </span>
          </div>
          <div className="w-12 h-12 rounded-2xl bg-emerald-100 text-emerald-800 flex items-center justify-center text-xl">
            👥
          </div>
        </div>
      </div>

      {/* Create Announcement Modal */}
      {isCreateModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 animate-fadeIn overflow-y-auto">
          <div className="bg-white rounded-3xl max-w-3xl w-full p-5 sm:p-7 shadow-2xl border border-slate-200 my-auto space-y-5 max-h-[92vh] overflow-y-auto">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-2xl bg-blue-100 text-blue-700 flex items-center justify-center text-xl">
                  📢
                </div>
                <div>
                  <h3 className="text-lg font-black text-slate-900">
                    إنشاء وبث إعلان جديد للشباب
                  </h3>
                  <p className="text-xs text-slate-500">
                    المرسل المحدد: {resolvedPreviewSenderName}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsCreateModalOpen(false)}
                className="p-2 rounded-xl hover:bg-slate-100 text-slate-400 hover:text-slate-700 transition"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handlePublish} className="space-y-4">
              {/* Sender Identity Selector (Personal Name vs Meeting Name) */}
              <div className="p-3.5 rounded-2xl bg-blue-50/60 border border-blue-200/80 space-y-2">
                <label className="text-xs font-black text-slate-800 block">
                  تحديد هوية واسم المرسل الظاهر في الإعلان:
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <label
                    onClick={() => setSenderIdentityMode('personal')}
                    className={`flex items-center gap-2.5 p-3 rounded-xl border cursor-pointer transition ${
                      senderIdentityMode === 'personal'
                        ? 'border-blue-600 bg-white text-blue-950 font-black ring-2 ring-blue-500/20 shadow-2xs'
                        : 'border-slate-200 bg-white/70 text-slate-600 hover:bg-white font-bold'
                    }`}
                  >
                    <input
                      type="radio"
                      name="senderIdentityMode"
                      value="personal"
                      checked={senderIdentityMode === 'personal'}
                      onChange={() => setSenderIdentityMode('personal')}
                      className="w-4 h-4 accent-blue-600"
                    />
                    <div className="text-xs">
                      <span className="block font-black">إظهار الإعلان باسمي الشخصي</span>
                      <span className="text-[11px] text-blue-700 font-bold block mt-0.5">
                        {formatSenderDisplayName(currentUserName, currentUserRole)}
                      </span>
                    </div>
                  </label>

                  <label
                    onClick={() => setSenderIdentityMode('meeting')}
                    className={`flex items-center gap-2.5 p-3 rounded-xl border cursor-pointer transition ${
                      senderIdentityMode === 'meeting'
                        ? 'border-blue-600 bg-white text-blue-950 font-black ring-2 ring-blue-500/20 shadow-2xs'
                        : 'border-slate-200 bg-white/70 text-slate-600 hover:bg-white font-bold'
                    }`}
                  >
                    <input
                      type="radio"
                      name="senderIdentityMode"
                      value="meeting"
                      checked={senderIdentityMode === 'meeting'}
                      onChange={() => setSenderIdentityMode('meeting')}
                      className="w-4 h-4 accent-blue-600"
                    />
                    <div className="text-xs">
                      <span className="block font-black">إظهار الإعلان باسم الاجتماع</span>
                      <span className="text-[11px] text-emerald-700 font-bold block mt-0.5">
                        {MEETING_OFFICIAL_SENDER_NAME}
                      </span>
                    </div>
                  </label>
                </div>
              </div>
              <div>
                <div className="flex items-center justify-between gap-2 mb-2 flex-wrap">
                  <label className="text-xs font-bold text-slate-700">
                    اختر من القوالب الجاهزة (كلها قابلة للتعديل والحفظ قبل الإرسال):
                  </label>
                  <span className="text-[11px] font-bold text-blue-700 bg-blue-50 border border-blue-200 px-2 py-0.5 rounded-lg">
                    يمكنك تعديل نص أي قالب بحرية قبل الإرسال
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {resolvedTemplates.map((tpl) => {
                    const isSelected = templateType === tpl.id;
                    return (
                      <div
                        key={tpl.id}
                        role="button"
                        tabIndex={0}
                        onClick={() => handleSelectTemplate(tpl.id, false)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            handleSelectTemplate(tpl.id, false);
                          }
                        }}
                        className={`p-3 rounded-2xl border text-right transition flex flex-col justify-between gap-2 cursor-pointer ${
                          isSelected
                            ? 'border-blue-600 bg-blue-50/50 ring-2 ring-blue-500/30'
                            : 'border-slate-200 hover:border-slate-300 hover:bg-slate-50'
                        }`}
                      >
                        <div>
                          <div className="flex items-center justify-between gap-2 mb-1">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <span className="text-xs font-black text-slate-900 truncate">
                                {tpl.name}
                              </span>
                              {tpl.isCustomized && (
                                <span className="px-1.5 py-0.5 rounded-md bg-emerald-100 text-emerald-800 text-[10px] font-bold shrink-0">
                                  مُعدَّل
                                </span>
                              )}
                            </div>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleSelectTemplate(tpl.id, true);
                              }}
                              className="px-2 py-0.5 rounded-lg bg-white hover:bg-blue-100 text-blue-700 border border-blue-200 text-[10px] font-bold inline-flex items-center gap-1 shrink-0 transition cursor-pointer"
                              title="اختيار هذا القالب وتعديل نصه مباشرة"
                            >
                              <Pencil className="w-3 h-3" />
                              <span>تعديل النص</span>
                            </button>
                          </div>
                          <p className="text-[11px] text-slate-600 leading-relaxed line-clamp-2">
                            {tpl.content}
                          </p>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div>
                <label className="text-xs font-bold text-slate-700 block mb-1">
                  عنوان الإعلان (قابل للتعديل):
                </label>
                <input
                  type="text"
                  required
                  value={title}
                  onChange={(e) => {
                    setTitle(e.target.value);
                    setTemplateSaveFeedback(null);
                  }}
                  placeholder="مثال: تذكير بموعد الاجتماع الليلة 🕊️"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm font-bold focus:outline-hidden focus:border-blue-500 focus:ring-1 focus:ring-blue-500"
                />
              </div>

              <div>
                <div className="flex items-center justify-between gap-2 mb-1.5 flex-wrap">
                  <label className="text-xs font-bold text-slate-700">
                    نص الإعلان أو رسالة الواتساب (عدّل النص بحرية قبل الإرسال):
                  </label>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <button
                      type="button"
                      onClick={handleInsertNameAtCursor}
                      className="inline-flex items-center gap-1.5 text-[11px] font-bold px-2.5 py-1 rounded-lg border bg-blue-50 hover:bg-blue-100 text-blue-700 border-blue-200 transition cursor-pointer"
                      title="إدراج رمز اسم الشخص {name} في موضع المؤشر داخل الرسالة"
                    >
                      <UserPlus className="w-3.5 h-3.5 shrink-0" />
                      <span>إدراج اسم الشخص</span>
                      <span className="font-mono text-[10px] opacity-80">{'{name}'}</span>
                    </button>

                    <button
                      type="button"
                      onClick={handleSaveCurrentTemplate}
                      disabled={!isCurrentTemplateDirty || !title.trim() || !content.trim()}
                      className={`inline-flex items-center gap-1 text-[11px] font-bold px-2.5 py-1 rounded-lg border transition cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                        isCurrentTemplateDirty
                          ? 'bg-emerald-600 hover:bg-emerald-700 text-white border-emerald-600 shadow-2xs'
                          : 'bg-slate-50 text-slate-500 border-slate-200'
                      }`}
                      title="حفظ النص المعدّل ليبقى هو النص الافتراضي لهذا القالب في المرات القادمة"
                    >
                      <Save className="w-3.5 h-3.5 shrink-0" />
                      <span>حفظ التعديل في القالب</span>
                    </button>

                    {isCurrentTemplateDifferentFromDefault && (
                      <button
                        type="button"
                        onClick={handleResetCurrentTemplate}
                        className="inline-flex items-center gap-1 text-[11px] font-bold px-2.5 py-1 rounded-lg border bg-amber-50 hover:bg-amber-100 text-amber-800 border-amber-200 transition cursor-pointer"
                        title="استعادة العنوان والنص الافتراضي الأصلي لهذا القالب"
                      >
                        <RotateCcw className="w-3.5 h-3.5 shrink-0" />
                        <span>استعادة الأصلي</span>
                      </button>
                    )}
                  </div>
                </div>
                <textarea
                  ref={contentTextareaRef}
                  rows={4}
                  required
                  value={content}
                  onChange={(e) => {
                    setContent(e.target.value);
                    setTemplateSaveFeedback(null);
                  }}
                  placeholder="اكتب أو عدّل نص الإعلان أو الرسالة هنا..."
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white text-sm leading-relaxed focus:outline-hidden focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20"
                />
                {templateSaveFeedback && (
                  <p className="text-[11px] font-bold text-emerald-700 mt-1 flex items-center gap-1">
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                    <span>{templateSaveFeedback}</span>
                  </p>
                )}
                <p className="text-[11px] text-slate-500 mt-1">
                  يتم استبدال <strong className="font-mono text-slate-700">{'{name}'}</strong> أو{' '}
                  <strong>[الاسم الأول]</strong> تلقائياً باسم كل شخص في الموقع وعند الإرسال إلى خادم الواتساب المحلي.
                </p>
              </div>

              {/* Optional WhatsApp-style Image Attachment */}
              <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200 space-y-2.5">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2">
                    <div className="w-8 h-8 rounded-xl bg-emerald-100 text-emerald-700 flex items-center justify-center shrink-0">
                      <ImageIcon className="w-4 h-4" />
                    </div>
                    <div>
                      <span className="text-xs font-black text-slate-800 block">
                        إرفاق صورة مع الإعلان (تُرسل مع النص كـ Media Caption في رسالة واحدة) 📷
                      </span>
                      <span className="text-[10px] text-slate-500 block">
                        تُرسل الصورة مع الكلام كوصف (Caption) داخل نفس الرسالة في الواتساب وفي لوحة إعلانات المخدومين بالموقع
                      </span>
                    </div>
                  </div>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/*"
                    onChange={handleImageUpload}
                    className="hidden"
                  />
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={isCompressingImage}
                    className="px-3.5 py-2 rounded-xl bg-white hover:bg-emerald-50 text-emerald-800 border border-emerald-300 font-bold text-xs flex items-center gap-1.5 transition shadow-2xs cursor-pointer"
                  >
                    <Upload className="w-3.5 h-3.5 text-emerald-600" />
                    <span>
                      {isCompressingImage
                        ? 'جاري تجهيز الصورة...'
                        : imageUrl
                        ? 'تغيير الصورة المرفقة'
                        : 'اختيار صورة من الجهاز'}
                    </span>
                  </button>
                </div>

                {imageUrl && (
                  <div className="relative rounded-2xl overflow-hidden border border-emerald-300 bg-white max-h-56 flex items-center justify-center">
                    <img
                      src={imageUrl}
                      alt="معاينة صورة الإعلان"
                      className="max-h-56 w-auto object-contain mx-auto"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        setImageUrl('');
                        setWaHdImageUrl('');
                        setWaImageMeta(null);
                      }}
                      className="absolute top-2 left-2 px-2.5 py-1 rounded-xl bg-rose-600/90 hover:bg-rose-700 text-white text-[11px] font-bold flex items-center gap-1 shadow-md cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                      <span>إزالة الصورة</span>
                    </button>
                  </div>
                )}
              </div>

              {/* Target Audience */}
              <div className="space-y-3">
                <label className="text-xs font-bold text-slate-700 block">
                  الفئة المستهدفة بالإعلان أو رسالة الواتساب:
                </label>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                  <button
                    type="button"
                    onClick={() => setTargetAudience('all')}
                    className={`p-2.5 rounded-xl border text-center transition ${
                      targetAudience === 'all'
                        ? 'border-blue-600 bg-blue-50 text-blue-900 font-black'
                        : 'border-slate-200 hover:bg-slate-50 text-slate-600 font-bold'
                    } text-xs cursor-pointer`}
                  >
                    <span>كافة المخدومين</span>
                    <span className="block text-[10px] font-mono mt-0.5 opacity-75">
                      ({activeRegistrants.length} عضو)
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setTargetAudience('males_only')}
                    className={`p-2.5 rounded-xl border text-center transition ${
                      targetAudience === 'males_only'
                        ? 'border-indigo-600 bg-indigo-50 text-indigo-900 font-black ring-2 ring-indigo-300'
                        : 'border-slate-200 hover:bg-slate-50 text-slate-600 font-bold'
                    } text-xs cursor-pointer`}
                  >
                    <span>الشباب الذكور فقط 👦</span>
                    <span className="block text-[10px] font-mono mt-0.5 opacity-75">
                      ({maleRegistrants.length} شاب)
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setTargetAudience('females_only')}
                    className={`p-2.5 rounded-xl border text-center transition ${
                      targetAudience === 'females_only'
                        ? 'border-pink-600 bg-pink-50 text-pink-900 font-black ring-2 ring-pink-300'
                        : 'border-slate-200 hover:bg-slate-50 text-slate-600 font-bold'
                    } text-xs cursor-pointer`}
                  >
                    <span>الشابات الإناث فقط 👧</span>
                    <span className="block text-[10px] font-mono mt-0.5 opacity-75">
                      ({femaleRegistrants.length} شابة)
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setTargetAudience('absent_today')}
                    className={`p-2.5 rounded-xl border text-center transition ${
                      targetAudience === 'absent_today'
                        ? 'border-amber-600 bg-amber-50 text-amber-900 font-black'
                        : 'border-slate-200 hover:bg-slate-50 text-slate-600 font-bold'
                    } text-xs cursor-pointer`}
                  >
                    <span>الشباب الغائبين اليوم</span>
                    <span className="block text-[10px] font-mono mt-0.5 opacity-75">
                      ({absentMembersToday.length} غائب)
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setTargetAudience('attended_today')}
                    className={`p-2.5 rounded-xl border text-center transition ${
                      targetAudience === 'attended_today'
                        ? 'border-emerald-600 bg-emerald-50 text-emerald-900 font-black'
                        : 'border-slate-200 hover:bg-slate-50 text-slate-600 font-bold'
                    } text-xs cursor-pointer`}
                  >
                    <span>الشباب الحاضرين اليوم</span>
                    <span className="block text-[10px] font-mono mt-0.5 opacity-75">
                      ({attendedMembersToday.length} حاضر)
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setTargetAudience('specific_person')}
                    className={`p-2.5 rounded-xl border text-center transition ${
                      targetAudience === 'specific_person'
                        ? 'border-violet-600 bg-violet-50 text-violet-900 font-black ring-2 ring-violet-300'
                        : 'border-slate-200 hover:bg-slate-50 text-slate-600 font-bold'
                    } text-xs cursor-pointer`}
                  >
                    <span>شخص محدد في الموقع 👤</span>
                    <span className="block text-[10px] mt-0.5 opacity-80 truncate px-1">
                      {selectedTargetMember ? selectedTargetMember.fullName : '(اختر شخصاً)'}
                    </span>
                  </button>
                </div>

                {/* Specific Person / Member Searchable Picker */}
                {targetAudience === 'specific_person' && (
                  <div className="p-3.5 rounded-2xl bg-violet-50/60 border border-violet-200 space-y-2.5">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <span className="text-xs font-black text-violet-950 flex items-center gap-1.5">
                        <User className="w-4 h-4 text-violet-600 shrink-0" />
                        <span>اختر المخدوم أو الشخص المستهدف بالإعلان (يصل له وحده فقط):</span>
                      </span>
                      <span className="text-[11px] font-bold text-violet-700">
                        {filteredSelectablePeople.length} شخص متاح
                      </span>
                    </div>

                    {selectedTargetMember && (
                      <div className="p-2.5 rounded-xl bg-white border-2 border-violet-500 flex items-center justify-between gap-2 shadow-2xs">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <div className="w-9 h-9 rounded-xl bg-violet-100 text-violet-800 font-black text-xs flex items-center justify-center shrink-0 overflow-hidden border border-violet-200">
                            {selectedTargetMember.photoUrl ? (
                              <img
                                src={selectedTargetMember.photoUrl}
                                alt={selectedTargetMember.fullName}
                                className="w-full h-full object-cover"
                              />
                            ) : (
                              selectedTargetMember.fullName.charAt(0)
                            )}
                          </div>
                          <div className="min-w-0">
                            <div className="text-xs font-black text-slate-900 truncate flex items-center gap-1.5 flex-wrap">
                              <span>{selectedTargetMember.fullName}</span>
                              <span className="text-[10px] px-1.5 py-0.5 rounded-md bg-violet-50 text-violet-800 border border-violet-200 font-bold">
                                {getRoleLabel(selectedTargetMember.role)}
                              </span>
                            </div>
                            <div className="text-[11px] text-slate-500 font-mono flex items-center gap-2 mt-0.5 flex-wrap">
                              {selectedTargetMember.uniqueCode && (
                                <span>#{selectedTargetMember.uniqueCode}</span>
                              )}
                              {selectedTargetMember.whatsapp || selectedTargetMember.phone ? (
                                <span className="text-emerald-700 font-bold" dir="ltr">
                                  {selectedTargetMember.whatsapp || selectedTargetMember.phone}
                                </span>
                              ) : (
                                <span className="text-amber-700 font-sans font-bold">
                                  لا يوجد رقم هاتف مسجل للواتساب
                                </span>
                              )}
                            </div>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => setSelectedTargetUserId('')}
                          className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-[11px] font-bold shrink-0 cursor-pointer"
                        >
                          تغيير
                        </button>
                      </div>
                    )}

                    <div className="relative">
                      <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="text"
                        value={targetPersonSearch}
                        onChange={(e) => setTargetPersonSearch(e.target.value)}
                        placeholder="ابحث بالاسم أو الكود أو رقم الهاتف لاختيار الشخص..."
                        className="w-full pr-9 pl-8 py-2 rounded-xl border border-violet-200 bg-white text-xs font-bold text-slate-800 focus:outline-hidden focus:border-violet-500 focus:ring-1 focus:ring-violet-500"
                      />
                      {targetPersonSearch && (
                        <button
                          type="button"
                          onClick={() => setTargetPersonSearch('')}
                          className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>

                    <div className="max-h-48 overflow-y-auto space-y-1.5 pr-0.5">
                      {filteredSelectablePeople.length === 0 ? (
                        <div className="text-center py-4 text-xs font-bold text-slate-400 bg-white/70 rounded-xl border border-slate-200/70">
                          لا يوجد شخص مطابق للبحث الحالي.
                        </div>
                      ) : (
                        filteredSelectablePeople.map((person) => {
                          const isSelected = person.id === selectedTargetUserId;
                          const phoneVal = (person.whatsapp || person.phone || '').trim();
                          const hasPhone = phoneVal.replace(/\D/g, '').length >= 7;
                          return (
                            <button
                              key={person.id}
                              type="button"
                              onClick={() => setSelectedTargetUserId(person.id)}
                              className={`w-full p-2 rounded-xl border text-right flex items-center justify-between gap-2 transition cursor-pointer ${
                                isSelected
                                  ? 'bg-violet-100/80 border-violet-500 ring-1 ring-violet-400'
                                  : 'bg-white hover:bg-violet-50/70 border-slate-200'
                              }`}
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <div className="w-7 h-7 rounded-lg bg-slate-100 text-slate-700 font-black text-[11px] flex items-center justify-center shrink-0 overflow-hidden border border-slate-200">
                                  {person.photoUrl ? (
                                    <img
                                      src={person.photoUrl}
                                      alt={person.fullName}
                                      className="w-full h-full object-cover"
                                    />
                                  ) : (
                                    person.fullName.charAt(0)
                                  )}
                                </div>
                                <div className="min-w-0">
                                  <span className="text-xs font-black text-slate-900 block truncate">
                                    {person.fullName}
                                  </span>
                                  <span className="text-[10px] font-bold text-slate-500 block">
                                    {getRoleLabel(person.role)}
                                    {person.uniqueCode ? ` • #${person.uniqueCode}` : ''}
                                  </span>
                                </div>
                              </div>

                              <div className="flex items-center gap-1.5 shrink-0">
                                {hasPhone ? (
                                  <span
                                    className="text-[10px] font-mono font-bold text-emerald-800 bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 rounded-md"
                                    dir="ltr"
                                  >
                                    {phoneVal}
                                  </span>
                                ) : (
                                  <span className="text-[10px] font-bold text-amber-700 bg-amber-50 border border-amber-200 px-1.5 py-0.5 rounded-md">
                                    بدون رقم
                                  </span>
                                )}
                                {isSelected && (
                                  <CheckCircle2 className="w-4 h-4 text-violet-600 shrink-0" />
                                )}
                              </div>
                            </button>
                          );
                        })
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* Live Preview (uses the FIRST real person in the selected target audience) */}
              <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-3">
                <div className="flex items-center justify-between gap-2 flex-wrap text-xs font-bold text-slate-600">
                  <span className="flex items-center gap-1.5">
                    <Eye className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                    <span>
                      {targetAudience === 'specific_person'
                        ? 'معاينة حية للشخص المختار:'
                        : 'معاينة حية بأول شخص في الفئة المختارة:'}{' '}
                      <strong className="text-slate-900">
                        {targetMembersList.length > 0
                          ? previewSampleMember.fullName
                          : targetAudience === 'specific_person'
                          ? 'لم يتم اختيار الشخص بعد'
                          : 'لا يوجد أعضاء في هذه الفئة حالياً'}
                      </strong>
                    </span>
                  </span>
                  <span className="text-[11px] font-mono tabular-nums text-emerald-800 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-lg">
                    جاهز للواتساب: {targetWhatsAppUsers.length} من {targetCount}
                  </span>
                </div>

                {/* In-app announcement preview */}
                <div className="bg-white rounded-2xl p-3.5 border border-blue-200/80 shadow-2xs space-y-2">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <span className="text-[11px] font-black text-blue-900 bg-blue-50 px-2 py-0.5 rounded-md border border-blue-200">
                        الاعلانات
                      </span>
                      <span className="text-xs font-extrabold text-slate-900">
                        {resolvedPreviewSenderName}
                      </span>
                    </div>
                  </div>
                  {imageUrl ? (
                    <div className="rounded-xl overflow-hidden border border-blue-200 bg-white">
                      <div className="bg-slate-100/80 max-h-48 flex items-center justify-center border-b border-blue-100">
                        <img
                          src={imageUrl}
                          alt="معاينة صورة الإعلان في الموقع"
                          className="max-h-48 w-full object-contain"
                        />
                      </div>
                      <p className="p-2.5 text-xs sm:text-sm text-slate-800 font-semibold leading-relaxed whitespace-pre-wrap">
                        {previewFormattedText}
                      </p>
                    </div>
                  ) : (
                    <p className="text-xs sm:text-sm text-slate-800 font-semibold leading-relaxed whitespace-pre-wrap">
                      {previewFormattedText}
                    </p>
                  )}
                  <div className="pt-2 border-t border-slate-100 flex items-center gap-1.5 flex-wrap">
                    <span className="text-[10px] text-slate-400 font-bold">
                      تفاعل المخدوم:
                    </span>
                    {REACTION_EMOJIS.map((emoji) => (
                      <span
                        key={emoji}
                        className="px-2 py-0.5 rounded-lg bg-slate-100 text-xs border border-slate-200"
                      >
                        {emoji}
                      </span>
                    ))}
                  </div>
                </div>

                {/* WhatsApp Name Format Selector & Message Preview */}
                <div className="bg-emerald-50/70 rounded-2xl p-3.5 border border-emerald-200/90 space-y-2.5">
                  <div className="space-y-1.5">
                    <span className="text-[11px] font-black text-emerald-950 block">
                      طريقة عرض اسم الشخص في رسالة الواتساب:
                    </span>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-1.5">
                      {(
                        [
                          {
                            id: 'first',
                            label: 'الاسم الأول فقط',
                            sample: formatMemberNameForWhatsApp(
                              previewSampleMember.fullName,
                              'first',
                              previewSampleMember.role
                            ),
                          },
                          {
                            id: 'first_second',
                            label: 'الاسم الأول والثاني',
                            sample: formatMemberNameForWhatsApp(
                              previewSampleMember.fullName,
                              'first_second',
                              previewSampleMember.role
                            ),
                          },
                          {
                            id: 'full',
                            label: 'الاسم كامل (ثلاثي)',
                            sample: formatMemberNameForWhatsApp(
                              previewSampleMember.fullName,
                              'full',
                              previewSampleMember.role
                            ),
                          },
                        ] as const
                      ).map((opt) => {
                        const active = waNameFormat === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => setWaNameFormat(opt.id)}
                            className={`px-2.5 py-2 rounded-xl border text-right transition cursor-pointer ${
                              active
                                ? 'bg-emerald-600 text-white border-emerald-700 shadow-2xs font-black'
                                : 'bg-white hover:bg-emerald-50 text-slate-700 border-emerald-200/90 font-bold'
                            }`}
                          >
                            <span className="block text-[11px]">{opt.label}</span>
                            <span
                              className={`block text-[10px] truncate mt-0.5 ${
                                active ? 'text-emerald-100' : 'text-slate-500'
                              }`}
                            >
                              مثال: {opt.sample || 'مارك'}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                    <p className="text-[10px] font-bold text-emerald-800/90">
                      يُضاف لقب «أ.» تلقائياً قبل أسماء جميع الخدام بمختلف رتبهم (خادم، أمين خدمة، أمين اجتماع، مدير/مسؤول مجتمع) و«أبونا» للآباء الكهنة.
                    </p>
                  </div>

                  <div className="flex items-center justify-between gap-2 text-[11px] font-bold text-emerald-900 pt-1">
                    <span className="inline-flex items-center gap-1.5">
                      <MessageCircle className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                      <span>معاينة رسالة الواتساب (تصل لـ {previewWhatsAppName || previewSampleMember.fullName}):</span>
                    </span>
                    {waStatus?.connected ? (
                      <span className="text-emerald-700 font-bold">
                        {waStatus.isSending ? 'جاري الإرسال حالياً...' : 'خادم الواتساب متصل'}
                      </span>
                    ) : (
                      <span className="text-rose-700 font-bold">خادم الواتساب غير متصل</span>
                    )}
                  </div>
                  <div className="bg-white rounded-2xl overflow-hidden border border-emerald-300/90 shadow-2xs">
                    {imageUrl && (
                      <div className="relative bg-slate-100/80 max-h-48 flex items-center justify-center border-b border-emerald-100">
                        <img
                          src={imageUrl}
                          alt="معاينة الصورة المرسلة للواتساب"
                          className="max-h-48 w-full object-contain"
                        />
                        <span className="absolute top-2 right-2 px-2 py-0.5 rounded-lg bg-emerald-700/90 text-white text-[10px] font-bold shadow-xs">
                          رسالة واحدة • صورة + تعليق (Media Caption)
                        </span>
                      </div>
                    )}
                    <p className="p-3 text-xs sm:text-sm text-emerald-950 font-semibold leading-relaxed whitespace-pre-wrap">
                      {previewWhatsAppText || '—'}
                    </p>
                  </div>

                  <label className="flex items-center gap-2 pt-1 text-[11px] font-bold text-emerald-900 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={waSendContactCard}
                      onChange={(e) => setWaSendContactCard(e.target.checked)}
                      className="w-3.5 h-3.5 accent-emerald-600 rounded"
                    />
                    <span>إرسال بطاقة جهة اتصال (vCard) مع الرسالة الأولى (اختياري حسب إعداد الخادم المحلي)</span>
                  </label>
                </div>
              </div>

              {/* WhatsApp Bulk Send Feedback (Success or Error) */}
              {waSendFeedback && (
                <div
                  className={`p-3.5 rounded-2xl border text-xs font-bold flex items-start gap-2.5 ${
                    waSendFeedback.type === 'success'
                      ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
                      : 'bg-rose-50 border-rose-300 text-rose-900'
                  }`}
                >
                  {waSendFeedback.type === 'success' ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                  ) : (
                    <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                  )}
                  <span className="leading-relaxed">{waSendFeedback.message}</span>
                </div>
              )}

              {/* Disabled reason hint for WhatsApp button */}
              {(() => {
                const waDisabledReason =
                  targetAudience === 'specific_person' && !selectedTargetMember
                    ? 'يرجى اختيار المخدوم أو الشخص المستهدف من القائمة أعلاه أولاً.'
                    : !waStatus?.connected
                    ? null
                    : waStatus.isSending || isSendingWhatsApp
                    ? 'توجد عملية إرسال واتساب جارية حالياً في الخلفية، يرجى الانتظار حتى انتهائها.'
                    : targetWhatsAppUsers.length === 0
                    ? targetAudience === 'specific_person'
                      ? 'الشخص المختار لا يملك رقم هاتف/واتساب مسجل في ملفه الشخصي.'
                      : 'لا يوجد أشخاص بأرقام هواتف صالحة في الفئة المستهدفة المختارة.'
                    : !content.trim()
                    ? 'يرجى كتابة نص الرسالة أولاً.'
                    : null;
                return waDisabledReason ? (
                  <p className="text-[11px] font-bold text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2 flex items-center gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                    <span>{waDisabledReason}</span>
                  </p>
                ) : null;
              })()}

              <div className="flex flex-col sm:flex-row gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={() => setIsCreateModalOpen(false)}
                  className="sm:flex-1 py-3 px-4 rounded-2xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold transition cursor-pointer"
                >
                  إغلاق
                </button>
                <button
                  type="button"
                  onClick={handleSendWhatsAppBulk}
                  disabled={
                    !waStatus?.connected ||
                    waStatus.isSending ||
                    isSendingWhatsApp ||
                    isCompressingImage ||
                    targetWhatsAppUsers.length === 0 ||
                    (!content.trim() && !imageUrl)
                  }
                  className="sm:flex-[1.6] py-3 px-4 rounded-2xl bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-300 disabled:text-slate-500 disabled:cursor-not-allowed text-white font-black text-xs shadow-md transition flex items-center justify-center gap-2 cursor-pointer"
                >
                  {isSendingWhatsApp || waStatus?.isSending ? (
                    <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                  ) : (
                    <MessageCircle className="w-4 h-4 shrink-0" />
                  )}
                  <span>
                    {isSendingWhatsApp
                      ? 'جاري بدء الإرسال...'
                      : waStatus?.isSending
                      ? 'جاري الإرسال عبر واتساب...'
                      : targetAudience === 'specific_person' && selectedTargetMember
                      ? `إرسال واتساب${imageUrl ? ' (صورة + نص)' : ''} لـ ${selectedTargetMember.fullName.split(/\s+/)[0]} فقط`
                      : `إرسال إلى واتساب${imageUrl ? ' (صورة + نص)' : ''} (${targetWhatsAppUsers.length} شخص)`}
                  </span>
                </button>
                <button
                  type="submit"
                  disabled={
                    isCompressingImage ||
                    (targetAudience === 'specific_person' && !selectedTargetMember)
                  }
                  className="sm:flex-[1.6] py-3 px-4 rounded-2xl bg-gradient-to-r from-blue-600 to-cyan-600 hover:from-blue-700 hover:to-cyan-700 disabled:from-slate-300 disabled:to-slate-300 disabled:text-slate-500 disabled:cursor-not-allowed text-white font-black text-xs shadow-md transition flex items-center justify-center gap-2 cursor-pointer"
                >
                  <Send className="w-4 h-4 shrink-0" />
                  <span>
                    {targetAudience === 'specific_person' && selectedTargetMember
                      ? `نشر الإعلان${imageUrl ? ' بالصورة' : ''} لـ ${selectedTargetMember.fullName.split(/\s+/)[0]} فقط 🚀`
                      : `نشر الإعلان بالموقع${imageUrl ? ' بالصورة' : ''} (${targetCount} مخدوم) 🚀`}
                  </span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* WhatsApp Meeting Settings & Change Number Modal */}
      {isWaSettingsModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 animate-fadeIn overflow-y-auto">
          <div className="bg-white rounded-3xl max-w-lg w-full p-5 sm:p-6 shadow-2xl border border-slate-200 my-auto space-y-5 max-h-[92vh] overflow-y-auto text-right">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-2xl bg-emerald-50 text-emerald-700 border border-emerald-200 flex items-center justify-center shrink-0">
                  <Settings className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-black text-slate-900">
                    إعدادات وتغيير رقم هاتف الاجتماع
                  </h3>
                  <p className="text-[11px] text-slate-500 font-medium">
                    تحديث بيانات بطاقة جهة الاتصال أو ربط رقم واتساب جديد بالخادم المحلي
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsWaSettingsModalOpen(false)}
                className="p-2 rounded-xl hover:bg-slate-100 text-slate-400 hover:text-slate-700 transition cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveWaSettings} className="space-y-4 text-xs">
              <div className="space-y-3">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">
                    اسم الاجتماع (يظهر في بطاقة جهة الاتصال):
                  </label>
                  <input
                    type="text"
                    required
                    value={waMeetingName}
                    onChange={(e) => setWaMeetingName(e.target.value)}
                    placeholder="مثال: اجتماع شباب الثلاثة فتية"
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-xs font-bold text-slate-900 focus:outline-hidden focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500"
                  />
                </div>

                {/* Step 1: Select Country Code (Sudan +249 or Egypt +20) */}
                <div>
                  <label className="block font-bold text-slate-700 mb-1.5">
                    1. اختر رمز الدولة (مصر أو السودان):
                  </label>
                  <div className="grid grid-cols-2 gap-2.5">
                    {WA_COUNTRY_OPTIONS.map((country) => {
                      const isSelected = waCountryCode === country.code;
                      return (
                        <button
                          key={country.code}
                          type="button"
                          onClick={() => setWaCountryCode(country.code)}
                          className={`p-3 rounded-xl border-2 text-right transition flex items-center justify-between gap-2 cursor-pointer ${
                            isSelected
                              ? 'border-emerald-600 bg-emerald-50 text-emerald-950 shadow-2xs ring-2 ring-emerald-500/20'
                              : 'border-slate-200 bg-white hover:bg-slate-50 text-slate-700'
                          }`}
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="text-lg leading-none shrink-0">{country.flag}</span>
                            <div className="min-w-0">
                              <span className="block text-xs font-black truncate">
                                {country.name}
                              </span>
                              <span
                                className="block text-[11px] font-mono font-bold text-emerald-700"
                                dir="ltr"
                              >
                                +{country.code}
                              </span>
                            </div>
                          </div>
                          {isSelected && (
                            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Step 2: Enter Phone Number with selected country prefix */}
                <div>
                  <label className="block font-bold text-slate-700 mb-1">
                    2. رقم هاتف الاجتماع:
                  </label>
                  <div
                    className="flex items-stretch rounded-xl border border-slate-300 overflow-hidden focus-within:border-emerald-500 focus-within:ring-1 focus-within:ring-emerald-500 bg-white"
                    dir="ltr"
                  >
                    <span className="px-3.5 py-2.5 bg-slate-100 border-r border-slate-300 text-xs font-mono font-black text-emerald-800 flex items-center gap-1.5 shrink-0 select-none">
                      <span>{waCountryCode === '20' ? '🇪🇬' : '🇸🇩'}</span>
                      <span>+{waCountryCode}</span>
                    </span>
                    <input
                      type="tel"
                      required
                      dir="ltr"
                      value={waMeetingPhone}
                      onChange={(e) => {
                        const raw = e.target.value.replace(/[^\d+]/g, '');
                        const cleaned = raw.replace(/\D/g, '');
                        if (cleaned.startsWith('249') && cleaned.length >= 11) {
                          setWaCountryCode('249');
                          setWaMeetingPhone(cleaned.slice(3));
                        } else if (cleaned.startsWith('20') && cleaned.length >= 11) {
                          setWaCountryCode('20');
                          setWaMeetingPhone(cleaned.slice(2));
                        } else {
                          setWaMeetingPhone(cleaned);
                        }
                      }}
                      placeholder={waCountryCode === '20' ? '1012345678' : '912345678'}
                      className="flex-1 min-w-0 px-3.5 py-2.5 text-xs font-mono font-bold text-slate-900 text-left focus:outline-hidden bg-white"
                    />
                  </div>
                  <div className="mt-1.5 flex items-center justify-between gap-2 flex-wrap text-[11px] text-slate-500">
                    <span>
                      اكتب الرقم مباشرة بعد اختيار الدولة (سيتم إضافة الرمز تلقائياً).
                    </span>
                    {fullFormattedWaPhone && (
                      <span className="font-bold text-emerald-800 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-lg font-mono" dir="ltr">
                        +{fullFormattedWaPhone}
                      </span>
                    )}
                  </div>
                </div>
              </div>

              <button
                type="submit"
                disabled={
                  isSavingWaSettings ||
                  isChangingWaNumber ||
                  !waMeetingName.trim() ||
                  fullFormattedWaPhone.length < 10
                }
                className="w-full py-2.5 px-4 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white font-black text-xs transition flex items-center justify-center gap-2 cursor-pointer shadow-xs"
              >
                {isSavingWaSettings ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Save className="w-4 h-4" />
                )}
                <span>
                  {isSavingWaSettings
                    ? 'جاري حفظ التعديلات...'
                    : 'حفظ التعديلات (دون فصل الجلسة الحالية)'}
                </span>
              </button>

              {/* Separate Section: Change Linked WhatsApp Number */}
              <div className="pt-4 border-t border-slate-200 space-y-3">
                <div className="p-3.5 rounded-2xl bg-amber-50/70 border border-amber-200 space-y-2.5">
                  <div className="flex items-start gap-2">
                    <QrCode className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                    <div>
                      <h4 className="text-xs font-black text-amber-950">
                        تغيير رقم الواتساب المربوط بالاجتماع
                      </h4>
                      <p className="text-[11px] text-amber-900/90 mt-0.5 leading-relaxed">
                        يقوم بفصل جلسة الواتساب القديمة، وحفظ الرقم الجديد أعلاه لبطاقة جهة الاتصال، وتوليد رمز ربط (QR Code) جديد في نافذة الخادم على جهاز اللابتوب.
                      </p>
                    </div>
                  </div>

                  <label className="flex items-center gap-2 p-2.5 rounded-xl bg-white border border-amber-200/80 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={waResetContactsOnChange}
                      onChange={(e) => setWaResetContactsOnChange(e.target.checked)}
                      className="w-4 h-4 accent-amber-600 rounded"
                    />
                    <span className="text-xs font-bold text-slate-800">
                      إعادة إرسال بطاقة جهة الاتصال للجميع بعد تغيير الرقم
                    </span>
                  </label>

                  <button
                    type="button"
                    onClick={handleChangeWaNumber}
                    disabled={
                      isChangingWaNumber ||
                      isSavingWaSettings ||
                      fullFormattedWaPhone.length < 10
                    }
                    className="w-full py-2.5 px-4 rounded-xl bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white font-black text-xs transition flex items-center justify-center gap-2 cursor-pointer shadow-xs"
                  >
                    {isChangingWaNumber ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Phone className="w-4 h-4" />
                    )}
                    <span>
                      {isChangingWaNumber
                        ? 'جاري فصل الجلسة وتحديث الرقم...'
                        : 'تغيير رقم الواتساب المربوط'}
                    </span>
                  </button>
                </div>
              </div>

              {waSettingsFeedback && (
                <div
                  className={`p-3.5 rounded-2xl border text-xs font-bold flex items-start gap-2.5 ${
                    waSettingsFeedback.type === 'success'
                      ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
                      : waSettingsFeedback.type === 'qr_prompt'
                      ? 'bg-blue-50 border-blue-300 text-blue-950'
                      : 'bg-rose-50 border-rose-300 text-rose-900'
                  }`}
                >
                  {waSettingsFeedback.type === 'success' ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                  ) : waSettingsFeedback.type === 'qr_prompt' ? (
                    <QrCode className="w-4 h-4 text-blue-600 shrink-0 mt-0.5" />
                  ) : (
                    <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                  )}
                  <span className="leading-relaxed">{waSettingsFeedback.message}</span>
                </div>
              )}

              <div className="pt-2 border-t border-slate-100 flex justify-end">
                <button
                  type="button"
                  onClick={() => setIsWaSettingsModalOpen(false)}
                  className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold transition cursor-pointer"
                >
                  إغلاق
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Announcements List Section */}
      <div className="space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-black text-slate-900 flex items-center gap-2">
              <span>سجل الإعلانات والتذكيرات المنشورة</span>
              <span className="text-xs bg-slate-100 px-2 py-0.5 rounded-full font-mono font-bold">
                {displayedAnnouncements.length}
              </span>
            </h3>
            <div className="text-xs text-slate-500 font-medium mt-0.5">
              تصل الإعلانات فورياً للمخدومين، وتختفي تلقائياً بانتهاء يوم إرسالها ودخول اليوم الجديد 🌙
            </div>
          </div>

          <div className="flex items-center gap-1 bg-slate-100 p-1 rounded-2xl text-xs font-bold self-start sm:self-auto">
            <button
              type="button"
              onClick={() => setFilterMode('today_active')}
              className={`px-3 py-1.5 rounded-xl transition cursor-pointer ${
                filterMode === 'today_active'
                  ? 'bg-white text-emerald-800 shadow-2xs font-black'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              🟢 إعلانات اليوم النشطة ({todayActiveAnnouncements.length})
            </button>
            <button
              type="button"
              onClick={() => setFilterMode('all')}
              className={`px-3 py-1.5 rounded-xl transition cursor-pointer ${
                filterMode === 'all'
                  ? 'bg-white text-slate-900 shadow-2xs font-black'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              📁 السجل الكامل والأرشيف ({visibleAnnouncements.length})
            </button>
          </div>
        </div>

        {displayedAnnouncements.length === 0 ? (
          <div className="bg-white rounded-3xl p-12 text-center text-slate-400 border border-slate-200">
            <Bell className="w-12 h-12 mx-auto mb-2 opacity-30 text-blue-500" />
            <p className="text-sm font-bold text-slate-600">
              {filterMode === 'today_active'
                ? 'لا توجد إعلانات نشطة لليوم الحالي'
                : 'لا توجد إعلانات منشورة حتى الآن'}
            </p>
            <p className="text-xs text-slate-400 mt-1">
              انقر على زر "إرسال إعلان جديد" بالأعلى لبث تذكير الحضور للشباب.
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            {displayedAnnouncements.map((ann) => {
              const expired = isAnnouncementExpired(ann);
              const reactions = ann.reactions || {};
              const totalReactions = Object.values(reactions).reduce(
                (acc, arr) => acc + arr.length,
                0
              );

              return (
                <div
                  key={ann.id}
                  className={`bg-white rounded-3xl p-5 sm:p-6 border shadow-xs hover:shadow-md transition space-y-4 text-right ${
                    expired
                      ? 'border-slate-200 bg-slate-50/40 opacity-90'
                      : 'border-blue-200/90'
                  }`}
                >
                  {/* Card Header */}
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between pb-3 border-b border-slate-100 gap-2">
                    <div className="flex items-center gap-3">
                      <div className="w-11 h-11 rounded-2xl overflow-hidden bg-white border-2 border-slate-200 flex items-center justify-center shrink-0 shadow-xs">
                        <img
                          src={storageService.getAnnouncementSenderIcon(ann)}
                          alt="شعار الاجتماع"
                          className={
                            ann.senderRole === 'priest' && ann.senderPhotoUrl
                              ? 'w-full h-full object-cover'
                              : 'w-full h-full object-contain scale-[1.28] translate-y-1 bg-transparent'
                          }
                        />
                      </div>
                      <div>
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-xs font-black text-blue-900 bg-blue-50 px-2.5 py-0.5 rounded-lg border border-blue-200">
                            الاعلانات
                          </span>
                          <span className="text-xs font-extrabold text-slate-900">
                            {formatSenderDisplayName(ann.senderName, ann.senderRole)}
                          </span>
                          {expired ? (
                            <span className="text-[10px] bg-amber-50 text-amber-800 font-bold px-2 py-0.5 rounded-full border border-amber-200">
                              ⏳ منتهي (اختفى تلقائياً بنهاية اليوم)
                            </span>
                          ) : (
                            <span className="text-[10px] bg-emerald-50 text-emerald-800 font-bold px-2 py-0.5 rounded-full border border-emerald-200 flex items-center gap-1">
                              🟢 نشط ومعروض للشباب
                            </span>
                          )}
                        </div>
                        <span className="text-[11px] text-slate-400 font-mono mt-0.5 block">
                          {new Date(ann.createdAt).toLocaleDateString('ar-EG', {
                            weekday: 'long',
                            year: 'numeric',
                            month: 'long',
                            day: 'numeric',
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 self-start sm:self-auto">
                      <span
                        className={`text-[11px] font-bold px-2.5 py-1 rounded-xl border ${
                          ann.targetAudience === 'absent_today'
                            ? 'bg-amber-50 text-amber-800 border-amber-200'
                            : ann.targetAudience === 'attended_today'
                            ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                            : ann.targetAudience === 'males_only'
                            ? 'bg-indigo-50 text-indigo-800 border-indigo-200'
                            : ann.targetAudience === 'females_only'
                            ? 'bg-pink-50 text-pink-800 border-pink-200'
                            : ann.targetAudience === 'specific_person'
                            ? 'bg-violet-50 text-violet-900 border-violet-200'
                            : 'bg-blue-50 text-blue-800 border-blue-200'
                        }`}
                      >
                        {ann.targetAudience === 'absent_today'
                          ? '⚠️ الغائبين اليوم'
                          : ann.targetAudience === 'attended_today'
                          ? '✓ الحاضرين اليوم'
                          : ann.targetAudience === 'males_only'
                          ? '👦 الشباب الذكور فقط'
                          : ann.targetAudience === 'females_only'
                          ? '👧 الشابات الإناث فقط'
                          : ann.targetAudience === 'specific_person'
                          ? `👤 خاص بـ: ${
                              ann.targetMemberName ||
                              registrants.find((r) => r.id === ann.targetUserId)?.fullName ||
                              'شخص محدد'
                            }`
                          : '👥 كافة المخدومين'}
                      </span>

                      {canManage && (
                        <button
                          type="button"
                          onClick={() => handleDelete(ann.id)}
                          className="p-1.5 rounded-xl hover:bg-rose-50 text-slate-400 hover:text-rose-600 transition cursor-pointer"
                          title="حذف هذا الإعلان"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Body & Image */}
                  <div className="space-y-3">
                    {ann.title &&
                      !ann.title.includes('تذكير') &&
                      !ann.title.includes('افتقاد') && (
                        <h4 className="text-sm font-black text-slate-900 mb-1.5">
                          {ann.title}
                        </h4>
                      )}
                    {ann.imageUrl &&
                    ann.imageUrl.trim() !== '' &&
                    !ann.imageUrl.startsWith('__D1_ANN_IMAGE_REF__:') ? (
                      <div className="rounded-2xl overflow-hidden border border-slate-200 bg-slate-50/70 shadow-2xs">
                        <div
                          onClick={() => setZoomedImage(ann.imageUrl || null)}
                          className="relative group/img bg-slate-100/80 max-h-96 flex items-center justify-center cursor-pointer border-b border-slate-200/80"
                        >
                          <img
                            src={ann.imageUrl}
                            alt={ann.title || 'صورة الإعلان'}
                            loading="lazy"
                            decoding="async"
                            className="max-h-96 w-full object-contain transition duration-300 group-hover/img:scale-[1.01]"
                          />
                          <div className="absolute bottom-2.5 left-2.5 px-2.5 py-1 rounded-xl bg-slate-900/75 backdrop-blur-xs text-white text-[11px] font-bold flex items-center gap-1.5 shadow-md">
                            <ZoomIn className="w-3.5 h-3.5 text-cyan-300" />
                            <span>تكبير الصورة</span>
                          </div>
                        </div>
                        {ann.content && ann.content.trim() !== '' && (
                          <p className="p-3.5 text-sm text-slate-700 leading-relaxed whitespace-pre-wrap font-medium">
                            {ann.content}
                          </p>
                        )}
                      </div>
                    ) : (
                      <p className="text-sm text-slate-700 leading-relaxed whitespace-pre-wrap font-medium bg-slate-50/70 p-3.5 rounded-2xl border border-slate-100">
                        {ann.content}
                      </p>
                    )}
                  </div>

                  {/* Reactions & Viewers Bar */}
                  <div className="pt-2 border-t border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-bold text-slate-500 text-[11px]">
                        تفاعلات الشباب والخدام:
                      </span>
                      <div className="flex items-center gap-1.5 flex-wrap">
                        {REACTION_EMOJIS.map((emoji) => {
                          const userIds = reactions[emoji] || [];
                          const count = userIds.length;
                          const myId = currentViewerMember?.id || currentUserName;
                          const isMine = Boolean(
                            myId &&
                              (userIds.includes(myId) ||
                                (currentUserName && userIds.includes(currentUserName)))
                          );

                          return (
                            <button
                              key={emoji}
                              type="button"
                              onClick={() => {
                                if (currentViewerMember?.id) {
                                  storageService.toggleAnnouncementReaction(
                                    ann.id,
                                    currentViewerMember.id,
                                    emoji
                                  );
                                  setAnnouncements(storageService.getAnnouncements());
                                } else {
                                  setInspectingAnnouncement(ann);
                                  setInspectorTab('reactions');
                                }
                              }}
                              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-xl border text-xs font-bold transition shadow-2xs cursor-pointer ${
                                isMine
                                  ? 'bg-blue-50 border-blue-300 ring-2 ring-blue-400/30'
                                  : count > 0
                                  ? 'bg-emerald-50 border-emerald-200 hover:bg-emerald-100'
                                  : 'bg-slate-50 border-slate-200 hover:bg-slate-100 opacity-75'
                              }`}
                              title={
                                currentViewerMember?.id
                                  ? 'انقر للتفاعل بهذا الإيموجي'
                                  : 'انقر لعرض المتفاعلين'
                              }
                            >
                              <span>{emoji}</span>
                              {count > 0 && (
                                <span className="font-mono text-slate-700 font-bold">
                                  {count}
                                </span>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="flex items-center gap-2 flex-wrap self-start sm:self-auto">
                      <button
                        type="button"
                        onClick={() => {
                          setInspectingAnnouncement(ann);
                          setInspectorTab('viewers');
                        }}
                        className="px-3 py-1.5 rounded-xl bg-indigo-50 hover:bg-indigo-100 text-indigo-900 border border-indigo-200 font-bold text-xs flex items-center gap-1.5 transition shadow-2xs cursor-pointer"
                        title="عرض كشف من شاهدوا الإعلان حتى لو لم يتفاعلوا"
                      >
                        <Eye className="w-3.5 h-3.5 text-indigo-600" />
                        <span>
                          من شاهد الإعلان ({(ann.viewers || []).length}) 👁️
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setInspectingAnnouncement(ann);
                          setInspectorTab('reactions');
                        }}
                        className="px-3 py-1.5 rounded-xl bg-blue-50 hover:bg-blue-100 text-blue-800 border border-blue-200 font-bold text-xs flex items-center gap-1.5 transition shadow-2xs cursor-pointer"
                        title="عرض كشف المتفاعلين بنظام الواتساب"
                      >
                        <span>من تفاعل معه ({totalReactions}) ❤️</span>
                      </button>
                    </div>
                  </div>

                  {/* Live Inline Display of Viewers ("من شاهد الإعلان") & Reactors ("من تفاعل معه") */}
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2 border-t border-slate-100 text-xs">
                    {/* 1. Viewers List */}
                    <div className="bg-indigo-50/50 border border-indigo-100 rounded-2xl p-3 space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="font-black text-indigo-950 flex items-center gap-1.5 text-[11px]">
                          <Eye className="w-3.5 h-3.5 text-indigo-600" />
                          <span>من شاهد الإعلان ({(ann.viewers || []).length}):</span>
                        </span>
                        {(ann.viewers || []).length > 0 && (
                          <button
                            type="button"
                            onClick={() => {
                              setInspectingAnnouncement(ann);
                              setInspectorTab('viewers');
                            }}
                            className="text-[10px] font-bold text-indigo-700 hover:underline cursor-pointer"
                          >
                            عرض التفاصيل
                          </button>
                        )}
                      </div>
                      {(ann.viewers || []).length === 0 ? (
                        <p className="text-[11px] text-slate-400">لم يشاهد أحد هذا الإعلان بعد.</p>
                      ) : (
                        <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
                          {(ann.viewers || []).map((v, vIdx) => {
                            const regMatch = registrants.find(r => r.id === v.memberId);
                            const displayName = regMatch?.fullName || v.memberName || 'عضو';
                            return (
                              <span
                                key={`${v.memberId}_${vIdx}`}
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-white border border-indigo-200 text-indigo-900 font-bold text-[11px] shadow-2xs"
                              >
                                <span>👁️</span>
                                <span>{displayName}</span>
                              </span>
                            );
                          })}
                        </div>
                      )}
                    </div>

                    {/* 2. Reactors List */}
                    <div className="bg-rose-50/50 border border-rose-100 rounded-2xl p-3 space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="font-black text-rose-950 flex items-center gap-1.5 text-[11px]">
                          <span>❤️</span>
                          <span>من تفاعل مع الإعلان ({totalReactions}):</span>
                        </span>
                        {totalReactions > 0 && (
                          <button
                            type="button"
                            onClick={() => {
                              setInspectingAnnouncement(ann);
                              setInspectorTab('reactions');
                            }}
                            className="text-[10px] font-bold text-rose-700 hover:underline cursor-pointer"
                          >
                            عرض التفاصيل
                          </button>
                        )}
                      </div>
                      {totalReactions === 0 ? (
                        <p className="text-[11px] text-slate-400">لا توجد تفاعلات على هذا الإعلان بعد.</p>
                      ) : (
                        <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
                          {Object.entries(reactions).flatMap(([emojiKey, memberIds]) =>
                            (memberIds || []).map((mId, rIdx) => {
                              const regMatch = registrants.find(
                                r => r.id === mId || r.fullName === mId || r.uniqueCode === mId
                              );
                              const viewerMatch = (ann.viewers || []).find(v => v.memberId === mId);
                              const displayName =
                                regMatch?.fullName || viewerMatch?.memberName || mId;
                              return (
                                <span
                                  key={`${emojiKey}_${mId}_${rIdx}`}
                                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-white border border-rose-200 text-slate-900 font-bold text-[11px] shadow-2xs"
                                >
                                  <span>{emojiKey}</span>
                                  <span>{displayName}</span>
                                </span>
                              );
                            })
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Viewers & Reactions Inspector Modal */}
      {inspectingAnnouncement &&
        (() => {
          const liveAnn =
            announcements.find((a) => a.id === inspectingAnnouncement.id) ||
            inspectingAnnouncement;
          const reactions = liveAnn.reactions || {};
          const viewers = liveAnn.viewers || [];
          const reactionEntries: { member: Registrant; emoji: string }[] = [];

          Object.entries(reactions).forEach(([emoji, ids]) => {
            if (Array.isArray(ids)) {
              ids.forEach((id) => {
                const foundMember =
                  registrants.find(
                    (r) =>
                      r.id === id || r.fullName === id || r.uniqueCode === id
                  ) ||
                  (() => {
                    const v = viewers.find(
                      (vw) => vw.memberId === id || vw.memberName === id
                    );
                    return {
                      id: String(id),
                      fullName: v?.memberName || String(id),
                      uniqueCode: '—',
                      phone: '',
                      whatsapp: '',
                      dob: '',
                      gender: v?.gender || 'male',
                      photoUrl: v?.photoUrl || '',
                      qrData: '',
                      registeredAt: '',
                      role: 'member' as UserRole,
                      status: 'active' as const,
                    };
                  })();
                reactionEntries.push({ member: foundMember, emoji });
              });
            }
          });

          const filteredReactions =
            selectedEmojiFilter === 'all'
              ? reactionEntries
              : reactionEntries.filter((e) => e.emoji === selectedEmojiFilter);

          return (
            <div className="fixed inset-0 z-50 bg-slate-900/70 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 animate-fadeIn overflow-y-auto">
              <div className="bg-white rounded-3xl max-w-lg w-full p-5 sm:p-6 shadow-2xl border border-slate-200 my-auto space-y-4">
                <div className="flex items-center justify-between pb-3 border-b border-slate-100">
                  <div className="flex items-center gap-2.5">
                    <div className="w-10 h-10 rounded-2xl bg-gradient-to-br from-indigo-500 to-blue-600 text-white flex items-center justify-center text-lg shadow-xs">
                      {inspectorTab === 'viewers' ? '👁️' : '❤️'}
                    </div>
                    <div>
                      <h3 className="text-base font-black text-slate-900 flex items-center gap-2">
                        <span>
                          {inspectorTab === 'viewers'
                            ? 'من شاهدوا الإعلان'
                            : 'تفاعلات الشباب على الإعلان'}
                        </span>
                        <span className="text-xs font-mono font-bold bg-indigo-100 text-indigo-800 px-2.5 py-0.5 rounded-full">
                          {inspectorTab === 'viewers'
                            ? `${viewers.length} مشاهدة`
                            : `${reactionEntries.length} تفاعل`}
                        </span>
                      </h3>
                      <p className="text-[11px] text-slate-500">
                        {inspectorTab === 'viewers'
                          ? 'كشف الأعضاء الذين فتحوا وشاهدوا الإعلان حتى لو لم يتفاعلوا'
                          : 'قائمة المخدومين المتفاعلين مع الإعلان بنظام الواتساب'}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setInspectingAnnouncement(null);
                      setSelectedEmojiFilter('all');
                    }}
                    className="p-1.5 rounded-xl hover:bg-slate-100 text-slate-400 hover:text-slate-700 transition"
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>

                {/* Tabs */}
                <div className="grid grid-cols-2 p-1 bg-slate-100 rounded-2xl gap-1">
                  <button
                    type="button"
                    onClick={() => setInspectorTab('reactions')}
                    className={`py-2 px-3 rounded-xl text-xs font-black transition flex items-center justify-center gap-1.5 cursor-pointer ${
                      inspectorTab === 'reactions'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <span>المتفاعلون ❤️</span>
                    <span className="text-[10px] bg-slate-200 px-2 py-0.2 rounded-full font-mono font-bold">
                      {reactionEntries.length}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setInspectorTab('viewers')}
                    className={`py-2 px-3 rounded-xl text-xs font-black transition flex items-center justify-center gap-1.5 cursor-pointer ${
                      inspectorTab === 'viewers'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <span>الشافوا الإعلان 👁️</span>
                    <span className="text-[10px] bg-slate-200 px-2 py-0.2 rounded-full font-mono font-bold">
                      {viewers.length}
                    </span>
                  </button>
                </div>

                {inspectorTab === 'reactions' ? (
                  <>
                    <div className="flex items-center gap-1.5 overflow-x-auto pb-1 border-b border-slate-100">
                      <button
                        type="button"
                        onClick={() => setSelectedEmojiFilter('all')}
                        className={`px-3 py-1.5 rounded-xl text-xs font-bold transition shrink-0 flex items-center gap-1.5 cursor-pointer ${
                          selectedEmojiFilter === 'all'
                            ? 'bg-slate-900 text-white shadow-xs'
                            : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                        }`}
                      >
                        <span>الكل</span>
                        <span className="font-mono text-[11px] font-black">
                          {reactionEntries.length}
                        </span>
                      </button>
                      {Object.entries(reactions).map(([emoji, arr]) => (
                        <button
                          key={emoji}
                          type="button"
                          onClick={() => setSelectedEmojiFilter(emoji)}
                          className={`px-3 py-1.5 rounded-xl text-xs font-bold transition shrink-0 flex items-center gap-1.5 cursor-pointer ${
                            selectedEmojiFilter === emoji
                              ? 'bg-emerald-600 text-white shadow-xs'
                              : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                          }`}
                        >
                          <span className="text-sm">{emoji}</span>
                          <span className="font-mono text-[11px] font-black">
                            {arr.length}
                          </span>
                        </button>
                      ))}
                    </div>

                    <div className="space-y-2 max-h-80 overflow-y-auto divide-y divide-slate-100">
                      {filteredReactions.length === 0 ? (
                        <div className="py-8 text-center text-slate-400 text-xs">
                          لا توجد تفاعلات في هذا القسم
                        </div>
                      ) : (
                        filteredReactions.map(({ member, emoji }, idx) => {
                          const shortName =
                            member.fullName
                              .trim()
                              .split(/\s+/)
                              .slice(0, 2)
                              .join(' ') || member.fullName;
                          return (
                            <div
                              key={`${member.id}_${emoji}_${idx}`}
                              className="pt-2.5 pb-2 flex items-center justify-between gap-3 text-right hover:bg-slate-50/80 px-2 rounded-2xl transition"
                            >
                              <div className="flex items-center gap-3 min-w-0">
                                <div className="relative shrink-0">
                                  <div className="w-12 h-12 rounded-full overflow-hidden bg-slate-100 border-2 border-emerald-500 shadow-xs flex items-center justify-center">
                                    {member.photoUrl &&
                                    member.photoUrl.trim() !== '' ? (
                                      <img
                                        src={member.photoUrl}
                                        alt={member.fullName}
                                        className="w-full h-full object-cover"
                                      />
                                    ) : (
                                      <span className="text-sm font-bold text-slate-400">
                                        {(member.fullName || '?').charAt(0)}
                                      </span>
                                    )}
                                  </div>
                                  <span className="absolute -bottom-1 -left-1 w-6 h-6 rounded-full bg-white shadow-md border border-slate-200 flex items-center justify-center text-xs">
                                    {emoji}
                                  </span>
                                </div>
                                <div className="truncate text-right">
                                  <h4 className="text-sm font-black text-slate-900 truncate">
                                    {shortName}
                                  </h4>
                                  <div className="text-[11px] text-slate-500 font-mono mt-0.5 flex items-center gap-2">
                                    <span>كود: {member.uniqueCode}</span>
                                    <span>•</span>
                                    <span dir="ltr">{member.phone}</span>
                                  </div>
                                </div>
                              </div>
                              <div className="shrink-0 flex items-center gap-1.5">
                                <span className="text-2xl">{emoji}</span>
                              </div>
                            </div>
                          );
                        })
                      )}
                    </div>
                  </>
                ) : (
                  <div className="space-y-2 max-h-80 overflow-y-auto divide-y divide-slate-100">
                    {viewers.length === 0 ? (
                      <div className="py-12 text-center text-slate-400 text-xs space-y-1">
                        <div className="text-2xl mb-1">👁️</div>
                        <p className="font-bold text-slate-600">
                          لا توجد مشاهدات مسجلة بعد لهذا الإعلان
                        </p>
                        <p className="text-[11px] text-slate-400">
                          ستظهر هنا أسماء وصور كل من يفتح الإعلان في حسابه.
                        </p>
                      </div>
                    ) : (
                      viewers.map((v, idx) => {
                        const reg = registrants.find(
                          (r) =>
                            r.id === v.memberId || r.fullName === v.memberName
                        );
                        const fullName =
                          reg?.fullName || v.memberName || 'مخدوم';
                        const shortName =
                          fullName.trim().split(/\s+/).slice(0, 2).join(' ') ||
                          fullName;
                        const photo = reg?.photoUrl || v.photoUrl;
                        const viewedTime = v.viewedAt
                          ? new Date(v.viewedAt).toLocaleTimeString('ar-EG', {
                              hour: '2-digit',
                              minute: '2-digit',
                            })
                          : '';
                        let reactedEmoji: string | null = null;
                        Object.entries(reactions).forEach(([em, arr]) => {
                          if (
                            Array.isArray(arr) &&
                            (arr.includes(v.memberId) ||
                              (v.memberName && arr.includes(v.memberName)))
                          ) {
                            reactedEmoji = em;
                          }
                        });

                        return (
                          <div
                            key={`${v.memberId}_${idx}`}
                            className="pt-2.5 pb-2 flex items-center justify-between gap-3 text-right hover:bg-slate-50/80 px-2 rounded-2xl transition"
                          >
                            <div className="flex items-center gap-3 min-w-0">
                              <div className="relative shrink-0">
                                <div className="w-12 h-12 rounded-full overflow-hidden bg-slate-100 border-2 border-indigo-400 shadow-xs flex items-center justify-center">
                                  {photo && photo.trim() !== '' ? (
                                    <img
                                      src={photo}
                                      alt=""
                                      className="w-full h-full object-cover"
                                    />
                                  ) : (
                                    <span className="text-sm font-bold text-slate-400">
                                      {(fullName || '?').charAt(0)}
                                    </span>
                                  )}
                                </div>
                                {reactedEmoji && (
                                  <span className="absolute -bottom-1 -left-1 w-6 h-6 rounded-full bg-white shadow-md border border-slate-200 flex items-center justify-center text-xs">
                                    {reactedEmoji}
                                  </span>
                                )}
                              </div>
                              <div className="truncate text-right">
                                <h4 className="text-sm font-black text-slate-900 truncate">
                                  {shortName}
                                </h4>
                                <div className="text-[11px] text-slate-500 font-mono mt-0.5 flex items-center gap-2">
                                  <span>كود: {reg?.uniqueCode || '—'}</span>
                                  {viewedTime && (
                                    <>
                                      <span>•</span>
                                      <span>شاهد: {viewedTime}</span>
                                    </>
                                  )}
                                </div>
                              </div>
                            </div>
                            <div className="shrink-0">
                              {reactedEmoji ? (
                                <span className="px-2.5 py-1 rounded-xl bg-emerald-50 text-emerald-800 text-xs font-bold border border-emerald-200 flex items-center gap-1">
                                  <span>متفاعل</span>
                                  <span>{reactedEmoji}</span>
                                </span>
                              ) : (
                                <span className="px-2.5 py-1 rounded-xl bg-slate-100 text-slate-600 text-xs font-bold border border-slate-200 flex items-center gap-1">
                                  <Eye className="w-3.5 h-3.5 text-slate-400" />
                                  <span>شاهد فقط</span>
                                </span>
                              )}
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                )}

                <div className="pt-2 border-t border-slate-100 flex items-center justify-between">
                  <span className="text-xs text-slate-500 font-bold">
                    {inspectorTab === 'viewers'
                      ? `إجمالي المشاهدات: ${viewers.length}`
                      : `إجمالي المتفاعلين: ${reactionEntries.length}`}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setInspectingAnnouncement(null);
                      setSelectedEmojiFilter('all');
                    }}
                    className="px-5 py-2.5 rounded-2xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold shadow-md transition cursor-pointer"
                  >
                    إغلاق
                  </button>
                </div>
              </div>
            </div>
          );
        })()}

      {/* Zoomed Image Lightbox */}
      {zoomedImage && (
        <div
          onClick={() => setZoomedImage(null)}
          className="fixed inset-0 z-50 bg-slate-950/90 backdrop-blur-md flex items-center justify-center p-4 animate-fadeIn cursor-zoom-out"
        >
          <button
            type="button"
            onClick={() => setZoomedImage(null)}
            className="fixed top-5 left-5 w-10 h-10 rounded-full bg-white/15 hover:bg-white/25 text-white flex items-center justify-center transition cursor-pointer"
          >
            <X className="w-6 h-6" />
          </button>
          <img
            src={zoomedImage}
            alt="صورة الإعلان مكبرة"
            onClick={(e) => e.stopPropagation()}
            className="max-w-full max-h-[90vh] object-contain rounded-2xl shadow-2xl border border-white/15 cursor-default"
          />
        </div>
      )}
    </div>
  );
};

export default AnnouncementsDashboard;
