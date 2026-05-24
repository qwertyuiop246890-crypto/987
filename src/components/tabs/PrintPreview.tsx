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
type PrintCustomerBlock = {
  customer: Customer;
  items: OrderItem[];
  isContinuation: boolean;
  isLastSegment: boolean;
  totalAmount: number;
};

type PrintPage = {
  blocks: PrintCustomerBlock[];
};

type PrintSortMode = 'quantity' | 'name' | 'amount';
type PrintDensityMode = 'compact' | 'normal' | 'large';

const PRINT_HEADER_UNITS = 4.6;
const PRINT_FOOTER_UNITS = 2.2;
const PRINT_BLOCK_GAP_UNITS = 0.8;
const PRINT_DENSITY_CONFIG: Record<PrintDensityMode, { label: string; capacity: number; scale: number; rowClass: string; textClass: string }> = {
  compact: { label: '緊湊', capacity: 43, scale: 0.82, rowClass: 'print-density-compact', textClass: 'text-xs' },
  normal: { label: '一般', capacity: 35, scale: 1, rowClass: 'print-density-normal', textClass: 'text-sm' },
  large: { label: '大字', capacity: 27, scale: 1.18, rowClass: 'print-density-large', textClass: 'text-base' }
};

const estimatePrintItemUnits = (item: OrderItem, densityMode: PrintDensityMode) => {
  const machineLines = Math.ceil((item.machineName || '').length / 12);
  const variantLines = Math.ceil((item.variant || '').length / 13);
  const noteLines = item.note ? Math.ceil(item.note.length / 16) : 0;
  return Math.max(1.35, Math.max(machineLines, variantLines + noteLines) * 0.95 + 0.45) * PRINT_DENSITY_CONFIG[densityMode].scale;
};

const sortPrintItems = (items: OrderItem[]) => {
  const getProductName = (item: OrderItem) => `${item.machineName || ''} ${item.variant || ''}`.trim();
  return [...items].sort((a, b) => {
    const productCompare = getProductName(a).localeCompare(getProductName(b), 'zh-Hant', {
      numeric: true,
      sensitivity: 'base'
    });
    if (productCompare !== 0) return productCompare;

    const priceCompare = a.price - b.price;
    if (priceCompare !== 0) return priceCompare;

    const aTime = a.createdAt ? new Date(a.createdAt).getTime() : 0;
    const bTime = b.createdAt ? new Date(b.createdAt).getTime() : 0;
    return aTime - bTime;
  });
};

const sortPrintCustomers = (selectedCustomers: Customer[], orders: Order[], sortMode: PrintSortMode) => {
  return [...selectedCustomers].sort((a, b) => {
    const aOrders = orders.filter(o => o.customerId === a.id);
    const bOrders = orders.filter(o => o.customerId === b.id);
    const aAmount = aOrders.reduce((sum, order) => sum + order.totalAmount, 0) || a.totalSpent;
    const bAmount = bOrders.reduce((sum, order) => sum + order.totalAmount, 0) || b.totalSpent;
    const aQuantity = aOrders.reduce((sum, order) => sum + order.items.reduce((itemSum, item) => itemSum + item.quantity, 0), 0) || a.totalItems;
    const bQuantity = bOrders.reduce((sum, order) => sum + order.items.reduce((itemSum, item) => itemSum + item.quantity, 0), 0) || b.totalItems;

    if (sortMode === 'quantity') {
      return aQuantity - bQuantity || a.name.localeCompare(b.name, 'zh-Hant');
    }
    if (sortMode === 'amount') {
      return bAmount - aAmount || a.name.localeCompare(b.name, 'zh-Hant');
    }
    return a.name.localeCompare(b.name, 'zh-Hant');
  });
};

