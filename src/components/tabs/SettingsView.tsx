import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  Plus, List, Package, Users, LayoutDashboard, Settings,
  Search, Printer, Copy, Download, Upload, Trash2,
  LogOut, ChevronRight, CheckCircle2, AlertCircle, X,
  ArrowLeft, Save, RefreshCw, TrendingUp, MessageSquare,
  Coins, ArrowRight, Database, Home, ArrowRightLeft, UserPlus, User as UserIcon,
  Grid2x2, LayoutGrid, Edit2, Calendar
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { useReactToPrint } from 'react-to-print';
import { format } from 'date-fns';
import { toZonedTime } from 'date-fns-tz';
import {
  collection, doc, setDoc, updateDoc, deleteDoc,
  serverTimestamp, getDoc, getDocs, writeBatch,
  getDocFromServer, increment, enableNetwork, disableNetwork, waitForPendingWrites
} from '../../localDb';
import { auth, db, col, dbDoc } from '../../localData';
import { cn } from '../../lib/utils';
import type { Customer, MachineVariantDetail, OperationLog, Order, OrderItem, SystemSettings } from '../../types';
import {
  DEFAULT_NOTIFICATION_TEMPLATE,
  DEFAULT_PRICE_MAP,
  TAIWAN_TZ
} from '../../constants';
import {
  getCurrentDateTimeInputValue,
  getItemTimelineValue,
  getTimeValue,
  sortOperationLogsByTimeDesc,
  type TimelineFilterType,
  toDateTimeInputValue,
  fromDateTimeInputValue
} from '../../utils/dateTime';
import {
  normalizeCustomer,
  normalizeCustomerAliases,
  normalizeCustomerNameKey,
  normalizeMachine,
  normalizeOperationLog,
  normalizeOrder,
  normalizeOrderItem,
  normalizeSettings,
  normalizeVariantDetails,
  normalizeVariantNames
} from '../../utils/normalize';
import {
  customerMatchesName,
  findCustomerByName,
  getCustomerNameSuggestions
} from '../../utils/customerSearch';
import { hasBlankVariantRecognitionInfo } from '../../utils/machineSearch';
import { calculateHash, compressImageFile, hashDistance } from '../../utils/imageUtils';
import { SuggestiveInput } from '../shared';
import { addOperationLog, createRestoreSnapshot, type RestoreSnapshot } from '../../hooks/useOperationLog';
import type { ImportPreview } from '../../hooks/useImportExport';
import {
  DriveStatus as DriveBackupStatus,
  formatFileSize,
  getBackupCounts,
  getDriveBackupLabel,
  getDriveBackupTime,
  getLatestDataTime,
  parseCounts
} from '../../hooks/useGoogleDrive';
import {
  OperationType,
  createDefaultVariantDetails,
  fillBlankVariantDetailsOnly,
  formatDateTime,
  getActionableErrorMessage,
  handleLocalDataError,
  mergeVariantDetailsForExistingMachine,
  requestMachineRecognition,
  safeJsonStringify
} from './tabSupport';

const OCR_MODEL_OPTIONS = [
  {
    value: 'gemini-2.5-flash',
    label: 'Gemini 2.5 Flash',
    description: '免費推薦，速度快'
  },
  {
    value: 'gemini-2.5-flash-lite',
    label: 'Gemini 2.5 Flash-Lite',
    description: '高流量備援，最省配額'
  },
  {
    value: 'gemini-2.5-pro',
    label: 'Gemini 2.5 Pro',
    description: '最強，適合複雜收據'
  }
] as const;

