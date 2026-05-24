import { AlertCircle, CheckCircle2 } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { cn } from '../../lib/utils';
import type { ToastState } from '../../hooks/useToast';

type ToastNotificationProps = {
  toast: ToastState;
};

// 全站 Toast 訊息。
export const ToastNotification = ({ toast }: ToastNotificationProps) => (
  <AnimatePresence>
    {toast.show && (
      <motion.div
        initial={{ opacity: 0, y: 50 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: 50 }}
        className={cn(
          "fixed bottom-28 left-1/2 -translate-x-1/2 z-[9999] px-6 py-3 rounded-full font-bold text-white shadow-xl flex items-center gap-2",
          toast.type === 'success' ? "bg-green-500" : "bg-red-500"
        )}
      >
        {toast.type === 'success' ? <CheckCircle2 className="w-5 h-5" /> : <AlertCircle className="w-5 h-5" />}
        {toast.message}
      </motion.div>
    )}
  </AnimatePresence>
);
