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

const computeGroupOrderItems = (
  order: Order,
  releases: any[],
  itemSortBy: 'time' | 'machine' = 'machine'
) => {
  const grouped: (OrderItem & { rawIds: string[]; rawCreatedTimes?: string[] })[] = [];
  order.items.forEach(item => {
    const isReleased = releases.some(r => r.orderId === order.id && releaseMatchesItemId(r, item.id) && r.status === 'pending');

    if (isReleased) {
      grouped.push({ ...item, rawIds: [item.id], rawCreatedTimes: [item.createdAt].filter(Boolean) });
      return;
    }

    const existing = grouped.find(g =>
      !g.rawIds.some(rawId => releases.some(r => r.orderId === order.id && releaseMatchesItemId(r, rawId) && r.status === 'pending')) &&
      g.machineName === item.machineName &&
      (g.variant || '') === (item.variant || '') &&
      (g.note || '') === (item.note || '') &&
      g.price === item.price
    );

    if (existing) {
      existing.quantity += item.quantity;
      existing.subtotal += item.subtotal;
      existing.rawIds.push(item.id);
      existing.rawCreatedTimes = [...(existing.rawCreatedTimes || []), item.createdAt].filter(Boolean);
    } else {
      grouped.push({ ...item, rawIds: [item.id], rawCreatedTimes: [item.createdAt].filter(Boolean) });
    }
  });

  grouped.sort((a, b) => {
    if (itemSortBy === 'machine') {
      if (a.machineName === b.machineName) {
        const aTime = a.createdAt ? new Date(a.createdAt).getTime() : 0;
        const bTime = b.createdAt ? new Date(b.createdAt).getTime() : 0;
        return aTime - bTime;
      }
      return a.machineName.localeCompare(b.machineName, 'zh-Hant');
    }
    const aTime = a.createdAt ? new Date(a.createdAt).getTime() : 0;
    const bTime = b.createdAt ? new Date(b.createdAt).getTime() : 0;
    return aTime - bTime;
  });

  return grouped;
};

const clampItemQuantity = (value: number, max: number) =>
  Math.max(1, Math.min(Number(value) || 1, Math.max(1, Number(max) || 1)));

const getProportionalSubtotal = (subtotal: number, quantity: number, selectedQuantity: number) =>
  quantity > 0 ? Math.round((subtotal / quantity) * selectedQuantity) : subtotal;

const releaseMatchesItemId = (release: any, itemId: string) =>
  release?.itemId === itemId || (Array.isArray(release?.rawIds) && release.rawIds.includes(itemId));

const releaseMatchesAnyItemId = (release: any, itemIds: string[]) =>
  itemIds.some(itemId => releaseMatchesItemId(release, itemId));

const pickRawIdsForRelease = (order: Order | undefined, rawIds: string[], quantity: number) => {
  if (!order) return rawIds.slice(0, Math.max(1, Math.min(rawIds.length, quantity)));
  let remainingQuantity = Math.max(1, Number(quantity) || 1);
  const selectedIds: string[] = [];

  for (const rawId of rawIds) {
    if (remainingQuantity <= 0) break;
    const rawItem = order.items.find(item => item.id === rawId);
    if (!rawItem) continue;
    selectedIds.push(rawId);
    remainingQuantity -= Math.max(1, Number(rawItem.quantity) || 1);
  }

  return selectedIds.length > 0 ? selectedIds : rawIds.slice(0, 1);
};

const formatReleaseItemDescription = (item: Pick<OrderItem, 'machineName' | 'variant' | 'quantity'>) => {
  const variantText = item.variant ? `(${item.variant})` : '';
  return `${item.machineName}${variantText} x${item.quantity}`;
};

const buildReleaseLogSummary = (items: Array<Pick<OrderItem, 'machineName' | 'variant' | 'quantity'>>) => {
  const totalQuantity = items.reduce((sum, item) => sum + (Number(item.quantity) || 0), 0);
  const descriptions = items.map(formatReleaseItemDescription).join(', ');
  return { totalQuantity, descriptions };
};

const sanitizeCustomerNameInput = (value: string) => value.replace(/@/g, '');

const AddTagInput = ({
  existingTags,
  allCustomerTags,
  onAdd
}: {
  existingTags: string[];
  allCustomerTags: string[];
  onAdd: (tag: string) => Promise<void>;
}) => {
  const [value, setValue] = useState('');
  const suggestions = allCustomerTags.filter(tag => !existingTags.includes(tag));

  const commitTag = async (rawValue = value) => {
    const tag = rawValue.trim();
    if (!tag || existingTags.includes(tag)) {
      setValue('');
      return;
    }
    await onAdd(tag);
    setValue('');
  };

  return (
    <div className="space-y-2">
      <input
        type="text"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onBlur={() => commitTag()}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            commitTag();
          }
        }}
        placeholder="新增標籤..."
        className="w-full rounded-xl border-none bg-background px-4 py-3 text-sm font-medium text-ink outline-none focus:ring-2 focus:ring-primary-blue"
      />
      {suggestions.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {suggestions.map(tag => (
            <button
              key={tag}
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => commitTag(tag)}
              className="rounded-full bg-background px-3 py-1 text-xs font-bold text-ink/50 transition-colors hover:bg-primary-blue/10 hover:text-primary-blue"
            >
              {tag}
            </button>
          ))}
        </div>
      )}
    </div>
  );
};

