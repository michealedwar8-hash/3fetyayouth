export const LOCAL_WHATSAPP_BASE_URL = 'http://localhost:3001';
const FALLBACK_LOCAL_WHATSAPP_BASE_URL = 'http://127.0.0.1:3001';
const CACHED_WA_SETTINGS_STORAGE_KEY = 'three_youths_local_wa_settings_v1';

export interface LocalWhatsAppSettings {
  meetingName: string;
  meetingPhone: string;
  countryCode: string;
}

export interface LocalWhatsAppProgress {
  total: number;
  sent: number;
  failed: number;
  skipped: number;
  remaining: number;
  inCooldown: boolean;
  cooldownSecondsLeft: number;
  currentUserName?: string;
  canResume: boolean;
  batchSize?: number;
}

export interface LocalWhatsAppStatus {
  connected: boolean;
  isSending: boolean;
  settings: LocalWhatsAppSettings;
  connectedAccountPhone?: string;
  connectedAccountName?: string;
  supportsMediaCaption?: boolean;
  antiBanEnabled?: boolean;
  progress?: LocalWhatsAppProgress;
}

export interface LocalWhatsAppBulkUser {
  name: string;
  phone: string;
}

export interface LocalWhatsAppBulkPayload {
  users: LocalWhatsAppBulkUser[];
  template: string;
  countryCode: string;
  sendContactCard?: boolean;
  imageUrl?: string;
  imageBase64?: string;
  imageMimeType?: string;
  imageFilename?: string;
  jpegThumbnail?: string;
  imageWidth?: number;
  imageHeight?: number;
  compressImageForBudget?: (maxDataUrlChars: number) => Promise<string>;
}

export interface LocalWhatsAppChangeNumberPayload {
  meetingName: string;
  meetingPhone: string;
  countryCode: string;
  resetContacts: boolean;
}

export interface LocalWhatsAppResult<T = unknown> {
  ok: boolean;
  status?: number;
  unreachable?: boolean;
  error?: string;
  data?: T;
  usedSizeFallback?: boolean;
  mediaAcknowledged?: boolean;
}

let activeBaseUrl = LOCAL_WHATSAPP_BASE_URL;

function getUnreachableServerMessage(): string {
  const isHttpsPage =
    typeof window !== 'undefined' && window.location?.protocol === 'https:';
  if (isHttpsPage) {
    return 'تعذر الاتصال بخادم الواتساب المحلي (http://localhost:3001). تأكد من تشغيل الخادم على جهاز اللابتوب، وتفعيل CORS والسماح بالوصول للشبكة المحلية (Private Network Access) في المتصفح إذا طُلب ذلك.';
  }
  return 'تعذر الاتصال بخادم الواتساب المحلي (http://localhost:3001). يرجى التأكد من تشغيل خادم الواتساب على جهاز اللابتوب ثم إعادة المحاولة.';
}

/**
 * Unifies all existing name placeholders used across site templates
 * ([الاسم الأول], [الاسم الاول], [الاسم], {first_name}, {NAME}, فلان)
 * into the exact `{name}` token expected by the local WhatsApp server.
 */
export function normalizeTemplateForWhatsAppServer(templateText: string): string {
  return String(templateText || '')
    .replace(/\[الاسم الأول\]/g, '{name}')
    .replace(/\[الاسم الاول\]/g, '{name}')
    .replace(/\[الاسم\]/g, '{name}')
    .replace(/\{first_name\}/gi, '{name}')
    .replace(/\{name\}/gi, '{name}')
    .replace(/(^|[\s،,.!؟:])فلان(?=$|[\s،,.!؟:])/g, '$1{name}');
}

function asRecord(val: unknown): Record<string, unknown> | null {
  if (val && typeof val === 'object' && !Array.isArray(val)) {
    return val as Record<string, unknown>;
  }
  return null;
}

function pickFirstString(...candidates: unknown[]): string {
  for (let i = 0; i < candidates.length; i++) {
    const val = candidates[i];
    if (typeof val === 'string') {
      const trimmed = val.trim();
      if (trimmed.length > 0) return trimmed;
    } else if (typeof val === 'number' && Number.isFinite(val)) {
      return String(val);
    }
  }
  return '';
}

