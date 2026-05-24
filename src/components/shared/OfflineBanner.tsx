import { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'motion/react';

export const OfflineBanner = () => {
  const [status, setStatus] = useState<'offline' | 'reconnected' | null>(null);

  useEffect(() => {
    if (!navigator.onLine) setStatus('offline');

    const handleOffline = () => setStatus('offline');
    const handleOnline = () => {
      setStatus('reconnected');
      setTimeout(() => setStatus(null), 3000);
    };

    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);
    return () => {
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
    };
  }, []);

  return (
    <AnimatePresence>
      {status && (
        <motion.div
          initial={{ y: -40, opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          exit={{ y: -40, opacity: 0 }}
          transition={{ duration: 0.2 }}
          style={{
            position: 'fixed',
            top: 0,
            left: 0,
            right: 0,
            zIndex: 200,
            height: 40,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize: 14,
            fontWeight: 500
          }}
          className={status === 'offline' ? 'bg-amber-100 text-amber-800' : 'bg-green-100 text-green-800'}
        >
          {status === 'offline' ? '目前為離線模式，資料變更將儲存於本機' : '已重新連線'}
        </motion.div>
      )}
    </AnimatePresence>
  );
};