const buildPrintPages = (selectedCustomers: Customer[], orders: Order[], sortMode: PrintSortMode, densityMode: PrintDensityMode): PrintPage[] => {
  const pages: PrintPage[] = [{ blocks: [] }];
  let remaining = PRINT_DENSITY_CONFIG[densityMode].capacity;

  const currentPage = () => pages[pages.length - 1];
  const newPage = () => {
    pages.push({ blocks: [] });
    remaining = PRINT_DENSITY_CONFIG[densityMode].capacity;
  };

  sortPrintCustomers(selectedCustomers, orders, sortMode).forEach((customer) => {
    const customerOrders = orders.filter(o => o.customerId === customer.id);
    const allItems = sortPrintItems(customerOrders.flatMap(o => o.items));
    const totalAmount = customerOrders.reduce((sum, order) => sum + order.totalAmount, 0) || customer.totalSpent;

    if (allItems.length === 0) {
      const needed = PRINT_HEADER_UNITS + PRINT_FOOTER_UNITS + PRINT_BLOCK_GAP_UNITS;
      if (currentPage().blocks.length > 0 && remaining < needed) newPage();
      currentPage().blocks.push({ customer, items: [], isContinuation: false, isLastSegment: true, totalAmount });
      remaining -= needed;
      return;
    }

    let index = 0;
    let isFirstSegment = true;

    while (index < allItems.length) {
      const firstItemUnits = estimatePrintItemUnits(allItems[index], densityMode);
      if (remaining < PRINT_HEADER_UNITS + firstItemUnits + PRINT_BLOCK_GAP_UNITS) {
        newPage();
      }

      const availableUnits = Math.max(firstItemUnits, remaining - PRINT_HEADER_UNITS - PRINT_BLOCK_GAP_UNITS);
      const availableUnitsIfLast = Math.max(firstItemUnits, availableUnits - PRINT_FOOTER_UNITS);
      const remainingUnits = allItems.slice(index).reduce((sum, item) => sum + estimatePrintItemUnits(item, densityMode), 0);
      const shouldFinishHere = remainingUnits <= availableUnitsIfLast;
      const rowBudget = shouldFinishHere ? availableUnitsIfLast : availableUnits;
      const pageItems: OrderItem[] = [];
      let usedItemUnits = 0;

      while (index + pageItems.length < allItems.length) {
        const item = allItems[index + pageItems.length];
        const itemUnits = estimatePrintItemUnits(item, densityMode);
        if (pageItems.length > 0 && usedItemUnits + itemUnits > rowBudget) break;
        pageItems.push(item);
        usedItemUnits += itemUnits;
      }

      const isLastSegment = index + pageItems.length >= allItems.length;

      currentPage().blocks.push({
        customer,
        items: pageItems,
        isContinuation: !isFirstSegment,
        isLastSegment,
        totalAmount
      });

      remaining -= PRINT_HEADER_UNITS + usedItemUnits + PRINT_BLOCK_GAP_UNITS + (isLastSegment ? PRINT_FOOTER_UNITS : 0);
      index += pageItems.length;
      isFirstSegment = false;
    }
  });

  return pages.filter(page => page.blocks.length > 0);
};

const PrintCustomerTable = ({ block, densityMode }: { block: PrintCustomerBlock; densityMode: PrintDensityMode }) => (
  <section className={cn("print-customer-block", PRINT_DENSITY_CONFIG[densityMode].rowClass)}>
    <table className={cn("w-full text-left", PRINT_DENSITY_CONFIG[densityMode].textClass)}>
      <thead>
        <tr>
          <th colSpan={6} className="pb-2">
            <div className="border-b-2 border-ink pb-2 text-center">
              <h1 className={cn("font-bold text-ink", densityMode === 'compact' ? 'text-lg' : densityMode === 'large' ? 'text-2xl' : 'text-xl')}>
                {block.customer.name}{block.isContinuation ? '（續）' : ''} 訂單明細
              </h1>
              <div className="mt-1 flex items-center justify-between text-[10px] font-bold text-ink/60">
                <span>列印日期：{format(toZonedTime(new Date(), TAIWAN_TZ), 'yyyy/MM/dd')}</span>
                <span>顧客：{block.customer.name}</span>
              </div>
            </div>
          </th>
        </tr>
        <tr className="border-b-2 border-ink bg-ink/5 text-xs print:bg-transparent">
          <th className="w-[8%] px-2 py-1.5 text-center"></th>
          <th className="w-[32%] px-2 py-1.5">機台名稱</th>
          <th className="w-[28%] px-2 py-1.5">款式</th>
          <th className="w-[10%] px-2 py-1.5">單價</th>
          <th className="w-[8%] px-2 py-1.5">數量</th>
          <th className="w-[14%] px-2 py-1.5 text-right">小計</th>
        </tr>
      </thead>
      <tbody>
        {block.items.length === 0 ? (
          <tr className="border-b border-divider print:border-ink/10">
            <td colSpan={6} className="px-2 py-3 text-center text-ink/40">沒有明細</td>
          </tr>
        ) : (
          block.items.map((item, idx) => (
            <tr key={item.id || idx} className="print-row border-b border-divider print:border-ink/10">
              <td className="px-2 py-1 text-center align-middle">
                <div className="mx-auto h-4 w-4 rounded-sm border-2 border-ink/40 print:border-black"></div>
              </td>
              <td className="px-2 py-1">
                <div className="font-medium leading-tight">{item.machineName}</div>
                <div className="text-[10px] text-ink/30 print:text-ink/50">{formatDateTime(item.createdAt)}</div>
              </td>
              <td className="px-2 py-1 leading-snug">
                <div>{item.variant || '-'}</div>
                {item.note && (
                  <div className="mt-0.5 text-[10px] font-medium text-orange-700 print:text-ink">
                    備註：{item.note}
                  </div>
                )}
              </td>
              <td className="px-2 py-1">NT${item.price}</td>
              <td className="px-2 py-1">{item.quantity}</td>
              <td className="px-2 py-1 text-right font-bold">NT${item.subtotal}</td>
            </tr>
          ))
        )}
      </tbody>
      {block.isLastSegment && (
        <tfoot>
          <tr>
            <td colSpan={5} className="px-2 py-2 text-right text-sm font-bold">總計：</td>
            <td className="px-2 py-2 text-right text-lg font-bold text-primary-blue print:text-ink">NT${block.totalAmount}</td>
          </tr>
        </tfoot>
      )}
    </table>
  </section>
);

