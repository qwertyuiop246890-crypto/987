import { AlertCircle } from 'lucide-react';
import type { BackupCounts, DriveBackupFile } from '../../hooks/useGoogleDrive';
import {
  formatBackupCounts,
  getBackupFreshness,
  isBackupStale,
  parseCounts
} from '../../hooks/useGoogleDrive';

type BackupStatusBannerProps = {
  latestLocalAt: string | null;
  lastBackupAt?: string;
  lastDriveBackupAt?: string;
  localCounts: BackupCounts;
  latestCloud: DriveBackupFile | null;
  driveEnabled: boolean;
  driveLoading: boolean;
  onUpload: () => void;
  onOpenSettings: () => void;
};

const formatDateTime = (dateStr?: string) => {
  if (!dateStr) return '未知時間';
  const date = new Date(dateStr);
  return `${date.getMonth() + 1}/${date.getDate()} ${date.getHours().toString().padStart(2, '0')}:${date.getMinutes().toString().padStart(2, '0')}`;
};

// 顯示本地資料尚未備份的警示。
export const BackupStatusBanner = ({
  latestLocalAt,
  lastBackupAt,
  lastDriveBackupAt,
  localCounts,
  latestCloud,
  driveEnabled,
  driveLoading,
  onUpload,
  onOpenSettings
}: BackupStatusBannerProps) => {
  const localStale = isBackupStale(latestLocalAt, lastBackupAt);
  const driveStale = isBackupStale(latestLocalAt, lastDriveBackupAt);
  const cloudCounts = parseCounts(latestCloud);
  const cloudAt = latestCloud?.appProperties?.exportedAt || latestCloud?.createdTime || lastDriveBackupAt;
  if (!latestLocalAt || (!localStale && !driveStale)) return null;

  return (
    <div className="mb-6 rounded-3xl border border-amber-200 bg-amber-50 p-4 text-amber-900 shadow-sm">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-3">
          <AlertCircle className="mt-0.5 h-5 w-5 flex-shrink-0 text-amber-600" />
          <div>
            <p className="text-sm font-bold">目前有尚未備份的本地資料</p>
            <p className="mt-1 text-xs font-medium text-amber-800/75">
              最新資料：{formatDateTime(latestLocalAt)}。本機備份：{lastBackupAt ? formatDateTime(lastBackupAt) : '尚無'}；雲端備份：{lastDriveBackupAt ? formatDateTime(lastDriveBackupAt) : '尚無'}。
            </p>
            <div className="mt-3 grid gap-2 text-[11px] font-bold sm:grid-cols-2">
              <div className="rounded-xl bg-white/70 p-3">
                <p className="text-amber-900/50">本地資料</p>
                <p className="mt-1">{formatBackupCounts(localCounts)}</p>
              </div>
              <div className="rounded-xl bg-white/70 p-3">
                <p className="text-amber-900/50">雲端資料</p>
                <p className="mt-1">{cloudAt ? `${formatDateTime(cloudAt)}；${formatBackupCounts(cloudCounts)}` : '尚未讀取到雲端備份'}</p>
              </div>
            </div>
            <p className="mt-2 text-xs font-bold text-amber-900">
              {getBackupFreshness(latestLocalAt, cloudAt)}
            </p>
          </div>
        </div>
        <div className="flex gap-2">
          {driveEnabled && (
            <button
              onClick={onUpload}
              disabled={driveLoading}
              className="rounded-xl bg-amber-600 px-4 py-2 text-xs font-bold text-white disabled:opacity-50"
            >
              {driveLoading ? '上傳中' : '立即上傳'}
            </button>
          )}
          <button
            onClick={onOpenSettings}
            className="rounded-xl bg-white px-4 py-2 text-xs font-bold text-amber-800"
          >
            備份設定
          </button>
        </div>
      </div>
    </div>
  );
};
