import React, { useEffect, useMemo, useState } from 'react';
import { MessageCircle, Briefcase, Copy, ExternalLink, X, Check, Globe } from 'lucide-react';

interface WhatsAppSelectorModalProps {
  isOpen: boolean;
  onClose: () => void;
  phoneNumber: string;
  recipientName?: string;
  defaultMessage?: string;
}

export function normalizeWhatsAppDigits(rawPhone: string): string {
  let digits = (rawPhone || '').replace(/\D/g, '');
  if (digits.startsWith('00')) {
    digits = digits.substring(2);
  } else if (digits.startsWith('0')) {
    // Egypt mobile (11 digits starting with 01)
    if (digits.length === 11 && digits.startsWith('01')) {
      digits = '20' + digits.substring(1);
    } else if (digits.length === 10 && (digits.startsWith('09') || digits.startsWith('01'))) {
      // Sudan mobile (10 digits starting with 09 or 01)
      digits = '249' + digits.substring(1);
    }
  }
  return digits;
}

function detectClientPlatform(): 'android' | 'ios' | 'desktop' {
  if (typeof navigator === 'undefined') return 'desktop';
  const ua = navigator.userAgent || '';
  if (/android/i.test(ua)) return 'android';
  if (
    /iPad|iPhone|iPod/i.test(ua) ||
    (navigator.platform === 'MacIntel' && (navigator.maxTouchPoints || 0) > 1)
  ) {
    return 'ios';
  }
  return 'desktop';
}

export function buildWhatsAppUrls(phoneNumber: string, message?: string) {
  const digits = normalizeWhatsAppDigits(phoneNumber);
  const encodedMsg = encodeURIComponent(message || '');
  const query = digits
    ? `phone=${digits}${encodedMsg ? `&text=${encodedMsg}` : ''}`
    : encodedMsg
    ? `text=${encodedMsg}`
    : '';

  const universalWaUrl = digits
    ? `https://wa.me/${digits}${encodedMsg ? `?text=${encodedMsg}` : ''}`
    : `https://wa.me/${encodedMsg ? `?text=${encodedMsg}` : ''}`;

  const apiWaUrl = `https://api.whatsapp.com/send${query ? `?${query}` : ''}`;
  const encodedFallback = encodeURIComponent(universalWaUrl);

  const platform = detectClientPlatform();

  // Official WhatsApp (Consumer)
  const officialUrl =
    platform === 'android'
      ? `intent://send${query ? `?${query}` : ''}#Intent;scheme=whatsapp;package=com.whatsapp;S.browser_fallback_url=${encodedFallback};end`
      : platform === 'ios'
      ? `whatsapp://send${query ? `?${query}` : ''}`
      : apiWaUrl;

  // WhatsApp Business
  const businessUrl =
    platform === 'android'
      ? `intent://send${query ? `?${query}` : ''}#Intent;scheme=whatsapp;package=com.whatsapp.w4b;S.browser_fallback_url=${encodedFallback};end`
      : platform === 'ios'
      ? `whatsapp-smb://send${query ? `?${query}` : ''}`
      : apiWaUrl;

  return {
    digits,
    platform,
    officialUrl,
    businessUrl,
    universalWaUrl,
    apiWaUrl,
    isMobile: platform === 'android' || platform === 'ios',
  };
}

