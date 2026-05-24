import { lazy, Suspense, type ChangeEvent, type Dispatch, type SetStateAction } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import type { Customer, Machine, OperationLog, Order, Release, SystemSettings } from '../types';
import type { ImportPreview } from '../hooks/useImportExport';
import type { DriveStatus } from '../hooks/useGoogleDrive';
import { getBackupCounts, getLatestDataTime } from '../hooks/useGoogleDrive';
import {
  BackupStatusBanner,
  BottomNav,
  DesktopNav
} from './shared';
const CreateOrder = lazy(() => import('./tabs/CreateOrder').then((module) => ({ default: module.CreateOrder })));
const OrdersList = lazy(() => import('./tabs/OrdersList').then((module) => ({ default: module.OrdersList })));
const CustomersList = lazy(() => import('./tabs/CustomersList').then((module) => ({ default: module.CustomersList })));
const MachineManagement = lazy(() => import('./tabs/MachineManagement').then((module) => ({ default: module.MachineManagement })));
const PrintPreview = lazy(() => import('./tabs/PrintPreview').then((module) => ({ default: module.PrintPreview })));
const Dashboard = lazy(() => import('./tabs/Dashboard').then((module) => ({ default: module.Dashboard })));
const SettingsView = lazy(() => import('./tabs/SettingsView').then((module) => ({ default: module.SettingsView })));
const CustomerDetailView = lazy(() => import('./tabs/CustomerDetailView').then((module) => ({ default: module.CustomerDetailView })));
const MachineEditPortal = lazy(() => import('./tabs/MachineEditPortal').then((module) => ({ default: module.MachineEditPortal })));

interface AppContentProps {
  activeTab: string;
  setActiveTab: (tab: string) => void;
  customers: Customer[];
  orders: Order[];
  machines: Machine[];
  releases: Release[];
  operationLogs: OperationLog[];
  settings: SystemSettings | null;
  selectedCustomer: Customer | null;
  setSelectedCustomer: Dispatch<SetStateAction<Customer | null>>;
  editingMachine: any | null;
  setEditingMachine: (machine: any | null) => void;
  showToast: (message: string, type?: 'success' | 'error') => void;
  setConfirmModal: Dispatch<SetStateAction<any>>;
  copyCustomerNotification: (customer: Customer) => Promise<void>;
  exportData: () => void | Promise<void>;
  handleImportFileChange: (event: ChangeEvent<HTMLInputElement>) => void;
  importPreview: ImportPreview | null;
  confirmImport: () => Promise<void>;
  clearImportPreview: () => void;
  importInProgress: boolean;
  importError: string | null;
  driveStatus: DriveStatus;
  restoreFromLog: (log: OperationLog, mode?: 'restore' | 'undo') => void | Promise<void>;
  googleClientId: string;
  connectGoogleDrive: (clientId: string) => void;
  logoutGoogleDrive: () => void;
  uploadDriveData: (silent?: boolean) => Promise<void>;
  downloadDriveData: (fileId?: string) => Promise<void>;
  deleteDriveBackupData: (fileId: string) => Promise<void>;
  refreshDriveBackups: () => Promise<void>;
  selectedDriveBackupId: string;
  setSelectedDriveBackupId: (id: string) => void;
}

