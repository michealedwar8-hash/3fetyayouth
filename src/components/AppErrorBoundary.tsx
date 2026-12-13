import React from 'react';
import { RefreshCw, AlertTriangle } from 'lucide-react';
import { isDynamicImportError } from '../utils/lazyWithRetry';

interface AppErrorBoundaryProps {
  children: React.ReactNode;
  resetKey?: string | number;
  compact?: boolean;
}

interface AppErrorBoundaryState {
  hasError: boolean;
  error: unknown;
}

export class AppErrorBoundary extends React.Component<
  AppErrorBoundaryProps,
  AppErrorBoundaryState
> {
  constructor(props: AppErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error: unknown): AppErrorBoundaryState {
    return { hasError: true, error };
  }

  componentDidUpdate(prevProps: AppErrorBoundaryProps) {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false, error: null });
    }
  }

  componentDidCatch(error: unknown) {
    // Log silently for diagnostics without crashing the surrounding UI
    console.error('[AppErrorBoundary] Caught component error:', error);
  }

  private handleRetry = () => {
    this.setState({ hasError: false, error: null });
  };

  private handleHardReload = () => {
    try {
      window.location.reload();
    } catch {
      this.setState({ hasError: false, error: null });
    }
  };

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const isChunkErr = isDynamicImportError(this.state.error);

    return (
      <div
        dir="rtl"
        className={`${
          this.props.compact
            ? 'py-12 px-4'
            : 'min-h-[60vh] flex items-center justify-center p-6'
        }`}
      >
        <div className="max-w-md w-full mx-auto bg-white rounded-3xl border border-slate-200 shadow-lg p-6 text-center space-y-4">
          <div className="w-12 h-12 rounded-2xl bg-amber-50 border border-amber-200 text-amber-600 flex items-center justify-center mx-auto">
            <AlertTriangle className="w-6 h-6" />
          </div>
          <div className="space-y-1.5">
            <h3 className="text-base font-black text-slate-900">
              {isChunkErr
                ? 'تعذر تحميل هذا القسم مؤقتاً'
                : 'حدث خطأ غير متوقع في عرض هذا القسم'}
            </h3>
            <p className="text-xs text-slate-600 leading-relaxed">
              {isChunkErr
                ? 'قد يكون هناك تحديث جديد للموقع أو انقطاع لحظي في الاتصال. اضغط إعادة المحاولة أو تحديث الصفحة.'
                : 'يمكنك إعادة المحاولة الآن أو تحديث الصفحة للاستمرار بشكل طبيعي.'}
            </p>
          </div>
          <div className="flex items-center justify-center gap-2.5 pt-1">
            <button
              type="button"
              onClick={this.handleRetry}
              className="px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-black inline-flex items-center gap-1.5 transition cursor-pointer shadow-xs"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>إعادة المحاولة</span>
            </button>
            <button
              type="button"
              onClick={this.handleHardReload}
              className="px-4 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 border border-slate-200 text-xs font-bold transition cursor-pointer"
            >
              تحديث الصفحة
            </button>
          </div>
        </div>
      </div>
    );
  }
}
