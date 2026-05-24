import { useCallback, useRef, useState } from 'react';

type ToastType = 'success' | 'error';

export type ToastState = {
  show: boolean;
  message: string;
  type: ToastType;
};

export type UseToastResult = {
  toast: ToastState;
  showToast: (message: string, type?: ToastType) => void;
};

/**
 * 管理全站 Toast 顯示狀態，新的訊息會重設 3 秒自動隱藏計時。
 */
export const useToast = (): UseToastResult => {
  const [toast, setToast] = useState<ToastState>({
    show: false,
    message: '',
    type: 'success'
  });
  const toastTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = useCallback((message: string, type: ToastType = 'success') => {
    if (toastTimeoutRef.current) {
      clearTimeout(toastTimeoutRef.current);
    }
    setToast({ show: true, message, type });
    toastTimeoutRef.current = setTimeout(() => {
      setToast(current => ({ ...current, show: false }));
    }, 3000);
  }, []);

  return { toast, showToast };
};
