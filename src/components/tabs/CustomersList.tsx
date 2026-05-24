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
export const CustomersList = ({ 
  customers,
  setConfirmModal,
  showToast,
  onSelectCustomer,
  onCopyNotification,
  orders
}: { 
  customers: Customer[],
  setConfirmModal: (m: any) => void,
  showToast: (m: string, t?: 'success' | 'error') => void,
  onSelectCustomer: (c: Customer) => void,
  onCopyNotification: (c: Customer) => void,
  orders: Order[]
}) => {
  const [searchTerm, setSearchTerm] = useState('');
  const [sortBy, setSortBy] = useState<'name' | 'spent' | 'lastOrder'>('lastOrder');
  const [selectedTags, setSelectedTags] = useState<string[]>([]);

  const handleSyncAllStats = async () => {
    try {
      const batch = writeBatch(db);
      customers.forEach(customer => {
        const custOrders = orders.filter(o => o.customerId === customer.id);
        const actualTotalSpent = custOrders.reduce((sum, o) => sum + o.totalAmount, 0);
        const actualTotalItems = custOrders.reduce((sum, o) => sum + o.items.reduce((s, i) => s + i.quantity, 0), 0);
        
        let lastOrderAt = customer.lastOrderAt;
        if (custOrders.length > 0) {
          const sortedOrders = [...custOrders].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
          lastOrderAt = sortedOrders[0].createdAt;
        }

        batch.update(dbDoc('customers', customer.id), {
          totalSpent: actualTotalSpent,
          totalItems: actualTotalItems,
          lastOrderAt
        });
      });
      showToast('所有顧客數據已同步');
      await batch.commit();
    } catch (err) {
      handleLocalDataError(err, OperationType.WRITE, 'customers_sync');
    }
  };

  const allTags = useMemo(() =>
    Array.from(new Set(customers.flatMap(c => c.tags || []))).sort(),
    [customers]
  );

  const sortedCustomers = useMemo(() => {
    return [...customers]
      .filter(c => [c.name, ...(c.aliases || [])].some(name => name.toLowerCase().includes(searchTerm.toLowerCase())))
      .filter(c => selectedTags.length === 0 || selectedTags.every(tag => (c.tags || []).includes(tag)))
      .sort((a, b) => {
        if (sortBy === 'name') {
          return a.name.localeCompare(b.name, 'zh-Hant');
        }
        if (sortBy === 'lastOrder') {
          const dateA = a.lastOrderAt ? new Date(a.lastOrderAt).getTime() : 0;
          const dateB = b.lastOrderAt ? new Date(b.lastOrderAt).getTime() : 0;
          return dateB - dateA; // descending
        }
        return b.totalSpent - a.totalSpent;
      });
  }, [customers, orders, searchTerm, sortBy, selectedTags]);

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row gap-4 mb-6">
        <div className="relative flex-1">
          <Search className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-ink/30" />
          <input 
            type="text" 
            placeholder="輸入顧客名稱..." 
            className="w-full pl-12 pr-4 py-4 bg-card-white rounded-2xl border-none card-shadow"
            onChange={(e) => setSearchTerm(e.target.value)}
          />
        </div>
        <div className="flex items-center gap-2">
          <button 
            onClick={handleSyncAllStats}
            className="px-4 py-3 bg-card-white text-primary-blue rounded-2xl card-shadow flex-shrink-0 hover:bg-primary-blue/5 transition-colors flex items-center gap-2"
            title="同步所有顧客數據"
          >
            <RefreshCw className="w-5 h-5" />
            <span className="hidden sm:inline text-xs font-bold">同步顆數</span>
          </button>
          <div className="flex bg-card-white p-1 rounded-2xl card-shadow overflow-x-auto scroolbar-hide">
            <button 
              onClick={() => setSortBy('lastOrder')}
              className={cn(
                "px-3 sm:px-4 py-2 flex-shrink-0 rounded-xl text-xs font-bold transition-all whitespace-nowrap",
                sortBy === 'lastOrder' ? "bg-ink text-white" : "text-ink/40"
              )}
            >
              日期排序
            </button>
            <button 
              onClick={() => setSortBy('spent')}
              className={cn(
                "px-3 sm:px-4 py-2 flex-shrink-0 rounded-xl text-xs font-bold transition-all whitespace-nowrap",
                sortBy === 'spent' ? "bg-ink text-white" : "text-ink/40"
              )}
            >
              金額排序
            </button>
            <button 
              onClick={() => setSortBy('name')}
              className={cn(
                "px-3 sm:px-4 py-2 flex-shrink-0 rounded-xl text-xs font-bold transition-all whitespace-nowrap",
                sortBy === 'name' ? "bg-ink text-white" : "text-ink/40"
              )}
            >
              名稱排序
            </button>
          </div>
        </div>
      </div>

      {allTags.length > 0 && (
        <div className="flex flex-wrap gap-2 mt-3">
          {allTags.map(tag => (
            <button
              key={tag}
              onClick={() => setSelectedTags(prev =>
                prev.includes(tag) ? prev.filter(t => t !== tag) : [...prev, tag]
              )}
              className={cn(
                'px-3 py-1 rounded-full text-xs font-bold transition-colors',
                selectedTags.includes(tag)
                  ? 'bg-primary-blue text-white'
                  : 'bg-background text-ink/60 hover:bg-ink/10'
              )}
            >
              {tag}
            </button>
          ))}
          {selectedTags.length > 0 && (
            <button onClick={() => setSelectedTags([])} className="px-3 py-1 rounded-full text-xs font-bold text-ink/40 hover:text-ink/70 transition-colors">
              清除
            </button>
          )}
        </div>
      )}

      {customers.length === 0 && !searchTerm ? (
        <EmptyState icon={Users} title="還沒有顧客資料" description="建立第一筆訂單後會自動新增顧客" />
      ) : sortedCustomers.length === 0 ? (
        <EmptyState icon={Search} title="找不到符合的顧客" description="請嘗試其他搜尋關鍵字" />
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          {sortedCustomers.map(customer => (
            <div 
              key={customer.id} 
              onClick={() => onSelectCustomer(customer)}
              className="bg-card-white p-6 rounded-3xl card-shadow flex items-center justify-between group cursor-pointer hover:bg-background transition-colors"
            >
              <div className="flex items-center gap-4">
                <div className="w-12 h-12 bg-primary-blue/10 rounded-2xl flex items-center justify-center text-primary-blue font-bold text-xl">
                  {customer.name[0]}
                </div>
                <div>
                  <h4 className="font-bold text-ink">{customer.name}</h4>
                  <p className="text-xs text-ink/40">共 {customer.totalItems || 0} 顆</p>
                  {(customer.aliases || []).length > 0 && (
                    <p className="mt-1 max-w-[180px] truncate text-[10px] font-medium text-primary-blue/70">
                      別名：{(customer.aliases || []).join('、')}
                    </p>
                  )}
                </div>
              </div>
              <div className="flex items-center gap-4">
                <div className="text-right">
                  <p className="font-bold text-ink">NT${customer.totalSpent}</p>
                  <p className="text-[10px] text-ink/30">最後消費: {customer.lastOrderAt ? format(toZonedTime(new Date(customer.lastOrderAt), TAIWAN_TZ), 'MM/dd') : '無'}</p>
                </div>
                <div className="flex items-center gap-1">
                  <button 
                    onClick={(e) => {
                      e.stopPropagation();
                      onCopyNotification(customer);
                    }}
                    className="p-2 text-primary-blue hover:bg-primary-blue/10 rounded-xl transition-colors"
                    title="複製通知"
                  >
                    <Copy className="w-4 h-4" />
                  </button>
                  <button 
                    onClick={(e) => {
                      e.stopPropagation();
                      setConfirmModal({
                        show: true,
                        title: '刪除顧客',
                        message: `確定要刪除顧客 ${customer.name} 嗎？`,
                        checkboxLabel: '同時刪除該顧客的所有訂單',
                        type: 'danger',
                        onConfirm: async (checked?: boolean) => {
                          try {
                            const undoSnapshot = await createRestoreSnapshot();
                            const batch = writeBatch(db);
                            batch.delete(dbDoc('customers', customer.id));
                            
                            if (checked) {
                              const customerOrders = orders.filter(o => o.customerId === customer.id);
                              customerOrders.forEach(order => {
                                batch.delete(dbDoc('orders', order.id));
                              });
                            }
                            
                            await batch.commit();
                            await addOperationLog('customer_delete', 'customer', `已刪除顧客：${customer.name}`, customer.name, {
                              undoSnapshot,
                              deleteRelatedOrders: Boolean(checked)
                            });
                            showToast('顧客已刪除');
                          } catch (err) {
                            handleLocalDataError(err, OperationType.DELETE, `customers/${customer.id}`);
                          }
                        }
                      });
                    }}
                    className="p-2 text-ink/20 hover:text-red-500 hover:bg-red-50 rounded-xl transition-colors"
                    title="刪除顧客"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};


