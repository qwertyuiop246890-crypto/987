import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  Plus, List, Package, Users, LayoutDashboard, Settings,
  Search, Printer, Copy, Download, Upload, Trash2,
  LogOut, ChevronRight, CheckCircle2, AlertCircle, X,
  ArrowLeft, Save, RefreshCw, TrendingUp, MessageSquare,
  Coins, ArrowRight, Database, Home, ArrowRightLeft, UserPlus, User as UserIcon,
  Grid2x2, LayoutGrid, Edit2, Calendar, ClipboardList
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
import { EmptyState, SkeletonList, SuggestiveInput } from '../shared';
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
export const OrdersList = ({ 
  orders, 
  machines,
  setConfirmModal,
  showToast,
  setEditingMachine
}: { 
  orders: Order[], 
  machines: any[],
  setConfirmModal: (m: any) => void,
  showToast: (m: string, t?: 'success' | 'error') => void,
  setEditingMachine: (m: any) => void
}) => {
  const [searchTerm, setSearchTerm] = useState('');
  const [sortOrder, setSortOrder] = useState<'desc' | 'asc'>('desc');
  const [dateFilter, setDateFilter] = useState('');
  const [dateFilterType, setDateFilterType] = useState<TimelineFilterType>('createdAt');
  const [listMode, setListMode] = useState<'orders' | 'operations'>('orders');
  const [opTypeFilter, setOpTypeFilter] = useState<'all' | 'release' | 'transfer' | 'transfer_in' | 'transfer_out' | 'exchange'>('all');
  const [editingItem, setEditingItem] = useState<{ orderId: string, item: OrderItem } | null>(null);

  const handleUpdateItem = async (orderId: string, updatedItem: OrderItem) => {
    try {
      const order = orders.find(o => o.id === orderId);
      if (!order) return;

      const oldItem = order.items.find(i => i.id === updatedItem.id);
      const qtyDiff = updatedItem.quantity - (oldItem?.quantity || 0);

      // 設定 updatedAt
      updatedItem.updatedAt = new Date().toISOString();

      const newItems = order.items.map(i => i.id === updatedItem.id ? updatedItem : i);
      const newTotal = newItems.reduce((sum, i) => sum + i.subtotal, 0);

      const batch = writeBatch(db);
      batch.update(dbDoc('orders', orderId), {
        items: newItems,
        totalAmount: newTotal,
        updatedAt: new Date().toISOString()
      });
      
      const diff = newTotal - order.totalAmount;
      if (diff !== 0 || qtyDiff !== 0) {
        batch.update(dbDoc('customers', order.customerId), {
          totalSpent: increment(diff),
          totalItems: increment(qtyDiff)
        });
      }

      setEditingItem(null);
      showToast('儲存成功');
      await batch.commit();
    } catch (err: any) {
      if (err?.message?.toLowerCase().includes('quota') || String(err).toLowerCase().includes('quota')) {
        showToast('儲存失敗：資料庫免費額度已滿', 'error');
      } else {
        showToast('儲存失敗', 'error');
      }
      setEditingItem(null);
      handleLocalDataError(err, OperationType.WRITE, `orders/${orderId}`);
    }
  };

  const handleToggleCheck = async (orderId: string, item: OrderItem) => {
    try {
      const order = orders.find(o => o.id === orderId);
      if (!order) return;

      const newItems = order.items.map(i => 
        i.id === item.id ? { ...i, isChecked: !i.isChecked } : i
      );

      await updateDoc(dbDoc('orders', orderId), {
        items: newItems,
        // no update to order updatedAt due to simple checkbox toggle, or optionally add later
      });
    } catch (err) {
      handleLocalDataError(err, OperationType.WRITE, `orders/${orderId}`);
    }
  };

  const handleToggleOperationCheck = async (
    orderId: string,
    item: OrderItem,
    operationType: 'release' | 'transfer' | 'exchange'
  ) => {
    try {
      const order = orders.find(o => o.id === orderId);
      if (!order) return;

      const newItems = order.items.map(i => {
        if (i.id !== item.id) return i;
        const currentChecks = i.operationChecks || {};
        return {
          ...i,
          operationChecks: {
            ...currentChecks,
            [operationType]: !currentChecks[operationType]
          }
        };
      });

      await updateDoc(dbDoc('orders', orderId), {
        items: newItems,
      });
    } catch (err) {
      handleLocalDataError(err, OperationType.WRITE, `orders/${orderId}`);
    }
  };

  const sortedItems = useMemo(() => {
    const flattened = orders.flatMap(order =>
      order.items.map(item => ({
        ...item,
        orderId: order.id,
        customerName: order.customerName,
        customerId: order.customerId,
        orderCreatedAt: item.createdAt || order.createdAt,
        orderUpdatedAt: order.updatedAt,
        orderTime: getItemTimelineValue(item, order, dateFilterType)
      }))
    );

    const filtered = flattened.filter(item => {
      const lowerSearch = searchTerm.toLowerCase();
      const requiresOperationTime = ['releaseAt', 'transferAt', 'exchangeAt'].includes(dateFilterType);
      if (requiresOperationTime && !item.orderTime) return false;
      const itemDate = item.orderTime ? format(toZonedTime(new Date(item.orderTime), TAIWAN_TZ), 'yyyy-MM-dd') : '';
      
      return (item.customerName.toLowerCase().includes(lowerSearch) ||
             item.machineName.toLowerCase().includes(lowerSearch) ||
             (item.variant && item.variant.toLowerCase().includes(lowerSearch)) ||
             (item.note && item.note.toLowerCase().includes(lowerSearch))) &&
             (!dateFilter || itemDate === dateFilter);
    });

    return [...filtered].sort((a, b) => {
      const timeA = a.orderTime ? new Date(a.orderTime).getTime() : 0;
      const timeB = b.orderTime ? new Date(b.orderTime).getTime() : 0;
      return sortOrder === 'desc' ? timeB - timeA : timeA - timeB;
    });
  }, [orders, searchTerm, dateFilter, dateFilterType, sortOrder]);

  const operationItems = useMemo(() => {
    const flattened = orders.flatMap(order =>
      order.items.flatMap(item => {
        const baseItem = {
          ...item,
          orderId: order.id,
          customerName: order.customerName,
          customerId: order.customerId,
          orderCreatedAt: item.createdAt || order.createdAt
        };
        const transferFromName = item.sourceCustomerName || order.customerName;
        const transferToName = item.sourceCustomerName
          ? (item.targetCustomerName || order.customerName)
          : (item.targetCustomerName || '未記錄');
        const transferDirection = item.sourceCustomerName ? 'in' as const : 'out' as const;

        return ([
          item.releaseAt ? { ...baseItem, operationType: 'release' as const, operationTime: item.releaseAt } : null,
          item.transferAt ? {
            ...baseItem,
            operationType: 'transfer' as const,
            operationTime: item.transferAt,
            transferDirection,
            transferFromName,
            transferToName
          } : null,
          item.exchangeAt ? { ...baseItem, operationType: 'exchange' as const, operationTime: item.exchangeAt } : null
        ]).filter(Boolean) as Array<typeof baseItem & {
          operationType: 'release' | 'transfer' | 'exchange';
          operationTime: string;
          transferDirection?: 'in' | 'out';
          transferFromName?: string;
          transferToName?: string;
        }>;
      })
    );

    const filtered = flattened.filter(item => {
      const lowerSearch = searchTerm.toLowerCase();
      const itemDate = item.operationTime ? format(toZonedTime(new Date(item.operationTime), TAIWAN_TZ), 'yyyy-MM-dd') : '';

      const matchesOperationType =
        opTypeFilter === 'all' ||
        item.operationType === opTypeFilter ||
        (opTypeFilter === 'transfer_in' && item.operationType === 'transfer' && item.transferDirection === 'in') ||
        (opTypeFilter === 'transfer_out' && item.operationType === 'transfer' && item.transferDirection === 'out');

      return matchesOperationType &&
        (item.customerName.toLowerCase().includes(lowerSearch) ||
          item.machineName.toLowerCase().includes(lowerSearch) ||
          (item.variant && item.variant.toLowerCase().includes(lowerSearch))) &&
        (!dateFilter || itemDate === dateFilter);
    });

    return [...filtered].sort((a, b) => {
      const timeA = new Date(a.operationTime).getTime();
      const timeB = new Date(b.operationTime).getTime();
      return sortOrder === 'desc' ? timeB - timeA : timeA - timeB;
    });
  }, [orders, searchTerm, dateFilter, sortOrder, opTypeFilter]);

  const operationMeta = {
    release: {
      border: 'border-orange-400',
      badge: 'bg-orange-50 text-orange-500',
      time: 'text-orange-500',
      label: '🟠 釋出'
    },
    transfer: {
      border: 'border-primary-blue',
      badge: 'bg-primary-blue/10 text-primary-blue',
      time: 'text-primary-blue',
      label: '🔵 轉讓'
    },
    exchange: {
      border: 'border-green-500',
      badge: 'bg-green-50 text-green-600',
      time: 'text-green-600',
      label: '🟢 交換'
    }
  };

  return (
    <div className="space-y-4">
      <div className="bg-card-white p-4 rounded-2xl card-shadow flex flex-col sm:flex-row gap-4 mb-6">
        <div className="relative flex-1">
          <Search className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-ink/30" />
          <input 
            type="text" 
            placeholder="搜尋顧客、商品名稱或款式..." 
            className="w-full pl-12 pr-4 py-3 bg-background rounded-xl border-none focus:ring-2 focus:ring-primary-blue transition-all"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
          />
        </div>
        {/* 模式切換 — 插入在搜尋框和時間篩選之間 */}
        <div className="flex flex-row gap-1 p-1 bg-background rounded-xl flex-shrink-0">
          <button
            onClick={() => setListMode('orders')}
            className={cn(
              "px-3 py-2 rounded-lg text-sm font-bold transition-colors whitespace-nowrap",
              listMode === 'orders'
                ? "bg-primary-blue text-white shadow-sm"
                : "text-ink/50 hover:text-ink"
            )}
          >
            入單清單
          </button>
          <button
            onClick={() => { setListMode('operations'); setOpTypeFilter('all'); }}
            className={cn(
              "px-3 py-2 rounded-lg text-sm font-bold transition-colors whitespace-nowrap",
              listMode === 'operations'
                ? "bg-primary-blue text-white shadow-sm"
                : "text-ink/50 hover:text-ink"
            )}
          >
            操作紀錄
          </button>
        </div>
        <div className="flex flex-row flex-wrap gap-4">
          {listMode === 'orders' ? (
            <select
              value={dateFilterType}
              onChange={(e) => setDateFilterType(e.target.value as TimelineFilterType)}
              className="px-4 py-3 bg-background rounded-xl border-none text-ink cursor-pointer outline-none focus:ring-2 focus:ring-primary-blue"
            >
              <option value="createdAt">依訂單建立時間</option>
              <option value="callTime">依喊單時間</option>
              <option value="updatedAt">依編輯時間</option>
              <option value="releaseAt">依釋出時間</option>
              <option value="transferAt">依轉讓時間</option>
              <option value="exchangeAt">依交換時間</option>
            </select>
          ) : (
            <select
              value={opTypeFilter}
              onChange={(e) => setOpTypeFilter(e.target.value as 'all' | 'release' | 'transfer' | 'transfer_in' | 'transfer_out' | 'exchange')}
              className="px-4 py-3 bg-background rounded-xl border-none text-ink cursor-pointer outline-none focus:ring-2 focus:ring-primary-blue"
            >
              <option value="all">全部操作</option>
              <option value="release">釋出</option>
              <option value="transfer">轉讓</option>
              <option value="transfer_out">轉出</option>
              <option value="transfer_in">轉入</option>
              <option value="exchange">交換</option>
            </select>
          )}
          <input 
            type="date" 
            className="px-4 py-3 bg-background rounded-xl border-none text-ink cursor-pointer outline-none focus:ring-2 focus:ring-primary-blue"
            value={dateFilter}
            onChange={(e) => setDateFilter(e.target.value)}
          />
          <button
            onClick={() => setSortOrder(prev => prev === 'desc' ? 'asc' : 'desc')}
            className="flex items-center justify-center gap-2 px-4 py-3 bg-background rounded-xl text-ink font-medium whitespace-nowrap hover:bg-ink/5 transition-colors"
          >
            <ArrowRightLeft className="w-4 h-4 rotate-90" />
            {sortOrder === 'desc' ? '由新到舊' : '由舊到新'}
          </button>
        </div>
      </div>
      
      {listMode === 'operations' ? (
        operationItems.length === 0 ? (
          <EmptyState icon={ArrowRightLeft} title="沒有符合的操作紀錄" description="此期間內無釋出、轉讓或交換紀錄" />
        ) : (
          <div className="space-y-3">
            {operationItems.map((item, idx) => {
              const machine = machines.find(m => m.name === item.machineName);
              const meta = operationMeta[item.operationType];
              const isChecked = !!item.operationChecks?.[item.operationType];
              const operationLabel = item.operationType === 'transfer'
                ? item.transferDirection === 'in' ? '🔵 轉入' : '🔵 轉出'
                : meta.label;
              return (
                <motion.div
                  layout
                  key={`${item.orderId}-${item.id}-${item.operationType}`}
                  className={cn(
                    'bg-card-white p-4 rounded-2xl border-l-4 card-shadow flex flex-col sm:flex-row sm:items-center justify-between gap-4 transition-all duration-300',
                    isChecked && 'opacity-60 bg-green-50/10',
                    meta.border
                  )}
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: isChecked ? 0.6 : 1, y: 0 }}
                  transition={{ duration: 0.2, delay: Math.min(idx * 0.05, 0.5) }}
                >
                  <div className="flex items-start sm:items-center gap-4 flex-1">
                    <button
                      onClick={() => handleToggleOperationCheck(item.orderId, item, item.operationType)}
                      className={cn(
                        "w-8 h-8 rounded-full border-2 flex items-center justify-center flex-shrink-0 transition-colors shadow-sm",
                        isChecked ? "bg-green-400 border-green-400 text-white" : "border-ink/20 text-transparent hover:border-green-400 hover:text-green-400/30"
                      )}
                      aria-label={isChecked ? '取消確認' : '確認此操作紀錄'}
                    >
                      <CheckCircle2 className="w-5 h-5" />
                    </button>
                    <div className="flex flex-col items-start gap-2">
                      <span className={cn('px-2.5 py-1 rounded-full text-xs font-bold', meta.badge)}>
                        {operationLabel}
                      </span>
                    </div>
                    <div
                      className="w-12 h-12 bg-background rounded-xl flex items-center justify-center overflow-hidden flex-shrink-0 cursor-pointer shadow-sm relative group"
                      onClick={() => {
                        if (machine) {
                          setEditingMachine(machine);
                        } else {
                          setEditingMachine({
                            id: '',
                            name: item.machineName,
                            defaultPrice: 0,
                            variants: [],
                            imageUrl: null
                          });
                        }
                      }}
                    >
                      {machine?.imageUrl ? (
                        <img src={machine.imageUrl || undefined} alt={item.machineName} className="w-full h-full object-cover relative z-10 transition-transform group-hover:scale-110" referrerPolicy="no-referrer" />
                      ) : (
                        <Package className="w-5 h-5 text-ink/20 relative z-10" />
                      )}
                    </div>
                    <div className="flex flex-col min-w-0">
                      <div className={cn(
                        "text-[15px] font-bold leading-snug flex flex-wrap items-center gap-2",
                        isChecked ? "text-ink/60 line-through" : "text-ink"
                      )}>
                        {item.machineName}
                        {item.variant && (
                          <span className="px-2 py-0.5 bg-primary-blue/10 text-primary-blue rounded-md text-xs whitespace-nowrap">
                            {item.variant}
                          </span>
                        )}
                      </div>
                      <div className="text-[13px] text-ink/60 mt-1 flex items-center gap-1">
                        <UserIcon className="w-3.5 h-3.5" />
                        {item.customerName}
                      </div>
                      {item.operationType === 'transfer' && (
                        <div className="mt-1 grid grid-cols-1 sm:grid-cols-2 gap-1 text-[11px] font-bold">
                          <span className="rounded-lg bg-red-50 px-2 py-1 text-red-500">
                            轉出：{item.transferFromName || '未記錄'}
                          </span>
                          <span className="rounded-lg bg-primary-blue/10 px-2 py-1 text-primary-blue">
                            轉入：{item.transferToName || '未記錄'}
                          </span>
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center justify-between sm:justify-end gap-6 w-full sm:w-auto mt-2 sm:mt-0 pt-3 sm:pt-0 border-t border-ink/5 sm:border-0">
                    <div className="flex flex-col items-end gap-1">
                      <span className={cn('text-sm font-bold tracking-tight', meta.time)}>
                        {formatDateTime(item.operationTime)}
                      </span>
                      <span className="text-ink/40 text-xs tracking-tight">建立：{formatDateTime(item.createdAt || item.orderCreatedAt)}</span>
                      <span className="text-ink/40 text-xs tracking-tight">喊單：{formatDateTime(item.callTime || item.createdAt)}</span>
                    </div>
                    <div className="flex flex-col items-center">
                      <span className="text-[10px] uppercase font-bold text-ink/30 tracking-wider mb-0.5">數量</span>
                      <span className="font-bold text-lg px-3 py-0.5 rounded-lg bg-background text-ink">
                        {item.quantity}
                      </span>
                    </div>
                  </div>
                </motion.div>
              );
            })}
          </div>
        )
      ) : orders.length === 0 ? (
        <SkeletonList type="order" count={5} />
      ) : sortedItems.length === 0 ? (
        searchTerm || dateFilter ? (
          <EmptyState icon={Search} title="找不到符合的品項" description="請嘗試清除篩選條件" />
        ) : (
          <EmptyState icon={ClipboardList} title="還沒有任何品項紀錄" />
        )
      ) : (
        <div className="space-y-3">
          {sortedItems.map((item, idx) => {
            const machine = machines.find(m => m.name === item.machineName);
            const isChecked = !!item.isChecked;
            return (
              <motion.div 
                layout
                key={`${item.orderId}-${item.id}`} 
                className={cn(
                  "bg-card-white p-4 rounded-2xl border-l-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4 transition-all duration-300",
                  isChecked ? "border-green-400 opacity-60 bg-green-50/10" : "border-primary-blue hover:bg-slate-50 card-shadow"
                )}
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: isChecked ? 0.6 : 1, y: 0 }}
                transition={{ duration: 0.2, delay: Math.min(idx * 0.05, 0.5) }}
              >
                <div className="flex items-start sm:items-center gap-4 flex-1">
                  <button
                    onClick={() => handleToggleCheck(item.orderId, item)}
                    className={cn(
                      "w-8 h-8 rounded-full border-2 flex items-center justify-center flex-shrink-0 transition-colors shadow-sm",
                      isChecked ? "bg-green-400 border-green-400 text-white" : "border-ink/20 text-transparent hover:border-green-400 hover:text-green-400/30"
                    )}
                  >
                    <CheckCircle2 className="w-5 h-5" />
                  </button>
                  <div 
                    className="w-12 h-12 bg-background rounded-xl flex items-center justify-center overflow-hidden flex-shrink-0 cursor-pointer shadow-sm relative group"
                    onClick={() => {
                      if (machine) {
                        setEditingMachine(machine);
                      } else {
                        setEditingMachine({
                          id: '',
                          name: item.machineName,
                          defaultPrice: 0,
                          variants: [],
                          imageUrl: null
                        });
                      }
                    }}
                  >
                    {machine?.imageUrl ? (
                      <img src={machine.imageUrl || undefined} alt={item.machineName} className="w-full h-full object-cover relative z-10 transition-transform group-hover:scale-110" referrerPolicy="no-referrer" />
                    ) : (
                      <Package className="w-5 h-5 text-ink/20 relative z-10" />
                    )}
                  </div>
                  <div className="flex flex-col">
                    <div className={cn(
                      "text-[15px] font-bold leading-snug flex flex-wrap items-center gap-2",
                      isChecked ? "text-ink/60 line-through" : "text-ink"
                    )}>
                      {item.machineName}
                      {item.variant && (
                        <span className="px-2 py-0.5 bg-primary-blue/10 text-primary-blue rounded-md text-xs whitespace-nowrap no-underline">
                          {item.variant}
                        </span>
                      )}
                    </div>
                    <div className="text-[13px] text-ink/60 mt-1 flex items-center gap-1">
                      <UserIcon className="w-3.5 h-3.5" />
                      {item.customerName}
                    </div>
                    {item.note && (
                      <div className="mt-1 rounded-lg bg-orange-50 px-2 py-1 text-xs font-medium text-orange-700">
                        備註：{item.note}
                      </div>
                    )}
                  </div>
                </div>

                <div className="flex items-center justify-between sm:justify-end gap-6 w-full sm:w-auto mt-2 sm:mt-0 pt-3 sm:pt-0 border-t border-ink/5 sm:border-0 pl-12 sm:pl-0">
                  <div className="flex flex-col items-center">
                    <span className="text-[10px] uppercase font-bold text-ink/30 tracking-wider mb-0.5">數量</span>
                    <span className={cn(
                      "font-bold text-lg px-3 py-0.5 rounded-lg",
                      isChecked ? "bg-transparent text-ink/50" : "bg-background text-ink"
                    )}>
                      {item.quantity}
                    </span>
                  </div>
                  <div className="flex flex-col items-end gap-1">
                    <span className="text-xs text-ink/40 tracking-tight">建立：{formatDateTime(item.createdAt || item.orderCreatedAt)}</span>
                    <span className="text-xs text-ink/40 tracking-tight">喊單：{formatDateTime(item.callTime || item.createdAt)}</span>
                    {item.releaseAt && <span className="text-[10px] text-orange-500 tracking-tight">釋出：{formatDateTime(item.releaseAt)}</span>}
                    {item.transferAt && <span className="text-[10px] text-primary-blue tracking-tight">轉讓：{formatDateTime(item.transferAt)}</span>}
                    {item.exchangeAt && <span className="text-[10px] text-green-600 tracking-tight">交換：{formatDateTime(item.exchangeAt)}</span>}
                    <button 
                      onClick={() => setEditingItem({ orderId: item.orderId, item })}
                      className="p-1.5 text-primary-blue hover:text-white hover:bg-primary-blue rounded-lg transition-all"
                      disabled={isChecked}
                    >
                      <Save className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              </motion.div>
            );
          })}
        </div>
      )}

      {/* Edit Modal */}
      <AnimatePresence>
        {editingItem && (
          <div className="fixed inset-0 z-[60] bg-black/40 flex items-end sm:items-center justify-center p-4">
            <motion.div 
              initial={{ y: '100%' }} animate={{ y: 0 }} exit={{ y: '100%' }}
              className="bg-card-white w-full max-w-md p-6 rounded-t-3xl sm:rounded-3xl shadow-2xl"
            >
              <h3 className="text-lg font-bold text-ink mb-4">編輯項目</h3>
              <div className="space-y-4">
                <div>
                  <label className="text-xs font-bold text-ink/40 block mb-1">款式</label>
                  {machines.find(m => m.name === editingItem.item.machineName) ? (
                    <select 
                      className="w-full p-4 bg-background rounded-2xl border-none"
                      value={editingItem.item.variant || ''}
                      onChange={(e) => setEditingItem({ ...editingItem, item: { ...editingItem.item, variant: e.target.value } })}
                    >
                      <option value="">選擇款式</option>
                      {(machines.find(m => m.name === editingItem.item.machineName)?.variants || []).map((v: string) => (
                        <option key={v} value={v}>{v}</option>
                      ))}
                    </select>
                  ) : (
                    <input 
                      className="w-full p-4 bg-background rounded-2xl border-none"
                      value={editingItem.item.variant || ''}
                      onChange={(e) => setEditingItem({ ...editingItem, item: { ...editingItem.item, variant: e.target.value } })}
                    />
                  )}
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="text-xs font-bold text-ink/40 block mb-1">單價</label>
                    <input 
                      type="number" className="w-full p-4 bg-background rounded-2xl border-none"
                      value={isNaN(editingItem.item.price) ? '' : editingItem.item.price}
                      onChange={(e) => {
                        const val = parseInt(e.target.value);
                        const newPrice = isNaN(val) ? 0 : val;
                        setEditingItem({ ...editingItem, item: { ...editingItem.item, price: newPrice, subtotal: newPrice * editingItem.item.quantity } })
                      }}
                    />
                  </div>
                  <div>
                    <label className="text-xs font-bold text-ink/40 block mb-1">數量</label>
                    <input 
                      type="number" className="w-full p-4 bg-background rounded-2xl border-none"
                      value={isNaN(editingItem.item.quantity) ? '' : editingItem.item.quantity}
                      onChange={(e) => {
                        const val = parseInt(e.target.value);
                        const newQty = isNaN(val) ? 0 : val;
                        setEditingItem({ ...editingItem, item: { ...editingItem.item, quantity: newQty, subtotal: editingItem.item.price * newQty } })
                      }}
                    />
                  </div>
                </div>
                <div>
                  <label className="text-xs font-bold text-ink/40 block mb-1">喊單時間</label>
                  <input
                    type="datetime-local"
                    className="w-full p-4 bg-background rounded-2xl border-none"
                    value={toDateTimeInputValue(editingItem.item.callTime || editingItem.item.createdAt)}
                    onChange={(e) => setEditingItem({
                      ...editingItem,
                      item: {
                        ...editingItem.item,
                        callTime: fromDateTimeInputValue(e.target.value, editingItem.item.createdAt || new Date().toISOString())
                      }
                    })}
                  />
                </div>
                <div>
                  <label className="text-xs font-bold text-ink/40 block mb-1">備註</label>
                  <textarea
                    className="w-full min-h-[96px] resize-y p-4 bg-background rounded-2xl border-none"
                    value={editingItem.item.note || ''}
                    onChange={(e) => setEditingItem({
                      ...editingItem,
                      item: { ...editingItem.item, note: e.target.value }
                    })}
                    placeholder="輸入這筆扭蛋的備註"
                  />
                </div>
                <div className="flex gap-2 pt-4">
                  <button onClick={() => setEditingItem(null)} className="flex-1 py-4 bg-background text-ink rounded-2xl font-bold">取消</button>
                  <button 
                    onClick={() => {
                      setConfirmModal({
                        show: true,
                        title: '刪除項目',
                        message: `確定要從這個顧客的清單中刪除 ${editingItem.item.machineName} 嗎？`,
                        type: 'danger',
                        onConfirm: async () => {
                          setEditingItem(null);
                          const order = orders.find(o => o.id === editingItem.orderId);
                          if (!order) return;
                          const newItems = order.items.filter(i => i.id !== editingItem.item.id);
                          const newTotal = newItems.reduce((sum, i) => sum + i.subtotal, 0);
                          
                          try {
                            const undoSnapshot = await createRestoreSnapshot();
                            const batch = writeBatch(db);
                            if (newItems.length === 0) {
                              batch.delete(dbDoc('orders', order.id));
                            } else {
                              batch.update(dbDoc('orders', order.id), {
                                items: newItems,
                                totalAmount: newTotal,
                                updatedAt: new Date().toISOString()
                              });
                            }
                            
                            // Update customer stats
                            batch.update(dbDoc('customers', order.customerId), {
                              totalSpent: increment(-editingItem.item.subtotal),
                              totalItems: increment(-editingItem.item.quantity)
                            });
                            
                            await batch.commit();
                            await addOperationLog('order_item_delete', 'order', `已刪除項目：${editingItem.item.machineName}`, order.customerName, {
                              undoSnapshot,
                              orderId: order.id,
                              machineName: editingItem.item.machineName,
                              variant: editingItem.item.variant,
                              quantity: editingItem.item.quantity,
                              amount: editingItem.item.subtotal
                            });

                            showToast('項目已刪除');
                          } catch (err: any) {
                            if (err?.message?.toLowerCase().includes('quota') || String(err).toLowerCase().includes('quota')) {
                              showToast('刪除失敗：資料庫免費額度已滿', 'error');
                            } else {
                              showToast('刪除失敗', 'error');
                            }
                            handleLocalDataError(err, OperationType.WRITE, `orders/${order.id}`);
                          }
                        }
                      });
                    }}
                    className="p-4 bg-red-50 text-red-500 rounded-2xl"
                  >
                    <Trash2 className="w-5 h-5" />
                  </button>
                  <button onClick={() => handleUpdateItem(editingItem.orderId, editingItem.item)} className="flex-[2] py-4 bg-primary-blue text-white rounded-2xl font-bold">儲存</button>
                </div>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
};