export const SettingsView = ({ 
  settings, 
  showToast,
  setConfirmModal,
  exportData,
  importData,
  importPreview,
  confirmImport,
  clearImportPreview,
  importInProgress,
  importError,
  driveStatus,
  operationLogs,
  restoreFromLog,
  googleClientId,
  connectGoogleDrive,
  logoutGoogleDrive,
  uploadDriveData,
  downloadDriveData,
  deleteDriveBackupData,
  refreshDriveBackups,
  selectedDriveBackupId,
  setSelectedDriveBackupId
}: { 
  settings: SystemSettings | null, 
  showToast: (m: string, t?: 'success' | 'error') => void,
  setConfirmModal: (m: any) => void,
  exportData: () => Promise<void>,
  importData: (e: React.ChangeEvent<HTMLInputElement>) => void,
  importPreview: ImportPreview | null,
  confirmImport: () => void,
  clearImportPreview: () => void,
  importInProgress: boolean,
  importError: string | null,
  driveStatus: DriveBackupStatus,
  operationLogs: OperationLog[],
  restoreFromLog: (log: OperationLog, mode?: 'restore' | 'undo') => void,
  googleClientId: string,
  connectGoogleDrive: () => void,
  logoutGoogleDrive: () => void,
  uploadDriveData: (force?: boolean) => Promise<void>,
  downloadDriveData: () => void,
  deleteDriveBackupData: () => void,
  refreshDriveBackups: () => void,
  selectedDriveBackupId: string,
  setSelectedDriveBackupId: (id: string) => void
}) => {
  const [template, setTemplate] = useState(settings?.notificationTemplate || '');
  const [priceMap, setPriceMap] = useState<Record<number, any>>(settings?.priceMap || DEFAULT_PRICE_MAP);
  const [ocrModel, setOcrModel] = useState<string>(settings?.ocrModel || 'gemini-2.5-flash');
  const [newJpy, setNewJpy] = useState('');
  const [newTwd, setNewTwd] = useState('');
  const [operationLogQuery, setOperationLogQuery] = useState('');
  const [operationLogType, setOperationLogType] = useState('all');

  useEffect(() => {
    if (settings) {
      setTemplate(settings.notificationTemplate || '');
      setPriceMap(settings.priceMap || DEFAULT_PRICE_MAP);
      setOcrModel(settings?.ocrModel || 'gemini-2.5-flash');
    }
  }, [settings]);

  const saveSettings = async () => {
    try {
      const cleanedPriceMap: Record<number, number> = {};
      Object.entries(priceMap).forEach(([k, v]) => {
        const numV = parseInt(v as string);
        if (!isNaN(numV)) cleanedPriceMap[parseInt(k)] = numV;
      });

      showToast('設定已儲存');
      await setDoc(dbDoc('settings', 'global'), {
        notificationTemplate: template,
        priceMap: cleanedPriceMap,
        ocrModel
      }, { merge: true });
      await addOperationLog('settings_update', 'settings', '設定已更新');
    } catch (err) {
      handleLocalDataError(err, OperationType.WRITE, 'settings/global');
    }
  };

  const addPriceMapping = () => {
    const jpy = parseInt(newJpy);
    const twd = parseInt(newTwd);
    if (isNaN(jpy) || isNaN(twd)) return;
    setPriceMap({ ...priceMap, [jpy]: twd });
    setNewJpy('');
    setNewTwd('');
  };

  const removePriceMapping = (jpy: number) => {
    const newMap = { ...priceMap };
    delete newMap[jpy];
    setPriceMap(newMap);
  };

  const clearAllData = async () => {
    setConfirmModal({
      show: true,
      title: '刪除全部資料',
      message: '確定要刪除所有訂單、機台、顧客與釋出資料嗎？系統會先建立本機 JSON 安全備份；若已登入 Google Drive，也會先嘗試建立雲端安全備份。通知範本、價格設定與操作紀錄會保留，可從操作紀錄復原。',
      type: 'danger',
      checkboxLabel: '我確認已理解：刪除前會建立安全備份，但仍要清空目前資料',
      onConfirm: async (checked?: boolean) => {
        if (!checked) {
          showToast('已取消刪除：需要勾選確認才會清空資料', 'error');
          return;
        }
        try {
          const undoSnapshot = await createRestoreSnapshot();
          await exportData();
          if (googleClientId && driveStatus.connected) {
            await uploadDriveData(false);
          }
          const collections = ['orders', 'machines', 'customers', 'releases'];
          for (const colName of collections) {
            const snapshot = await getDocs(col(colName));
            let currentPromises: Promise<void>[] = [];
            for (const doc of snapshot.docs) {
              currentPromises.push(deleteDoc(doc.ref));
              if (currentPromises.length >= 100) {
                await Promise.all(currentPromises);
                currentPromises = [];
              }
            }
            if (currentPromises.length > 0) {
              await Promise.all(currentPromises);
            }
          }
          window.dispatchEvent(new CustomEvent('cuibo-clear-local-data'));
          await addOperationLog('clear_data', 'system', '已刪除全部資料，刪除前已建立安全備份', undefined, {
            undoSnapshot,
            safetyBackup: true,
            driveBackupAttempted: Boolean(googleClientId && driveStatus.connected)
          });
          showToast('全部資料已清除，刪除前已建立安全備份');
        } catch (err: any) {
          showToast(`清除失敗：${getActionableErrorMessage(err)}`, 'error');
          handleLocalDataError(err, OperationType.DELETE, 'multiple_collections');
        }
      }
    });
  };

  const filteredOperationLogs = sortOperationLogsByTimeDesc(operationLogs).filter(log => {
    const typeMatched = operationLogType === 'all' || log.action === operationLogType || log.targetType === operationLogType;
    const keyword = operationLogQuery.trim().toLowerCase();
    const keywordMatched = !keyword || [
      log.message,
      log.action,
      log.targetType,
      log.targetName,
      safeJsonStringify(log.details || {})
    ].some(value => String(value || '').toLowerCase().includes(keyword));
    return typeMatched && keywordMatched;
  });

  const operationLogLabelMap: Record<string, string> = {
    restore: '還原資料',
    undo: '復原操作',
    import: '匯入備份',
    backup: '備份',
    backup_export: '匯出本機備份',
    backup_upload: '上傳雲端備份',
    backup_delete: '刪除雲端備份',
    local_file: '本機檔案',
    google_drive: 'Google 雲端',
    operationLog: '操作紀錄',
    order_create: '新增訂單',
    order_delete: '刪除訂單',
    order_item_delete: '刪除訂單項目',
    order: '訂單',
    machine_create: '建立機台',
    machine_update: '修改機台',
    machine_variant_details_update: '補上機台款式辨識資料',
    machine_delete: '刪除機台',
    machine: '機台',
    customer_delete: '刪除顧客',
    customer_alias_update: '修改顧客別名',
    customer_rename: '顧客改名',
    customer: '顧客',
    release_create: '建立釋出',
    release_cancel: '取消釋出',
    release_transfer: '釋出成交轉讓',
    release: '釋出',
    transfer: '轉讓',
    exchange: '交換',
    settings_update: '修改設定',
    settings: '設定',
    clear_data: '清空資料',
    system: '系統'
  };
  const getOperationLogLabel = (value?: string) => value ? (operationLogLabelMap[value] || value) : '';
  const operationTypes = Array.from(new Set(operationLogs.flatMap(log => [log.action, log.targetType]).filter(Boolean)));
  const selectedDriveBackup = driveStatus.files.find(file => file.id === selectedDriveBackupId)
    || driveStatus.latest
    || null;

  return (
    <div className="space-y-6 pb-20">
      {/* OCR 辨識模型 */}
      <div className="bg-card-white p-6 rounded-3xl card-shadow">
        <h3 className="text-sm font-bold text-ink/40 uppercase tracking-widest mb-1">
          OCR 辨識模型
        </h3>
        <p className="text-xs text-ink/40 mb-4">OCR 辨識模型</p>
        <div className="space-y-3">
          {OCR_MODEL_OPTIONS.map(option => (
            <button
              key={option.value}
              type="button"
              onClick={() => setOcrModel(option.value)}
              className={`w-full text-left px-5 py-4 rounded-2xl border-2 transition-all ${
                ocrModel === option.value
                  ? 'border-blue-400 bg-blue-50'
                  : 'border-transparent bg-sand/40 hover:bg-sand/70'
              }`}
            >
              <div className="flex items-center justify-between">
                <div>
                  <p className={`font-bold text-base ${ocrModel === option.value ? 'text-blue-600' : 'text-ink'}`}>
                    {option.label}
                  </p>
                  <p className="text-xs text-ink/50 mt-0.5">{option.description}</p>
                </div>
                {ocrModel === option.value && (
                  <div className="w-5 h-5 rounded-full bg-blue-500 flex items-center justify-center flex-shrink-0">
                    <div className="w-2.5 h-2.5 rounded-full bg-white" />
                  </div>
                )}
              </div>
            </button>
          ))}
        </div>
        <p className="text-xs text-ink/40 mt-3">
          免費推薦 Flash，複雜多國語言收據可選 Pro（配額較少）
        </p>
      </div>

      <div className="bg-card-white p-6 rounded-3xl card-shadow">
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-sm font-bold text-ink/40 uppercase tracking-widest flex items-center gap-2">
            <MessageSquare className="w-4 h-4" /> 通知範本設定
          </h3>
          <button onClick={saveSettings} className="px-3 py-1 bg-primary-blue text-white rounded-lg text-sm font-bold shadow-sm">儲存</button>
        </div>
        <textarea 
          className="w-full h-40 p-4 bg-background rounded-2xl border-none focus:ring-2 focus:ring-primary-blue text-sm font-medium leading-relaxed"
          value={template}
          onChange={(e) => setTemplate(e.target.value)}
          onBlur={saveSettings}
          placeholder="輸入通知範本..."
        />
        <div className="mt-4 p-4 bg-background rounded-xl">
          <p className="text-[10px] font-bold text-ink/30 uppercase mb-2">可用變數</p>
          <div className="flex flex-wrap gap-2">
            {['{orderId}', '{customerName}', '{items}', '{totalAmount}'].map(v => (
              <code key={v} className="px-2 py-1 bg-card-white rounded text-[10px] font-bold text-primary-blue">{v}</code>
            ))}
          </div>
        </div>
      </div>

      <div className="bg-card-white p-6 rounded-3xl card-shadow">
        <h3 className="text-sm font-bold text-ink/40 uppercase tracking-widest mb-4 flex items-center gap-2">
          <Coins className="w-4 h-4" /> 價格對照表 (JPY → TWD)
        </h3>
        <div className="space-y-3 mb-6">
          {Object.entries(priceMap).sort(([a], [b]) => parseInt(a) - parseInt(b)).map(([jpy, twd]) => (
            <div key={jpy} className="flex items-center justify-between p-3 bg-background rounded-xl">
              <div className="flex items-center gap-4 flex-1">
                <span className="text-sm font-bold text-ink/40 w-12 text-right">¥{jpy}</span>
                <ArrowRight className="w-4 h-4 text-ink/20" />
                <div className="flex items-center gap-2">
                  <span className="text-sm font-bold text-ink">NT$</span>
                  <input 
                    type="number" 
                    value={twd}
                    onChange={(e) => setPriceMap({ ...priceMap, [parseInt(jpy)]: e.target.value })}
                    className="w-20 px-2 py-1 bg-card-white rounded-lg border-none text-sm font-bold text-ink focus:ring-2 focus:ring-primary-blue"
                  />
                </div>
              </div>
              <button onClick={() => removePriceMapping(parseInt(jpy))} className="text-ink/20 hover:text-red-500 ml-4">
                <Trash2 className="w-4 h-4" />
              </button>
            </div>
          ))}
        </div>
        <div className="flex gap-2">
          <input 
            type="number" 
            placeholder="日幣 (¥)" 
            value={newJpy}
            onChange={(e) => setNewJpy(e.target.value)}
            className="flex-1 px-4 py-3 bg-background rounded-xl border-none text-sm font-bold"
          />
          <input 
            type="number" 
            placeholder="台幣 ($)" 
            value={newTwd}
            onChange={(e) => setNewTwd(e.target.value)}
            className="flex-1 px-4 py-3 bg-background rounded-xl border-none text-sm font-bold"
          />
          <button 
            onClick={addPriceMapping}
            className="px-4 py-3 bg-ink text-white rounded-xl font-bold text-sm"
          >
            新增
          </button>
        </div>
      </div>

      <button 
        onClick={saveSettings}
        className="w-full py-4 bg-primary-blue text-white rounded-2xl font-bold shadow-lg shadow-primary-blue/20"
      >
        儲存所有設定
      </button>

      <div className="bg-card-white p-6 rounded-3xl card-shadow">
        <h3 className="text-sm font-bold text-ink/40 uppercase tracking-widest mb-4">系統維護</h3>
        <div className="grid grid-cols-2 gap-3">
          <button onClick={exportData} className="p-4 bg-background rounded-2xl flex flex-col items-center gap-2 text-ink/60 hover:bg-ink/5 transition-colors">
            <Download className="w-5 h-5" />
            <span className="text-[10px] font-bold">匯出資料</span>
          </button>
          
          <label className="p-4 bg-background rounded-2xl flex flex-col items-center gap-2 text-ink/60 hover:bg-ink/5 transition-colors cursor-pointer">
            <Upload className="w-5 h-5" />
            <span className="text-[10px] font-bold">匯入資料</span>
            <input type="file" accept=".json" className="hidden" onChange={importData} />
          </label>
          <button 
            onClick={clearAllData}
            className="p-4 bg-background rounded-2xl flex flex-col items-center gap-2 text-red-500/60 hover:bg-red-500/5 transition-colors"
          >
            <Database className="w-5 h-5" />
            <span className="text-[10px] font-bold">刪除全部資料</span>
          </button>
        </div>
        {importPreview && (
          <div className="mt-4 rounded-2xl bg-background p-4">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="break-all text-sm font-bold text-ink">{importPreview.fileName}</p>
                <p className="mt-1 text-xs text-ink/50">{formatFileSize(importPreview.fileSize)}</p>
              </div>
              <button
                onClick={clearImportPreview}
                className="rounded-xl bg-card-white px-3 py-2 text-xs font-bold text-ink/60"
              >
                清除
              </button>
            </div>
            <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-5">
              <div className="rounded-xl bg-card-white p-3"><p className="text-[10px] font-bold text-ink/40">顧客</p><p className="text-sm font-bold text-ink">{importPreview.counts.customers}</p></div>
              <div className="rounded-xl bg-card-white p-3"><p className="text-[10px] font-bold text-ink/40">訂單</p><p className="text-sm font-bold text-ink">{importPreview.counts.orders}</p></div>
              <div className="rounded-xl bg-card-white p-3"><p className="text-[10px] font-bold text-ink/40">機台</p><p className="text-sm font-bold text-ink">{importPreview.counts.machines}</p></div>
              <div className="rounded-xl bg-card-white p-3"><p className="text-[10px] font-bold text-ink/40">釋出</p><p className="text-sm font-bold text-ink">{importPreview.counts.releases}</p></div>
              <div className="rounded-xl bg-card-white p-3"><p className="text-[10px] font-bold text-ink/40">圖片</p><p className="text-sm font-bold text-ink">{importPreview.counts.images}</p></div>
            </div>
            {importPreview.warnings.length > 0 && (
              <div className="mt-4 space-y-2">
                {importPreview.warnings.map((warning) => (
                  <div key={warning} className="rounded-xl bg-amber-50 px-3 py-2 text-xs font-medium text-amber-700">
                    {warning}
                  </div>
                ))}
              </div>
            )}
            <button
              onClick={confirmImport}
              disabled={importInProgress}
              className="mt-4 w-full rounded-2xl bg-primary-blue py-4 font-bold text-white shadow-lg shadow-primary-blue/20 disabled:opacity-60"
            >
              {importInProgress ? '匯入中...' : '開始匯入'}
            </button>
          </div>
        )}
        {importError && (
          <div className="mt-4 rounded-2xl border border-red-200 bg-red-50 p-4 text-sm font-bold text-red-600">
            {importError}
          </div>
        )}
      </div>

      <div className="bg-card-white p-6 rounded-3xl card-shadow">
        <div className="flex items-start justify-between gap-3 mb-4">
          <div>
            <h3 className="text-sm font-bold text-ink/40 uppercase tracking-widest">Google Drive 備份</h3>
            <p className="mt-1 text-xs font-medium text-ink/45">
              上傳會建立新版本，不會覆蓋舊備份；下載會先讀取成匯入預覽，確認後才會覆蓋本地資料。
            </p>
          </div>
          <button
            onClick={() => refreshDriveBackups()}
            disabled={driveStatus.loading}
            className="rounded-xl bg-background p-3 text-ink/50 hover:text-ink disabled:opacity-50"
            title="重新讀取雲端備份"
          >
            <RefreshCw className={cn('w-4 h-4', driveStatus.loading && 'animate-spin')} />
          </button>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <button
            onClick={() => connectGoogleDrive()}
            disabled={driveStatus.loading || !googleClientId}
            className="p-4 bg-background rounded-2xl flex flex-col items-center gap-2 text-ink/60 hover:bg-ink/5 transition-colors disabled:opacity-50"
          >
            <CheckCircle2 className="w-5 h-5" />
            <span className="text-[10px] font-bold">{driveStatus.connected ? '已連線雲端' : '登入/重新授權'}</span>
          </button>
          <button
            onClick={() => logoutGoogleDrive()}
            disabled={driveStatus.loading || !driveStatus.connected}
            className="p-4 bg-background rounded-2xl flex flex-col items-center gap-2 text-red-500/60 hover:bg-red-500/5 transition-colors disabled:opacity-50"
          >
            <LogOut className="w-5 h-5" />
            <span className="text-[10px] font-bold">登出雲端</span>
          </button>
          <button
            onClick={() => uploadDriveData(false)}
            disabled={driveStatus.loading || !googleClientId}
            className="p-4 bg-background rounded-2xl flex flex-col items-center gap-2 text-ink/60 hover:bg-ink/5 transition-colors disabled:opacity-50"
          >
            <Upload className="w-5 h-5" />
            <span className="text-[10px] font-bold">上傳雲端備份</span>
          </button>
          <button
            onClick={() => downloadDriveData()}
            disabled={driveStatus.loading || !googleClientId}
            className="p-4 bg-background rounded-2xl flex flex-col items-center gap-2 text-ink/60 hover:bg-ink/5 transition-colors disabled:opacity-50"
          >
            <Download className="w-5 h-5" />
            <span className="text-[10px] font-bold">下載選取備份</span>
          </button>
          <button
            onClick={() => deleteDriveBackupData()}
            disabled={driveStatus.loading || !googleClientId || !selectedDriveBackup}
            className="p-4 bg-background rounded-2xl flex flex-col items-center gap-2 text-red-500/60 hover:bg-red-500/5 transition-colors disabled:opacity-50"
          >
            <Trash2 className="w-5 h-5" />
            <span className="text-[10px] font-bold">刪除選取備份</span>
          </button>
        </div>

        {driveStatus.files.length > 0 && (
          <div className="mt-4 rounded-2xl bg-background p-4">
            <label className="text-[10px] font-bold uppercase tracking-widest text-ink/35">
              選擇要下載的備份版本
            </label>
            <select
              value={selectedDriveBackup?.id || ''}
              onChange={(event) => setSelectedDriveBackupId(event.target.value)}
              className="mt-2 w-full rounded-2xl border-none bg-card-white px-4 py-3 text-sm font-bold text-ink outline-none focus:ring-2 focus:ring-primary-blue"
            >
              {driveStatus.files.map((file, index) => (
                <option key={file.id} value={file.id}>
                  {index === 0 ? '最新｜' : ''}{getDriveBackupLabel(file)}
                </option>
              ))}
            </select>
            <p className="mt-2 text-xs font-medium text-ink/45">
              不選時會使用最新備份；你也可以在這裡改選舊版本再下載。
            </p>
          </div>
        )}

        <p className="mt-3 text-xs font-medium text-ink/45">
          手機瀏覽器通常不會顯示 Google 彈出視窗；請使用「登入/重新授權」，系統會改用同頁授權後自動回到 APP。
        </p>

        <div className="mt-4 rounded-2xl bg-background p-4">
          <p className="text-[10px] font-bold text-ink/35 uppercase">雲端狀態</p>
          <p className="mt-1 text-sm font-bold text-ink">
            {driveStatus.loading ? '處理中...' : driveStatus.message}
          </p>
          {selectedDriveBackup && (
            <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-5">
              <div className="rounded-xl bg-card-white p-3"><p className="text-[10px] font-bold text-ink/40">顧客</p><p className="text-sm font-bold text-ink">{parseCounts(selectedDriveBackup)?.customers ?? '-'}</p></div>
              <div className="rounded-xl bg-card-white p-3"><p className="text-[10px] font-bold text-ink/40">訂單</p><p className="text-sm font-bold text-ink">{parseCounts(selectedDriveBackup)?.orders ?? '-'}</p></div>
              <div className="rounded-xl bg-card-white p-3"><p className="text-[10px] font-bold text-ink/40">機台</p><p className="text-sm font-bold text-ink">{parseCounts(selectedDriveBackup)?.machines ?? '-'}</p></div>
              <div className="rounded-xl bg-card-white p-3"><p className="text-[10px] font-bold text-ink/40">釋出</p><p className="text-sm font-bold text-ink">{parseCounts(selectedDriveBackup)?.releases ?? '-'}</p></div>
              <div className="rounded-xl bg-card-white p-3"><p className="text-[10px] font-bold text-ink/40">圖片</p><p className="text-sm font-bold text-ink">{parseCounts(selectedDriveBackup)?.images ?? '-'}</p></div>
            </div>
          )}
          {selectedDriveBackup && (
            <p className="mt-3 text-xs font-medium text-ink/45">目前選取備份：{getDriveBackupTime(selectedDriveBackup) ? formatDateTime(getDriveBackupTime(selectedDriveBackup)) : '時間未知'}</p>
          )}
        </div>
      </div>

      <div className="bg-card-white p-6 rounded-3xl card-shadow">
        <div className="mb-4 flex items-center justify-between">
          <h3 className="text-sm font-bold text-ink/40 uppercase tracking-widest">操作紀錄</h3>
          <span className="rounded-lg bg-background px-2 py-1 text-[10px] font-bold text-ink/40">
            顯示 {Math.min(filteredOperationLogs.length, 300)} / {operationLogs.length} 筆
          </span>
        </div>
        <div className="mb-4 grid gap-2 sm:grid-cols-[1fr_auto]">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink/30" />
            <input
              value={operationLogQuery}
              onChange={(e) => setOperationLogQuery(e.target.value)}
              placeholder="搜尋顧客、機台、款式、操作內容..."
              className="w-full rounded-2xl border-none bg-background py-3 pl-10 pr-4 text-sm font-medium outline-none focus:ring-2 focus:ring-primary-blue"
            />
          </div>
          <select
            value={operationLogType}
            onChange={(e) => setOperationLogType(e.target.value)}
            className="rounded-2xl border-none bg-background px-4 py-3 text-sm font-bold text-ink outline-none focus:ring-2 focus:ring-primary-blue"
          >
            <option value="all">全部操作</option>
            {operationTypes.map(type => (
              <option key={type} value={type}>{getOperationLogLabel(type)}</option>
            ))}
          </select>
        </div>
        <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
          {operationLogs.length === 0 ? (
            <p className="rounded-2xl bg-background p-4 text-center text-sm font-medium text-ink/30">目前沒有操作紀錄</p>
          ) : filteredOperationLogs.length === 0 ? (
            <p className="rounded-2xl bg-background p-4 text-center text-sm font-medium text-ink/30">找不到符合條件的操作紀錄</p>
          ) : (
            filteredOperationLogs.slice(0, 300).map(log => (
              <div key={log.id} className="rounded-2xl bg-background p-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="break-words text-sm font-bold text-ink">{log.message}</p>
                    <p className="mt-1 text-[10px] font-bold tracking-wide text-ink/35">
                      {getOperationLogLabel(log.action)} / {getOperationLogLabel(log.targetType)}
                      {log.details?.restorePointExpired ? ' / 還原點已過期' : ''}
                    </p>
                  </div>
                  <div className="flex flex-shrink-0 flex-col items-end gap-2">
                    <span className="text-xs font-bold text-ink/40">{formatDateTime(log.createdAt)}</span>
                    {log.quantity !== undefined && (
                      <span className="rounded-full bg-primary-blue/10 px-2.5 py-0.5 text-[10px] font-bold text-primary-blue">
                        {log.quantity} 顆
                      </span>
                    )}
                    {log.details?.undoSnapshot && (
                      <button
                        onClick={() => restoreFromLog(log, 'undo')}
                        className="rounded-lg bg-orange-500 px-3 py-1.5 text-[10px] font-bold text-white"
                      >
                        復原此操作
                      </button>
                    )}
                    {log.details?.restoreSnapshot ? (
                      <button
                        onClick={() => restoreFromLog(log, 'restore')}
                        className="rounded-lg bg-primary-blue px-3 py-1.5 text-[10px] font-bold text-white"
                      >
                        還原到這裡
                      </button>
                    ) : !log.details?.undoSnapshot ? (
                      <span className="rounded-lg bg-card-white px-3 py-1.5 text-[10px] font-bold text-ink/30">不可還原</span>
                    ) : null}
                  </div>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};


