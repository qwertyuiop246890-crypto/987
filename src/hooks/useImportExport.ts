import { Dispatch, SetStateAction, useCallback, useState } from 'react';
import { format } from 'date-fns';
import { toZonedTime } from 'date-fns-tz';
import localforage from 'localforage';
import { replaceCollection, setDoc } from '../localDb';
import { dbDoc } from '../localData';
import { GOOGLE_DRIVE_PENDING_IMPORT_KEY, IMPORT_COLLECTIONS, POST_IMPORT_TAB_KEY, TAIWAN_TZ } from '../constants';
import { Customer, OperationLog, Order, OrderItem, SystemSettings } from '../types';
import {
  normalizeCustomer,
  normalizeMachine,
  normalizeOperationLog,
  normalizeOrder,
  normalizeRelease,
  normalizeSettings,
  optionalIsoString
} from '../utils/normalize';
import { compressDataUrlImage, estimateDataUrlBytes } from '../utils/imageUtils';
import { getTimeValue, sortOperationLogsByTimeDesc } from '../utils/dateTime';
import { BackupCounts, formatFileSize, getBackupCounts } from './useGoogleDrive';
import { RestoreSnapshot } from './useOperationLog';

export type PreparedImport = {
  fileName: string;
  fileSize: number;
  counts: Record<ImportCollectionKey, number> & { images: number };
  warnings: string[];
  payload: {
    customers: Customer[];
    orders: Order[];
    machines: any[];
    releases: any[];
    operationLogs: OperationLog[];
    settings: Omit<SystemSettings, 'id'> | null;
  };
};

export type ImportPreview = Omit<PreparedImport, 'payload'>;

type ImportCollectionKey = 'customers' | 'orders' | 'machines' | 'releases' | 'operationLogs';

