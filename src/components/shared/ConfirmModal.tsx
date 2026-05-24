import { Dispatch, SetStateAction } from 'react';
import { CheckCircle2 } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { cn } from '../../lib/utils';
import type { ConfirmModalState } from '../../hooks/useConfirmModal';

type ConfirmModalProps = {
  confirmModal: ConfirmModalState;
  setConfirmModal: Dispatch<SetStateAction<ConfirmModalState>>;
};

// 共用確認視窗。
export const ConfirmModal = ({ confirmModal, setConfirmModal }: ConfirmModalProps) => (
  <AnimatePresence>
    {confirmModal.show && (
      <div className="fixed inset-0 z-[120] flex items-center justify-center p-6 bg-ink/40 backdrop-blur-sm">
        <motion.div
          initial={{ opacity: 0, scale: 0.9 }}
          animate={{ opacity: 1, scale: 1 }}
          exit={{ opacity: 0, scale: 0.9 }}
          className="bg-card-white w-full max-w-sm p-8 rounded-3xl card-shadow"
        >
          <h3 className="text-xl font-bold text-ink mb-4">{confirmModal.title}</h3>
          <p className="text-ink/60 mb-6 whitespace-pre-line leading-relaxed">{confirmModal.message}</p>

          {confirmModal.checkboxLabel && (
            <label className="flex items-center gap-3 mb-8 cursor-pointer group">
              <div className="relative flex items-center justify-center w-6 h-6 rounded-lg border-2 border-ink/20 group-hover:border-primary-blue transition-colors">
                <input
                  type="checkbox"
                  className="absolute opacity-0 w-full h-full cursor-pointer peer"
                  id="confirm-checkbox"
                />
                <CheckCircle2 className="w-4 h-4 text-primary-blue opacity-0 peer-checked:opacity-100 transition-opacity" />
              </div>
              <span className="text-sm font-bold text-ink/70 group-hover:text-ink transition-colors">{confirmModal.checkboxLabel}</span>
            </label>
          )}

          <div className="flex gap-3">
            <button
              onClick={() => setConfirmModal(m => ({ ...m, show: false }))}
              className="flex-1 py-4 bg-background text-ink rounded-2xl font-bold"
            >
              取消
            </button>
            <button
              onClick={() => {
                const checkbox = document.getElementById('confirm-checkbox') as HTMLInputElement;
                confirmModal.onConfirm(checkbox?.checked);
                setConfirmModal(m => ({ ...m, show: false }));
              }}
              className={cn(
                "flex-1 py-4 text-white rounded-2xl font-bold",
                confirmModal.type === 'danger' ? "bg-red-500 shadow-lg shadow-red-500/30" : "bg-primary-blue shadow-lg shadow-primary-blue/30"
              )}
            >
              確定
            </button>
          </div>
        </motion.div>
      </div>
    )}
  </AnimatePresence>
);