/**
 * Extracts a clean phone string from plain phone numbers OR WhatsApp JIDs
 * (e.g. "249912345678:14@s.whatsapp.net" or "249912345678@c.us" -> "249912345678").
 */
function normalizeWhatsAppPhoneCandidate(raw: unknown): string {
  const str = pickFirstString(raw);
  if (!str) return '';
  const withoutDomain = str.includes('@') ? str.split('@')[0] : str;
  const withoutDevice = withoutDomain.includes(':')
    ? withoutDomain.split(':')[0]
    : withoutDomain;
  const cleaned = withoutDevice.trim();
  const digits = cleaned.replace(/\D/g, '');
  if (digits.length < 6) return '';
  return cleaned.startsWith('+') ? `+${digits}` : digits;
}

function readCachedSettings(): LocalWhatsAppSettings {
  try {
    if (typeof localStorage === 'undefined') {
      return { meetingName: '', meetingPhone: '', countryCode: '249' };
    }
    const raw = localStorage.getItem(CACHED_WA_SETTINGS_STORAGE_KEY);
    if (!raw) return { meetingName: '', meetingPhone: '', countryCode: '249' };
    const parsed = JSON.parse(raw) as Partial<LocalWhatsAppSettings>;
    return {
      meetingName: String(parsed?.meetingName || '').trim(),
      meetingPhone: String(parsed?.meetingPhone || '').trim(),
      countryCode: String(parsed?.countryCode || '249').trim() || '249',
    };
  } catch {
    return { meetingName: '', meetingPhone: '', countryCode: '249' };
  }
}

function writeCachedSettings(next: Partial<LocalWhatsAppSettings>): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const prev = readCachedSettings();
    const merged: LocalWhatsAppSettings = {
      meetingName:
        next.meetingName !== undefined && next.meetingName.trim()
          ? next.meetingName.trim()
          : prev.meetingName,
      meetingPhone:
        next.meetingPhone !== undefined && next.meetingPhone.trim()
          ? next.meetingPhone.trim()
          : prev.meetingPhone,
      countryCode:
        next.countryCode !== undefined && next.countryCode.trim()
          ? next.countryCode.trim()
          : prev.countryCode || '249',
    };
    localStorage.setItem(CACHED_WA_SETTINGS_STORAGE_KEY, JSON.stringify(merged));
  } catch {}
}

async function fetchFromBase<T>(
  baseUrl: string,
  path: string,
  options: RequestInit,
  timeoutMs: number
): Promise<LocalWhatsAppResult<T>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const fetchOptions: RequestInit = {
      ...options,
      cache: 'no-store',
      signal: controller.signal,
    };

    if (options.body || options.headers) {
      fetchOptions.headers = {
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...(options.headers || {}),
      };
    }

    const res = await fetch(`${baseUrl}${path}`, fetchOptions);
    const rawText = await res.text().catch(() => '');
    let parsed: Record<string, unknown> | null = null;
    if (rawText) {
      try {
        parsed = JSON.parse(rawText);
      } catch {
        parsed = null;
      }
    }

    if (!res.ok) {
      const serverErr =
        (parsed && typeof parsed.error === 'string' && parsed.error) ||
        (parsed && typeof parsed.message === 'string' && parsed.message) ||
        `فشل الطلب من خادم الواتساب المحلي (رمز الخطأ: ${res.status}).`;
      return { ok: false, status: res.status, unreachable: false, error: serverErr, data: parsed as T };
    }

    return { ok: true, status: res.status, data: (parsed ?? {}) as T };
  } catch {
    return {
      ok: false,
      unreachable: true,
      error: getUnreachableServerMessage(),
    };
  } finally {
    clearTimeout(timer);
  }
}

