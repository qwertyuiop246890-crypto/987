import { Dispatch, SetStateAction, useCallback, useEffect, useState } from 'react';
import { setDoc } from '../localDb';
import { dbDoc } from '../localData';
import {
  ACTIVE_TAB_STORAGE_KEY,
  APP_TABS,
  GOOGLE_CLIENT_ID_STORAGE_KEY,
  GOOGLE_DRIVE_REDIRECT_ACTION_KEY,
  GOOGLE_DRIVE_REDIRECT_PENDING_KEY,
  GOOGLE_DRIVE_REDIRECT_STATE_KEY,
  GOOGLE_DRIVE_SCOPE,
  GOOGLE_DRIVE_TOKEN_STORAGE_KEY,
  SELECTED_DRIVE_BACKUP_KEY,
  TAIWAN_TZ
} from '../constants';
import { Customer, Machine, OperationLog, Order, Release, SystemSettings } from '../types';
import { compressDataUrlImage, estimateDataUrlBytes } from '../utils/imageUtils';
import { getTimeValue } from '../utils/dateTime';
import { format } from 'date-fns';
import { toZonedTime } from 'date-fns-tz';

export type DriveBackupFile = {
  id: string;
  name: string;
  createdTime?: string;
  modifiedTime?: string;
  size?: string;
  appProperties?: Record<string, string>;
};

export type DriveStatus = {
  connected: boolean;
  loading: boolean;
  latest: DriveBackupFile | null;
  files: DriveBackupFile[];
  message: string;
};

export type BackupCounts = {
  customers: number;
  orders: number;
  machines: number;
  releases: number;
  operationLogs: number;
  images: number;
  totalRecords: number;
};

type BackupPayload = {
  customers: Customer[];
  orders: Order[];
  settings: SystemSettings | null;
  machines: Machine[];
  releases: Release[];
  operationLogs: OperationLog[];
  exportedAt: string;
  backupMeta: {
    app: 'cuibo-gasha';
    backupVersion: 1;
    deviceId: string;
    dataHash: string;
    counts: BackupCounts;
  };
};

type ConfirmModalState = {
  show: boolean;
  title: string;
  message: string;
  checkboxLabel?: string;
  onConfirm: (checked?: boolean) => void;
  type: 'danger' | 'info';
};

type DriveRedirectAction = 'upload' | 'download' | 'refresh';

type UseGoogleDriveParams = {
  customers: Customer[];
  orders: Order[];
  machines: Machine[];
  releases: Release[];
  operationLogs: OperationLog[];
  settings: SystemSettings | null;
  showToast: (message: string, type?: 'success' | 'error') => void;
  setConfirmModal: Dispatch<SetStateAction<ConfirmModalState>>;
  setActiveTab: Dispatch<SetStateAction<string>>;
  setImportPreview: Dispatch<SetStateAction<any>>;
  setImportError: Dispatch<SetStateAction<string | null>>;
  prepareImportPayloadForStorage: (raw: any, fileName: string, fileSize: number) => Promise<any>;
  createImportPreview: (prepared: any) => any;
  applyPreparedImport: (prepared: any) => Promise<void>;
  savePendingDriveImport: (prepared: any) => Promise<void>;
  loadPendingDriveImport: () => Promise<any | null>;
  addOperationLog: (
    action: string,
    targetType: string,
    message: string,
    targetName?: string,
    details?: Record<string, any>,
    options?: { createRestorePoint?: boolean }
  ) => Promise<void>;
  localDataReady: boolean;
};

const DEFAULT_GOOGLE_CLIENT_ID = (import.meta as any).env?.VITE_GOOGLE_CLIENT_ID as string | undefined;
const DRIVE_REDIRECT_ACTIONS: DriveRedirectAction[] = ['upload', 'download', 'refresh'];

declare global {
  interface Window {
    google?: any;
  }
}

let googleIdentityScriptPromise: Promise<void> | null = null;

const safeJsonStringify = (value: unknown, space?: number) => {
  const seen = new WeakSet<object>();
  return JSON.stringify(value, (_key, current) => {
    if (current && typeof current === 'object') {
      if (seen.has(current)) return '[Circular]';
      seen.add(current);
    }
    return current;
  }, space) ?? '';
};

const formatDateTime = (dateStr?: string) => {
  if (!dateStr) return '未知時間';
  const date = new Date(dateStr);
  return `${date.getMonth() + 1}/${date.getDate()} ${date.getHours().toString().padStart(2, '0')}:${date.getMinutes().toString().padStart(2, '0')}`;
};

export const formatFileSize = (size: number) => {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
};

const yieldToBrowser = () => new Promise<void>(resolve => window.setTimeout(resolve, 0));

const sortById = <T extends { id: string }>(items: T[]) => [...items].sort((a, b) => a.id.localeCompare(b.id));

const getDeviceId = () => {
  const storageKey = 'cuibo_gasha_device_id';
  const existing = localStorage.getItem(storageKey);
  if (existing) return existing;
  const next = crypto.randomUUID();
  localStorage.setItem(storageKey, next);
  return next;
};

const getImageCount = (machines: Machine[]) =>
  machines.reduce((count, machine) => count + (machine.imageUrl ? 1 : 0), 0);

export const getBackupCounts = (
  customers: Customer[],
  orders: Order[],
  machines: Machine[],
  releases: Release[],
  operationLogs: OperationLog[] = []
): BackupCounts => ({
  customers: customers.length,
  orders: orders.length,
  machines: machines.length,
  releases: releases.length,
  operationLogs: operationLogs.length,
  images: getImageCount(machines),
  totalRecords: customers.length + orders.length + machines.length + releases.length
});