export const WhatsAppSelectorModal: React.FC<WhatsAppSelectorModalProps> = ({
  isOpen,
  onClose,
  phoneNumber,
  recipientName,
  defaultMessage
}) => {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  const resolvedMessage = defaultMessage || `سلام ونعمة يا ${recipientName || 'حبيبي'} 🕊️❤️`;

  const links = useMemo(
    () => buildWhatsAppUrls(phoneNumber, resolvedMessage),
    [phoneNumber, resolvedMessage]
  );

  if (!isOpen) return null;

  const handleCopyPhone = () => {
    const valueToCopy = phoneNumber || links.digits;
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(valueToCopy).catch(() => {});
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2500);
  };

  // Defer close slightly on mobile so browsers finish dispatching custom URL schemes / intents
  const handleAppLaunchClick = () => {
    window.setTimeout(() => {
      onClose();
    }, links.isMobile ? 350 : 120);
  };

  return (
    <div
      className="fixed inset-0 z-[120] bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="bg-white rounded-3xl max-w-sm w-full p-5 shadow-2xl border border-emerald-100 animate-fadeIn"
        dir="rtl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between pb-3 border-b border-slate-100">
          <div className="flex items-center gap-2.5">
            <div className="w-10 h-10 rounded-2xl bg-emerald-100 text-emerald-700 flex items-center justify-center">
              <MessageCircle className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-sm font-black text-slate-900">
                تواصل عبر واتساب
              </h3>
              <p className="text-xs text-slate-500 font-medium">
                {recipientName ? `المخدوم: ${recipientName}` : 'اختر التطبيق المناسب'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-xl text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="py-4 space-y-2.5">
          <p className="text-xs text-slate-600 font-semibold mb-2">
            اختر فتح المحادثة مباشرة عبر واتساب الرسمي أو واتساب بيزنس:
          </p>

          {/* Option 1: WhatsApp Official (Consumer) */}
          <a
            href={links.officialUrl}
            target={links.isMobile ? undefined : '_blank'}
            rel={links.isMobile ? undefined : 'noopener noreferrer'}
            onClick={handleAppLaunchClick}
            className="w-full flex items-center justify-between p-3.5 rounded-2xl bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 transition text-emerald-950 font-bold text-xs shadow-xs group cursor-pointer active:scale-[0.99]"
          >
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-xl bg-emerald-600 text-white flex items-center justify-center shrink-0">
                <MessageCircle className="w-5 h-5" />
              </div>
              <div className="text-right">
                <span className="block font-black text-slate-900 group-hover:text-emerald-900">
                  واتساب الرسمي (WhatsApp)
                </span>
                <span className="text-[11px] text-slate-500">
                  فتح تطبيق واتساب الشخصي مباشرة
                </span>
              </div>
            </div>
            <ExternalLink className="w-4 h-4 text-emerald-600 group-hover:translate-x-[-2px] transition shrink-0" />
          </a>

          {/* Option 2: WhatsApp Business */}
          <a
            href={links.businessUrl}
            target={links.isMobile ? undefined : '_blank'}
            rel={links.isMobile ? undefined : 'noopener noreferrer'}
            onClick={handleAppLaunchClick}
            className="w-full flex items-center justify-between p-3.5 rounded-2xl bg-teal-50 hover:bg-teal-100 border border-teal-200 transition text-teal-950 font-bold text-xs shadow-xs group cursor-pointer active:scale-[0.99]"
          >
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-xl bg-teal-700 text-white flex items-center justify-center shrink-0">
                <Briefcase className="w-5 h-5" />
              </div>
              <div className="text-right">
                <span className="block font-black text-slate-900 group-hover:text-teal-900">
                  واتساب بيزنس (WhatsApp Business)
                </span>
                <span className="text-[11px] text-slate-500">
                  فتح تطبيق واتساب للأعمال مباشرة
                </span>
              </div>
            </div>
            <ExternalLink className="w-4 h-4 text-teal-700 group-hover:translate-x-[-2px] transition shrink-0" />
          </a>

          {/* Option 3: Universal Web Fallback */}
          <a
            href={links.universalWaUrl}
            target="_blank"
            rel="noopener noreferrer"
            onClick={handleAppLaunchClick}
            className="w-full flex items-center justify-between px-3 py-2 rounded-xl bg-slate-50 hover:bg-slate-100 border border-slate-200 text-slate-600 font-bold text-[11px] transition cursor-pointer"
          >
            <span className="inline-flex items-center gap-2">
              <Globe className="w-3.5 h-3.5 text-slate-500" />
              <span>فتح عبر رابط واتساب العام (wa.me)</span>
            </span>
            <ExternalLink className="w-3.5 h-3.5 text-slate-400" />
          </a>

          {links.platform === 'desktop' && (
            <p className="text-[11px] text-slate-500 leading-relaxed px-1">
              على الكمبيوتر يفتح الرابط واتساب ويب أو تطبيق سطح المكتب؛ وللتبديل المباشر بين واتساب الرسمي وبيزنس استخدم الهاتف.
            </p>
          )}

          {/* Copy Phone */}
          <button
            type="button"
            onClick={handleCopyPhone}
            className="w-full flex items-center justify-between p-2.5 rounded-xl bg-slate-50 hover:bg-slate-100 border border-slate-200 text-slate-700 font-bold text-xs transition cursor-pointer"
          >
            <div className="flex items-center gap-2">
              <span className="text-slate-600 font-mono text-xs" dir="ltr">
                {phoneNumber || (links.digits ? `+${links.digits}` : '—')}
              </span>
            </div>
            <div className="flex items-center gap-1.5 text-slate-600 text-[11px]">
              {copied ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-600" />
                  <span className="text-emerald-600">تم النسخ!</span>
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" />
                  <span>نسخ الرقم</span>
                </>
              )}
            </div>
          </button>
        </div>

        <div className="pt-2 border-t border-slate-100 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold transition cursor-pointer"
          >
            إغلاق
          </button>
        </div>
      </div>
    </div>
  );
};
