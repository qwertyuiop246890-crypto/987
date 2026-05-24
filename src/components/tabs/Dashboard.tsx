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
  serverTimestamp, getDocs, writeBatch,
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
import { EmptyState, SuggestiveInput } from '../shared';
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

const sanitizeCustomerNameInput = (value: string) => value.replace(/@/g, '');

export const Dashboard = ({ 
  orders, 
  customers, 
  machines,
  releases, 
  settings,
  showToast 
}: { 
  orders: Order[], 
  customers: Customer[], 
  machines: any[],
  releases: any[], 
  settings: SystemSettings | null,
  showToast: (m: string, t?: 'success' | 'error') => void 
}) => {
  const [startDate, setStartDate] = useState<string>('');
  const [endDate, setEndDate] = useState<string>('');
  const [dashboardDateType, setDashboardDateType] = useState<TimelineFilterType>('createdAt');
  const [rankBy, setRankBy] = useState<'revenue' | 'quantity'>('revenue');

  const dashboardStats = useMemo(() => {
    const filteredOrders = orders.map(o => {
      if (!startDate && !endDate) return o;
      
      const filteredItems = o.items.filter(item => {
        const itemTime = getItemTimelineValue(item, o, dashboardDateType);
        if (!itemTime) return false;
        const itemDateStr = format(toZonedTime(new Date(itemTime), TAIWAN_TZ), 'yyyy-MM-dd');
        if (startDate && itemDateStr < startDate) return false;
        if (endDate && itemDateStr > endDate) return false;
        return true;
      });

      return {
        ...o,
        items: filteredItems,
        totalAmount: filteredItems.reduce((sum, i) => sum + i.subtotal, 0)
      };
    }).filter(o => o.items.length > 0);

    const totalRevenue = filteredOrders.reduce((sum, o) => sum + o.totalAmount, 0);
    const totalItems = filteredOrders.reduce((sum, o) => sum + o.items.reduce((s, i) => s + i.quantity, 0), 0);
    const activeCustomersCount = startDate || endDate
      ? new Set(filteredOrders.map(o => o.customerId)).size
      : customers.length;
    const totalJpySpent = filteredOrders.reduce((sum, o) => sum + o.items.reduce((s, i) => {
      const baseTwdPrice = i.price - (i.variant?.includes('(環保)') ? 10 : 0);
      const currentPriceMap = settings?.priceMap || DEFAULT_PRICE_MAP;
      const jpyPriceStr = Object.keys(currentPriceMap).find(key => currentPriceMap[parseInt(key)] === baseTwdPrice);
      const jpyPrice = jpyPriceStr ? parseInt(jpyPriceStr) : 0;
      return s + (jpyPrice * i.quantity);
    }, 0), 0);

    const machineStats = filteredOrders
      .flatMap(order => order.items.map(item => ({ orderId: order.id, item })))
      .reduce((map, { orderId, item }) => {
        const key = item.machineName;
        const existing = map.get(key) || {
          machineName: key,
          totalQuantity: 0,
          totalRevenue: 0,
          orderIds: new Set<string>()
        };
        existing.totalQuantity += item.quantity;
        existing.totalRevenue += item.subtotal;
        existing.orderIds.add(orderId);
        map.set(key, existing);
        return map;
      }, new Map<string, { machineName: string; totalQuantity: number; totalRevenue: number; orderIds: Set<string> }>());

    const machineRanking = Array.from(machineStats.values()).map(machine => ({
      machineName: machine.machineName,
      totalQuantity: machine.totalQuantity,
      totalRevenue: machine.totalRevenue,
      orderCount: machine.orderIds.size
    }));

    return { filteredOrders, totalRevenue, totalItems, activeCustomersCount, totalJpySpent, machineRanking };
  }, [orders, customers, startDate, endDate, dashboardDateType, settings]);
  const sortedMachineRanking = useMemo(() => {
    return [...dashboardStats.machineRanking]
      .sort((a, b) => rankBy === 'revenue'
        ? b.totalRevenue - a.totalRevenue
        : b.totalQuantity - a.totalQuantity
      )
      .slice(0, 10);
  }, [dashboardStats.machineRanking, rankBy]);

  const pendingReleases = releases.filter(r => r.status === 'pending');
  const pendingReleaseGroups = Array.from(
    pendingReleases.reduce((map, release) => {
      const key = [
        release.customerName.replace(/\s+/g, ''),
        release.machineName,
        release.variant || '',
        release.price
      ].join('|');
      const existing = map.get(key);
      if (existing) {
        existing.quantity += Number(release.quantity) || 0;
        existing.entries.push(release);
        existing.releaseAt = existing.releaseAt && release.releaseAt
          ? (new Date(existing.releaseAt).getTime() <= new Date(release.releaseAt).getTime() ? existing.releaseAt : release.releaseAt)
          : (existing.releaseAt || release.releaseAt);
      } else {
        map.set(key, {
          ...release,
          id: key,
          quantity: Number(release.quantity) || 0,
          entries: [release]
        });
      }
      return map;
    }, new Map<string, any>()).values()
  ) as any[];

  const [transferringRelease, setTransferringRelease] = useState<any | null>(null);
  const [targetCustomerName, setTargetCustomerName] = useState('');
  const [releaseTransferQuantity, setReleaseTransferQuantity] = useState(1);

  const buildDashboardSnapshot = (): RestoreSnapshot => {
    const { id: settingsId, ...settingsPayload } = normalizeSettings('global', settings || {});
    return {
      customers,
      orders,
      machines,
      releases,
      settings: settings ? settingsPayload : null,
      createdAt: new Date().toISOString()
    };
  };

  const handleReleaseTransfer = async () => {
    if (!transferringRelease) return;
    const trimmedTarget = sanitizeCustomerNameInput(targetCustomerName).replace(/\s+/g, '');
    if (!trimmedTarget) {
      showToast('請輸入目標顧客名稱', 'error');
      return;
    }
    const release = transferringRelease;
    const releaseEntries = Array.isArray(release.entries) ? release.entries : [release];
    const requestedTransferQuantity = Math.max(
      1,
      Math.min(Number(releaseTransferQuantity) || 1, Number(release.quantity) || 1)
    );
    let remainingReleaseTransferQuantity = requestedTransferQuantity;
    const selectedReleaseEntries = releaseEntries.reduce((selected: any[], entry: any) => {
      if (remainingReleaseTransferQuantity <= 0) return selected;
      const entryQuantity = Math.max(0, Number(entry.quantity) || 0);
      const transferQuantity = Math.min(entryQuantity, remainingReleaseTransferQuantity);
      if (transferQuantity > 0) {
        selected.push({ ...entry, transferQuantity });
        remainingReleaseTransferQuantity -= transferQuantity;
      }
      return selected;
    }, []);

    if (selectedReleaseEntries.length === 0) {
      showToast('沒有可轉讓的釋出數量', 'error');
      return;
    }

    const targetCust = findCustomerByName(customers, trimmedTarget);
    const targetDisplayName = targetCust?.name || trimmedTarget;
    const sourceCustomer = findCustomerByName(customers, release.customerName);

    if ((sourceCustomer && targetCust?.id === sourceCustomer.id) || normalizeCustomerNameKey(trimmedTarget) === normalizeCustomerNameKey(release.customerName)) {
      showToast('不能轉讓給原顧客自己！', 'error');
      return;
    }

    try {
      const undoSnapshot = buildDashboardSnapshot();
      const batch = writeBatch(db);
      const now = new Date().toISOString();

      // 1. Find or create target customer
      let targetId = targetCust?.id;
      let createdTargetCustomerRef: any = null;

      if (!targetCust) {
        const newCustRef = dbDoc('customers');
        createdTargetCustomerRef = newCustRef;
        targetId = newCustRef.id;
      }

      // 2. Update release status. Partial transfer keeps the remaining quantity in the release pool.
      selectedReleaseEntries.forEach((entry: any) => {
        const entryQuantity = Math.max(0, Number(entry.quantity) || 0);
        const transferQuantity = Math.max(0, Number(entry.transferQuantity) || 0);
        if (transferQuantity >= entryQuantity) {
          batch.update(dbDoc('releases', entry.id), {
            status: 'completed',
            transferredAt: now,
            transferTargetCustomerId: targetId,
            transferTargetCustomerName: targetDisplayName
          });
          return;
        }

        batch.update(dbDoc('releases', entry.id), {
          quantity: entryQuantity - transferQuantity
        });
        const completedReleaseRef = dbDoc('releases');
        batch.set(completedReleaseRef, {
          ...entry,
          id: completedReleaseRef.id,
          quantity: transferQuantity,
          status: 'completed',
          transferredAt: now,
          transferTargetCustomerId: targetId,
          transferTargetCustomerName: targetDisplayName
        });
      });
      
      // 3. Update the original order item and customer
      const entriesByOrder = selectedReleaseEntries.reduce((map: Map<string, any[]>, entry: any) => {
        const group = map.get(entry.orderId) || [];
        group.push(entry);
        map.set(entry.orderId, group);
        return map;
      }, new Map<string, any[]>());
      let totalTransferQuantity = 0;
      let totalTransferSubtotal = 0;
      let firstTransferredItem: any = null;

      for (const [orderId, entries] of entriesByOrder) {
        const orderRef = dbDoc('orders', orderId);
        const orderData = orders.find(o => o.id === orderId);
        if (!orderData) continue;
        let newItems = [...orderData.items];
        let orderTransferQuantity = 0;
        let orderTransferSubtotal = 0;

        for (const entry of entries) {
          const rawIds = entry.rawIds || [entry.itemId];
          const oldItems = newItems.filter(i => rawIds.includes(i.id));
          const oldQty = oldItems.reduce((sum, i) => sum + i.quantity, 0);
          const oldSubtotal = oldItems.reduce((sum, i) => sum + i.subtotal, 0);
          const transferQuantity = Math.max(0, Math.min(Number(entry.transferQuantity) || 0, oldQty));
          const transferSubtotal = oldQty > 0
            ? Math.round((oldSubtotal / oldQty) * transferQuantity)
            : transferQuantity * entry.price;

          if (oldItems.length === 0 || transferQuantity < 1) {
            continue;
          }

          if (!firstTransferredItem) {
            firstTransferredItem = {
              machineName: entry.machineName,
              variant: entry.variant,
              price: entry.price,
              callTime: oldItems[0]?.callTime || oldItems[0]?.createdAt,
              transferAt: now,
              sourceCustomerName: entry.customerName,
              targetCustomerId: targetId,
              targetCustomerName: targetDisplayName
            };
          }

          newItems = newItems.filter(i => !rawIds.includes(i.id));
          const remainingQuantity = Math.max(0, oldQty - transferQuantity);
          const remainingReleaseQuantity = Math.max(0, (Number(entry.quantity) || 0) - transferQuantity);
          const remainingItem = {
            ...oldItems[0],
            id: rawIds[0],
            quantity: remainingQuantity,
            subtotal: Math.max(0, oldSubtotal - transferSubtotal),
            isReleased: remainingReleaseQuantity > 0,
            releaseQuantity: remainingReleaseQuantity,
            releaseAt: remainingReleaseQuantity > 0 ? (entry.releaseAt || oldItems[0]?.releaseAt) : undefined,
            updatedAt: now,
            transferAt: now,
            targetCustomerId: targetId,
            targetCustomerName: targetDisplayName
          };
          // @ts-ignore
          delete remainingItem.rawIds;
          newItems.push(remainingItem);

          orderTransferQuantity += transferQuantity;
          orderTransferSubtotal += transferSubtotal;
        }

        if (orderTransferQuantity > 0) {
          const newTotal = newItems.reduce((sum, i) => sum + i.subtotal, 0);
          batch.update(orderRef, {
            items: newItems,
            totalAmount: newTotal,
            updatedAt: now
          });
          batch.update(dbDoc('customers', orderData.customerId), {
            totalSpent: increment(-orderTransferSubtotal),
            totalItems: increment(-orderTransferQuantity)
          });
          totalTransferQuantity += orderTransferQuantity;
          totalTransferSubtotal += orderTransferSubtotal;
        }
      }

      // 4. Add to target customer's pending order or create new
      if (firstTransferredItem && totalTransferQuantity > 0) {
        const transferredItem = {
          ...firstTransferredItem,
          id: crypto.randomUUID(),
          quantity: totalTransferQuantity,
          subtotal: totalTransferSubtotal,
          createdAt: now,
          updatedAt: now,
          transferAt: now,
          isReleased: false
        };

        const targetOrder = orders.find(o => o.customerId === targetId && o.status === 'pending');
        if (targetOrder) {
          const updatedItems = [...targetOrder.items, { ...transferredItem, createdAt: now, updatedAt: now, transferAt: now }];

          batch.update(dbDoc('orders', targetOrder.id), {
            items: updatedItems,
            totalAmount: targetOrder.totalAmount + transferredItem.subtotal,
            updatedAt: now
          });
        } else {
          const newOrderRef = dbDoc('orders');
          batch.set(newOrderRef, {
            id: newOrderRef.id,
            customerId: targetId!,
            customerName: targetDisplayName,
            items: [{ ...transferredItem, createdAt: now, updatedAt: now, transferAt: now }],
            totalAmount: transferredItem.subtotal,
            status: 'pending',
            createdAt: now,
            updatedAt: now
          });
        }
        if (createdTargetCustomerRef) {
          batch.set(createdTargetCustomerRef, {
            name: targetDisplayName,
            aliases: targetDisplayName === trimmedTarget ? [] : [trimmedTarget],
            totalSpent: totalTransferSubtotal,
            totalItems: totalTransferQuantity,
            createdAt: now,
            lastOrderAt: now
          });
        } else {
          batch.update(dbDoc('customers', targetId!), {
            totalSpent: increment(totalTransferSubtotal),
            totalItems: increment(totalTransferQuantity),
            lastOrderAt: now
          });
        }
      } else {
        showToast('原顧客帳上已沒有可轉讓數量', 'error');
        return;
      }

      showToast('釋出轉移成功！');
      setTransferringRelease(null);
      setTargetCustomerName('');
      setReleaseTransferQuantity(1);
      await batch.commit();
      await addOperationLog('release_transfer', 'release', `${release.customerName} 釋出成交轉讓 ${totalTransferQuantity} 顆給 ${targetDisplayName}`, `${release.customerName} -> ${targetDisplayName}`, {
        undoSnapshot,
        machineName: release.machineName,
        variant: release.variant,
        quantity: totalTransferQuantity,
        amount: totalTransferSubtotal
      });
    } catch (err: any) {
      if (err?.message?.toLowerCase().includes('quota') || String(err).toLowerCase().includes('quota')) {
        showToast('轉移失敗：資料庫免費額度已滿', 'error');
      } else {
        showToast('轉移失敗', 'error');
      }
      setTransferringRelease(null);
      setTargetCustomerName('');
      setReleaseTransferQuantity(1);
      handleLocalDataError(err, OperationType.WRITE, `releases/${release.id}`);
    }
  };

  return (
    <div className="space-y-6 pb-24">
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 bg-card-white p-4 rounded-2xl card-shadow">
        <div className="flex items-center gap-2">
          <Calendar className="w-5 h-5 text-ink/40" />
          <span className="font-bold text-ink text-sm">日期區間篩選</span>
        </div>
        <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
          <select
            value={dashboardDateType}
            onChange={(e) => setDashboardDateType(e.target.value as TimelineFilterType)}
            className="px-3 py-2 bg-background rounded-xl border-none text-sm font-bold text-ink flex-1 sm:flex-none"
          >
            <option value="createdAt">建立</option>
            <option value="callTime">喊單</option>
            <option value="updatedAt">編輯</option>
            <option value="releaseAt">釋出</option>
            <option value="transferAt">轉讓</option>
            <option value="exchangeAt">交換</option>
          </select>
          <input 
            type="date" 
            value={startDate}
            onChange={(e) => setStartDate(e.target.value)}
            className="px-3 py-2 bg-background rounded-xl border-none text-sm font-bold text-ink flex-1 sm:flex-none"
          />
          <span className="text-ink/40">-</span>
          <input 
            type="date" 
            value={endDate}
            onChange={(e) => setEndDate(e.target.value)}
            className="px-3 py-2 bg-background rounded-xl border-none text-sm font-bold text-ink flex-1 sm:flex-none"
          />
          {(startDate || endDate) && (
            <button 
              onClick={() => { setStartDate(''); setEndDate(''); }}
              className="p-2 text-ink/40 hover:text-red-500 transition-colors"
              title="清除篩選"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {dashboardStats.filteredOrders.length === 0 && (
        <EmptyState icon={TrendingUp} title="選取的時間區間內沒有資料" description="請調整日期範圍" />
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-orange-400 p-6 rounded-3xl text-white card-shadow">
          <p className="text-xs font-bold opacity-60 uppercase tracking-widest mb-1">預估營收</p>
          <p className="text-3xl font-bold">NT${dashboardStats.totalRevenue}</p>
        </div>
        <div className="bg-red-400 p-6 rounded-3xl text-white card-shadow">
          <p className="text-xs font-bold opacity-60 uppercase tracking-widest mb-1">日幣總花費</p>
          <p className="text-3xl font-bold">¥{dashboardStats.totalJpySpent}</p>
        </div>
        <div className="bg-ink/40 p-6 rounded-3xl text-white card-shadow">
          <p className="text-xs font-bold opacity-60 uppercase tracking-widest mb-1">總顆數</p>
          <p className="text-3xl font-bold">{dashboardStats.totalItems}</p>
        </div>
        <div className="bg-primary-blue p-6 rounded-3xl text-white card-shadow">
          <p className="text-xs font-bold opacity-60 uppercase tracking-widest mb-1">
            {startDate || endDate ? '活躍顧客' : '顧客總數'}
          </p>
          <p className="text-3xl font-bold">{dashboardStats.activeCustomersCount}</p>
        </div>
      </div>

      <div className="bg-card-white rounded-3xl card-shadow p-6 mt-6">
        <div className="flex items-center justify-between mb-4">
          <h3 className="font-bold text-ink">機台銷售排行</h3>
          <div className="flex gap-1">
            {(['revenue', 'quantity'] as const).map(type => (
              <button
                key={type}
                onClick={() => setRankBy(type)}
                className={cn(
                  'px-3 py-1 rounded-xl text-xs font-bold transition-colors',
                  rankBy === type ? 'bg-primary-blue text-white' : 'bg-background text-ink/50'
                )}
              >
                {type === 'revenue' ? '依金額' : '依件數'}
              </button>
            ))}
          </div>
        </div>

        {sortedMachineRanking.length === 0 ? (
          <p className="text-sm text-ink/30 text-center py-6">選取的區間內沒有銷售資料</p>
        ) : (
          <div className="space-y-3">
            {sortedMachineRanking.map((m, idx) => {
              const maxValue = sortedMachineRanking[0]?.[rankBy === 'revenue' ? 'totalRevenue' : 'totalQuantity'] || 1;
              const value = rankBy === 'revenue' ? m.totalRevenue : m.totalQuantity;
              const barWidth = Math.round((value / maxValue) * 100);
              return (
                <div key={m.machineName} className="flex items-center gap-3">
                  <span className="text-xs text-ink/30 w-5 text-right">{idx + 1}</span>
                  <div className="flex-1">
                    <div className="flex justify-between text-xs mb-1">
                      <span className="font-bold text-ink truncate">{m.machineName}</span>
                      <span className="text-ink/50 ml-2 flex-shrink-0">
                        {rankBy === 'revenue' ? `NT$${m.totalRevenue.toLocaleString()}` : `${m.totalQuantity} 顆`}
                      </span>
                    </div>
                    <div className="h-2 bg-background rounded-full overflow-hidden">
                      <div
                        className={cn('h-full rounded-full transition-all', idx === 0 ? 'bg-primary-blue' : 'bg-primary-blue/50')}
                        style={{ width: `${barWidth}%` }}
                      />
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-card-white p-6 rounded-3xl card-shadow">
          <h3 className="text-sm font-bold text-ink/40 uppercase tracking-widest mb-6 flex items-center justify-between">
            <span>釋出池</span>
            <div className="flex items-center gap-2">
              <span className="bg-primary-blue/10 text-primary-blue px-2 py-1 rounded text-[10px]">{pendingReleaseGroups.length} 組待處理</span>
              <span className="bg-orange-500/10 text-orange-500 px-2 py-1 rounded text-[10px]">共 {pendingReleaseGroups.reduce((sum, r) => sum + r.quantity, 0)} 顆</span>
            </div>
          </h3>
          <div className="space-y-4 max-h-[400px] overflow-y-auto pr-2">
            {pendingReleaseGroups.length === 0 ? (
              <p className="text-center py-8 text-ink/30 text-sm">目前沒有釋出中的扭蛋</p>
            ) : (
              pendingReleaseGroups.map(r => (
                <div key={r.id} className="p-4 bg-background rounded-2xl flex items-center justify-between group">
                  <div>
                    <div className="flex items-center gap-2 mb-1">
                      <span className="font-bold text-ink">{r.machineName}</span>
                      {r.variant && <span className="text-[10px] bg-ink/5 px-1.5 py-0.5 rounded text-ink/60">{r.variant}</span>}
                      {r.entries?.length > 1 && <span className="text-[10px] bg-primary-blue/10 px-1.5 py-0.5 rounded text-primary-blue">合併 {r.entries.length} 筆</span>}
                    </div>
                    <p className="text-xs text-ink/40">
                      來自 <span className="font-bold text-ink/60">{r.customerName}</span> • {r.quantity} 顆 • NT${r.price}/顆 • 釋出 {formatDateTime(r.releaseAt || r.createdAt)}
                    </p>
                  </div>
                  <button 
                    onClick={() => {
                      setTransferringRelease(r);
                      setReleaseTransferQuantity(Math.min(1, Math.max(1, Number(r.quantity) || 1)));
                    }}
                    className="p-2 bg-primary-blue text-white rounded-xl shadow-sm opacity-0 group-hover:opacity-100 transition-all"
                    title="成交轉讓給顧客"
                  >
                    <ArrowRightLeft className="w-4 h-4" />
                  </button>
                </div>
              ))
            )}
          </div>
        </div>

        <div className="bg-card-white p-6 rounded-3xl card-shadow">
          <h3 className="text-sm font-bold text-ink/40 uppercase tracking-widest mb-6">熱門機台</h3>
          <div className="space-y-4">
            {Array.from(new Set(dashboardStats.filteredOrders.flatMap(o => o.items.map(i => i.machineName))))
              .map(name => ({
                name,
                count: dashboardStats.filteredOrders.flatMap(o => o.items).filter(i => i.machineName === name).reduce((s, i) => s + i.quantity, 0)
              }))
              .sort((a, b) => b.count - a.count)
              .slice(0, 8)
              .map(({ name, count }) => {
                const machine = machines.find(m => m.name === name);
                return (
                  <div key={name} className="flex items-center justify-between">
                    <div className="flex items-center gap-3">
                      <div className="w-8 h-8 bg-background rounded-lg flex items-center justify-center overflow-hidden flex-shrink-0">
                        <Package className="w-4 h-4 text-ink/20" />
                      </div>
                      <span className="font-bold text-ink">{name}</span>
                    </div>
                    <span className="text-sm font-bold text-primary-blue">{count} 個</span>
                  </div>
                );
              })}
          </div>
        </div>
      </div>

      {/* Transfer Modal */}
      <AnimatePresence>
        {transferringRelease && (
          <div className="fixed inset-0 z-[60] bg-black/40 flex items-end sm:items-center justify-center p-4">
            <motion.div 
              initial={{ y: '100%' }} animate={{ y: 0 }} exit={{ y: '100%' }}
              className="bg-card-white w-full max-w-md p-6 rounded-t-3xl sm:rounded-3xl shadow-2xl"
            >
              <h3 className="text-lg font-bold text-ink mb-4">成交轉讓釋出扭蛋</h3>
              <p className="text-sm text-ink/60 mb-4">將 {transferringRelease.machineName} 轉讓給：</p>
              <SuggestiveInput 
                value={targetCustomerName}
                onChange={(value) => setTargetCustomerName(sanitizeCustomerNameInput(value))}
                placeholder="輸入顧客名稱..."
                suggestions={getCustomerNameSuggestions(customers)}
              />
              <div className="mt-4">
                <label className="text-xs font-bold text-ink/40 block mb-2">成交轉讓數量</label>
                <div className="flex items-center gap-3 bg-background rounded-2xl p-3">
                  <button
                    type="button"
                    onClick={() => setReleaseTransferQuantity(prev => Math.max(1, prev - 1))}
                    className="w-10 h-10 rounded-xl bg-card-white text-ink font-bold"
                  >
                    -
                  </button>
                  <input
                    type="number"
                    min={1}
                    max={Math.max(1, Number(transferringRelease.quantity) || 1)}
                    value={releaseTransferQuantity}
                    onChange={(e) => {
                      const maxQuantity = Math.max(1, Number(transferringRelease.quantity) || 1);
                      const nextQuantity = Math.max(1, Math.min(parseInt(e.target.value) || 1, maxQuantity));
                      setReleaseTransferQuantity(nextQuantity);
                    }}
                    className="min-w-0 flex-1 text-center bg-transparent text-lg font-bold text-ink outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const maxQuantity = Math.max(1, Number(transferringRelease.quantity) || 1);
                      setReleaseTransferQuantity(prev => Math.min(maxQuantity, prev + 1));
                    }}
                    className="w-10 h-10 rounded-xl bg-card-white text-ink font-bold"
                  >
                    +
                  </button>
                </div>
                <p className="mt-2 text-xs text-ink/40 text-center">
                  目前釋出 {Number(transferringRelease.quantity) || 0} 顆，可只成交其中一部分。
                </p>
              </div>
              <div className="flex gap-2 pt-6">
                <button onClick={() => {
                  setTransferringRelease(null);
                  setTargetCustomerName('');
                  setReleaseTransferQuantity(1);
                }} className="flex-1 py-4 bg-background text-ink rounded-2xl font-bold">取消</button>
                <button onClick={handleReleaseTransfer} className="flex-1 py-4 bg-primary-blue text-white rounded-2xl font-bold flex items-center justify-center gap-2">
                  <UserPlus className="w-4 h-4" />
                  確認轉讓
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
};