const buildHashInput = (payload: Omit<BackupPayload, 'backupMeta'>) => safeJsonStringify({
  customers: sortById(payload.customers),
  orders: sortById(payload.orders),
  machines: sortById(payload.machines),
  releases: sortById(payload.releases),
  operationLogs: sortById(payload.operationLogs),
  settings: payload.settings
});

const sha256 = async (text: string) => {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest)).map(byte => byte.toString(16).padStart(2, '0')).join('');
};

const compactOperationLogsForBackup = (logs: OperationLog[]) =>
  logs.map((log) => {
    const details = log.details && typeof log.details === 'object' && !Array.isArray(log.details)
      ? { ...log.details }
      : undefined;
    if (details) {
      delete details.restoreSnapshot;
      delete details.undoSnapshot;
    }
    return { ...log, details };
  });

export const getLatestDataTime = (customers: Customer[], orders: Order[], machines: Machine[], releases: Release[]) => {
  const dates = [
    ...customers.map(item => item.lastOrderAt || item.createdAt),
    ...orders.map(item => item.updatedAt || item.createdAt),
    ...machines.map(item => item.updatedAt || item.createdAt),
    ...releases.map(item => item.transferredAt || item.createdAt)
  ]
    .map(value => value ? new Date(value).getTime() : 0)
    .filter(value => Number.isFinite(value) && value > 0);
  if (dates.length === 0) return null;
  return new Date(Math.max(...dates)).toISOString();
};

export const getBackupFreshness = (latestLocalAt: string | null, cloudBackupAt?: string) => {
  if (!latestLocalAt && !cloudBackupAt) return '目前沒有可比較的資料版本';
  if (latestLocalAt && !cloudBackupAt) return '本地有資料，雲端尚無備份';
  if (!latestLocalAt && cloudBackupAt) return '雲端有資料，本地目前沒有資料';
  const localTime = getTimeValue(latestLocalAt || undefined);
  const cloudTime = getTimeValue(cloudBackupAt);
  if (localTime > cloudTime) return '本地資料比較新，下載會以匯入預覽取代目前資料';
  if (cloudTime > localTime) return '雲端備份比較新';
  return '本地與雲端時間相同';
};

export const isBackupStale = (latestLocalAt: string | null, lastBackupAt?: string) => {
  if (!latestLocalAt) return false;
  if (!lastBackupAt) return true;
  return getTimeValue(latestLocalAt) > getTimeValue(lastBackupAt) + 60 * 1000;
};

export const formatBackupCounts = (counts: BackupCounts | null) => {
  if (!counts) return '筆數未知';
  return `顧客 ${counts.customers}、訂單 ${counts.orders}、機台 ${counts.machines}、釋出 ${counts.releases}、圖片 ${counts.images}`;
};

export const parseCounts = (file: DriveBackupFile | null): BackupCounts | null => {
  if (!file?.appProperties) return null;
  return {
    customers: Number(file.appProperties.customers) || 0,
    orders: Number(file.appProperties.orders) || 0,
    machines: Number(file.appProperties.machines) || 0,
    releases: Number(file.appProperties.releases) || 0,
    operationLogs: Number(file.appProperties.operationLogs) || 0,
    images: Number(file.appProperties.images) || 0,
    totalRecords: Number(file.appProperties.totalRecords) || 0
  };
};

export const getDriveBackupTime = (file: DriveBackupFile | null) =>
  file?.appProperties?.exportedAt || file?.createdTime || file?.modifiedTime;

export const getDriveBackupLabel = (file: DriveBackupFile) => {
  const counts = parseCounts(file);
  const time = getDriveBackupTime(file);
  const size = Number(file.size || file.appProperties?.fileSize || 0);
  const countText = counts ? `顧客 ${counts.customers} / 訂單 ${counts.orders} / 圖片 ${counts.images}` : '筆數未知';
  const sizeText = size ? formatFileSize(size) : '';
  return [
    time ? format(toZonedTime(new Date(time), TAIWAN_TZ), 'M/d HH:mm') : '未知時間',
    countText,
    sizeText
  ].filter(Boolean).join('｜');
};

export const getGoogleClientId = () =>
  DEFAULT_GOOGLE_CLIENT_ID || localStorage.getItem(GOOGLE_CLIENT_ID_STORAGE_KEY) || '';

export const getGoogleAuthOrigin = () => window.location.origin;

export const getGoogleAuthRedirectUri = () => `${window.location.origin}${window.location.pathname}`;

export const loadGoogleIdentityScript = () => new Promise<void>((resolve, reject) => {
  if (window.google?.accounts?.oauth2) {
    resolve();
    return;
  }
  if (googleIdentityScriptPromise) {
    googleIdentityScriptPromise.then(resolve).catch(reject);
    return;
  }
  const existing = document.querySelector<HTMLScriptElement>('script[data-google-identity]');
  if (existing) {
    existing.addEventListener('load', () => resolve(), { once: true });
    existing.addEventListener('error', () => reject(new Error('Google Identity 載入失敗')), { once: true });
    return;
  }
  googleIdentityScriptPromise = new Promise<void>((scriptResolve, scriptReject) => {
    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.defer = true;
    script.dataset.googleIdentity = 'true';
    script.onload = () => scriptResolve();
    script.onerror = () => scriptReject(new Error('Google Identity 載入失敗'));
    document.head.appendChild(script);
  });
  googleIdentityScriptPromise.then(resolve).catch(reject);
});

