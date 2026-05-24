import React, { useState, useEffect, useCallback } from 'react';
import { onAuthStateChanged, type User } from './mockAuth';
import { auth, db, dbDoc } from './localData';
import { writeBatch } from './localDb';
import type { Customer } from './types';
import { ACTIVE_TAB_STORAGE_KEY, APP_TABS, POST_IMPORT_TAB_KEY } from './constants';
import { useAppData } from './hooks/useAppData';
import { useConfirmModal } from './hooks/useConfirmModal';
import { useToast } from './hooks/useToast';
import { useCustomerNotification } from './hooks/useCustomerNotification';
import { Header, LoadingScreen, LoginScreen, ErrorBoundary, ConfirmModal, ToastNotification, OfflineBanner } from './components/shared';
import { AppContent } from './components/AppContent';
import { getActionableErrorMessage } from './components/tabs/tabSupport';
import { loadPendingDriveImport, savePendingDriveImport, useImportExport } from './hooks/useImportExport';
import { addOperationLog, createRestoreSnapshot, useOperationLog } from './hooks/useOperationLog';
import { useGoogleDrive } from './hooks/useGoogleDrive';

const getStoredTab = (key: string) => {
  const sessionValue = sessionStorage.getItem(key);
  if (sessionValue && APP_TABS.has(sessionValue)) return sessionValue;
  const localValue = localStorage.getItem(key);
  if (localValue && APP_TABS.has(localValue)) return localValue;
  return null;
};

const storeTab = (key: string, tab: string) => {
  if (!APP_TABS.has(tab)) return;
  sessionStorage.setItem(key, tab);
  localStorage.setItem(key, tab);
};

const clearStoredTab = (key: string) => {
  sessionStorage.removeItem(key);
  localStorage.removeItem(key);
};

const PwaUpdatePrompt = React.lazy(() =>
  import('./components/shared/PwaUpdatePrompt').then(module => ({ default: module.PwaUpdatePrompt }))
);