export const PrintPreview = ({ 
  customers, 
  orders, 
  onClose 
}: { 
  customers: Customer[], 
  orders: Order[], 
  onClose: () => void 
}) => {
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [sortMode, setSortMode] = useState<PrintSortMode>('quantity');
  const [densityMode, setDensityMode] = useState<PrintDensityMode>('compact');
  const printRef = useRef<HTMLDivElement>(null);
  const handlePrint = useReactToPrint({ contentRef: printRef });

  const toggleAll = () => {
    if (selectedIds.length === customers.length) setSelectedIds([]);
    else setSelectedIds(customers.map(c => c.id));
  };

  const toggleOne = (id: string) => {
    if (selectedIds.includes(id)) setSelectedIds(selectedIds.filter(i => i !== id));
    else setSelectedIds([...selectedIds, id]);
  };

  const selectedCustomers = customers.filter(c => selectedIds.includes(c.id));
  const printPages = buildPrintPages(selectedCustomers, orders, sortMode, densityMode);
  const selectedItemCount = selectedCustomers.reduce((sum, customer) => (
    sum + orders
      .filter(order => order.customerId === customer.id)
      .reduce((orderSum, order) => orderSum + order.items.reduce((itemSum, item) => itemSum + item.quantity, 0), 0)
  ), 0);

  return (
    <div className="space-y-6 pb-24">
      <div className="flex items-center justify-between bg-card-white p-4 rounded-2xl card-shadow">
        <div>
          <h2 className="text-xl font-bold text-ink">列印預覽</h2>
          <p className="text-xs font-medium text-ink/40">
            預估 {printPages.length} 頁，{selectedCustomers.length} 位顧客，{selectedItemCount} 顆。模式：{PRINT_DENSITY_CONFIG[densityMode].label}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="hidden sm:flex rounded-xl bg-background p-1">
            {(['compact', 'normal', 'large'] as PrintDensityMode[]).map(mode => (
              <button
                key={mode}
                onClick={() => setDensityMode(mode)}
                className={cn('px-3 py-2 rounded-lg text-xs font-bold', densityMode === mode ? 'bg-card-white text-ink shadow-sm' : 'text-ink/40')}
              >
                {PRINT_DENSITY_CONFIG[mode].label}
              </button>
            ))}
          </div>
          <div className="hidden sm:flex rounded-xl bg-background p-1">
            <button
              onClick={() => setSortMode('quantity')}
              className={cn('px-3 py-2 rounded-lg text-xs font-bold', sortMode === 'quantity' ? 'bg-card-white text-ink shadow-sm' : 'text-ink/40')}
            >
              依顆數
            </button>
            <button
              onClick={() => setSortMode('name')}
              className={cn('px-3 py-2 rounded-lg text-xs font-bold', sortMode === 'name' ? 'bg-card-white text-ink shadow-sm' : 'text-ink/40')}
            >
              依名稱
            </button>
            <button
              onClick={() => setSortMode('amount')}
              className={cn('px-3 py-2 rounded-lg text-xs font-bold', sortMode === 'amount' ? 'bg-card-white text-ink shadow-sm' : 'text-ink/40')}
            >
              依金額
            </button>
          </div>
          <button 
            onClick={() => handlePrint()}
            disabled={selectedIds.length === 0}
            className="px-4 sm:px-6 py-2 bg-primary-blue text-white rounded-xl font-bold flex items-center gap-2 disabled:opacity-40"
          >
            <Printer className="w-4 h-4" /> 列印所選 ({selectedIds.length})
          </button>
        </div>
      </div>

      <div className="flex flex-col lg:flex-row gap-6">
        <div className="w-full lg:w-1/3 space-y-2">
          <div className="flex sm:hidden rounded-xl bg-card-white p-1 card-shadow">
            {(['compact', 'normal', 'large'] as PrintDensityMode[]).map(mode => (
              <button
                key={mode}
                onClick={() => setDensityMode(mode)}
                className={cn('flex-1 px-3 py-2 rounded-lg text-xs font-bold', densityMode === mode ? 'bg-background text-ink' : 'text-ink/40')}
              >
                {PRINT_DENSITY_CONFIG[mode].label}
              </button>
            ))}
          </div>
          <div className="flex sm:hidden rounded-xl bg-card-white p-1 card-shadow">
            <button
              onClick={() => setSortMode('quantity')}
              className={cn('flex-1 px-3 py-2 rounded-lg text-xs font-bold', sortMode === 'quantity' ? 'bg-background text-ink' : 'text-ink/40')}
            >
              依顆數
            </button>
            <button
              onClick={() => setSortMode('name')}
              className={cn('flex-1 px-3 py-2 rounded-lg text-xs font-bold', sortMode === 'name' ? 'bg-background text-ink' : 'text-ink/40')}
            >
              依名稱
            </button>
            <button
              onClick={() => setSortMode('amount')}
              className={cn('flex-1 px-3 py-2 rounded-lg text-xs font-bold', sortMode === 'amount' ? 'bg-background text-ink' : 'text-ink/40')}
            >
              依金額
            </button>
          </div>
          <button 
            onClick={toggleAll}
            className="w-full py-3 bg-card-white rounded-xl font-bold text-ink text-sm border border-divider mb-4 card-shadow"
          >
            {selectedIds.length === customers.length ? '取消全選' : '全選顧客'}
          </button>
          <div className="space-y-2 max-h-[60vh] overflow-y-auto pr-2">
            {customers.map(c => (
              <div 
                key={c.id} 
                onClick={() => toggleOne(c.id)}
                className={cn(
                  "p-4 rounded-2xl cursor-pointer transition-all border-2 card-shadow",
                  selectedIds.includes(c.id) ? "bg-primary-blue/5 border-primary-blue" : "bg-card-white border-transparent"
                )}
              >
                <p className="font-bold text-ink text-sm">{c.name}</p>
                <p className="text-[10px] text-ink/40">NT${c.totalSpent}</p>
              </div>
            ))}
          </div>
        </div>

        <div className="w-full lg:w-2/3 bg-ink/5 rounded-3xl p-3 sm:p-8 overflow-y-auto max-h-[70vh]">
          <div ref={printRef} className="space-y-6 print:space-y-0">
            <style>{`
              @media print {
                @page {
                  size: A4;
                  margin: 7mm;
                }
                html,
                body {
                  -webkit-print-color-adjust: exact;
                  margin: 0 !important;
                  padding: 0 !important;
                }
                table {
                  width: 100%;
                  border-collapse: collapse;
                  table-layout: fixed;
                }
                thead {
                  display: table-header-group;
                }
                tr, .print-customer-block {
                  break-inside: avoid;
                }
                .print-page {
                  width: 100%;
                  height: auto !important;
                  min-height: 0 !important;
                  page-break-after: always;
                  break-after: always;
                  box-shadow: none !important;
                  margin: 0 !important;
                  padding: 0 !important;
                  overflow: visible !important;
                }
                .print-page:last-child {
                  page-break-after: auto;
                  break-after: auto;
                }
                .print-page-inner {
                  gap: 3mm !important;
                }
                .print-customer-block th,
                .print-customer-block td {
                  padding-top: 1.1mm !important;
                  padding-bottom: 1.1mm !important;
                }
                .print-density-compact th,
                .print-density-compact td {
                  padding-top: 0.7mm !important;
                  padding-bottom: 0.7mm !important;
                  font-size: 10px !important;
                  line-height: 1.12 !important;
                }
                .print-density-normal th,
                .print-density-normal td {
                  font-size: 12px !important;
                  line-height: 1.2 !important;
                }
                .print-density-large th,
                .print-density-large td {
                  padding-top: 1.8mm !important;
                  padding-bottom: 1.8mm !important;
                  font-size: 14px !important;
                  line-height: 1.28 !important;
                }
              }
            `}</style>
            {printPages.length === 0 ? (
              <div className="bg-white w-full max-w-[210mm] min-h-[297mm] mx-auto p-10 shadow-2xl text-center text-ink/40">
                請先選擇要列印的顧客
              </div>
            ) : (
              printPages.map((page, pageIndex) => (
                <div key={pageIndex} className="print-page bg-white w-[210mm] max-w-full min-h-[297mm] mx-auto p-6 sm:p-8 shadow-2xl">
                  <div className="print-page-inner space-y-3">
                    {page.blocks.map((block, blockIndex) => (
                      <React.Fragment key={`${block.customer.id}-${pageIndex}-${blockIndex}`}>
                        <PrintCustomerTable block={block} densityMode={densityMode} />
                      </React.Fragment>
                    ))}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
};