const isMobileDriveAuthContext = () => {
  const userAgent = navigator.userAgent || '';
  const isIOS = /iPad|iPhone|iPod/.test(userAgent);
  const isStandalone = window.matchMedia?.('(display-mode: standalone)').matches || (navigator as any).standalone === true;
  const isSmallScreen = window.innerWidth < 768;
  return isIOS || isStandalone || isSmallScreen;
};

const getStoredDriveToken = () => {
  try {
    const raw = sessionStorage.getItem(GOOGLE_DRIVE_TOKEN_STORAGE_KEY) || localStorage.getItem(GOOGLE_DRIVE_TOKEN_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed?.token || !parsed?.expiresAt) return null;
    if (Date.now() > Number(parsed.expiresAt) - 5 * 60 * 1000) {
      sessionStorage.removeItem(GOOGLE_DRIVE_TOKEN_STORAGE_KEY);
      localStorage.removeItem(GOOGLE_DRIVE_TOKEN_STORAGE_KEY);
      return null;
    }
    return parsed.token as string;
  } catch {
    sessionStorage.removeItem(GOOGLE_DRIVE_TOKEN_STORAGE_KEY);
    localStorage.removeItem(GOOGLE_DRIVE_TOKEN_STORAGE_KEY);
    return null;
  }
};

const storeDriveToken = (token: string, expiresInSeconds = 3600) => {
  const payload = JSON.stringify({
    token,
    expiresAt: Date.now() + expiresInSeconds * 1000
  });
  sessionStorage.setItem(GOOGLE_DRIVE_TOKEN_STORAGE_KEY, payload);
  localStorage.setItem(GOOGLE_DRIVE_TOKEN_STORAGE_KEY, payload);
};

const resolveDriveTokenInput = (tokenOverride?: unknown) =>
  typeof tokenOverride === 'string' && tokenOverride.trim() ? tokenOverride : null;

const clearDriveToken = () => {
  sessionStorage.removeItem(GOOGLE_DRIVE_TOKEN_STORAGE_KEY);
  localStorage.removeItem(GOOGLE_DRIVE_TOKEN_STORAGE_KEY);
};

const requestGoogleDriveToken = async () => {
  const clientId = getGoogleClientId();
  if (!clientId) {
    throw new Error('尚未設定 VITE_GOOGLE_CLIENT_ID，請先建立 Google OAuth Client ID 後填入 Vercel 環境變數。');
  }
  if (!window.google?.accounts?.oauth2) {
    await loadGoogleIdentityScript();
  }
  if (isMobileDriveAuthContext()) {
    throw new Error('mobile_redirect_required');
  }
  return new Promise<string>((resolve, reject) => {
    const tokenClient = window.google.accounts.oauth2.initTokenClient({
      client_id: clientId,
      scope: GOOGLE_DRIVE_SCOPE,
      callback: (response: any) => {
        if (response?.error) {
          reject(new Error(response.error));
          return;
        }
        if (!response?.access_token) {
          reject(new Error('沒有取得 Google Drive 權杖'));
          return;
        }
        storeDriveToken(response.access_token, Number(response.expires_in) || 3600);
        resolve(response.access_token);
      },
      error_callback: (error: any) => reject(new Error(error?.message || 'Google 授權失敗'))
    });
    tokenClient.requestAccessToken();
  });
};

const driveFetch = async (url: string, token: string, init: RequestInit = {}) => {
  const response = await fetch(url, {
    ...init,
    headers: {
      ...(init.headers || {}),
      Authorization: `Bearer ${token}`
    }
  });
  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Google Drive API 失敗 (${response.status})：${text}`);
  }
  return response;
};

const listDriveBackups = async (token: string): Promise<DriveBackupFile[]> => {
  const params = new URLSearchParams({
    spaces: 'appDataFolder',
    fields: 'files(id,name,createdTime,modifiedTime,size,appProperties)',
    q: "name contains 'cuibo_gasha_backup_' and trashed = false",
    orderBy: 'createdTime desc'
  });
  const response = await driveFetch(`https://www.googleapis.com/drive/v3/files?${params.toString()}`, token);
  const data = await response.json();
  return Array.isArray(data.files) ? data.files : [];
};

const uploadDriveBackup = async (token: string, payload: BackupPayload) => {
  const fileBody = safeJsonStringify(payload, 2);
  const fileSize = new Blob([fileBody]).size || fileBody.length;
  const counts = payload.backupMeta.counts;
  const metadata = {
    name: `cuibo_gasha_backup_${format(toZonedTime(new Date(payload.exportedAt), TAIWAN_TZ), 'yyyyMMdd_HHmmss')}.json`,
    mimeType: 'application/json',
    parents: ['appDataFolder'],
    appProperties: {
      app: 'cuibo-gasha',
      backupVersion: String(payload.backupMeta.backupVersion),
      exportedAt: payload.exportedAt,
      dataHash: payload.backupMeta.dataHash,
      deviceId: payload.backupMeta.deviceId,
      customers: String(counts.customers),
      orders: String(counts.orders),
      machines: String(counts.machines),
      releases: String(counts.releases),
      operationLogs: String(counts.operationLogs),
      images: String(counts.images),
      totalRecords: String(counts.totalRecords),
      fileSize: String(fileSize)
    }
  };
  const sessionResponse = await driveFetch(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,name,createdTime,modifiedTime,size,appProperties',
    token,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Type': 'application/json'
      },
      body: JSON.stringify(metadata)
    }
  );
  const uploadUrl = sessionResponse.headers.get('Location');
  if (!uploadUrl) {
    throw new Error('Google Drive 沒有回傳上傳位置');
  }
  const response = await fetch(uploadUrl, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json'
    },
    body: fileBody
  });
  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Google Drive 上傳失敗 (${response.status})：${text}`);
  }
  return response.json() as Promise<DriveBackupFile>;
};

const downloadDriveBackup = async (token: string, fileId: string) => {
  const response = await driveFetch(`https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`, token);
  const text = await response.text();
  try {
    return {
      data: JSON.parse(text),
      size: new Blob([text]).size || text.length
    };
  } catch {
    throw new Error('雲端備份檔不是有效 JSON，請改下載上一個備份版本或重新上傳。');
  }
};

const deleteDriveBackupFile = async (token: string, fileId: string) => {
  await driveFetch(`https://www.googleapis.com/drive/v3/files/${fileId}`, token, {
    method: 'DELETE'
  });
};