const GlobalStatusLayer = () => (
  <>
    <OfflineBanner />
    <React.Suspense fallback={null}>
      <PwaUpdatePrompt />
    </React.Suspense>
  </>
);

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const {
    customers,
    orders,
    machines,
    releases,
    operationLogs,
    settings,
    loading: dataLoading,
    setCustomers,
    setOrders,
    setMachines,
    setReleases,
    setOperationLogs,
    setSettings
  } = useAppData();
  const loading = authLoading || dataLoading;
  const localDataReady = !dataLoading;
  const { toast, showToast } = useToast();
  const { confirmModal, setConfirmModal } = useConfirmModal();
  const { copyCustomerNotification } = useCustomerNotification({ orders, settings, showToast });
  const [activeTab, setActiveTab] = useState(() => {
    const postImportTab = getStoredTab(POST_IMPORT_TAB_KEY);
    if (postImportTab) {
      clearStoredTab(POST_IMPORT_TAB_KEY);
      return postImportTab;
    }
    return getStoredTab(ACTIVE_TAB_STORAGE_KEY) || 'create';
  });
  const [selectedCustomer, setSelectedCustomer] = useState<Customer | null>(null);
  const [editingMachine, setEditingMachine] = useState<any | null>(null);
  const cleanupCustomerAtRef = React.useRef(false);
  
  const { restoreFromLog } = useOperationLog({
    showToast,
    setConfirmModal,
    setCustomers,
    setOrders,
    setMachines,
    setReleases,
    setSettings
  });

  const {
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
    createImportPreview
  } = useImportExport({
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
    setConfirmModal,
    addOperationLog,
    createRestoreSnapshot,
    getActionableErrorMessage
  });

  const handleImportFileChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) {
      importData(file);
    }
  }, [importData]);

  const {
    googleClientId,
    driveStatus,
    selectedDriveBackupId,
    setSelectedDriveBackupId,
    connectGoogleDrive,
    logoutGoogleDrive,
    uploadDriveData,
    downloadDriveData,
    deleteDriveBackupData,
    refreshDriveBackups
  } = useGoogleDrive({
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
  });

  useEffect(() => {
    storeTab(ACTIVE_TAB_STORAGE_KEY, activeTab);
  }, [activeTab]);
  
  useEffect(() => {
    if (selectedCustomer) {
      const updated = customers.find(c => c.id === selectedCustomer.id);
      if (updated) setSelectedCustomer(updated);
    }
  }, [customers]);

  useEffect(() => {
    if (!localDataReady || cleanupCustomerAtRef.current) return;

    const stripAt = (value: string) => value.replace(/@/g, '');
    const cleanText = (value: unknown) => typeof value === 'string' ? stripAt(value) : value;
    const textChanged = (value: unknown) => typeof value === 'string' && value.includes('@');
    const cleanAliases = (aliases: unknown) => {
      if (!Array.isArray(aliases)) return { aliases: [], changed: false };
      const cleaned = Array.from(new Set(
        aliases
          .filter((alias): alias is string => typeof alias === 'string')
          .map(alias => stripAt(alias).trim())
          .filter(Boolean)
      ));
      return {
        aliases: cleaned,
        changed: JSON.stringify(cleaned) !== JSON.stringify(aliases)
      };
    };

    const batch = writeBatch(db);
    let updateCount = 0;

    customers.forEach(customer => {
      const updates: Record<string, unknown> = {};
      if (textChanged(customer.name)) {
        updates.name = stripAt(customer.name);
      }
      const aliasResult = cleanAliases(customer.aliases);
      if (aliasResult.changed) {
        updates.aliases = aliasResult.aliases;
      }
      if (Object.keys(updates).length > 0) {
        batch.update(dbDoc('customers', customer.id), updates);
        updateCount += 1;
      }
    });

    orders.forEach(order => {
      const updates: Record<string, unknown> = {};
      if (textChanged(order.customerName)) {
        updates.customerName = stripAt(order.customerName);
      }
      let itemsChanged = false;
      const items = order.items.map(item => {
        const nextItem: Record<string, unknown> = { ...item };
        (['sourceCustomerName', 'targetCustomerName'] as const).forEach(field => {
          if (textChanged(nextItem[field])) {
            nextItem[field] = cleanText(nextItem[field]);
            itemsChanged = true;
          }
        });
        return nextItem;
      });
      if (itemsChanged) {
        updates.items = items;
      }
      if (Object.keys(updates).length > 0) {
        batch.update(dbDoc('orders', order.id), updates);
        updateCount += 1;
      }
    });

    releases.forEach(release => {
      const updates: Record<string, unknown> = {};
      (['customerName', 'transferTargetCustomerName'] as const).forEach(field => {
        if (textChanged(release[field])) {
          updates[field] = cleanText(release[field]);
        }
      });
      if (Object.keys(updates).length > 0) {
        batch.update(dbDoc('releases', release.id), updates);
        updateCount += 1;
      }
    });

    if (updateCount === 0) return;

    cleanupCustomerAtRef.current = true;
    batch.commit()
      .then(() => showToast(`已自動清除 ${updateCount} 筆顧客資料中的 @`))
      .catch((err) => {
        console.error(err);
        showToast(`自動清除 @ 失敗：${getActionableErrorMessage(err)}`, 'error');
      })
      .finally(() => {
        cleanupCustomerAtRef.current = false;
      });
  }, [localDataReady, customers, orders, releases, showToast]);

  useEffect(() => {
    const clearLocalDataState = () => {
      setCustomers([]);
      setOrders([]);
      setMachines([]);
      setReleases([]);
      setSelectedCustomer(null);
      setEditingMachine(null);
    };
    window.addEventListener('cuibo-clear-local-data', clearLocalDataState);
    return () => window.removeEventListener('cuibo-clear-local-data', clearLocalDataState);
  }, []);

  // --- Auth & Data Sync ---
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (u) => {
      setUser(u);
      setAuthLoading(false);
    });
    return () => unsubscribe();
  }, []);

  // --- Render Helpers ---
  if (loading) {
    return (
      <ErrorBoundary>
        <GlobalStatusLayer />
        <LoadingScreen />
      </ErrorBoundary>
    );
  }
  if (!user) {
    return (
      <ErrorBoundary>
        <GlobalStatusLayer />
        <LoginScreen />
      </ErrorBoundary>
    );
  }

  return (
    <ErrorBoundary>
      <div className="min-h-[100dvh] pb-24 lg:pb-0">
        <GlobalStatusLayer />
        <Header user={user} activeTab={activeTab} />
        <AppContent
          activeTab={activeTab}
          setActiveTab={setActiveTab}
          customers={customers}
          orders={orders}
          machines={machines}
          releases={releases}
          operationLogs={operationLogs}
          settings={settings}
          selectedCustomer={selectedCustomer}
          setSelectedCustomer={setSelectedCustomer}
          editingMachine={editingMachine}
          setEditingMachine={setEditingMachine}
          showToast={showToast}
          setConfirmModal={setConfirmModal}
          copyCustomerNotification={copyCustomerNotification}
          exportData={exportData}
          handleImportFileChange={handleImportFileChange}
          importPreview={importPreview}
          confirmImport={confirmImport}
          clearImportPreview={clearImportPreview}
          importInProgress={importInProgress}
          importError={importError}
          driveStatus={driveStatus}
          restoreFromLog={restoreFromLog}
          googleClientId={googleClientId}
          connectGoogleDrive={connectGoogleDrive}
          logoutGoogleDrive={logoutGoogleDrive}
          uploadDriveData={uploadDriveData}
          downloadDriveData={downloadDriveData}
          deleteDriveBackupData={deleteDriveBackupData}
          refreshDriveBackups={refreshDriveBackups}
          selectedDriveBackupId={selectedDriveBackupId}
          setSelectedDriveBackupId={setSelectedDriveBackupId}
        />
        <ConfirmModal confirmModal={confirmModal} setConfirmModal={setConfirmModal} />
        <ToastNotification toast={toast} />
      </div>
    </ErrorBoundary>
  );
}
