import { RefreshCw } from 'lucide-react';

// 全站資料載入畫面。
export const LoadingScreen = () => (
  <div className="fixed inset-0 bg-background flex items-center justify-center z-50">
    <div className="text-center">
      <RefreshCw className="w-12 h-12 text-primary-blue animate-spin mx-auto mb-4" />
      <p className="text-ink font-medium">載入中...</p>
    </div>
  </div>
);