const getDriveErrorMessage = (err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  if (isDrivePopupError(err)) {
    return 'Google 授權視窗被手機瀏覽器阻擋，系統將改用同頁授權。';
  }
  return message;
};

const isDrivePopupError = (err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  const lower = message.toLowerCase();
  return lower.includes('popup') ||
    lower.includes('blocked') ||
    lower.includes('closed') ||
    lower.includes('iframe') ||
    lower.includes('initialization') ||
    lower.includes('mobile_redirect_required');
};

const isDriveAuthError = (err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  return message.includes('Google Drive API 失敗 (401)') ||
    message.includes('Invalid Credentials') ||
    message.includes('token 驗證失敗') ||
    message.includes('授權範圍不足');
};

const handleDriveAuthExpired = (
  setDriveStatus: Dispatch<SetStateAction<DriveStatus>>,
  showToast: (message: string, type?: 'success' | 'error') => void,
  err?: unknown
) => {
  clearDriveToken();
  const rawMessage = err instanceof Error ? err.message : String(err || '');
  const message = rawMessage
    ? `Google Drive 不接受目前授權，已停止自動重複授權。錯誤內容：${rawMessage}`
    : 'Google Drive 不接受目前授權，已停止自動重複授權。請按「登入/重新授權」後再重試。';
  setDriveStatus(prev => ({
    ...prev,
    connected: false,
    loading: false,
    message
  }));
  showToast(message, 'error');
};

const storeTab = (key: string, tab: string) => {
  if (!APP_TABS.has(tab)) return;
  sessionStorage.setItem(key, tab);
  localStorage.setItem(key, tab);
};

const createDriveRedirectState = (action: DriveRedirectAction) => `${action}:${crypto.randomUUID()}`;

const parseDriveRedirectActionFromState = (state: string | null): DriveRedirectAction | null => {
  const action = state?.split(':')[0] as DriveRedirectAction | undefined;
  return action && DRIVE_REDIRECT_ACTIONS.includes(action) ? action : null;
};

const saveDriveRedirectPending = (state: string, action: DriveRedirectAction) => {
  const payload = JSON.stringify({ state, action, createdAt: Date.now() });
  sessionStorage.setItem(GOOGLE_DRIVE_REDIRECT_STATE_KEY, state);
  sessionStorage.setItem(GOOGLE_DRIVE_REDIRECT_ACTION_KEY, action);
  localStorage.setItem(GOOGLE_DRIVE_REDIRECT_PENDING_KEY, payload);
};

const clearDriveRedirectPending = () => {
  sessionStorage.removeItem(GOOGLE_DRIVE_REDIRECT_STATE_KEY);
  sessionStorage.removeItem(GOOGLE_DRIVE_REDIRECT_ACTION_KEY);
  localStorage.removeItem(GOOGLE_DRIVE_REDIRECT_PENDING_KEY);
};

const getDriveRedirectPending = () => {
  const state = sessionStorage.getItem(GOOGLE_DRIVE_REDIRECT_STATE_KEY);
  const action = sessionStorage.getItem(GOOGLE_DRIVE_REDIRECT_ACTION_KEY) as DriveRedirectAction | null;
  if (state && action) return { state, action };
  try {
    const raw = localStorage.getItem(GOOGLE_DRIVE_REDIRECT_PENDING_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { state?: string; action?: DriveRedirectAction; createdAt?: number };
    const expired = !parsed.createdAt || Date.now() - parsed.createdAt > 10 * 60 * 1000;
    if (!parsed.state || !parsed.action || expired) {
      clearDriveRedirectPending();
      return null;
    }
    return { state: parsed.state, action: parsed.action };
  } catch {
    clearDriveRedirectPending();
    return null;
  }
};

const startGoogleDriveRedirect = (action: DriveRedirectAction) => {
  const clientId = getGoogleClientId();
  if (!clientId) {
    throw new Error('尚未設定 Google OAuth Client ID');
  }
  storeTab(ACTIVE_TAB_STORAGE_KEY, 'settings');
  const state = createDriveRedirectState(action);
  saveDriveRedirectPending(state, action);
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: getGoogleAuthRedirectUri(),
    response_type: 'token',
    scope: GOOGLE_DRIVE_SCOPE,
    include_granted_scopes: 'true',
    prompt: 'consent',
    hl: 'zh-TW',
    state
  });
  window.location.assign(`https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`);
};

