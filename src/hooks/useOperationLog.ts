import { Dispatch, SetStateAction, useCallback } from 'react';
import { format } from 'date-fns';
import { toZonedTime } from 'date-fns-tz';
import { getDoc, getDocs, setDoc, updateDoc, writeBatch } from '../localDb';
import { col, db, dbDoc } from '../localData';
import { TAIWAN_TZ } from '../constants';
import { Customer, OperationLog, Order, SystemSettings } from '../types';
import {
  normalizeCustomer,
  normalizeMachine,
  normalizeOperationLog,
  normalizeOrder,
  normalizeRelease,
  normalizeSettings
} from '../utils/normalize';
import { getBackupCounts } from './useGoogleDrive';

export type RestoreSnapshot = {
  customers: Customer[];
  orders: Order[];
  machines: any[];
  releases: any[];
  settings: Omit<SystemSettings, 'id'> | null;
  createdAt: string;
};

type ConfirmModalState = {
  show: boolean;
  title: string;
  message: string;
  checkboxLabel?: string;
  onConfirm: (checked?: boolean) => void;
  type: 'danger' | 'info';
};

type UseOperationLogDeps = {
  showToast: (message: string, type?: 'success' | 'error') => void;
  setConfirmModal: Dispatch<SetStateAction<ConfirmModalState>>;
  setCustomers?: Dispatch<SetStateAction<Customer[]>>;
  setOrders?: Dispatch<SetStateAction<Order[]>>;
  setMachines?: Dispatch<SetStateAction<any[]>>;
  setReleases?: Dispatch<SetStateAction<any[]>>;
  setSettings?: Dispatch<SetStateAction<SystemSettings | null>>;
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

const createLightweightOperationDetails = (details?: Record<string, any>) => {
  if (!details) return undefined;
  const { restoreSnapshot, undoSnapshot, ...rest } = details;
  return {
    ...rest,
    logWarning: '完整還原點寫入失敗，已保留輕量操作紀錄'
  };
};

const downloadSnapshotBackup = (snapshot: RestoreSnapshot) => {
  const payload = {
    customers: snapshot.customers,
    orders: snapshot.orders,
    machines: snapshot.machines,
    releases: snapshot.releases,
    settings: snapshot.settings,
    exportedAt: new Date().toISOString(),
    backupMeta: {
      app: 'cuibo-gasha',
      backupVersion: 1,
      reason: 'restore-safety-backup',
      counts: getBackupCounts(snapshot.customers, snapshot.orders, snapshot.machines, snapshot.releases)
    }
  };
  const blob = new Blob([safeJsonStringify(payload, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `cuibo_gasha_restore_safety_${format(toZonedTime(new Date(), TAIWAN_TZ), 'yyyyMMdd-HHmmss')}.json`;
  a.click();
  URL.revokeObjectURL(url);
};

export const createRestoreSnapshot = async (): Promise<RestoreSnapshot> => {
  const readCollection = async <T,>(name: string, normalizer: (id: string, data: any) => T) => {
    const snapshot = await getDocs(col(name));
    return snapshot.docs.map((item: any) => normalizer(item.id, item.data()));
  };

  const settingsSnap = await getDoc(dbDoc('settings', 'global'));
  const normalizedSettings = settingsSnap.exists()
    ? (() => {
        const { id, ...rest } = normalizeSettings(settingsSnap.id, settingsSnap.data());
        return rest;
      })()
    : null;

  return {
    customers: await readCollection('customers', normalizeCustomer),
    orders: await readCollection('orders', normalizeOrder),
    machines: await readCollection('machines', normalizeMachine),
    releases: await readCollection('releases', normalizeRelease),
    settings: normalizedSettings,
    createdAt: new Date().toISOString()
  };
};

const pruneRestoreSnapshots = async (keepCount = 30) => {
  try {
    const snapshot = await getDocs(col('operationLogs'));
    const logs = snapshot.docs
      .map((item: any) => ({ id: item.id, ref: item.ref, ...normalizeOperationLog(item.id, item.data()) }))
      .filter((log: OperationLog) => Boolean(log.details?.restoreSnapshot))
      .sort((a: OperationLog, b: OperationLog) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

    const expired = logs.slice(keepCount);
    await Promise.all(expired.map((log: any) => updateDoc(log.ref, {
      details: {
        ...(log.details || {}),
        restoreSnapshot: undefined,
        restorePointExpired: true
      }
    })));
  } catch (err) {
    console.warn('Restore snapshot prune failed', err);
  }
};

export const addOperationLog = async (
  action: string,
  targetType: string,
  message: string,
  targetName?: string,
  details?: Record<string, any>,
  options: { createRestorePoint?: boolean } = { createRestorePoint: true }
) => {
  const createdAt = new Date().toISOString();
  const detailQuantity = Number(details?.quantity);
  const quantity = Number.isFinite(detailQuantity) ? detailQuantity : undefined;
  try {
    const restoreSnapshot = options.createRestorePoint === false ? undefined : await createRestoreSnapshot();
    await setDoc(dbDoc('operationLogs'), {
      action,
      targetType,
      targetName,
      message,
      quantity,
      details: restoreSnapshot ? { ...(details || {}), restoreSnapshot } : details,
      createdAt
    });
    if (restoreSnapshot) {
      pruneRestoreSnapshots();
    }
  } catch (err) {
    console.warn('Operation log failed', err);
    try {
      await setDoc(dbDoc('operationLogs'), {
        action,
        targetType,
        targetName,
        message,
        quantity,
        details: createLightweightOperationDetails(details),
        createdAt
      });
    } catch (fallbackErr) {
      console.warn('Lightweight operation log failed', fallbackErr);
    }
  }
};

export function useOperationLog({
  showToast,
  setConfirmModal,
  setCustomers,
  setOrders,
  setMachines,
  setReleases,
  setSettings
}: UseOperationLogDeps) {
  const addOperationLogCallback = useCallback(addOperationLog, []);
  const createRestoreSnapshotCallback = useCallback(createRestoreSnapshot, []);

  const applyRestoreSnapshot = useCallback(async (snapshot: RestoreSnapshot) => {
    let currentBatch = writeBatch(db);
    let operationCount = 0;

    const checkBatchLimit = async () => {
      if (operationCount >= 400) {
        await currentBatch.commit();
        currentBatch = writeBatch(db);
        operationCount = 0;
      }
    };

    for (const collectionName of ['customers', 'orders', 'machines', 'releases']) {
      const currentDocs = await getDocs(col(collectionName));
      for (const item of currentDocs.docs) {
        currentBatch.delete(item.ref);
        operationCount++;
        await checkBatchLimit();
      }
    }

    for (const customer of snapshot.customers || []) {
      const { id, ...rest } = customer;
      currentBatch.set(dbDoc('customers', id), rest);
      operationCount++;
      await checkBatchLimit();
    }

    for (const order of snapshot.orders || []) {
      const { id, ...rest } = order;
      currentBatch.set(dbDoc('orders', id), rest);
      operationCount++;
      await checkBatchLimit();
    }

    for (const machine of snapshot.machines || []) {
      const { id, ...rest } = machine;
      currentBatch.set(dbDoc('machines', id), rest);
      operationCount++;
      await checkBatchLimit();
    }

    for (const release of snapshot.releases || []) {
      const { id, ...rest } = release;
      currentBatch.set(dbDoc('releases', id), rest);
      operationCount++;
      await checkBatchLimit();
    }

    if (snapshot.settings) {
      currentBatch.set(dbDoc('settings', 'global'), snapshot.settings, { merge: true });
      operationCount++;
      await checkBatchLimit();
    }

    if (operationCount > 0) {
      await currentBatch.commit();
    }

    setCustomers?.(snapshot.customers || []);
    setOrders?.(snapshot.orders || []);
    setMachines?.(snapshot.machines || []);
    setReleases?.(snapshot.releases || []);
    if (snapshot.settings) {
      setSettings?.({ id: 'global', ...snapshot.settings });
    }
  }, [setCustomers, setOrders, setMachines, setReleases, setSettings]);

  const restoreFromLog = useCallback(async (log: OperationLog, mode: 'restore' | 'undo' = 'restore') => {
    const snapshot = (mode === 'undo' ? log.details?.undoSnapshot : log.details?.restoreSnapshot) as RestoreSnapshot | undefined;
    if (!snapshot) {
      showToast('這筆操作紀錄沒有可用還原點', 'error');
      return;
    }

    const counts = getBackupCounts(
      snapshot.customers || [],
      snapshot.orders || [],
      snapshot.machines || [],
      snapshot.releases || []
    );

    setConfirmModal({
      show: true,
      title: mode === 'undo' ? '復原此操作' : '還原資料',
      message: `確定要${mode === 'undo' ? '復原' : '把資料還原到'}「${log.message}」${mode === 'undo' ? '這個操作之前' : '這一步'}嗎？目前資料會先自動匯出一份本機備份。還原後會變成：顧客 ${counts.customers}、訂單 ${counts.orders}、機台 ${counts.machines}、釋出 ${counts.releases}。`,
      type: 'danger',
      checkboxLabel: mode === 'undo' ? '我確認要復原此操作' : '我確認要還原到這個操作紀錄',
      onConfirm: async (checked) => {
        if (!checked) {
          showToast('已取消還原', 'error');
          return;
        }
        try {
          const currentSnapshot = await createRestoreSnapshotCallback();
          downloadSnapshotBackup(currentSnapshot);
          await applyRestoreSnapshot(snapshot);
          await addOperationLogCallback(mode === 'undo' ? 'undo' : 'restore', 'operationLog', `${mode === 'undo' ? '已復原操作' : '已還原到'}：${log.message}`, log.targetName, {
            restoredLogId: log.id,
            restoredAt: log.createdAt,
            restoreMode: mode,
            counts
          });
          showToast(mode === 'undo' ? '操作已復原' : '資料已還原');
        } catch (err) {
          console.error(err);
          showToast('還原失敗，請先檢查本機儲存空間', 'error');
        }
      }
    });
  }, [addOperationLogCallback, applyRestoreSnapshot, createRestoreSnapshotCallback, setConfirmModal, showToast]);

  return {
    addOperationLog: addOperationLogCallback,
    createRestoreSnapshot: createRestoreSnapshotCallback,
    restoreFromLog
  };
}