async function requestLocalServer<T>(
  path: string,
  options: RequestInit = {},
  timeoutMs = 8000
): Promise<LocalWhatsAppResult<T>> {
  const primary = activeBaseUrl;
  const secondary =
    primary === LOCAL_WHATSAPP_BASE_URL
      ? FALLBACK_LOCAL_WHATSAPP_BASE_URL
      : LOCAL_WHATSAPP_BASE_URL;

  const firstRes = await fetchFromBase<T>(primary, path, options, timeoutMs);
  if (firstRes.ok || !firstRes.unreachable) {
    return firstRes;
  }

  // Fallback between localhost and 127.0.0.1 (fixes Windows IPv6 ::1 vs IPv4 127.0.0.1 mismatch)
  const fallbackRes = await fetchFromBase<T>(
    secondary,
    path,
    options,
    Math.min(timeoutMs, 4000)
  );
  if (fallbackRes.ok || !fallbackRes.unreachable) {
    activeBaseUrl = secondary;
    return fallbackRes;
  }

  return firstRes;
}

function extractStatusAndSettings(rawPayload: unknown): {
  connected: boolean;
  isSending: boolean;
  meetingName: string;
  meetingPhone: string;
  countryCode: string;
  connectedAccountPhone: string;
  connectedAccountName: string;
  supportsMediaCaption?: boolean;
  antiBanEnabled?: boolean;
  progress?: LocalWhatsAppProgress;
} {
  const outer = asRecord(rawPayload) || {};
  const innerData = asRecord(outer.data);
  const root = innerData || outer;

  const settingsObj =
    asRecord(root.settings) ||
    asRecord(root.config) ||
    asRecord(root.meeting) ||
    asRecord(outer.settings) ||
    {};

  const clientInfoObj = asRecord(asRecord(root.client)?.info) || {};
  const userObj =
    asRecord(root.user) ||
    asRecord(root.me) ||
    asRecord(root.account) ||
    asRecord(root.clientInfo) ||
    asRecord(root.info) ||
    asRecord(root.session) ||
    asRecord(outer.user) ||
    asRecord(outer.info) ||
    clientInfoObj;

  const widObj =
    asRecord(userObj.wid) ||
    asRecord(userObj.me) ||
    asRecord(clientInfoObj.wid) ||
    asRecord(clientInfoObj.me) ||
    asRecord(root.wid) ||
    {};

  const connectedAccountPhone = normalizeWhatsAppPhoneCandidate(
    pickFirstString(
      root.connectedPhone,
      root.connectedNumber,
      root.whatsappPhone,
      root.whatsappNumber,
      root.phoneNumber,
      root.phone_number,
      root.myNumber,
      root.botNumber,
      userObj.phone,
      userObj.phoneNumber,
      userObj.number,
      widObj.user,
      widObj._serialized,
      userObj.id,
      userObj.jid,
      root.jid,
      root.phone,
      root.number
    )
  );

  const connectedAccountName = pickFirstString(
    userObj.name,
    userObj.pushname,
    userObj.pushName,
    userObj.verifiedName,
    userObj.notify,
    clientInfoObj.pushname,
    clientInfoObj.pushName,
    root.pushname,
    root.pushName,
    root.accountName,
    root.userName
  );

  const rawSettingsPhone = normalizeWhatsAppPhoneCandidate(
    pickFirstString(
      settingsObj.meetingPhone,
      settingsObj.meeting_phone,
      settingsObj.phone,
      settingsObj.phoneNumber,
      settingsObj.number,
      settingsObj.whatsappPhone,
      settingsObj.whatsappNumber,
      root.meetingPhone,
      root.meeting_phone
    )
  );

  const rawSettingsName = pickFirstString(
    settingsObj.meetingName,
    settingsObj.meeting_name,
    settingsObj.name,
    settingsObj.title,
    root.meetingName,
    root.meeting_name
  );

  const countryCode =
    pickFirstString(
      settingsObj.countryCode,
      settingsObj.country_code,
      settingsObj.defaultCountryCode,
      root.countryCode,
      root.country_code
    ).replace(/\D/g, '') || '';

  const statusText = pickFirstString(
    root.status,
    root.state,
    root.connectionState,
    outer.status
  ).toLowerCase();

  let connected = false;
  if (typeof root.connected === 'boolean') {
    connected = root.connected;
  } else if (typeof root.isConnected === 'boolean') {
    connected = root.isConnected;
  } else if (typeof root.ready === 'boolean') {
    connected = root.ready;
  } else if (typeof root.isReady === 'boolean') {
    connected = root.isReady;
  } else if (typeof root.authenticated === 'boolean') {
    connected = root.authenticated;
  } else if (
    statusText === 'connected' ||
    statusText === 'ready' ||
    statusText === 'open' ||
    statusText === 'authenticated'
  ) {
    connected = true;
  } else if (connectedAccountPhone) {
    connected = true;
  }

  const isSending = Boolean(
    root.isSending ?? root.sending ?? root.busy ?? root.inProgress ?? false
  );

  const supportsMediaRaw =
    root.supportsMediaCaption ??
    root.supportsMedia ??
    root.supportsImages ??
    root.mediaSupported;
  const supportsMediaCaption =
    typeof supportsMediaRaw === 'boolean' ? supportsMediaRaw : undefined;

  const antiBanEnabled =
    typeof root.antiBanEnabled === 'boolean' ? root.antiBanEnabled : undefined;

  const rawProgress = asRecord(root.progress);
  let progress: LocalWhatsAppProgress | undefined;
  if (rawProgress) {
    const total = Number(rawProgress.total) || 0;
    const sent = Number(rawProgress.sent) || 0;
    const failed = Number(rawProgress.failed) || 0;
    const skipped = Number(rawProgress.skipped) || 0;
    const remaining = Math.max(0, Number(rawProgress.remaining) || 0);
    if (total > 0 || remaining > 0 || isSending) {
      progress = {
        total,
        sent,
        failed,
        skipped,
        remaining,
        inCooldown: Boolean(rawProgress.inCooldown),
        cooldownSecondsLeft: Math.max(0, Math.round(Number(rawProgress.cooldownSecondsLeft) || 0)),
        currentUserName:
          typeof rawProgress.currentUserName === 'string' && rawProgress.currentUserName.trim()
            ? rawProgress.currentUserName.trim()
            : undefined,
        canResume: Boolean(rawProgress.canResume),
        batchSize: Number(rawProgress.batchSize) || undefined,
      };
    }
  }

  return {
    connected,
    isSending,
    meetingName: rawSettingsName || connectedAccountName,
    meetingPhone: rawSettingsPhone || connectedAccountPhone,
    countryCode,
    connectedAccountPhone,
    connectedAccountName,
    supportsMediaCaption,
    antiBanEnabled,
    progress,
  };
}