// 主內容區：負責 Tab 切換與大型 overlay，避免 App.tsx 回到巨型 JSX。
export const AppContent = ({
  activeTab,
  setActiveTab,
  customers,
  orders,
  machines,
  releases,
  operationLogs,
  settings,
  selectedCustomer,
  setSelectedCustomer,
  editingMachine,
  setEditingMachine,
  showToast,
  setConfirmModal,
  copyCustomerNotification,
  exportData,
  handleImportFileChange,
  importPreview,
  confirmImport,
  clearImportPreview,
  importInProgress,
  importError,
  driveStatus,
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
}: AppContentProps) => {
  const latestLocalAt = getLatestDataTime(customers, orders, machines, releases);
  const localBackupCounts = getBackupCounts(customers, orders, machines, releases, operationLogs);

  return (
    <Suspense fallback={<div className="py-12 text-center text-ink/60">載入中...</div>}>
      <div className="lg:flex lg:min-h-[calc(100dvh-82px)]">
        <DesktopNav activeTab={activeTab} setActiveTab={setActiveTab} />
        <main className="mx-auto w-full max-w-7xl flex-1 px-3 py-4 sm:px-6 sm:py-6 lg:px-8 lg:py-8 xl:px-10">
          <BackupStatusBanner
            latestLocalAt={latestLocalAt}
            lastBackupAt={settings?.lastBackupAt}
            lastDriveBackupAt={settings?.lastDriveBackupAt}
            localCounts={localBackupCounts}
            latestCloud={driveStatus.latest}
            driveEnabled={Boolean(googleClientId)}
            driveLoading={driveStatus.loading}
            onUpload={() => uploadDriveData(false)}
            onOpenSettings={() => setActiveTab('settings')}
          />
          <AnimatePresence mode="wait">
            <motion.div
              key={activeTab}
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -10 }}
              transition={{ duration: 0.2 }}
            >
              {activeTab === 'create' && (
                <CreateOrder
                  customers={customers}
                  orders={orders}
                  machines={machines}
                  settings={settings}
                  setActiveTab={setActiveTab}
                  showToast={showToast}
                />
              )}
              {activeTab === 'orders' && (
                <OrdersList
                  orders={orders}
                  machines={machines}
                  setConfirmModal={setConfirmModal}
                  showToast={showToast}
                  setEditingMachine={setEditingMachine}
                />
              )}
              {activeTab === 'customers' && (
                <CustomersList
                  customers={customers}
                  setConfirmModal={setConfirmModal}
                  showToast={showToast}
                  onSelectCustomer={setSelectedCustomer}
                  onCopyNotification={copyCustomerNotification}
                  orders={orders}
                />
              )}
              {activeTab === 'machines' && (
                <MachineManagement
                  machines={machines}
                  orders={orders}
                  customers={customers}
                  settings={settings}
                  showToast={showToast}
                  setConfirmModal={setConfirmModal}
                  setEditingMachine={setEditingMachine}
                />
              )}
              {activeTab === 'print' && (
                <PrintPreview
                  customers={customers}
                  orders={orders}
                  onClose={() => setActiveTab('orders')}
                />
              )}
              {activeTab === 'dashboard' && (
                <Dashboard
                  orders={orders}
                  customers={customers}
                  machines={machines}
                  releases={releases}
                  settings={settings}
                  showToast={showToast}
                />
              )}
              {activeTab === 'settings' && (
                <SettingsView
                  settings={settings}
                  showToast={showToast}
                  setConfirmModal={setConfirmModal}
                  exportData={async () => { await exportData(); }}
                  importData={handleImportFileChange}
                  importPreview={importPreview}
                  confirmImport={confirmImport}
                  clearImportPreview={clearImportPreview}
                  importInProgress={importInProgress}
                  importError={importError}
                  driveStatus={driveStatus}
                  operationLogs={operationLogs}
                  restoreFromLog={restoreFromLog}
                  googleClientId={googleClientId}
                  connectGoogleDrive={() => connectGoogleDrive(googleClientId)}
                  logoutGoogleDrive={logoutGoogleDrive}
                  uploadDriveData={uploadDriveData}
                  downloadDriveData={() => downloadDriveData(selectedDriveBackupId)}
                  deleteDriveBackupData={() => selectedDriveBackupId ? deleteDriveBackupData(selectedDriveBackupId) : Promise.resolve()}
                  refreshDriveBackups={() => { void refreshDriveBackups(); }}
                  selectedDriveBackupId={selectedDriveBackupId}
                  setSelectedDriveBackupId={setSelectedDriveBackupId}
                />
              )}
            </motion.div>
          </AnimatePresence>
        </main>
      </div>

      <BottomNav activeTab={activeTab} setActiveTab={setActiveTab} />

      <AnimatePresence>
        {selectedCustomer && (
          <motion.div
            initial={{ opacity: 0, x: '100%' }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: '100%' }}
            transition={{ type: 'spring', damping: 25, stiffness: 200 }}
            className="fixed inset-0 z-[100]"
          >
            <CustomerDetailView
              customer={selectedCustomer}
              orders={orders}
              machines={machines}
              customers={customers}
              releases={releases}
              settings={settings}
              onClose={() => setSelectedCustomer(null)}
              showToast={showToast}
              onCopyNotification={() => copyCustomerNotification(selectedCustomer)}
              setConfirmModal={setConfirmModal}
              setEditingMachine={setEditingMachine}
            />
          </motion.div>
        )}
      </AnimatePresence>

      <MachineEditPortal
        editingMachine={editingMachine}
        setEditingMachine={setEditingMachine}
        machines={machines}
        orders={orders}
        customers={customers}
        settings={settings}
        showToast={showToast}
        setConfirmModal={setConfirmModal}
      />
    </Suspense>
  );
};
