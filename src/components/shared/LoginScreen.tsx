import { useState } from 'react';
import { GoogleAuthProvider, signInWithPopup } from '../../mockAuth';
import { auth } from '../../localData';

// Google 登入畫面。
export const LoginScreen = () => {
  const [error, setError] = useState<string | null>(null);

  const handleLogin = async () => {
    try {
      setError(null);
      const provider = new GoogleAuthProvider();
      await signInWithPopup(auth, provider);
    } catch (err: any) {
      if (err.code === 'auth/popup-closed-by-user' || err.code === 'auth/cancelled-popup-request') {
        console.log('Login cancelled by user.');
      } else if (err.code === 'auth/network-request-failed') {
        console.error('Login error:', err);
        setError('登入失敗: 網路請求失敗。這通常發生在瀏覽器阻擋了第三方 Cookie 或彈出式視窗，或您正在預覽畫面中進行登入。請嘗試「在新分頁中開啟」，或關閉瀏覽器的阻擋追蹤功能。');
      } else {
        console.error('Login error:', err);
        setError(`登入失敗: ${err.message || err.code || '未知錯誤'}`);
      }
    }
  };

  return (
    <div className="fixed inset-0 bg-background flex items-center justify-center p-6">
      <div className="max-w-md w-full bg-card-white p-8 rounded-3xl card-shadow text-center">
        <div className="w-32 h-32 mx-auto mb-6">
          <img src="/logo.png" alt="Cuibo Store" className="w-full h-full object-contain drop-shadow-md" />
        </div>
        <h1 className="text-2xl font-bold text-ink mb-2">CuiBo 扭蛋管理系統</h1>
        <p className="text-ink/60 mb-8">扭蛋訂單、機台與顧客管理</p>

        {error && (
          <div className="mb-4 p-3 bg-red-50 text-red-600 rounded-xl text-sm">
            {error}
          </div>
        )}

        <button
          onClick={handleLogin}
          className="w-full py-4 bg-primary-blue text-white rounded-2xl font-bold flex items-center justify-center gap-3 hover:opacity-90 transition-opacity"
        >
          <span className="flex h-6 w-6 items-center justify-center rounded-full bg-white text-sm font-bold text-ink">G</span>
          使用 Google 帳號登入
        </button>
      </div>
    </div>
  );
};
