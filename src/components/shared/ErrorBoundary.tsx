import React, { ReactNode } from 'react';
import { AlertCircle } from 'lucide-react';

type ErrorBoundaryProps = {
  children: ReactNode;
};

type ErrorBoundaryState = {
  hasError: boolean;
  errorInfo: string | null;
};

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false, errorInfo: null };

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, errorInfo: error.message };
  }

  render() {
    if (this.state.hasError) {
      let displayMessage = '應用程式發生錯誤。';
      let isQuotaError = false;
      try {
        const parsed = JSON.parse(this.state.errorInfo || '');
        if (parsed.error && parsed.error.includes('insufficient permissions')) {
          displayMessage = `權限不足：無法執行 ${parsed.operationType} 操作於 ${parsed.path}。請確認您是否為管理員。`;
        } else if (parsed.error && (parsed.error.toLowerCase().includes('quota') || parsed.error.includes('Quota exceeded') || parsed.error.includes('quota-exceeded'))) {
          isQuotaError = true;
          displayMessage = '資料庫免費額度已滿：無法連線至雲端。如果要繼續編輯資料，請點擊下方的「切換為本地模式」按鈕，系統會將後續的更動儲存在您的裝置中，不影響您繼續使用。';
        }
      } catch {
        displayMessage = this.state.errorInfo || '發生未知錯誤。';
      }

      return (
        <div className="min-h-screen flex items-center justify-center p-6 bg-background">
          <div className="max-w-md w-full bg-card-white p-8 rounded-3xl card-shadow text-center">
            <AlertCircle className="w-16 h-16 text-red-500 mx-auto mb-6" />
            <h2 className="text-2xl font-bold text-ink mb-4">糟糕！出錯了</h2>
            <p className="text-ink/60 mb-8 leading-relaxed">{displayMessage}</p>
            <div className="flex flex-col gap-3">
              {isQuotaError && (
                <button
                  onClick={() => {
                    localStorage.setItem('cuibo_gasha_autosync', 'false');
                    window.location.reload();
                  }}
                  className="w-full py-4 bg-orange-500 text-white rounded-2xl font-bold shadow-lg shadow-orange-500/30 mb-2"
                >
                  切換為本地模式並繼續使用
                </button>
              )}
              <button
                onClick={() => window.location.reload()}
                className="w-full py-4 bg-primary-blue text-white rounded-2xl font-bold shadow-lg shadow-primary-blue/30"
              >
                重新整理頁面
              </button>
            </div>
          </div>
        </div>
      );
    }
    return (this as any).props.children;
  }
}
