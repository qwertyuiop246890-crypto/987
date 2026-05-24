import { useRegisterSW } from 'virtual:pwa-register/react';

export const PwaUpdatePrompt = () => {
  const {
    needRefresh: [needRefresh],
    updateServiceWorker
  } = useRegisterSW();

  if (!needRefresh) return null;

  return (
    <div
      style={{ position: 'fixed', bottom: 100, left: '50%', transform: 'translateX(-50%)', zIndex: 9998 }}
      className="bg-card-white rounded-2xl card-shadow px-6 py-4 flex items-center gap-4 text-sm"
    >
      <span className="text-ink font-bold">有新版本可用</span>
      <button
        onClick={() => updateServiceWorker(true)}
        className="px-4 py-2 bg-primary-blue text-white rounded-xl font-bold text-xs"
      >
        立即更新
      </button>
    </div>
  );
};