const consumeGoogleDriveRedirect = (): { token: string; action: DriveRedirectAction } | null => {
  if (window.location.hash.includes('error=')) {
    const params = new URLSearchParams(window.location.hash.slice(1));
    const error = params.get('error') || 'Google 授權失敗';
    const description = params.get('error_description') || '';
    clearDriveRedirectPending();
    window.history.replaceState({}, document.title, `${window.location.pathname}${window.location.search}`);
    throw new Error(`Google 授權失敗：${description || error}`);
  }
  if (!window.location.hash.includes('access_token=')) return null;
  const params = new URLSearchParams(window.location.hash.slice(1));
  const token = params.get('access_token');
  const expiresIn = Number(params.get('expires_in')) || 3600;
  const state = params.get('state');
  const pending = getDriveRedirectPending();
  clearDriveRedirectPending();
  window.history.replaceState({}, document.title, `${window.location.pathname}${window.location.search}`);

  if (!token) return null;
  const actionFromState = parseDriveRedirectActionFromState(state);
  if (!state || !pending || state !== pending.state) {
    storeDriveToken(token, expiresIn);
    return { token, action: actionFromState || 'refresh' };
  }
  storeDriveToken(token, expiresIn);
  return { token, action: pending.action || actionFromState || 'refresh' };
};

const optimizeMachinesForDriveBackup = async (sourceMachines: Machine[]) => {
  const optimizedMachines = sourceMachines.map(machine => ({ ...machine }));
  let compressedCount = 0;
  let beforeBytes = 0;
  let afterBytes = 0;

  for (let index = 0; index < optimizedMachines.length; index += 1) {
    const machine = optimizedMachines[index] as Machine & { imageOptimizedAt?: string };
    const imageUrl = typeof machine?.imageUrl === 'string' ? machine.imageUrl : '';
    if (!imageUrl.startsWith('data:image/')) continue;

    const originalBytes = estimateDataUrlBytes(imageUrl);
    beforeBytes += originalBytes;
    let nextImageUrl = imageUrl;

    if (originalBytes > 220 * 1024) {
      nextImageUrl = await compressDataUrlImage(imageUrl, 860, 860, 0.68);
      if (estimateDataUrlBytes(nextImageUrl) > 360 * 1024) {
        nextImageUrl = await compressDataUrlImage(nextImageUrl, 680, 680, 0.58);
      }
    }

    const nextBytes = estimateDataUrlBytes(nextImageUrl);
    afterBytes += nextBytes;
    if (nextImageUrl !== imageUrl) {
      optimizedMachines[index] = {
        ...machine,
        imageUrl: nextImageUrl,
        imageOptimizedAt: machine?.imageOptimizedAt || new Date().toISOString()
      } as Machine;
      compressedCount += 1;
    }

    if (index > 0 && index % 8 === 0) {
      await yieldToBrowser();
    }
  }

  return {
    machines: optimizedMachines,
    stats: { compressedCount, beforeBytes, afterBytes }
  };
};