export const CustomerDetailView = ({ 
  customer, 
  orders, 
  machines, 
  customers,
  releases,
  settings,
  onClose, 
  showToast,
  onCopyNotification,
  setConfirmModal,
  setEditingMachine
}: { 
  customer: Customer, 
  orders: Order[], 
  machines: any[],
  customers: Customer[],
  releases: any[],
  settings: SystemSettings | null,
  onClose: () => void, 
  showToast: (m: string, t?: 'success' | 'error') => void,
  onCopyNotification: () => void,
  setConfirmModal: (m: any) => void,
  setEditingMachine: (m: any) => void
}) => {
  const customerOrders = orders.filter(o => o.customerId === customer.id);
  const [editingItem, setEditingItem] = useState<{ orderId: string, item: OrderItem } | null>(null);
  const [transferringItem, setTransferringItem] = useState<{ orderId: string, item: OrderItem } | null>(null);
  const [transferQuantity, setTransferQuantity] = useState(1);
  const [targetCustomerName, setTargetCustomerName] = useState('');
  const [exchangingItem, setExchangingItem] = useState<{ orderId: string, item: OrderItem & { rawIds?: string[] } } | null>(null);
  const [exchangeTargetCustomerName, setExchangeTargetCustomerName] = useState('');
  const [selectedExchangeItem, setSelectedExchangeItem] = useState<{ orderId: string, item: OrderItem & { rawIds?: string[] } } | null>(null);
  const [exchangeSourceQuantity, setExchangeSourceQuantity] = useState(1);
  const [exchangeTargetQuantity, setExchangeTargetQuantity] = useState(1);
  const [releasingItem, setReleasingItem] = useState<{ orderId: string, item: OrderItem } | null>(null);
  const [releaseQuantity, setReleaseQuantity] = useState(1);
  const [isEditingName, setIsEditingName] = useState(false);
  const [editedName, setEditedName] = useState(sanitizeCustomerNameInput(customer.name));
  const [newAlias, setNewAlias] = useState('');
  const [itemSortBy, setItemSortBy] = useState<'time' | 'machine'>('machine');
  const groupedOrderItemsMap = useMemo(() => {
    const map = new Map<string, ReturnType<typeof computeGroupOrderItems>>();
    for (const order of orders) {
      map.set(order.id, computeGroupOrderItems(order, releases, itemSortBy));
    }
    return map;
  }, [orders, releases, itemSortBy]);
  const transferPreviewSubtotal = useMemo(() => {
    if (!transferringItem) return 0;
    const rawIds = (transferringItem.item as any).rawIds || [transferringItem.item.id];
    const currentOrder = orders.find(o => o.id === transferringItem.orderId);
    const oldItems = currentOrder?.items.filter(i => rawIds.includes(i.id)) || [];
    const oldQty = oldItems.reduce((sum, i) => sum + i.quantity, 0);
    const oldSubtotal = oldItems.reduce((sum, i) => sum + i.subtotal, 0);
    return oldQty > 0
      ? Math.round((oldSubtotal / oldQty) * transferQuantity)
      : transferringItem.item.price * transferQuantity;
  }, [orders, transferringItem, transferQuantity]);
  const allCustomerTags = useMemo(() =>
    Array.from(new Set(customers.flatMap(c => c.tags || []))).slice(0, 10),
    [customers]
  );

  const buildCurrentViewSnapshot = (): RestoreSnapshot => {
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

  useEffect(() => {
    setEditedName(sanitizeCustomerNameInput(customer.name));
  }, [customer.id, customer.name]);

  const saveCustomerAliases = async (nextAliases: string[]) => {
    const aliases = normalizeCustomerAliases(nextAliases.map(sanitizeCustomerNameInput))
      .filter(alias => normalizeCustomerNameKey(alias) !== normalizeCustomerNameKey(customer.name));
    const duplicateCustomer = customers.find(other =>
      other.id !== customer.id && aliases.some(alias => customerMatchesName(other, alias))
    );

    if (duplicateCustomer) {
      showToast(`別名已屬於顧客 ${duplicateCustomer.name}`, 'error');
      return;
    }

    try {
      const undoSnapshot = buildCurrentViewSnapshot();
      await updateDoc(dbDoc('customers', customer.id), { aliases });
      await addOperationLog('customer_alias_update', 'customer', `${customer.name} 更新別名`, customer.name, {
        undoSnapshot,
        aliases
      });
      showToast('顧客別名已更新');
    } catch (err) {
      handleLocalDataError(err, OperationType.WRITE, `customers/${customer.id}`);
    }
  };

  const addCustomerAlias = () => {
    const alias = sanitizeCustomerNameInput(newAlias).trim();
    if (!alias) return;
    if (normalizeCustomerNameKey(alias) === normalizeCustomerNameKey(customer.name)) {
      showToast('別名不能和顧客主名稱相同', 'error');
      return;
    }
    if ((customer.aliases || []).some(existing => normalizeCustomerNameKey(existing) === normalizeCustomerNameKey(alias))) {
      showToast('這個別名已存在', 'error');
      return;
    }
    saveCustomerAliases([...(customer.aliases || []), alias]);
    setNewAlias('');
  };

  const removeCustomerAlias = (alias: string) => {
    saveCustomerAliases((customer.aliases || []).filter(existing => existing !== alias));
  };

  const handleSaveName = async () => {
    const newName = sanitizeCustomerNameInput(editedName).replace(/\s+/g, '');
    if (!newName) {
      showToast('顧客名稱不能為空', 'error');
      return;
    }
    if (newName === customer.name) {
      setIsEditingName(false);
      return;
    }
    const duplicateCustomer = customers.find(other => other.id !== customer.id && customerMatchesName(other, newName));
    if (duplicateCustomer) {
      showToast(`這個名稱已屬於顧客 ${duplicateCustomer.name}`, 'error');
      return;
    }

    try {
      const undoSnapshot = buildCurrentViewSnapshot();
      const batch = writeBatch(db);
      
      // Update customer doc
      const nextAliases = normalizeCustomerAliases([...(customer.aliases || []), customer.name]).filter(alias => normalizeCustomerNameKey(alias) !== normalizeCustomerNameKey(newName));
      batch.update(dbDoc('customers', customer.id), { name: newName, aliases: nextAliases });
      
      // Update all orders for this customer
      customerOrders.forEach(order => {
        batch.update(dbDoc('orders', order.id), { customerName: newName });
      });

      // Update all releases for this customer
      const customerReleases = releases.filter(r => r.customerName === customer.name);
      customerReleases.forEach(release => {
        batch.update(dbDoc('releases', release.id), { customerName: newName });
      });

      await batch.commit();
      await addOperationLog('customer_rename', 'customer', `${customer.name} 改名為 ${newName}`, newName, {
        undoSnapshot,
        oldName: customer.name,
        newName
      });
      showToast('顧客名稱已更新');
      setIsEditingName(false);
    } catch (err) {
      handleLocalDataError(err, OperationType.WRITE, `customers/${customer.id}`);
    }
  };

  const handleRecalculateStats = async () => {
    try {
      const actualTotalSpent = customerOrders.reduce((sum, o) => sum + o.totalAmount, 0);
      const actualTotalItems = customerOrders.reduce((sum, o) => sum + o.items.reduce((s, i) => s + i.quantity, 0), 0);
      
      await updateDoc(dbDoc('customers', customer.id), {
        totalSpent: actualTotalSpent,
        totalItems: actualTotalItems
      });
      showToast('數據已重新計算並同步');
    } catch (err) {
      handleLocalDataError(err, OperationType.WRITE, `customers/${customer.id}`);
    }
  };

  useEffect(() => {
    // Auto-sync if stats look wrong (e.g. 0 items but has orders)
    if (customer.totalItems === 0 && customerOrders.length > 0) {
      handleRecalculateStats();
    }
  }, [customer.id, customer.totalItems, customerOrders.length]);

  const handleUpdateItem = async (orderId: string, updatedItem: OrderItem & { rawIds?: string[] }) => {
    try {
      const order = orders.find(o => o.id === orderId);
      if (!order) return;

      const rawIds = updatedItem.rawIds || [updatedItem.id];
      const oldItems = order.items.filter(i => rawIds.includes(i.id));
      const oldQty = oldItems.reduce((sum, i) => sum + i.quantity, 0);
      const qtyDiff = updatedItem.quantity - oldQty;

      // Filter out all old raw items, then push the consolidated new item
      const newItems = order.items.filter(i => !rawIds.includes(i.id));
      const consolidatedItem = { ...updatedItem, updatedAt: new Date().toISOString() };
      delete consolidatedItem.rawIds;
      // We assign it the ID of the first raw item to keep continuity
      consolidatedItem.id = rawIds[0];
      newItems.push(consolidatedItem);
      
      const newTotal = newItems.reduce((sum, i) => sum + i.subtotal, 0);

      const batch = writeBatch(db);
      batch.update(dbDoc('orders', orderId), {
        items: newItems,
        totalAmount: newTotal,
        updatedAt: new Date().toISOString()
      });
      
      const diff = newTotal - order.totalAmount;
      if (diff !== 0 || qtyDiff !== 0) {
        batch.update(dbDoc('customers', customer.id), {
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

  const handleTransfer = async () => {
    if (!transferringItem || transferQuantity < 1) return;
    const trimmedTarget = sanitizeCustomerNameInput(targetCustomerName).replace(/\s+/g, '');
    if (!trimmedTarget) {
      showToast('請輸入目標顧客名稱', 'error');
      return;
    }

    const { orderId, item } = transferringItem;
    // @ts-ignore
    const rawIds = item.rawIds || [item.id];

    const targetCust = findCustomerByName(customers, trimmedTarget);
    const targetDisplayName = targetCust?.name || trimmedTarget;

    if (customerMatchesName(customer, trimmedTarget)) {
      showToast('不能轉讓給原顧客自己！', 'error');
      return;
    }

    try {
      const undoSnapshot = buildCurrentViewSnapshot();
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

      // 2. Remove or update from current order
      const currentOrder = orders.find(o => o.id === orderId);
      if (!currentOrder) {
        showToast('找不到原始訂單！', 'error');
        return;
      }

      const oldItems = currentOrder.items.filter(i => rawIds.includes(i.id));
      const oldQty = oldItems.reduce((sum, i) => sum + i.quantity, 0);
      const oldSubtotal = oldItems.reduce((sum, i) => sum + i.subtotal, 0);
      // 按比例計算轉讓金額，避免品項有手動調整金額時對不上
      const transferSubtotal = oldQty > 0
        ? Math.round((oldSubtotal / oldQty) * transferQuantity)
        : item.price * transferQuantity;

      let newItems = currentOrder.items.filter(i => !rawIds.includes(i.id));
      
      if (transferQuantity < oldQty) {
        const remainingItem = {
          ...oldItems[0],
          id: rawIds[0],
          quantity: oldQty - transferQuantity,
          subtotal: oldSubtotal - transferSubtotal,
          updatedAt: now,
          transferAt: now,
          targetCustomerId: targetId,
          targetCustomerName: targetDisplayName
        };
        // @ts-ignore
        delete remainingItem.rawIds;
        newItems.push(remainingItem);
      }
      
      const newTotal = newItems.reduce((sum, i) => sum + i.subtotal, 0);

      if (newItems.length === 0) {
        batch.delete(dbDoc('orders', orderId));
      } else {
        batch.update(dbDoc('orders', orderId), {
          items: newItems,
          totalAmount: newTotal,
          updatedAt: now
        });
      }
      
      batch.update(dbDoc('customers', customer.id), {
        totalSpent: increment(-transferSubtotal),
        totalItems: increment(-transferQuantity)
      });

      // 3. Add to target customer's pending order or create new
      const targetOrder = orders.find(o => o.customerId === targetId && o.status === 'pending');
      const safeTransferredItem = {
        id: crypto.randomUUID(),
        machineName: item.machineName,
        price: item.price,
        quantity: transferQuantity,
        subtotal: transferSubtotal,
        createdAt: now,
        callTime: item.callTime || item.createdAt || now,
        transferAt: now,
        sourceCustomerId: customer.id,
        sourceCustomerName: customer.name,
        targetCustomerId: targetId,
        targetCustomerName: targetDisplayName,
        ...(item.variant ? { variant: item.variant } : {}),
        ...(item.machineId ? { machineId: item.machineId } : {})
      };

      if (targetOrder) {
        batch.update(dbDoc('orders', targetOrder.id), {
          items: [...targetOrder.items, safeTransferredItem],
          totalAmount: targetOrder.totalAmount + transferSubtotal,
          updatedAt: now
        });
      } else {
        const newOrderRef = dbDoc('orders');
        batch.set(newOrderRef, {
          id: newOrderRef.id,
          customerId: targetId!,
          customerName: targetDisplayName,
          items: [safeTransferredItem],
          totalAmount: transferSubtotal,
          status: 'pending',
          createdAt: now,
          updatedAt: now
        });
      }
      if (createdTargetCustomerRef) {
        batch.set(createdTargetCustomerRef, {
          name: targetDisplayName,
          aliases: targetDisplayName === trimmedTarget ? [] : [trimmedTarget],
          totalSpent: transferSubtotal,
          totalItems: transferQuantity,
          createdAt: now,
          lastOrderAt: now
        });
      } else {
        batch.update(dbDoc('customers', targetId!), {
          totalSpent: increment(transferSubtotal),
          totalItems: increment(transferQuantity),
          lastOrderAt: now
        });
      }

      setTransferringItem(null);
      setTargetCustomerName('');
      setTransferQuantity(1);
      showToast(`已成功轉讓給 ${targetDisplayName}`);
      await batch.commit();
      await addOperationLog('transfer', 'order', `${customer.name} 轉讓 ${transferQuantity} 顆給 ${targetDisplayName}`, `${customer.name} -> ${targetDisplayName}`, {
        undoSnapshot,
        machineName: item.machineName,
        variant: item.variant,
        quantity: transferQuantity,
        amount: transferSubtotal
      });
    } catch (err: any) {
      console.error("Transfer Error:", err);
      if (err?.message?.toLowerCase().includes('quota') || String(err).toLowerCase().includes('quota')) {
        showToast('轉讓失敗：資料庫免費額度已滿', 'error');
      } else {
        showToast('轉讓失敗，請檢查網路連線或稍後重試', 'error');
      }
      setTransferringItem(null);
      setTargetCustomerName('');
      handleLocalDataError(err, OperationType.WRITE, 'transfer');
    }
  };

  const handleReleaseToggle = async (orderId: string, item: OrderItem & { rawIds?: string[] }) => {
    try {
      const rawIds = item.rawIds || [item.id];
      const existing = releases.find(r => r.orderId === orderId && releaseMatchesAnyItemId(r, rawIds) && r.status === 'pending');
      if (existing) {
        const undoSnapshot = buildCurrentViewSnapshot();
        const order = orders.find(o => o.id === orderId);
        const releaseRawIds = Array.isArray(existing.rawIds) && existing.rawIds.length > 0 ? existing.rawIds : [existing.itemId];
        const cancelledQuantity = Math.max(1, Number(existing.quantity) || 1);
        const cancelledItems = [{
          machineName: item.machineName,
          variant: item.variant,
          quantity: cancelledQuantity
        }];
        const { totalQuantity, descriptions } = buildReleaseLogSummary(cancelledItems);
        if (order) {
          const batch = writeBatch(db);
          const now = new Date().toISOString();
          const updatedItems = order.items.map(orderItem => releaseRawIds.includes(orderItem.id)
            ? { ...orderItem, isReleased: false, releaseQuantity: 0, releaseAt: undefined, updatedAt: now }
            : orderItem
          );
          batch.delete(dbDoc('releases', existing.id));
          batch.update(dbDoc('orders', orderId), {
            items: updatedItems,
            updatedAt: now
          });
          await batch.commit();
        } else {
          await deleteDoc(dbDoc('releases', existing.id));
        }
        showToast('已取消釋出');
        await addOperationLog('release_cancel', 'release', `${customer.name} 取消釋出 ${totalQuantity} 顆款式：${descriptions}`, customer.name, {
          undoSnapshot,
          machineName: item.machineName,
          variant: item.variant,
          quantity: totalQuantity,
          cancelledItems: [{
            id: existing.itemId,
            rawIds: releaseRawIds,
            machineName: item.machineName,
            variant: item.variant,
            quantity: totalQuantity
          }]
        });
      } else {
        setReleasingItem({ orderId, item: { ...item, id: rawIds[0] } });
        setReleaseQuantity(item.quantity);
      }
    } catch (err) {
      handleLocalDataError(err, OperationType.WRITE, 'releases');
    }
  };

  const handleConfirmRelease = async () => {
    if (!releasingItem || releaseQuantity < 1) return;
    const { orderId, item } = releasingItem;
    const confirmedReleaseQuantity = Math.max(1, Math.min(Number(releaseQuantity) || 1, item.quantity));
    try {
      const undoSnapshot = buildCurrentViewSnapshot();
      const now = new Date().toISOString();
      const releaseRef = dbDoc('releases');
      const rawIds = (item as any).rawIds || [item.id];
      const order = orders.find(o => o.id === orderId);
      const releaseRawIds = pickRawIdsForRelease(order, rawIds, confirmedReleaseQuantity);
      const releaseData: any = {
        orderId,
        itemId: releaseRawIds[0],
        rawIds: releaseRawIds,
        customerName: customer.name,
        machineName: item.machineName,
        quantity: confirmedReleaseQuantity,
        price: item.price,
        status: 'pending',
        createdAt: now,
        releaseAt: now
      };
      if (item.variant) {
        releaseData.variant = item.variant;
      }
      showToast('正在釋出中');
      setReleasingItem(null);
      if (order) {
        const updatedItems = order.items.map(orderItem => releaseRawIds.includes(orderItem.id)
          ? { ...orderItem, isReleased: true, releaseQuantity: confirmedReleaseQuantity, releaseAt: now, updatedAt: now }
          : orderItem
        );
        const batch = writeBatch(db);
        batch.set(releaseRef, releaseData);
        batch.update(dbDoc('orders', orderId), {
          items: updatedItems,
          updatedAt: now
        });
        await batch.commit();
      } else {
        await setDoc(releaseRef, releaseData);
      }
      const releasedItems = [{
        machineName: item.machineName,
        variant: item.variant,
        quantity: confirmedReleaseQuantity
      }];
      const { totalQuantity, descriptions } = buildReleaseLogSummary(releasedItems);
      await addOperationLog('release_create', 'release', `${customer.name} 釋出了 ${totalQuantity} 顆款式：${descriptions}`, customer.name, {
        undoSnapshot,
        machineName: item.machineName,
        variant: item.variant,
        quantity: totalQuantity,
        releasedItems: [{
          id: releaseRawIds[0],
          rawIds: releaseRawIds,
          machineName: item.machineName,
          variant: item.variant,
          quantity: totalQuantity
        }],
        totalQuantity
      });
    } catch (err: any) {
      if (err?.message?.toLowerCase().includes('quota') || String(err).toLowerCase().includes('quota')) {
        showToast('釋出失敗：資料庫免費額度已滿', 'error');
      } else {
        showToast('釋出失敗', 'error');
      }
      setReleasingItem(null);
      handleLocalDataError(err, OperationType.WRITE, 'releases');
    }
  };

  const exchangeTargetCustomer = findCustomerByName(customers, sanitizeCustomerNameInput(exchangeTargetCustomerName));
  const exchangeTargetItems = useMemo(() => {
    if (!exchangeTargetCustomer) return [];
    return orders
      .filter(o => o.customerId === exchangeTargetCustomer.id && o.status === 'pending')
      .flatMap(order => (groupedOrderItemsMap.get(order.id) ?? []).map(item => ({ orderId: order.id, item })))
      .filter(({ item }) => item.quantity > 0);
  }, [orders, exchangeTargetCustomer, groupedOrderItemsMap]);
  const exchangePreview = useMemo(() => {
    if (!exchangingItem || !selectedExchangeItem) return null;
    const sourceQuantity = clampItemQuantity(exchangeSourceQuantity, exchangingItem.item.quantity);
    const targetQuantity = clampItemQuantity(exchangeTargetQuantity, selectedExchangeItem.item.quantity);
    const sourceSubtotal = getProportionalSubtotal(exchangingItem.item.subtotal, exchangingItem.item.quantity, sourceQuantity);
    const targetSubtotal = getProportionalSubtotal(selectedExchangeItem.item.subtotal, selectedExchangeItem.item.quantity, targetQuantity);
    return {
      sourceQuantity,
      targetQuantity,
      sourceSubtotal,
      targetSubtotal,
      subtotalDiff: sourceSubtotal - targetSubtotal
    };
  }, [exchangeSourceQuantity, exchangeTargetQuantity, exchangingItem, selectedExchangeItem]);

  const handleExchange = async () => {
    if (!exchangingItem) return;
    const targetCustomer = exchangeTargetCustomer;
    if (!targetCustomer) {
      showToast('請先選擇要交換的顧客', 'error');
      return;
    }
    if (targetCustomer.id === customer.id) {
      showToast('不能跟同一位顧客交換', 'error');
      return;
    }
    if (!selectedExchangeItem) {
      showToast('請選擇對方要交換的扭蛋', 'error');
      return;
    }

    const sourceRawIds = exchangingItem.item.rawIds || [exchangingItem.item.id];
    const targetRawIds = selectedExchangeItem.item.rawIds || [selectedExchangeItem.item.id];
    const sourceHasRelease = releases.some(r => r.orderId === exchangingItem.orderId && releaseMatchesAnyItemId(r, sourceRawIds) && r.status === 'pending');
    const targetHasRelease = releases.some(r => r.orderId === selectedExchangeItem.orderId && releaseMatchesAnyItemId(r, targetRawIds) && r.status === 'pending');
    if (sourceHasRelease || targetHasRelease) {
      showToast('交換前請先取消釋出中的品項', 'error');
      return;
    }

    const sourceOrder = orders.find(o => o.id === exchangingItem.orderId);
    const targetOrder = orders.find(o => o.id === selectedExchangeItem.orderId);
    if (!sourceOrder || !targetOrder) {
      showToast('找不到交換訂單資料', 'error');
      return;
    }

    const now = new Date().toISOString();
    const sourceAvailableQuantity = Math.max(1, Number(exchangingItem.item.quantity) || 1);
    const targetAvailableQuantity = Math.max(1, Number(selectedExchangeItem.item.quantity) || 1);
    const sourceQuantity = clampItemQuantity(exchangeSourceQuantity, sourceAvailableQuantity);
    const targetQuantity = clampItemQuantity(exchangeTargetQuantity, targetAvailableQuantity);
    const sourceSubtotal = getProportionalSubtotal(exchangingItem.item.subtotal, sourceAvailableQuantity, sourceQuantity);
    const targetSubtotal = getProportionalSubtotal(selectedExchangeItem.item.subtotal, targetAvailableQuantity, targetQuantity);
    const { rawIds: _sourceRawIds, rawCreatedTimes: _sourceRawCreatedTimes, ...sourceBase } = exchangingItem.item as any;
    const { rawIds: _targetRawIds, rawCreatedTimes: _targetRawCreatedTimes, ...targetBase } = selectedExchangeItem.item as any;

    const remainingSourceQuantity = sourceAvailableQuantity - sourceQuantity;
    const remainingTargetQuantity = targetAvailableQuantity - targetQuantity;
    const remainingSourceItem = remainingSourceQuantity > 0
      ? {
          ...sourceBase,
          id: sourceRawIds[0],
          quantity: remainingSourceQuantity,
          subtotal: Math.max(0, exchangingItem.item.subtotal - sourceSubtotal),
          updatedAt: now
        } as OrderItem
      : null;
    const remainingTargetItem = remainingTargetQuantity > 0
      ? {
          ...targetBase,
          id: targetRawIds[0],
          quantity: remainingTargetQuantity,
          subtotal: Math.max(0, selectedExchangeItem.item.subtotal - targetSubtotal),
          updatedAt: now
        } as OrderItem
      : null;

    const itemForSource: OrderItem = {
      ...targetBase,
      id: crypto.randomUUID(),
      quantity: targetQuantity,
      subtotal: targetSubtotal,
      createdAt: now,
      updatedAt: now,
      exchangeAt: now,
      sourceCustomerId: targetCustomer.id,
      sourceCustomerName: targetCustomer.name,
      isReleased: false,
      isChecked: false
    };
    const itemForTarget: OrderItem = {
      ...sourceBase,
      id: crypto.randomUUID(),
      quantity: sourceQuantity,
      subtotal: sourceSubtotal,
      createdAt: now,
      updatedAt: now,
      exchangeAt: now,
      sourceCustomerId: customer.id,
      sourceCustomerName: customer.name,
      isReleased: false,
      isChecked: false
    };

    const nextSourceItems = [
      ...sourceOrder.items.filter(item => !sourceRawIds.includes(item.id)),
      ...(remainingSourceItem ? [remainingSourceItem] : []),
      itemForSource
    ];
    const nextTargetItems = [
      ...targetOrder.items.filter(item => !targetRawIds.includes(item.id)),
      ...(remainingTargetItem ? [remainingTargetItem] : []),
      itemForTarget
    ];
    const nextSourceTotal = nextSourceItems.reduce((sum, item) => sum + item.subtotal, 0);
    const nextTargetTotal = nextTargetItems.reduce((sum, item) => sum + item.subtotal, 0);

    try {
      const undoSnapshot = buildCurrentViewSnapshot();
      const batch = writeBatch(db);
      batch.update(dbDoc('orders', sourceOrder.id), {
        items: nextSourceItems,
        totalAmount: nextSourceTotal,
        updatedAt: now
      });
      batch.update(dbDoc('orders', targetOrder.id), {
        items: nextTargetItems,
        totalAmount: nextTargetTotal,
        updatedAt: now
      });
      batch.update(dbDoc('customers', customer.id), {
        totalSpent: increment(targetSubtotal - sourceSubtotal),
        totalItems: increment(targetQuantity - sourceQuantity),
        lastOrderAt: now
      });
      batch.update(dbDoc('customers', targetCustomer.id), {
        totalSpent: increment(sourceSubtotal - targetSubtotal),
        totalItems: increment(sourceQuantity - targetQuantity),
        lastOrderAt: now
      });
      await batch.commit();
      setExchangingItem(null);
      setExchangeTargetCustomerName('');
      setSelectedExchangeItem(null);
      setExchangeSourceQuantity(1);
      setExchangeTargetQuantity(1);
      showToast(`已與 ${targetCustomer.name} 完成交換`);
      await addOperationLog('exchange', 'order', `${customer.name} 與 ${targetCustomer.name} 完成交換`, `${customer.name} <-> ${targetCustomer.name}`, {
        undoSnapshot,
        sourceMachineName: exchangingItem.item.machineName,
        sourceVariant: exchangingItem.item.variant,
        sourceQuantity,
        targetMachineName: selectedExchangeItem.item.machineName,
        targetVariant: selectedExchangeItem.item.variant,
        targetQuantity
      });
    } catch (err) {
      setExchangingItem(null);
      setSelectedExchangeItem(null);
      setExchangeSourceQuantity(1);
      setExchangeTargetQuantity(1);
      handleLocalDataError(err, OperationType.WRITE, 'exchange');
    }
  };

  return (
    <div className="fixed inset-0 z-0 bg-background flex flex-col">
      <header className="p-6 border-b border-divider flex items-center justify-between">
        <div className="flex items-center gap-4">
          <button onClick={onClose} className="p-2 bg-card-white rounded-xl shadow-sm">
            <ArrowLeft className="w-5 h-5" />
          </button>
          <div>
            {isEditingName ? (
              <div className="flex items-center gap-2 mb-1">
                <input 
                  type="text" 
                  value={editedName} 
                  onChange={(e) => setEditedName(sanitizeCustomerNameInput(e.target.value))}
                  className="px-3 py-1 border border-divider rounded-lg text-xl font-bold text-ink w-48 bg-card-white"
                  autoFocus
                />
                <button onClick={handleSaveName} className="p-1.5 bg-green-500 text-white rounded-lg hover:bg-green-600 transition-colors">
                  <CheckCircle2 className="w-4 h-4" />
                </button>
                <button onClick={() => { setIsEditingName(false); setEditedName(sanitizeCustomerNameInput(customer.name)); }} className="p-1.5 bg-gray-200 text-ink rounded-lg hover:bg-gray-300 transition-colors">
                  <X className="w-4 h-4" />
                </button>
              </div>
            ) : (
              <div className="flex items-center gap-2">
                <h2 className="text-xl font-bold text-ink">{customer.name}</h2>
                <button 
                  onClick={() => { setIsEditingName(true); setEditedName(sanitizeCustomerNameInput(customer.name)); }}
                  className="p-1 text-ink/40 hover:text-primary-blue transition-colors"
                  title="編輯顧客名稱"
                >
                  <Edit2 className="w-4 h-4" />
                </button>
              </div>
            )}
            <div className="flex items-center gap-2">
              <p className="text-xs text-ink/40">消費總額: NT${customer.totalSpent} • 總顆數: {customer.totalItems || 0}</p>
              <button 
                onClick={handleRecalculateStats}
                className="p-1 text-primary-blue/60 hover:text-primary-blue transition-colors"
                title="重新計算數據"
              >
                <RefreshCw className="w-3 h-3" />
              </button>
            </div>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <div className="flex bg-background p-1 rounded-xl">
            <button 
              onClick={() => setItemSortBy('machine')}
              className={cn(
                "px-3 py-1.5 rounded-lg text-xs font-bold transition-all",
                itemSortBy === 'machine' ? "bg-card-white text-ink shadow-sm" : "text-ink/40"
              )}
            >
              依機台
            </button>
            <button 
              onClick={() => setItemSortBy('time')}
              className={cn(
                "px-3 py-1.5 rounded-lg text-xs font-bold transition-all",
                itemSortBy === 'time' ? "bg-card-white text-ink shadow-sm" : "text-ink/40"
              )}
            >
              依時間
            </button>
          </div>
          <button 
            onClick={onCopyNotification}
            className="px-4 py-2 bg-primary-blue/10 text-primary-blue rounded-xl font-bold text-sm hover:bg-primary-blue/20 transition-colors"
          >
            複製通知
          </button>
        </div>
      </header>

      <div className="flex-1 overflow-y-auto p-6 space-y-6 pb-32">
        <div className="bg-card-white p-5 rounded-3xl card-shadow">
          <div className="flex items-center justify-between gap-3 mb-3">
            <h3 className="text-sm font-bold text-ink/40 uppercase tracking-widest">顧客別名</h3>
            <span className="text-[10px] font-bold text-ink/30">新增訂單、轉讓、交換會一起比對</span>
          </div>
          <div className="flex flex-wrap gap-2 mb-4">
            {(customer.aliases || []).length === 0 ? (
              <span className="text-xs font-medium text-ink/30">尚未設定別名</span>
            ) : (
              (customer.aliases || []).map(alias => (
                <span key={alias} className="inline-flex items-center gap-1 rounded-xl bg-primary-blue/10 px-3 py-1.5 text-xs font-bold text-primary-blue">
                  {alias}
                  <button
                    onClick={() => removeCustomerAlias(alias)}
                    className="rounded-full p-0.5 hover:bg-primary-blue/10"
                    title="移除別名"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))
            )}
          </div>
          <div className="flex gap-2">
            <input
              type="text"
              value={newAlias}
              onChange={(e) => setNewAlias(sanitizeCustomerNameInput(e.target.value))}
              onKeyDown={(e) => e.key === 'Enter' && addCustomerAlias()}
              placeholder="加入 IG、FB、LINE 暱稱..."
              className="min-w-0 flex-1 rounded-xl border-none bg-background px-4 py-3 text-sm font-medium text-ink outline-none focus:ring-2 focus:ring-primary-blue"
            />
            <button
              onClick={addCustomerAlias}
              className="rounded-xl bg-ink px-4 py-3 text-sm font-bold text-white"
            >
              新增別名
            </button>
          </div>
        </div>

        <div className="bg-card-white p-5 rounded-3xl card-shadow">
          <div className="flex items-center justify-between gap-3 mb-3">
            <h3 className="text-sm font-bold text-ink/40 uppercase tracking-widest">顧客標籤</h3>
            <span className="text-[10px] font-bold text-ink/30">可用於顧客清單快速篩選</span>
          </div>
          <div className="mt-3">
            <div className="flex flex-wrap gap-2 mb-2">
              {(customer.tags || []).length === 0 ? (
                <span className="text-xs font-medium text-ink/30">尚未設定標籤</span>
              ) : (
                (customer.tags || []).map(tag => (
                  <span key={tag} className="flex items-center gap-1 px-3 py-1 bg-primary-blue/10 text-primary-blue rounded-full text-xs font-bold">
                    {tag}
                    <button
                      onClick={async () => {
                        const newTags = (customer.tags || []).filter(t => t !== tag);
                        await updateDoc(dbDoc('customers', customer.id), { tags: newTags });
                      }}
                      className="hover:text-red-400 transition-colors ml-1"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </span>
                ))
              )}
            </div>
            <AddTagInput
              existingTags={customer.tags || []}
              allCustomerTags={allCustomerTags}
              onAdd={async (tag) => {
                const newTags = Array.from(new Set([...(customer.tags || []), tag]));
                await updateDoc(dbDoc('customers', customer.id), { tags: newTags });
              }}
            />
          </div>
        </div>

        {customerOrders.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-20 text-center">
            <Package className="w-12 h-12 text-ink/20 mb-4" />
            <p className="font-bold text-ink/40">這個顧客目前沒有訂單紀錄</p>
            <p className="text-xs text-ink/30 mt-2 max-w-[200px]">若是總顆數顯示與實際不符，請點擊上方右上角的「重新計算」按鈕進行校正。</p>
          </div>
        ) : (
          customerOrders.map(order => {
                const groupedItems = groupedOrderItemsMap.get(order.id) ?? [];
          return (
            <div key={order.id} className="bg-card-white p-6 rounded-3xl card-shadow border-l-4 border-primary-blue">
              <div className="flex justify-between items-center mb-4">
                <span className="text-xs font-bold text-ink/40">{order.createdAt ? format(toZonedTime(new Date(order.createdAt), TAIWAN_TZ), 'yyyy/MM/dd HH:mm') : '無日期'}</span>
                <button 
                  onClick={() => {
                    setConfirmModal({
                      show: true,
                      title: '刪除訂單',
                      message: `確定要刪除這筆訂單嗎？`,
                      type: 'danger',
                      onConfirm: async () => {
                        try {
                          const undoSnapshot = buildCurrentViewSnapshot();
                          await deleteDoc(dbDoc('orders', order.id));
                          
                          // Update customer stats
                          await updateDoc(dbDoc('customers', order.customerId), {
                            totalSpent: increment(-order.totalAmount),
                            totalItems: increment(-order.items.reduce((sum, i) => sum + i.quantity, 0))
                          });
                          await addOperationLog('order_delete', 'order', `已刪除 ${order.customerName} 的訂單`, order.customerName, {
                            undoSnapshot,
                            orderId: order.id,
                            amount: order.totalAmount,
                            itemCount: order.items.reduce((sum, i) => sum + i.quantity, 0)
                          });
                          showToast('訂單已刪除');
                        } catch (err) {
                          handleLocalDataError(err, OperationType.DELETE, `orders/${order.id}`);
                        }
                      }
                    });
                  }}
                  className="p-2 text-red-400 hover:bg-red-50 rounded-xl transition-colors"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
              <div className="space-y-4">
                {groupedItems.length === 0 ? (
                  <p className="text-center py-4 text-ink/30 font-medium text-sm">訂單內無項目</p>
                ) : (
                  groupedItems.map((item, idx) => {
                  // For grouped items, we just check if ANY of their raw items has a pending release.
                  // Since all raw items in the group have the same machine & variant, it's safe to visually track the first one
                  const releaseRecord = releases.find(r => r.orderId === order.id && releaseMatchesAnyItemId(r, item.rawIds) && r.status === 'pending');
                  const isReleased = Boolean(releaseRecord);
                  const machine = machines.find(m => m.name === item.machineName);
                  const createdTimes = (item.rawCreatedTimes || [item.createdAt])
                    .map(value => value ? new Date(value).getTime() : 0)
                    .filter(value => Number.isFinite(value) && value > 0)
                    .sort((a, b) => a - b);
                  const createdTimeLabel = createdTimes.length > 1 && createdTimes[0] !== createdTimes[createdTimes.length - 1]
                    ? `${formatDateTime(new Date(createdTimes[0]).toISOString())} ~ ${formatDateTime(new Date(createdTimes[createdTimes.length - 1]).toISOString())}`
                    : formatDateTime(item.createdAt || order.createdAt);
                  return (
                    <div key={`${item.id}-${idx}`} className="flex flex-col gap-2 p-4 bg-background rounded-2xl relative group">
                    <div className="flex justify-between items-start">
                      <div className="flex gap-3">
                        <div 
                          className="w-10 h-10 bg-card-white rounded-xl flex items-center justify-center overflow-hidden flex-shrink-0 shadow-sm cursor-pointer hover:opacity-80 transition-opacity"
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
                            <img src={machine.imageUrl || undefined} alt={item.machineName} className="w-full h-full object-cover" referrerPolicy="no-referrer" />
                          ) : (
                            <Package className="w-5 h-5 text-ink/20" />
                          )}
                        </div>
                        <div>
                          <p 
                            className="font-bold text-ink cursor-pointer hover:text-primary-blue transition-colors"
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
                            {item.machineName}
                          </p>
                          <div className="flex items-center gap-2">
                            <p className="text-xs text-ink/40">{item.variant || '無款式'}</p>
                            <span className="text-[10px] text-ink/20">•</span>
                            <p className="text-[10px] text-ink/30">喊單 {formatDateTime(item.callTime || item.createdAt)}</p>
                          </div>
                          <div className="flex flex-wrap gap-x-2 gap-y-1 mt-1">
                            <p className="text-[10px] text-ink/30">建立 {createdTimeLabel}</p>
                            {item.releaseAt && <p className="text-[10px] text-orange-500">釋出 {formatDateTime(item.releaseAt)}</p>}
                            {item.transferAt && <p className="text-[10px] text-primary-blue">轉讓 {formatDateTime(item.transferAt)}</p>}
                            {item.exchangeAt && <p className="text-[10px] text-green-600">交換 {formatDateTime(item.exchangeAt)}</p>}
                            {item.sourceCustomerName && <p className="text-[10px] text-ink/30">來源 {item.sourceCustomerName}</p>}
                          </div>
                          {item.note && (
                            <p className="mt-1 rounded-lg bg-orange-50 px-2 py-1 text-xs font-medium text-orange-700">
                              備註：{item.note}
                            </p>
                          )}
                        </div>
                      </div>
                      <div className="text-right">
                        <p className="font-bold text-ink">NT${item.price} x {item.quantity}</p>
                        <p className="text-xs font-bold text-primary-blue">NT${item.subtotal}</p>
                      </div>
                    </div>
                    <div className="flex gap-2 mt-2">
                      <button 
                        onClick={() => setEditingItem({ orderId: order.id, item })}
                        className="flex-1 py-2 bg-card-white text-ink/60 rounded-xl text-[10px] font-bold flex items-center justify-center gap-1"
                      >
                        <Save className="w-3 h-3" /> 編輯
                      </button>
                      <button 
                        onClick={() => {
                          setTransferringItem({ orderId: order.id, item });
                          setTransferQuantity(1);
                        }}
                        className="flex-1 py-2 bg-card-white text-ink/60 rounded-xl text-[10px] font-bold flex items-center justify-center gap-1"
                      >
                        <ArrowRight className="w-3 h-3" /> 轉讓
                      </button>
                      <button
                        onClick={() => {
                          setExchangingItem({ orderId: order.id, item });
                          setExchangeTargetCustomerName('');
                          setSelectedExchangeItem(null);
                          setExchangeSourceQuantity(1);
                          setExchangeTargetQuantity(1);
                        }}
                        disabled={isReleased}
                        className="flex-1 py-2 bg-card-white text-ink/60 rounded-xl text-[10px] font-bold flex items-center justify-center gap-1 disabled:opacity-40 disabled:cursor-not-allowed"
                      >
                        <ArrowRightLeft className="w-3 h-3" /> 交換
                      </button>
                      <button 
                        onClick={() => handleReleaseToggle(order.id, item)}
                        className={cn(
                          "flex-1 py-2 rounded-xl text-[10px] font-bold flex items-center justify-center gap-1 transition-colors",
                          isReleased ? "bg-orange-500 text-white" : "bg-card-white text-ink/60"
                        )}
                      >
                        <LogOut className="w-3 h-3" /> {isReleased ? `取消釋出 (${releaseRecord?.quantity})` : '釋出'}
                      </button>
                    </div>
                  </div>
                );
              }))}
            </div>
          </div>
          );
        }))}
      </div>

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
                        message: `確定要從訂單中刪除 ${editingItem.item.machineName} 嗎？`,
                        type: 'danger',
                        onConfirm: async () => {
                          setEditingItem(null);
                          const order = orders.find(o => o.id === editingItem.orderId);
                          if (!order) return;
                          
                          const rawIds = (editingItem.item as any).rawIds || [editingItem.item.id];
                          const newItems = order.items.filter(i => !rawIds.includes(i.id));
                          
                          const newTotal = newItems.reduce((sum, i) => sum + i.subtotal, 0);
                          
                          try {
                            const undoSnapshot = buildCurrentViewSnapshot();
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

      {/* Exchange Modal */}
      <AnimatePresence>
        {exchangingItem && (
          <div className="fixed inset-0 z-[60] bg-black/40 flex items-end sm:items-center justify-center p-4">
            <motion.div
              initial={{ y: '100%' }} animate={{ y: 0 }} exit={{ y: '100%' }}
              className="bg-card-white w-full max-w-lg p-6 rounded-t-3xl sm:rounded-3xl shadow-2xl max-h-[88vh] overflow-y-auto"
            >
              <h3 className="text-lg font-bold text-ink mb-2">交換扭蛋</h3>
              <p className="text-sm text-ink/60 mb-4">
                用 {exchangingItem.item.machineName}{exchangingItem.item.variant ? `（${exchangingItem.item.variant}）` : ''} 與其他顧客交換。
              </p>
              <div className="space-y-4">
                <div>
                  <label className="text-xs font-bold text-ink/40 block mb-2">交換對象</label>
                  <SuggestiveInput
                    value={exchangeTargetCustomerName}
                    onChange={(value) => {
                      setExchangeTargetCustomerName(sanitizeCustomerNameInput(value));
                      setSelectedExchangeItem(null);
                      setExchangeTargetQuantity(1);
                    }}
                    placeholder="輸入或選擇顧客名稱..."
                    suggestions={getCustomerNameSuggestions(customers.filter(c => c.id !== customer.id))}
                  />
                </div>

                <div>
                  <label className="text-xs font-bold text-ink/40 block mb-2">選擇對方要交換的扭蛋</label>
                  {!exchangeTargetCustomerName ? (
                    <p className="text-sm text-ink/30 bg-background rounded-2xl p-4">請先選擇交換對象。</p>
                  ) : !exchangeTargetCustomer ? (
                    <p className="text-sm text-red-400 bg-red-50 rounded-2xl p-4">交換需要選擇已有扭蛋的顧客；若只是要轉給新顧客，請使用「轉讓」。</p>
                  ) : exchangeTargetItems.length === 0 ? (
                    <p className="text-sm text-ink/30 bg-background rounded-2xl p-4">這位顧客目前沒有可交換的扭蛋。</p>
                  ) : (
                    <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
                      {exchangeTargetItems.map(({ orderId, item }) => {
                        const selected = selectedExchangeItem?.orderId === orderId && selectedExchangeItem.item.id === item.id;
                        return (
                          <button
                            key={`${orderId}-${item.id}`}
                            onClick={() => {
                              setSelectedExchangeItem({ orderId, item });
                              setExchangeTargetQuantity(1);
                            }}
                            className={cn(
                              "w-full text-left p-4 rounded-2xl border transition-colors",
                              selected ? "bg-primary-blue/10 border-primary-blue" : "bg-background border-transparent hover:bg-ink/5"
                            )}
                          >
                            <div className="flex items-center justify-between gap-3">
                              <div>
                                <p className="font-bold text-ink">{item.machineName}</p>
                                <p className="text-xs text-ink/40">{item.variant || '無款式'} • {item.quantity} 顆 • NT${item.subtotal}</p>
                              </div>
                              {selected && <CheckCircle2 className="w-5 h-5 text-primary-blue flex-shrink-0" />}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
              {selectedExchangeItem && (
                <div className="mt-5 rounded-2xl bg-background p-4 space-y-3">
                  <div className="grid grid-cols-[1fr_auto_1fr] gap-3 items-center">
                    <div className="rounded-xl bg-card-white p-3">
                      <p className="text-[10px] font-bold text-ink/40 mb-2">你給出去</p>
                      <p className="text-sm font-bold text-ink">{exchangingItem.item.machineName}</p>
                      <p className="text-xs text-ink/50">{exchangingItem.item.variant || '無款式'}</p>
                      <p className="text-xs text-ink/50">{exchangePreview?.sourceQuantity} / {exchangingItem.item.quantity} 顆</p>
                      <p className="text-xs font-bold text-ink">NT${exchangePreview?.sourceSubtotal}</p>
                      <div className="mt-2 flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setExchangeSourceQuantity(prev => Math.max(1, prev - 1))}
                          className="h-8 w-8 rounded-lg bg-background text-ink font-bold"
                        >
                          -
                        </button>
                        <input
                          type="number"
                          min={1}
                          max={exchangingItem.item.quantity}
                          value={exchangePreview?.sourceQuantity || 1}
                          onChange={(e) => setExchangeSourceQuantity(clampItemQuantity(parseInt(e.target.value) || 1, exchangingItem.item.quantity))}
                          className="min-w-0 flex-1 rounded-lg bg-background px-2 py-1 text-center text-xs font-bold text-ink outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => setExchangeSourceQuantity(prev => clampItemQuantity(prev + 1, exchangingItem.item.quantity))}
                          className="h-8 w-8 rounded-lg bg-background text-ink font-bold"
                        >
                          +
                        </button>
                      </div>
                    </div>
                    <ArrowRightLeft className="w-5 h-5 text-primary-blue" />
                    <div className="rounded-xl bg-card-white p-3">
                      <p className="text-[10px] font-bold text-ink/40 mb-2">你得到</p>
                      <p className="text-sm font-bold text-ink">{selectedExchangeItem.item.machineName}</p>
                      <p className="text-xs text-ink/50">{selectedExchangeItem.item.variant || '無款式'}</p>
                      <p className="text-xs text-ink/50">{exchangePreview?.targetQuantity} / {selectedExchangeItem.item.quantity} 顆</p>
                      <p className="text-xs font-bold text-ink">NT${exchangePreview?.targetSubtotal}</p>
                      <div className="mt-2 flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setExchangeTargetQuantity(prev => Math.max(1, prev - 1))}
                          className="h-8 w-8 rounded-lg bg-background text-ink font-bold"
                        >
                          -
                        </button>
                        <input
                          type="number"
                          min={1}
                          max={selectedExchangeItem.item.quantity}
                          value={exchangePreview?.targetQuantity || 1}
                          onChange={(e) => setExchangeTargetQuantity(clampItemQuantity(parseInt(e.target.value) || 1, selectedExchangeItem.item.quantity))}
                          className="min-w-0 flex-1 rounded-lg bg-background px-2 py-1 text-center text-xs font-bold text-ink outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => setExchangeTargetQuantity(prev => clampItemQuantity(prev + 1, selectedExchangeItem.item.quantity))}
                          className="h-8 w-8 rounded-lg bg-background text-ink font-bold"
                        >
                          +
                        </button>
                      </div>
                    </div>
                  </div>
                  {exchangePreview && exchangePreview.sourceQuantity !== exchangePreview.targetQuantity && (
                    <p className="text-amber-600 bg-amber-50 rounded-xl p-3 text-xs">
                      注意：雙方數量不對等（你給出 {exchangePreview.sourceQuantity} 顆，你得到 {exchangePreview.targetQuantity} 顆）
                    </p>
                  )}
                  {exchangePreview && exchangePreview.sourceSubtotal !== exchangePreview.targetSubtotal && (
                    <p className={cn(
                      "rounded-xl p-3 text-xs bg-background",
                      exchangePreview.subtotalDiff > 0 ? "text-red-500" : "text-green-600"
                    )}>
                      金額差異：NT${exchangePreview.subtotalDiff}（正數代表你多付出，負數代表你多獲得）
                    </p>
                  )}
                </div>
              )}
              <div className="flex gap-2 pt-6">
                <button
                  onClick={() => {
                    setExchangingItem(null);
                    setExchangeTargetCustomerName('');
                    setSelectedExchangeItem(null);
                    setExchangeSourceQuantity(1);
                    setExchangeTargetQuantity(1);
                  }}
                  className="flex-1 py-4 bg-background text-ink rounded-2xl font-bold"
                >
                  取消
                </button>
                <button onClick={handleExchange} className="flex-1 py-4 bg-green-600 text-white rounded-2xl font-bold">
                  確認交換
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Transfer Modal */}
      <AnimatePresence>
        {transferringItem && (
          <div className="fixed inset-0 z-[60] bg-black/40 flex items-end sm:items-center justify-center p-4">
            <motion.div 
              initial={{ y: '100%' }} animate={{ y: 0 }} exit={{ y: '100%' }}
              className="bg-card-white w-full max-w-md p-6 rounded-t-3xl sm:rounded-3xl shadow-2xl"
            >
              <h3 className="text-lg font-bold text-ink mb-4">轉讓項目</h3>
              <p className="text-sm text-ink/60 mb-4">將 {transferringItem.item.machineName} 轉讓給：</p>

              <SuggestiveInput 
                value={targetCustomerName}
                onChange={(value) => setTargetCustomerName(sanitizeCustomerNameInput(value))}
                placeholder="輸入顧客名稱..."
                suggestions={getCustomerNameSuggestions(customers)}
              />

              <div className="mt-4 mb-4">
                <label className="text-xs font-bold text-ink/40 block mb-2">轉讓數量</label>
                <div className="flex items-center gap-4">
                  <button onClick={() => setTransferQuantity(Math.max(1, transferQuantity - 1))} className="w-10 h-10 bg-background rounded-full flex items-center justify-center shadow-sm">-</button>
                  <span className="text-xl font-bold w-8 text-center">{transferQuantity}</span>
                  <button onClick={() => setTransferQuantity(Math.min(transferringItem.item.quantity, transferQuantity + 1))} className="w-10 h-10 bg-background rounded-full flex items-center justify-center shadow-sm">+</button>
                </div>
              </div>

              {targetCustomerName.trim() && transferQuantity > 0 && (
                <p className="text-xs text-ink/50 text-center mb-2">
                  將 {transferQuantity} 顆 {transferringItem.item.machineName} 轉讓給 {targetCustomerName.trim()}，金額 NT${transferPreviewSubtotal}
                </p>
              )}
              <div className="flex gap-2 pt-6">
                <button onClick={() => setTransferringItem(null)} className="flex-1 py-4 bg-background text-ink rounded-2xl font-bold">取消</button>
                <button onClick={handleTransfer} className="flex-1 py-4 bg-primary-blue text-white rounded-2xl font-bold">確認轉讓</button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Release Modal */}
      <AnimatePresence>
        {releasingItem && (
          <div className="fixed inset-0 z-[60] bg-black/40 flex items-end sm:items-center justify-center p-4">
            <motion.div 
              initial={{ y: '100%' }} animate={{ y: 0 }} exit={{ y: '100%' }}
              className="bg-card-white w-full max-w-md p-6 rounded-t-3xl sm:rounded-3xl shadow-2xl"
            >
              <h3 className="text-lg font-bold text-ink mb-4">釋出項目</h3>
              <p className="text-sm text-ink/60 mb-4">釋出 {releasingItem.item.machineName} {releasingItem.item.variant && `(${releasingItem.item.variant})`}</p>
              <p className="text-xs text-ink/40 mb-4 bg-background rounded-2xl p-3">
                釋出只會放進釋出池，成功轉讓給其他顧客前，數量與金額仍保留在原顧客帳上。
              </p>
              
              <div className="mb-4">
                <label className="text-xs font-bold text-ink/40 block mb-2">釋出數量</label>
                <div className="flex items-center gap-4">
                  <button onClick={() => setReleaseQuantity(prev => Math.max(1, prev - 1))} className="w-10 h-10 bg-background rounded-full flex items-center justify-center shadow-sm">-</button>
                  <input
                    type="number"
                    min={1}
                    max={releasingItem.item.quantity}
                    value={releaseQuantity}
                    onChange={(e) => {
                      const value = parseInt(e.target.value, 10);
                      setReleaseQuantity(Number.isNaN(value) ? 1 : Math.max(1, Math.min(releasingItem.item.quantity, value)));
                    }}
                    className="w-20 px-3 py-2 bg-background rounded-xl border-none text-center text-xl font-bold text-ink focus:ring-2 focus:ring-primary-blue"
                  />
                  <button onClick={() => setReleaseQuantity(prev => Math.min(releasingItem.item.quantity, prev + 1))} className="w-10 h-10 bg-background rounded-full flex items-center justify-center shadow-sm">+</button>
                </div>
                <p className="text-[10px] text-ink/30 mt-2">可釋出數量：{releasingItem.item.quantity}</p>
              </div>

              <div className="flex gap-2 pt-6">
                <button onClick={() => setReleasingItem(null)} className="flex-1 py-4 bg-background text-ink rounded-2xl font-bold">取消</button>
                <button onClick={handleConfirmRelease} className="flex-1 py-4 bg-orange-500 text-white rounded-2xl font-bold shadow-lg shadow-orange-500/20">確認釋出</button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
};