type BackupPayload = {
  customers: Customer[];
  orders: Order[];
  settings: SystemSettings | null;
  machines: any[];
  releases: any[];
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

type DriveStatusSetter = Dispatch<SetStateAction<{
  connected: boolean;
  loading: boolean;
  latest: any;
  files: any[];
  message: string;
}>>;

type UseImportExportDeps = {
  customers: Customer[];
  orders: Order[];
  machines: any[];
  releases: any[];
  operationLogs: OperationLog[];
  settings: SystemSettings | null;
  setCustomers: Dispatch<SetStateAction<Customer[]>>;
  setOrders: Dispatch<SetStateAction<Order[]>>;
  setMachines: Dispatch<SetStateAction<any[]>>;
  setReleases: Dispatch<SetStateAction<any[]>>;
  setOperationLogs: Dispatch<SetStateAction<OperationLog[]>>;
  setSettings: Dispatch<SetStateAction<SystemSettings | null>>;
  setActiveTab: Dispatch<SetStateAction<string>>;
  storeTab: (key: string, tab: string) => void;
  showToast: (message: string, type?: 'success' | 'error') => void;
  setConfirmModal: Dispatch<SetStateAction<any>>;
  addOperationLog: (
    action: string,
    targetType: string,
    message: string,
    targetName?: string,
    details?: Record<string, any>,
    options?: { createRestorePoint?: boolean }
  ) => Promise<void>;
  createRestoreSnapshot: () => Promise<RestoreSnapshot>;
  getActionableErrorMessage: (error: unknown) => string;
  setDriveStatus?: DriveStatusSetter;
  onImportComplete?: () => void;
};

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

const yieldToBrowser = () => new Promise<void>(resolve => window.setTimeout(resolve, 0));

const getDeviceId = () => {
  const storageKey = 'cuibo_gasha_device_id';
  const existing = localStorage.getItem(storageKey);
  if (existing) return existing;
  const next = crypto.randomUUID();
  localStorage.setItem(storageKey, next);
  return next;
};

const sortById = <T extends { id: string }>(items: T[]) => [...items].sort((a, b) => a.id.localeCompare(b.id));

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

const optimizeMachinesForExport = async (sourceMachines: any[]) => {
  const nextMachines = sourceMachines.map(machine => ({ ...machine }));

  for (let index = 0; index < nextMachines.length; index += 1) {
    const machine = nextMachines[index];
    const imageUrl = typeof machine?.imageUrl === 'string' ? machine.imageUrl : '';
    if (!imageUrl.startsWith('data:image/')) continue;

    let nextImageUrl = imageUrl;
    if (estimateDataUrlBytes(nextImageUrl) > 260 * 1024) {
      nextImageUrl = await compressDataUrlImage(nextImageUrl, 860, 860, 0.68);
    }
    if (estimateDataUrlBytes(nextImageUrl) > 380 * 1024) {
      nextImageUrl = await compressDataUrlImage(nextImageUrl, 680, 680, 0.58);
    }

    if (nextImageUrl !== imageUrl) {
      nextMachines[index] = {
        ...machine,
        imageUrl: nextImageUrl,
        imageOptimizedAt: machine?.imageOptimizedAt || new Date().toISOString()
      };
    }

    if (index > 0 && index % 8 === 0) await yieldToBrowser();
  }

  return nextMachines;
};

export const savePendingDriveImport = async (prepared: PreparedImport) => {
  await localforage.setItem(GOOGLE_DRIVE_PENDING_IMPORT_KEY, prepared);
};

export const loadPendingDriveImport = async () => {
  const prepared = await localforage.getItem<PreparedImport>(GOOGLE_DRIVE_PENDING_IMPORT_KEY);
  return prepared || null;
};

export const clearPendingDriveImport = async () => {
  await localforage.removeItem(GOOGLE_DRIVE_PENDING_IMPORT_KEY);
};

export function useImportExport({
  customers,
  orders,
  machines,
  releases,
  operationLogs,
  settings,
  setCustomers,
  setOrders,
  setMachines,
  setReleases,
  setOperationLogs,
  setSettings,
  setActiveTab,
  storeTab,
  showToast,
  addOperationLog,
  createRestoreSnapshot,
  getActionableErrorMessage,
  setDriveStatus,
  onImportComplete
}: UseImportExportDeps) {
  const [importPreview, setImportPreview] = useState<ImportPreview | null>(null);
  const [importInProgress, setImportInProgress] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);

  const createImportPreview = useCallback((prepared: PreparedImport): ImportPreview => ({
    fileName: prepared.fileName,
    fileSize: prepared.fileSize,
    counts: prepared.counts,
    warnings: prepared.warnings
  }), []);

  const prepareImportPayload = useCallback((raw: any, fileName: string, fileSize: number): PreparedImport => {
    const importedAt = new Date().toISOString();
    const warnings: string[] = [];

    for (const { key } of IMPORT_COLLECTIONS) {
      if (raw[key] && !Array.isArray(raw[key])) {
        throw new Error(`Invalid backup: ${key} must be an array`);
      }

      const invalidItem = raw[key]?.find((item: any) => !item || typeof item.id !== 'string' || !item.id.trim());
      if (invalidItem) {
        throw new Error(`Invalid backup: ${key} contains an item without an id`);
      }
    }

    const normalizeImportedOrderItem = (item: any): OrderItem => {
      const price = Number(item?.price) || 0;
      const quantity = Number(item?.quantity) || 0;
      return {
        id: item?.id || crypto.randomUUID(),
        machineId: item?.machineId,
        machineName: typeof item?.machineName === 'string' ? item.machineName : '',
        price,
        quantity,
        variant: item?.variant,
        note: typeof item?.note === 'string' ? item.note : '',
        subtotal: Number(item?.subtotal) || price * quantity,
        isReleased: Boolean(item?.isReleased),
        releaseQuantity: Number(item?.releaseQuantity) || 0,
        createdAt: typeof item?.createdAt === 'string' ? item.createdAt : importedAt,
        callTime: optionalIsoString(item?.callTime),
        releaseAt: optionalIsoString(item?.releaseAt),
        transferAt: optionalIsoString(item?.transferAt),
        exchangeAt: optionalIsoString(item?.exchangeAt),
        sourceCustomerId: typeof item?.sourceCustomerId === 'string' ? item.sourceCustomerId : undefined,
        sourceCustomerName: typeof item?.sourceCustomerName === 'string' ? item.sourceCustomerName : undefined,
        targetCustomerId: typeof item?.targetCustomerId === 'string' ? item.targetCustomerId : undefined,
        targetCustomerName: typeof item?.targetCustomerName === 'string' ? item.targetCustomerName : undefined,
        updatedAt: typeof item?.updatedAt === 'string' ? item.updatedAt : importedAt,
        isChecked: Boolean(item?.isChecked),
        operationChecks: item?.operationChecks && typeof item.operationChecks === 'object' && !Array.isArray(item.operationChecks)
          ? {
              release: Boolean(item.operationChecks.release),
              transfer: Boolean(item.operationChecks.transfer),
              exchange: Boolean(item.operationChecks.exchange)
            }
          : {}
      };
    };

    const nextCustomers = (raw.customers || []).map((item: any) => normalizeCustomer(item.id, item));
    const nextOrders = (raw.orders || []).map((item: any) => normalizeOrder(item.id, {
      ...item,
      items: Array.isArray(item?.items) ? item.items.map(normalizeImportedOrderItem) : []
    }));
    const nextMachines = (raw.machines || []).map((item: any) => normalizeMachine(item.id, item));
    const nextReleases = (raw.releases || []).map((item: any) => normalizeRelease(item.id, item));
    const nextOperationLogs = (raw.operationLogs || []).map((item: any) => normalizeOperationLog(item.id, item));
    const normalizedSettings = raw.settings
      ? (() => {
          const { id, ...rest } = normalizeSettings('global', raw.settings);
          return rest;
        })()
      : null;

    const images = nextMachines.filter((machine: any) => typeof machine?.imageUrl === 'string' && machine.imageUrl.trim()).length;
    const missingOrderItems = (raw.orders || []).filter((order: any) => !Array.isArray(order?.items)).length;
    const missingMachineVariants = (raw.machines || []).filter((machine: any) => !Array.isArray(machine?.variants)).length;

    if (missingOrderItems > 0) warnings.push(`${missingOrderItems} orders had missing items and were normalized to empty lists.`);
    if (missingMachineVariants > 0) warnings.push(`${missingMachineVariants} machines had missing variants and were normalized to empty lists.`);
    if (!raw.settings) warnings.push('No settings found in backup. Current default settings will be used.');

    return {
      fileName,
      fileSize,
      counts: {
        customers: nextCustomers.length,
        orders: nextOrders.length,
        machines: nextMachines.length,
        releases: nextReleases.length,
        operationLogs: nextOperationLogs.length,
        images
      },
      warnings,
      payload: {
        customers: nextCustomers,
        orders: nextOrders,
        machines: nextMachines,
        releases: nextReleases,
        operationLogs: nextOperationLogs,
        settings: normalizedSettings
      }
    };
  }, []);

  const compactImportImages = useCallback(async (prepared: PreparedImport): Promise<PreparedImport> => {
    const nextMachines = prepared.payload.machines || [];
    let compressedCount = 0;
    let beforeBytes = 0;
    let afterBytes = 0;

    for (let index = 0; index < nextMachines.length; index += 1) {
      const machine = nextMachines[index];
      const imageUrl = typeof machine?.imageUrl === 'string' ? machine.imageUrl : '';
      if (!imageUrl.startsWith('data:image/')) continue;

      const originalBytes = estimateDataUrlBytes(imageUrl);
      beforeBytes += originalBytes;
      let nextImageUrl = imageUrl;

      if (originalBytes > 280 * 1024) {
        nextImageUrl = await compressDataUrlImage(imageUrl, 900, 900, 0.72);
        if (estimateDataUrlBytes(nextImageUrl) > 420 * 1024) {
          nextImageUrl = await compressDataUrlImage(nextImageUrl, 720, 720, 0.62);
        }
      }

      const nextBytes = estimateDataUrlBytes(nextImageUrl);
      afterBytes += nextBytes;
      if (nextImageUrl !== imageUrl) {
        nextMachines[index] = {
          ...machine,
          imageUrl: nextImageUrl,
          imageOptimizedAt: machine?.imageOptimizedAt || new Date().toISOString()
        };
        compressedCount += 1;
      }

      if (index > 0 && index % 8 === 0) await yieldToBrowser();
    }

    if (compressedCount > 0) {
      prepared.warnings.push(`已自動壓縮 ${compressedCount} 張機台圖片：${formatFileSize(beforeBytes)} → ${formatFileSize(afterBytes)}，圖片仍會保留。`);
    }

    return prepared;
  }, []);

  const prepareImportPayloadForStorage = useCallback(async (raw: any, fileName: string, fileSize: number): Promise<PreparedImport> => {
    const prepared = prepareImportPayload(raw, fileName, fileSize);
    return compactImportImages(prepared);
  }, [compactImportImages, prepareImportPayload]);

  const getPreparedImportRecordCount = useCallback((prepared: PreparedImport) =>
    prepared.payload.customers.length +
    prepared.payload.orders.length +
    prepared.payload.machines.length +
    prepared.payload.releases.length, []);

  const reportImportError = useCallback((err: unknown, stage: string) => {
    const rawMessage = err instanceof Error ? err.message : String(err);
    const message = `匯入失敗（${stage}）：${getActionableErrorMessage(err)}${rawMessage ? `\n\n原始錯誤：${rawMessage}` : ''}`;
    console.error(message, err);
    setImportError(message);
    setDriveStatus?.(prev => ({ ...prev, loading: false, message }));
    setActiveTab('settings');
    showToast(message, 'error');
    window.setTimeout(() => window.alert(message), 0);
  }, [getActionableErrorMessage, setActiveTab, setDriveStatus, showToast]);

  const buildBackupData = useCallback(async (options?: { machinesOverride?: any[]; operationLogsOverride?: OperationLog[] }): Promise<BackupPayload> => {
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

  const exportData = useCallback(async () => {
    const machinesForExport = await optimizeMachinesForExport(machines);
    const data = await buildBackupData({ machinesOverride: machinesForExport });
    const blob = new Blob([safeJsonStringify(data, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `cuibo_gasha_backup_${format(toZonedTime(new Date(), TAIWAN_TZ), 'yyyyMMdd')}.json`;
    a.click();
    URL.revokeObjectURL(url);
    const now = new Date().toISOString();
    await setDoc(dbDoc('settings', 'global'), { lastBackupAt: now }, { merge: true });
    await addOperationLog('backup_export', 'local_file', '已匯出本機 JSON 備份', a.download, data.backupMeta.counts);
  }, [addOperationLog, buildBackupData, machines]);

  const applyPreparedImport = useCallback(async (prepared: PreparedImport) => {
    let stage = '準備匯入';
    try {
      setImportError(null);
      setImportInProgress(true);
      setActiveTab('settings');
      setDriveStatus?.(prev => ({ ...prev, loading: true, message: '正在套用匯入資料...' }));

      stage = '檢查備份格式';
      if (!prepared?.payload) throw new Error('匯入預覽資料不存在，請重新下載雲端備份。');
      if (getPreparedImportRecordCount(prepared) === 0) {
        throw new Error('這份備份沒有顧客、訂單、機台或釋出資料，系統已阻止空白備份覆蓋目前資料。請改選其他雲端備份版本。');
      }

      const totalImportRecords = Object.values(prepared.counts || {}).reduce((sum, value) => sum + (Number(value) || 0), 0);
      const skipEmbeddedUndoSnapshot = prepared.fileSize > 8 * 1024 * 1024 || totalImportRecords > 600;
      let undoSnapshot: RestoreSnapshot | undefined;

      if (!skipEmbeddedUndoSnapshot) {
        stage = '建立匯入前還原點';
        try {
          undoSnapshot = await createRestoreSnapshot();
        } catch (snapshotErr) {
          console.warn('Import undo snapshot skipped', snapshotErr);
        }
      }

      stage = '寫入本地資料庫';
      for (const { key, path } of IMPORT_COLLECTIONS) {
        await replaceCollection(path, prepared.payload[key] as Array<{ id: string } & Record<string, unknown>>);
      }

      if (prepared.payload.settings) {
        await setDoc(dbDoc('settings', 'global'), prepared.payload.settings);
        const importedAt = new Date().toISOString();
        await setDoc(dbDoc('settings', 'global'), {
          lastBackupAt: importedAt,
          lastDriveBackupAt: importedAt
        }, { merge: true });
      }

      stage = '更新畫面資料';
      setCustomers([...prepared.payload.customers].sort((a, b) => getTimeValue(b.createdAt) - getTimeValue(a.createdAt)));
      setOrders([...prepared.payload.orders].sort((a, b) => getTimeValue(b.createdAt) - getTimeValue(a.createdAt)));
      setMachines([...prepared.payload.machines].sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'zh-Hant')));
      setReleases([...prepared.payload.releases].sort((a, b) => getTimeValue(b.createdAt) - getTimeValue(a.createdAt)));
      setOperationLogs(sortOperationLogsByTimeDesc(prepared.payload.operationLogs).slice(0, 300));
      if (prepared.payload.settings) {
        setSettings({ id: 'global', ...prepared.payload.settings });
      }

      stage = '清除暫存匯入檔';
      await clearPendingDriveImport();

      stage = '寫入操作紀錄';
      await addOperationLog('import', 'backup', `匯入備份：${prepared.fileName}`, prepared.fileName, {
        ...(undoSnapshot ? { undoSnapshot } : { restorePointSkipped: true }),
        ...prepared.counts
      }, {
        createRestorePoint: !skipEmbeddedUndoSnapshot
      });
      stage = '完成匯入';
      const appliedSummary = `顧客 ${prepared.counts.customers}、訂單 ${prepared.counts.orders}、機台 ${prepared.counts.machines}、釋出 ${prepared.counts.releases}`;
      setImportPreview(null);
      setActiveTab('settings');
      storeTab(POST_IMPORT_TAB_KEY, 'settings');
      setDriveStatus?.(prev => ({ ...prev, loading: false, message: `匯入完成：${appliedSummary}` }));
      showToast(`匯入完成：${appliedSummary}`);
      onImportComplete?.();
    } catch (err) {
      reportImportError(err, stage);
    } finally {
      setImportInProgress(false);
    }
  }, [
    addOperationLog,
    createRestoreSnapshot,
    getPreparedImportRecordCount,
    onImportComplete,
    reportImportError,
    setActiveTab,
    setCustomers,
    setDriveStatus,
    setMachines,
    setOperationLogs,
    setOrders,
    setReleases,
    setSettings,
    showToast,
    storeTab
  ]);

  const importData = useCallback(async (file: File) => {
    try {
      const text = await file.text();
      const data = JSON.parse(text);
      setImportError(null);
      setActiveTab('settings');
      setDriveStatus?.(prev => ({ ...prev, loading: true, message: '正在壓縮備份圖片並建立匯入預覽...' }));
      const prepared = await prepareImportPayloadForStorage(data, file.name, file.size);
      await savePendingDriveImport(prepared);
      setImportPreview(createImportPreview(prepared));
      setDriveStatus?.(prev => ({ ...prev, loading: false, message: '備份檔已讀取，請確認匯入預覽' }));
      showToast('備份檔已讀取，請確認後開始匯入');
    } catch (err) {
      reportImportError(err, '解析本機備份檔');
    }
  }, [createImportPreview, prepareImportPayloadForStorage, reportImportError, setActiveTab, setDriveStatus, showToast]);

  const confirmImport = useCallback(async () => {
    try {
      if (!importPreview) throw new Error('沒有可套用的匯入預覽，請重新下載或選擇備份檔。');
      const prepared = await loadPendingDriveImport();
      if (!prepared) throw new Error('待匯入資料已被瀏覽器清除，請重新下載雲端備份或重新選擇本機備份檔。');
      await applyPreparedImport(prepared);
    } catch (err) {
      reportImportError(err, '啟動匯入');
    }
  }, [applyPreparedImport, importPreview, reportImportError]);

  const clearImportPreview = useCallback(() => {
    setImportPreview(null);
    setImportError(null);
    clearPendingDriveImport().catch(() => {});
  }, []);

  return {
    importPreview,
    importInProgress,
    importError,
    setImportPreview,
    setImportError,
    exportData,
    importData,
    confirmImport,
    applyPreparedImport,
    clearImportPreview,
    prepareImportPayloadForStorage,
    createImportPreview,
    savePendingDriveImport,
    loadPendingDriveImport,
    clearPendingDriveImport,
    buildBackupData
  };
}