export const localWhatsAppService = {
  getCachedSettings(): LocalWhatsAppSettings {
    return readCachedSettings();
  },

  async getStatus(): Promise<LocalWhatsAppResult<LocalWhatsAppStatus>> {
    const res = await requestLocalServer<Record<string, unknown>>(
      '/status',
      { method: 'GET' },
      5000
    );
    if (!res.ok || !res.data) {
      return {
        ok: false,
        unreachable: res.unreachable,
        error: res.error || getUnreachableServerMessage(),
      };
    }

    const parsed = extractStatusAndSettings(res.data);
    let meetingName = parsed.meetingName;
    let meetingPhone = parsed.meetingPhone;
    let countryCode = parsed.countryCode;

    // Secondary fallback: if /status succeeded but did not return meetingName or meetingPhone,
    // silently check GET /settings (in case the local server serves settings on /settings).
    if (!meetingName || !meetingPhone) {
      const settingsRes = await fetchFromBase<Record<string, unknown>>(
        activeBaseUrl,
        '/settings',
        { method: 'GET' },
        2500
      );
      if (settingsRes.ok && settingsRes.data) {
        const extra = extractStatusAndSettings({ settings: settingsRes.data, ...settingsRes.data });
        if (!meetingName && extra.meetingName) meetingName = extra.meetingName;
        if (!meetingPhone && extra.meetingPhone) meetingPhone = extra.meetingPhone;
        if (!countryCode && extra.countryCode) countryCode = extra.countryCode;
      }
    }

    const cached = readCachedSettings();
    const resolvedSettings: LocalWhatsAppSettings = {
      meetingName: meetingName || cached.meetingName || '',
      meetingPhone: meetingPhone || cached.meetingPhone || '',
      countryCode: countryCode || cached.countryCode || '249',
    };

    if (meetingName || meetingPhone || countryCode) {
      writeCachedSettings({
        meetingName: meetingName || undefined,
        meetingPhone: meetingPhone || undefined,
        countryCode: countryCode || undefined,
      });
    }

    return {
      ok: true,
      data: {
        connected: parsed.connected,
        isSending: parsed.isSending,
        settings: resolvedSettings,
        connectedAccountPhone: parsed.connectedAccountPhone || undefined,
        connectedAccountName: parsed.connectedAccountName || undefined,
        supportsMediaCaption: parsed.supportsMediaCaption,
        antiBanEnabled: parsed.antiBanEnabled,
        progress: parsed.progress,
      },
    };
  },

  async sendBulk(
    payload: LocalWhatsAppBulkPayload
  ): Promise<LocalWhatsAppResult<Record<string, unknown>>> {
    const normalizedTemplate = normalizeTemplateForWhatsAppServer(payload.template).trim();
    const cleanUsers = (payload.users || [])
      .map((u) => ({
        name: String(u.name || '').trim(),
        phone: String(u.phone || '').trim(),
      }))
      .filter((u) => u.name.length > 0 && u.phone.length > 0);

    const countryCode = String(payload.countryCode || '249').trim() || '249';
    const rawImage = String(payload.imageUrl || '').trim();

    const utf8ByteLength = (str: string): number => {
      try {
        if (typeof TextEncoder !== 'undefined') {
          return new TextEncoder().encode(str).length;
        }
      } catch {}
      return str.length * 2;
    };

    const basePayload: Record<string, unknown> = {
      users: cleanUsers,
      template: normalizedTemplate,
      countryCode,
      ...(typeof payload.sendContactCard === 'boolean'
        ? { sendContactCard: payload.sendContactCard }
        : {}),
    };

    const buildBodyWithImage = (
      imgStr: string,
      includeMediaMirror: boolean
    ): Record<string, unknown> => {
      if (!imgStr) return basePayload;

      const cleanThumb = payload.jpegThumbnail
        ? String(payload.jpegThumbnail)
            .trim()
            .replace(/^data:[^;]+;base64,/i, '')
            .replace(/\s+/g, '')
        : '';
      const validWidth =
        typeof payload.imageWidth === 'number' && payload.imageWidth > 0
          ? Math.round(payload.imageWidth)
          : undefined;
      const validHeight =
        typeof payload.imageHeight === 'number' && payload.imageHeight > 0
          ? Math.round(payload.imageHeight)
          : undefined;

      const dataUrlMatch = /^data:([^;]+);base64,(.+)$/i.exec(imgStr);
      if (dataUrlMatch) {
        const mimeType = payload.imageMimeType || dataUrlMatch[1] || 'image/jpeg';
        const base64Body = dataUrlMatch[2];
        const ext = mimeType.includes('png')
          ? 'png'
          : mimeType.includes('webp')
          ? 'webp'
          : 'jpg';
        const filename = payload.imageFilename || `announcement.${ext}`;

        return {
          ...basePayload,
          sendMode: 'media_caption',
          sendAsCaption: true,
          singleMessage: true,
          image: imgStr,
          imageMimeType: mimeType,
          imageFilename: filename,
          ...(cleanThumb ? { jpegThumbnail: cleanThumb } : {}),
          ...(validWidth ? { width: validWidth } : {}),
          ...(validHeight ? { height: validHeight } : {}),
          caption: normalizedTemplate,
          mediaCaption: normalizedTemplate,
          media: {
            type: 'image',
            ...(includeMediaMirror ? { data: base64Body } : {}),
            mimetype: mimeType,
            filename,
            ...(cleanThumb ? { jpegThumbnail: cleanThumb } : {}),
            ...(validWidth ? { width: validWidth } : {}),
            ...(validHeight ? { height: validHeight } : {}),
            caption: normalizedTemplate,
            mediaCaption: normalizedTemplate,
            sendAsCaption: true,
          },
        };
      }

      if (/^https?:\/\//i.test(imgStr)) {
        const mimeType = payload.imageMimeType || 'image/jpeg';
        const filename = payload.imageFilename || 'announcement.jpg';
        return {
          ...basePayload,
          sendMode: 'media_caption',
          sendAsCaption: true,
          singleMessage: true,
          image: imgStr,
          imageUrl: imgStr,
          imageMimeType: mimeType,
          imageFilename: filename,
          ...(cleanThumb ? { jpegThumbnail: cleanThumb } : {}),
          ...(validWidth ? { width: validWidth } : {}),
          ...(validHeight ? { height: validHeight } : {}),
          caption: normalizedTemplate,
          mediaCaption: normalizedTemplate,
          media: {
            type: 'image',
            url: imgStr,
            mimetype: mimeType,
            filename,
            ...(cleanThumb ? { jpegThumbnail: cleanThumb } : {}),
            ...(validWidth ? { width: validWidth } : {}),
            ...(validHeight ? { height: validHeight } : {}),
            caption: normalizedTemplate,
            mediaCaption: normalizedTemplate,
            sendAsCaption: true,
          },
        };
      }

      return basePayload;
    };

    if (!rawImage) {
      return requestLocalServer<Record<string, unknown>>(
        '/send-bulk',
        {
          method: 'POST',
          body: JSON.stringify(basePayload),
        },
        15000
      );
    }

    // Attempt 1 sends the 100% ORIGINAL FULL-QUALITY image AS-IS (zero compression, zero resize,
    // single copy in `image` with NO duplicate base64 copy -> 50% less RAM, instant localhost transfer,
    // zero lag for any number of recipients, supporting original images up to ~17MB inside the
    // laptop server's 25mb Express JSON limit).
    // Only if the local server rejects with HTTP 413 does it step down automatically.
    const isDataUrl = /^data:image\//i.test(rawImage);
    const overheadMetaBytes = utf8ByteLength(
      JSON.stringify({
        ...basePayload,
        sendMode: 'media_caption',
        sendAsCaption: true,
        singleMessage: true,
        imageMimeType: 'image/jpeg',
        imageFilename: 'announcement.jpg',
        caption: normalizedTemplate,
        mediaCaption: normalizedTemplate,
        media: {
          type: 'image',
          mimetype: 'image/jpeg',
          filename: 'announcement.jpg',
          caption: normalizedTemplate,
          mediaCaption: normalizedTemplate,
          sendAsCaption: true,
        },
      })
    );

    const attemptSpecs: Array<{
      totalLimitBytes: number;
      preferMediaMirror: boolean;
      isFallback: boolean;
    }> = [
      { totalLimitBytes: 23_000_000, preferMediaMirror: false, isFallback: false },
      { totalLimitBytes: 4_500_000, preferMediaMirror: false, isFallback: true },
      { totalLimitBytes: 950_000, preferMediaMirror: false, isFallback: true },
      { totalLimitBytes: 94_000, preferMediaMirror: false, isFallback: true },
    ];

    let lastResult: LocalWhatsAppResult<Record<string, unknown>> = {
      ok: false,
      error: 'تعذر إرسال الرسالة مع الصورة إلى خادم الواتساب المحلي.',
    };

    for (let i = 0; i < attemptSpecs.length; i++) {
      const spec = attemptSpecs[i];
      const remainingBytes = spec.totalLimitBytes - overheadMetaBytes - 1024;
      if (remainingBytes < 6_000 && i < attemptSpecs.length - 1) {
        continue;
      }

      const maxCharsPerCopy = Math.max(6_000, remainingBytes);
      let candidateImage = rawImage;

      // Never touch or re-compress the original image if it already fits within the server limit!
      if (isDataUrl && candidateImage.length > maxCharsPerCopy && payload.compressImageForBudget) {
        try {
          candidateImage = await payload.compressImageForBudget(maxCharsPerCopy);
        } catch {
          // keep current candidate
        }
      }

      // Include media.data mirror only for tiny legacy images (<350KB) to save 50% RAM on full-HD originals
      const useMirror =
        spec.preferMediaMirror &&
        candidateImage.length < 350_000 &&
        remainingBytes >= candidateImage.length * 2 + 2048;

      let bodyObj = buildBodyWithImage(candidateImage, useMirror);
      let bodyStr = JSON.stringify(bodyObj);

      if (
        isDataUrl &&
        utf8ByteLength(bodyStr) > spec.totalLimitBytes &&
        payload.compressImageForBudget
      ) {
        const strictChars = Math.max(5_000, spec.totalLimitBytes - overheadMetaBytes - 1500);
        try {
          candidateImage = await payload.compressImageForBudget(strictChars);
          bodyObj = buildBodyWithImage(candidateImage, false);
          bodyStr = JSON.stringify(bodyObj);
        } catch {}
      }

      const res = await requestLocalServer<Record<string, unknown>>(
        '/send-bulk',
        {
          method: 'POST',
          body: bodyStr,
        },
        60000
      );

      if (res.ok) {
        const d = asRecord(res.data) || {};
        const mediaAck = Boolean(
          d.hasImage === true ||
            d.withImage === true ||
            d.mediaSent === true ||
            d.supportsMediaCaption === true ||
            d.sendMode === 'media_caption' ||
            d.mode === 'media_caption'
        );
        return {
          ...res,
          usedSizeFallback: spec.isFallback,
          mediaAcknowledged: mediaAck,
        };
      }

      if (res.unreachable || res.status !== 413) {
        return res;
      }
      lastResult = res;
    }

    return {
      ...lastResult,
      error:
        'رفض خادم الواتساب المحلي حجم الطلب (رمز الخطأ: 413). يجب إضافة express.json({ limit: "25mb" }) ودعم إرسال الصورة كـ Media Caption في ملف خادم الواتساب المحلي على جهاز اللابتوب.',
    };
  },

  async stopBulk(
    clearPending = false
  ): Promise<LocalWhatsAppResult<Record<string, unknown>>> {
    return requestLocalServer<Record<string, unknown>>(
      '/stop-bulk',
      {
        method: 'POST',
        body: JSON.stringify({ clearPending: Boolean(clearPending) }),
      },
      10000
    );
  },

  async resumeBulk(): Promise<LocalWhatsAppResult<Record<string, unknown>>> {
    return requestLocalServer<Record<string, unknown>>(
      '/resume-bulk',
      {
        method: 'POST',
        body: JSON.stringify({}),
      },
      15000
    );
  },

  async updateSettings(
    settings: LocalWhatsAppSettings
  ): Promise<LocalWhatsAppResult<Record<string, unknown>>> {
    const cleanSettings: LocalWhatsAppSettings = {
      meetingName: String(settings.meetingName || '').trim(),
      meetingPhone: String(settings.meetingPhone || '').trim(),
      countryCode: String(settings.countryCode || '249').trim() || '249',
    };

    const res = await requestLocalServer<Record<string, unknown>>(
      '/settings',
      {
        method: 'POST',
        body: JSON.stringify(cleanSettings),
      },
      10000
    );

    if (res.ok) {
      writeCachedSettings(cleanSettings);
    }

    return res;
  },

  async changeNumber(
    payload: LocalWhatsAppChangeNumberPayload
  ): Promise<LocalWhatsAppResult<Record<string, unknown>>> {
    const cleanPayload: LocalWhatsAppChangeNumberPayload = {
      meetingName: String(payload.meetingName || '').trim(),
      meetingPhone: String(payload.meetingPhone || '').trim(),
      countryCode: String(payload.countryCode || '249').trim() || '249',
      resetContacts: Boolean(payload.resetContacts),
    };

    const res = await requestLocalServer<Record<string, unknown>>(
      '/change-number',
      {
        method: 'POST',
        body: JSON.stringify(cleanPayload),
      },
      15000
    );

    if (res.ok) {
      writeCachedSettings({
        meetingName: cleanPayload.meetingName,
        meetingPhone: cleanPayload.meetingPhone,
        countryCode: cleanPayload.countryCode,
      });
    }

    return res;
  },
};