export const useGoogleDrive = ({
  customers,
  orders,
  machines,
  releases,
  operationLogs,
  settings,
  showToast,
  setConfirmModal,
  setActiveTab,
  setImportPreview,
  setImportError,
  prepareImportPayloadForStorage,
  createImportPreview,
  applyPreparedImport,
  savePendingDriveImport,
  loadPendingDriveImport,
  addOperationLog,
  localDataReady
}: UseGoogleDriveParams) => {
  const [driveStatus, setDriveStatus] = useState<DriveStatus>({
    connected: false,
    loading: false,
    latest: null,
    files: [],
    message: getGoogleClientId() ? '尚未連線 Google Drive' : '尚未設定 Google OAuth Client ID'
  });
  const [selectedDriveBackupId, setSelectedDriveBackupIdState] = useState(() =>
    localStorage.getItem(SELECTED_DRIVE_BACKUP_KEY) || ''
  );
  const [googleClientId, setGoogleClientId] = useState(() => getGoogleClientId());

  const setSelectedDriveBackupId = useCallback((id: string) => {
    setSelectedDriveBackupIdState(id);
    if (id) localStorage.setItem(SELECTED_DRIVE_BACKUP_KEY, id);
    else localStorage.removeItem(SELECTED_DRIVE_BACKUP_KEY);
  }, []);

  const reportDriveImportError = useCallback((err: unknown, stage: string) => {
    const rawMessage = err instanceof Error ? err.message : String(err);
    const message = `匯入失敗（${stage}）：${rawMessage}`;
    console.error(message, err);
    setImportError(message);
    setDriveStatus(prev => ({ ...prev, loading: false, message }));
    setActiveTab('settings');
    showToast(message, 'error');
    window.setTimeout(() => window.alert(message), 0);
  }, [setActiveTab, setImportError, showToast]);

  const buildBackupData = useCallback(async (options?: { machinesOverride?: Machine[]; operationLogsOverride?: OperationLog[] }): Promise<BackupPayload> => {
    const exportedAt = new Date().toISOString();
    const nextMachines = options?.machinesOverride || machines;
    const nextOperationLogs = options?.operationLogsOverride || operationLogs;
    const basePayload = { customers, orders, settings, machines: nextMachines, releases, operationLogs: nextOperationLogs, exportedAt };
    const dataHash = await sha256(buildHashInput(basePayload));
    return {
      ...basePayload,
      backupMeta: {
        app: 'cuibo-gasha',
        backupVersion: 1,
        deviceId: getDeviceId(),
        dataHash,
        counts: getBackupCounts(customers, orders, nextMachines, releases, nextOperationLogs)
      }
    };
  }, [customers, orders, machines, releases, operationLogs, settings]);

  const refreshDriveBackups = useCallback(async (tokenOverride?: string, allowRedirectRetry = true) => {
    if (!googleClientId) {
      setDriveStatus(prev => ({ ...prev, message: '尚未設定 Google OAuth Client ID' }));
      return;
    }
    setDriveStatus(prev => ({ ...prev, loading: true, message: '正在讀取 Google Drive 備份...' }));
    try {
      const token = resolveDriveTokenInput(tokenOverride) || getStoredDriveToken() || await requestGoogleDriveToken();
      storeDriveToken(token);
      const files = await listDriveBackups(token);
      setDriveStatus({
        connected: true,
        loading: false,
        latest: files[0] || null,
        files,
        message: files[0] ? `已找到 ${files.length} 份雲端備份` : 'Google Drive 尚無備份'
      });
      if (files[0]) {
        const stillExists = selectedDriveBackupId && files.some(file => file.id === selectedDriveBackupId);
        setSelectedDriveBackupId(stillExists ? selectedDriveBackupId : files[0].id);
      }
    } catch (err) {
      if (allowRedirectRetry && isDrivePopupError(err)) {
        startGoogleDriveRedirect('refresh');
        return;
      }
      if (isDriveAuthError(err)) {
        handleDriveAuthExpired(setDriveStatus, showToast, err);
        return;
      }
      const message = getDriveErrorMessage(err);
      setDriveStatus(prev => ({ ...prev, loading: false, message }));
      showToast(`雲端備份讀取失敗：${message}`, 'error');
    }
  }, [googleClientId, selectedDriveBackupId, setSelectedDriveBackupId, showToast]);

  const uploadDriveData = useCallback(async (force = false, tokenOverride?: string, allowRedirectRetry = true): Promise<void> => {
    if (!googleClientId) {
      showToast('尚未設定 Google OAuth Client ID', 'error');
      return;
    }

    const localCounts = getBackupCounts(customers, orders, machines, releases, operationLogs);
    const cloudCounts = parseCounts(driveStatus.latest);
    if (!force && localCounts.totalRecords === 0 && (cloudCounts?.totalRecords || 0) > 0) {
      setConfirmModal({
        show: true,
        title: '阻擋空白備份上傳',
        message: '目前本地資料是空的，但 Google Drive 已經有非空白備份。為了避免新裝置誤把空資料當成最新備份，請確認你真的要上傳空白備份。',
        type: 'danger',
        checkboxLabel: '我確認要上傳空白備份',
        onConfirm: (checked) => {
          if (checked) uploadDriveData(true);
          else showToast('已取消空白備份上傳', 'error');
        }
      });
      return;
    }

    setDriveStatus(prev => ({ ...prev, loading: true, message: '正在壓縮圖片並建立 Google Drive 備份...' }));
    try {
      const token = resolveDriveTokenInput(tokenOverride) || getStoredDriveToken() || await requestGoogleDriveToken();
      storeDriveToken(token);
      const imageOptimization = await optimizeMachinesForDriveBackup(machines);
      const compactedOperationLogs = compactOperationLogsForBackup(operationLogs);
      const omittedSnapshotCount = operationLogs.filter(log => log.details?.restoreSnapshot || log.details?.undoSnapshot).length;
      const payload = await buildBackupData({
        machinesOverride: imageOptimization.machines,
        operationLogsOverride: compactedOperationLogs
      });
      setDriveStatus(prev => ({ ...prev, loading: true, message: '正在上傳 Google Drive 備份...' }));
      const uploaded = await uploadDriveBackup(token, payload);
      const files = await listDriveBackups(token);
      const now = new Date().toISOString();
      await setDoc(dbDoc('settings', 'global'), { lastBackupAt: now, lastDriveBackupAt: now }, { merge: true });
      const optimizationDetails = imageOptimization.stats.compressedCount > 0
        ? {
            imageCompressedCount: imageOptimization.stats.compressedCount,
            imageBytesBefore: imageOptimization.stats.beforeBytes,
            imageBytesAfter: imageOptimization.stats.afterBytes
          }
        : {};
      await addOperationLog('backup_upload', 'google_drive', 'Google Drive 備份已上傳', uploaded.name, {
        ...payload.backupMeta.counts,
        ...optimizationDetails,
        cloudBackupOmittedSnapshotCount: omittedSnapshotCount
      });
      const optimizationMessage = imageOptimization.stats.compressedCount > 0
        ? `，已壓縮 ${imageOptimization.stats.compressedCount} 張圖片：${formatFileSize(imageOptimization.stats.beforeBytes)} → ${formatFileSize(imageOptimization.stats.afterBytes)}`
        : '';
      const snapshotMessage = omittedSnapshotCount > 0
        ? `，已移除 ${omittedSnapshotCount} 筆大型還原快照`
        : '';
      setDriveStatus({
        connected: true,
        loading: false,
        latest: files[0] || uploaded,
        files,
        message: `Google Drive 備份已上傳${optimizationMessage}${snapshotMessage}`
      });
      const uploadedId = files.find(file => file.id === uploaded.id)?.id || files[0]?.id || uploaded.id;
      setSelectedDriveBackupId(uploadedId);
      showToast(`Google Drive 備份已上傳${optimizationMessage}${snapshotMessage}`);
    } catch (err) {
      if (allowRedirectRetry && isDrivePopupError(err)) {
        startGoogleDriveRedirect('upload');
        return;
      }
      if (isDriveAuthError(err)) {
        handleDriveAuthExpired(setDriveStatus, showToast, err);
        return;
      }
      const message = getDriveErrorMessage(err);
      setDriveStatus(prev => ({ ...prev, loading: false, message }));
      showToast(`雲端備份上傳失敗：${message}`, 'error');
    }
  }, [customers, orders, machines, releases, operationLogs, driveStatus.latest, googleClientId, setConfirmModal, showToast, buildBackupData, addOperationLog, setSelectedDriveBackupId]);

  const downloadDriveData = useCallback(async (fileId?: string, tokenOverride?: string, allowRedirectRetry = true): Promise<void> => {
    if (!googleClientId) {
      showToast('尚未設定 Google OAuth Client ID', 'error');
      return;
    }

    setDriveStatus(prev => ({ ...prev, loading: true, message: '正在讀取 Google Drive 備份...' }));
    try {
      const token = resolveDriveTokenInput(tokenOverride) || getStoredDriveToken() || await requestGoogleDriveToken();
      storeDriveToken(token);
      const files = driveStatus.files.length > 0 ? driveStatus.files : await listDriveBackups(token);
      const selectedFile = files.find(file => file.id === (fileId || selectedDriveBackupId)) || files[0];
      if (!selectedFile) {
        setDriveStatus({ connected: true, loading: false, latest: null, files: [], message: 'Google Drive 尚無備份' });
        showToast('Google Drive 尚無備份', 'error');
        return;
      }
      setSelectedDriveBackupId(selectedFile.id);

      const cloudCounts = parseCounts(selectedFile);
      const localCounts = getBackupCounts(customers, orders, machines, releases, operationLogs);
      const localLatestAt = getLatestDataTime(customers, orders, machines, releases);
      const cloudBackupAt = getDriveBackupTime(selectedFile);
      const proceed = async () => {
        setDriveStatus(prev => ({ ...prev, loading: true, message: '正在下載選取的雲端備份...' }));
        const downloaded = await downloadDriveBackup(token, selectedFile.id);
        setDriveStatus(prev => ({ ...prev, loading: true, message: '正在壓縮備份圖片並建立匯入預覽...' }));
        const prepared = await prepareImportPayloadForStorage(
          downloaded.data,
          selectedFile.name,
          Number(selectedFile.size) || downloaded.size
        );
        await savePendingDriveImport(prepared);
        setImportError(null);
        setImportPreview(createImportPreview(prepared));
        setActiveTab('settings');
        setDriveStatus({ connected: true, loading: true, latest: files[0] || selectedFile, files, message: '雲端備份已下載，正在套用到本機資料...' });
        await applyPreparedImport(prepared);
      };

      if (localCounts.totalRecords > 0) {
        setDriveStatus(prev => ({ ...prev, loading: false, latest: files[0] || selectedFile, files, message: '雲端備份已讀取，等待確認下載' }));
        setConfirmModal({
          show: true,
          title: '下載選取的雲端備份',
          message: [
            `本地資料：${formatBackupCounts(localCounts)}。最後修改：${localLatestAt ? formatDateTime(localLatestAt) : '尚無'}。`,
            `雲端備份：${formatBackupCounts(cloudCounts)}。備份時間：${cloudBackupAt ? formatDateTime(cloudBackupAt) : '未知'}。`,
            getBackupFreshness(localLatestAt, cloudBackupAt),
            '下載後只會顯示匯入預覽，不會立刻覆蓋；按「開始匯入」才會取代目前本地資料。'
          ].join('\n'),
          type: 'info',
          onConfirm: proceed
        });
        return;
      }

      await proceed();
    } catch (err) {
      if (allowRedirectRetry && isDrivePopupError(err)) {
        startGoogleDriveRedirect('download');
        return;
      }
      if (isDriveAuthError(err)) {
        handleDriveAuthExpired(setDriveStatus, showToast, err);
        return;
      }
      reportDriveImportError(err, '下載或解析雲端備份');
    }
  }, [customers, orders, machines, releases, operationLogs, driveStatus.files, selectedDriveBackupId, googleClientId, reportDriveImportError, setSelectedDriveBackupId, setConfirmModal, showToast, prepareImportPayloadForStorage, savePendingDriveImport, setImportError, setImportPreview, createImportPreview, applyPreparedImport, setActiveTab]);

  const deleteDriveBackupData = useCallback(async (fileId?: string, tokenOverride?: string): Promise<void> => {
    if (!googleClientId) {
      showToast('尚未設定 Google OAuth Client ID', 'error');
      return;
    }

    const selectedFile = driveStatus.files.find(file => file.id === (fileId || selectedDriveBackupId)) || driveStatus.latest;
    if (!selectedFile) {
      showToast('請先選擇要刪除的雲端備份', 'error');
      return;
    }

    setConfirmModal({
      show: true,
      title: '刪除雲端備份',
      message: [
        '確定要刪除這份 Google Drive 備份嗎？',
        getDriveBackupLabel(selectedFile),
        '刪除後無法從這個 APP 還原該備份版本。'
      ].join('\n'),
      type: 'danger',
      checkboxLabel: '我確認要刪除這份雲端備份',
      onConfirm: async (checked?: boolean) => {
        if (!checked) {
          showToast('已取消刪除雲端備份', 'error');
          return;
        }

        setDriveStatus(prev => ({ ...prev, loading: true, message: '正在刪除選取的雲端備份...' }));
        try {
          const token = resolveDriveTokenInput(tokenOverride) || getStoredDriveToken() || await requestGoogleDriveToken();
          storeDriveToken(token);
          await deleteDriveBackupFile(token, selectedFile.id);
          const files = await listDriveBackups(token);
          const nextSelected = files[0]?.id || '';
          setSelectedDriveBackupId(nextSelected);
          setDriveStatus({
            connected: true,
            loading: false,
            latest: files[0] || null,
            files,
            message: files.length > 0 ? '已刪除雲端備份，並重新讀取備份清單' : '已刪除雲端備份，目前 Google Drive 尚無備份'
          });
          await addOperationLog('backup_delete', 'google_drive', '已刪除 Google Drive 備份', selectedFile.name, {
            backupId: selectedFile.id,
            backupName: selectedFile.name,
            backupCreatedTime: selectedFile.createdTime,
            backupSize: selectedFile.size
          }, {
            createRestorePoint: false
          });
          showToast('已刪除選取的雲端備份');
        } catch (err) {
          if (isDrivePopupError(err)) {
            startGoogleDriveRedirect('refresh');
            return;
          }
          if (isDriveAuthError(err)) {
            handleDriveAuthExpired(setDriveStatus, showToast, err);
            return;
          }
          const message = getDriveErrorMessage(err);
          setDriveStatus(prev => ({ ...prev, loading: false, message }));
          showToast(`刪除雲端備份失敗：${message}`, 'error');
        }
      }
    });
  }, [googleClientId, driveStatus.files, driveStatus.latest, selectedDriveBackupId, setConfirmModal, setSelectedDriveBackupId, showToast, addOperationLog]);

  const connectGoogleDrive = useCallback(async (clientId?: string) => {
    if (clientId?.trim()) {
      localStorage.setItem(GOOGLE_CLIENT_ID_STORAGE_KEY, clientId.trim());
      setGoogleClientId(clientId.trim());
    }
    const activeClientId = clientId?.trim() || googleClientId;
    if (!activeClientId) {
      showToast('尚未設定 Google OAuth Client ID', 'error');
      return;
    }
    if (isMobileDriveAuthContext()) {
      clearDriveToken();
      setDriveStatus(prev => ({
        ...prev,
        connected: false,
        loading: true,
        message: '正在開啟 Google 同頁授權...'
      }));
      startGoogleDriveRedirect('refresh');
      return;
    }
    setDriveStatus(prev => ({ ...prev, loading: true, message: '正在登入 Google Drive...' }));
    try {
      const token = getStoredDriveToken() || await requestGoogleDriveToken();
      await listDriveBackups(token);
      setDriveStatus(prev => ({ ...prev, connected: true, loading: false, message: 'Google Drive 已登入，可直接備份' }));
      showToast('Google Drive 已登入');
    } catch (err) {
      if (isDrivePopupError(err)) {
        startGoogleDriveRedirect('refresh');
        return;
      }
      clearDriveToken();
      const message = getDriveErrorMessage(err);
      setDriveStatus(prev => ({ ...prev, connected: false, loading: false, message }));
      showToast(`Google Drive 登入失敗：${message}`, 'error');
    }
  }, [googleClientId, showToast]);

  const logoutGoogleDrive = useCallback(() => {
    clearDriveToken();
    setDriveStatus(prev => ({
      ...prev,
      connected: false,
      latest: null,
      files: [],
      message: 'Google Drive 已登出'
    }));
    showToast('Google Drive 已登出');
  }, [showToast]);

  useEffect(() => {
    if (driveStatus.files.length === 0) return;
    const stillExists = selectedDriveBackupId && driveStatus.files.some(file => file.id === selectedDriveBackupId);
    if (!stillExists) {
      setSelectedDriveBackupId(driveStatus.files[0].id);
    }
  }, [driveStatus.files, selectedDriveBackupId, setSelectedDriveBackupId]);

  useEffect(() => {
    if (googleClientId) {
      loadGoogleIdentityScript().catch(() => {});
      const token = getStoredDriveToken();
      if (token) {
        setDriveStatus(prev => ({ ...prev, connected: true, message: 'Google Drive 已登入，可直接備份' }));
      }
    }
  }, [googleClientId]);

  useEffect(() => {
    if (!localDataReady) return;
    let cancelled = false;

    loadPendingDriveImport()
      .then((prepared) => {
        if (cancelled || !prepared) return;
        setImportError(null);
        setImportPreview(createImportPreview(prepared));
        setActiveTab('settings');
        setDriveStatus(prev => ({
          ...prev,
          connected: Boolean(getStoredDriveToken()) || prev.connected,
          loading: false,
          message: '已恢復雲端備份匯入預覽，請按「開始匯入」套用資料'
        }));
        showToast('已恢復雲端備份匯入預覽，請按開始匯入');
      })
      .catch((err) => {
        console.warn('Pending drive import restore failed', err);
      });

    return () => {
      cancelled = true;
    };
  }, [localDataReady, loadPendingDriveImport, setImportError, setImportPreview, createImportPreview, setActiveTab, showToast]);

  useEffect(() => {
    if (!localDataReady) return;
    let redirectResult: { token: string; action: DriveRedirectAction } | null = null;
    try {
      redirectResult = consumeGoogleDriveRedirect();
    } catch (err) {
      const message = getDriveErrorMessage(err);
      clearDriveToken();
      setDriveStatus(prev => ({
        ...prev,
        connected: false,
        loading: false,
        message
      }));
      showToast(message, 'error');
      return;
    }
    if (!redirectResult) return;
    showToast('Google 授權完成，正在接續雲端備份操作');
    if (redirectResult.action === 'upload') {
      uploadDriveData(false, redirectResult.token, false);
    } else if (redirectResult.action === 'download') {
      downloadDriveData(undefined, redirectResult.token, false);
    } else {
      refreshDriveBackups(redirectResult.token, false);
    }
  }, [localDataReady, uploadDriveData, downloadDriveData, refreshDriveBackups, showToast]);

  return {
    googleClientId,
    driveStatus,
    setDriveStatus,
    selectedDriveBackupId,
    setSelectedDriveBackupId,
    connectGoogleDrive,
    logoutGoogleDrive,
    uploadDriveData,
    downloadDriveData,
    deleteDriveBackupData,
    refreshDriveBackups
  };
};
