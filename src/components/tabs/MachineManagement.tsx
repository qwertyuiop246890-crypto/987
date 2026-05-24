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
export const MachineManagement = ({ 
  machines, 
  orders,
  customers,
  settings,
  showToast,
  setConfirmModal,
  setEditingMachine
}: { 
  machines: any[], 
  orders: Order[],
  customers: Customer[],
  settings: SystemSettings | null,
  showToast: (m: string, t?: 'success' | 'error') => void,
  setConfirmModal: (m: any) => void,
  setEditingMachine: (m: any) => void
}) => {
  const [name, setName] = useState('');
  const [price, setPrice] = useState('');
  const [variantList, setVariantList] = useState<string[]>([]);
  const [variantDetails, setVariantDetails] = useState<Record<string, MachineVariantDetail>>({});
  const [newVariant, setNewVariant] = useState('');
  const [editingVariantIndex, setEditingVariantIndex] = useState<number | null>(null);
  const [editingVariantValue, setEditingVariantValue] = useState('');
  const [viewMode, setViewMode] = useState<'list' | 'grid-sm' | 'grid-lg'>('list');
  const [machineSearchTerm, setMachineSearchTerm] = useState('');
  const [uploadedImage, setUploadedImage] = useState<string | null>(null);
  const [isRecognizing, setIsRecognizing] = useState(false);
  const [isBulkRecognizing, setIsBulkRecognizing] = useState(false);
  const [pendingRecognitionResult, setPendingRecognitionResult] = useState<{
    result: Awaited<ReturnType<typeof requestMachineRecognition>>;
    imageDataUrl: string;
  } | null>(null);
  const addMachineFileInputRef = useRef<HTMLInputElement>(null);

  // Derive all unique machine names from orders
  const machineNamesFromOrders = Array.from(new Set(orders.flatMap(o => o.items.map(i => i.machineName))));
  
  // Combine with existing configured machines
  const allMachineNames = Array.from(new Set([
    ...machineNamesFromOrders,
    ...machines.map(m => m.name)
  ])).sort().filter(name => name.toLowerCase().includes(machineSearchTerm.toLowerCase()));

  const bulkFillBlankRecognitionInfo = async () => {
    const targetMachines = machines.filter(hasBlankVariantRecognitionInfo);
    if (targetMachines.length === 0) {
      showToast('沒有需要補空白辨識資料的機台', 'success');
      return;
    }

    setConfirmModal({
      show: true,
      title: '一鍵重新辨識空白資訊',
      message: `將重新辨識 ${targetMachines.length} 台已有圖片的機台，只補款式辨識資料空白欄位，不會更改機台名稱、金額、款式名稱或訂單資料。確定要執行嗎？`,
      onConfirm: async () => {
        setIsBulkRecognizing(true);
        try {
          const undoSnapshot = await createRestoreSnapshot();
          const now = new Date().toISOString();
          let updatedCount = 0;
          let skippedCount = 0;

          for (const machine of targetMachines) {
            try {
              showToast(`正在辨識：${machine.name}`);
              const result = await requestMachineRecognition(machine.imageUrl, machines, {
                ocrModel: settings?.ocrModel
              });
              const variants = normalizeVariantNames(machine.variants);
              const nextDetails = fillBlankVariantDetailsOnly(
                variants,
                machine.variantDetails,
                result.variants,
                result.variantDetails
              );
              const currentDetails = normalizeVariantDetails(variants, machine.variantDetails);
              if (safeJsonStringify(nextDetails) === safeJsonStringify(currentDetails)) {
                skippedCount++;
                continue;
              }
              await updateDoc(dbDoc('machines', machine.id), {
                variantDetails: nextDetails,
                updatedAt: now
              });
              updatedCount++;
            } catch (err) {
              console.error(err);
              skippedCount++;
            }
          }

          if (updatedCount > 0) {
            await addOperationLog('machine_variant_details_update', 'machine', `一鍵補上 ${updatedCount} 台機台的空白款式辨識資料`, '批次機台辨識', {
              undoSnapshot,
              updatedCount,
              skippedCount
            });
          }

          showToast(`已完成：更新 ${updatedCount} 台，略過 ${skippedCount} 台`);
        } catch (err) {
          console.error(err);
          showToast(`一鍵辨識失敗：${getActionableErrorMessage(err)}`, 'error');
        } finally {
          setIsBulkRecognizing(false);
        }
      }
    });
  };

  const saveNewMachine = async () => {
    if (!name || !price) {
      showToast('請填寫名稱與金額', 'error');
      return;
    }
    const now = new Date().toISOString();
    const data = {
      name,
      defaultPrice: parseInt(price) || 0,
      variants: variantList,
      variantDetails: normalizeVariantDetails(variantList, variantDetails),
      imageUrl: uploadedImage,
      createdAt: now,
      updatedAt: now
    };

    try {
      const existingMachine = machines.find(m => m.name === name);
      if (existingMachine) {
        showToast('此機台名稱已存在', 'error');
        return;
      }
      const newDocRef = dbDoc('machines');
      showToast('機台新增成功');
      reset();
      await setDoc(newDocRef, data);
    } catch (err: any) {
      console.error(err);
      showToast(err?.message?.includes('Missing or insufficient') ? '資料驗證失敗，請檢查權限或格式！' : '發生錯誤，請稍後再試！', 'error');
    }
  };

  const reset = () => {
    setName('');
    setPrice('');
    setVariantList([]);
    setVariantDetails({});
    setNewVariant('');
    setEditingVariantIndex(null);
    setEditingVariantValue('');
    setUploadedImage(null);
    if (addMachineFileInputRef.current) addMachineFileInputRef.current.value = '';
  };

  const addVariant = () => {
    if (newVariant.trim() && !variantList.includes(newVariant.trim())) {
      const variantName = newVariant.trim();
      setVariantList([...variantList, variantName]);
      setVariantDetails(prev => ({
        ...prev,
        [variantName]: prev[variantName] || { name: variantName, aliases: [], active: true }
      }));
      setNewVariant('');
    }
  };

  const removeVariant = (v: string) => {
    setVariantList(variantList.filter(item => item !== v));
    setVariantDetails(prev => {
      const next = { ...prev };
      delete next[v];
      return next;
    });
  };

  const startEditingVariant = (index: number, value: string) => {
    setEditingVariantIndex(index);
    setEditingVariantValue(value);
  };

  const saveEditedVariant = () => {
    if (editingVariantIndex !== null && editingVariantValue.trim()) {
      const oldVal = variantList[editingVariantIndex];
      const newVal = editingVariantValue.trim();
      
      if (oldVal !== newVal) {
        const newList = [...variantList];
        newList[editingVariantIndex] = newVal;
        setVariantList(newList);
        setVariantDetails(prev => {
          const next = { ...prev };
          const previousDetail = next[oldVal] || { name: oldVal, aliases: [], active: true };
          delete next[oldVal];
          next[newVal] = { ...previousDetail, name: newVal };
          return next;
        });
      }
      
      setEditingVariantIndex(null);
      setEditingVariantValue('');
    }
  };

  const applyRecognitionResultToForm = (
    result: Awaited<ReturnType<typeof requestMachineRecognition>>,
    forceFresh = false
  ) => {
    const matchedMachine = forceFresh ? null : result.existingMachineMatch?.machine;
    const nextName = matchedMachine?.name || result.machineName || name;
    const nextPrice = matchedMachine?.defaultPrice || result.price || Number(price) || 0;
    const nextVariants = matchedMachine?.variants?.length ? matchedMachine.variants : result.variants;
    const nextDetails = matchedMachine
      ? mergeVariantDetailsForExistingMachine(
          nextVariants, matchedMachine.variantDetails, result.variants, result.variantDetails
        )
      : normalizeVariantDetails(nextVariants, result.variantDetails);

    setName(nextName);
    setPrice(String(nextPrice));
    setVariantList(nextVariants);
    setVariantDetails(nextDetails);
    showToast(matchedMachine
      ? `已套用既有機台「${matchedMachine.name}」的資料`
      : '已辨識圖片並填入新增機台資料');
  };

  const applyNewMachineRecognition = async (
    imageDataUrl: string,
    excludeSimilarMatch = false
  ) => {
    setIsRecognizing(true);
    try {
      showToast('正在辨識機台圖片...');
      const result = await requestMachineRecognition(
        imageDataUrl,
        machines,
        {
          ocrModel: settings?.ocrModel,
          excludeSimilarMatch
        }
      );

      // 若偵測到相似機台且非「排除相似」模式，彈出三選項對話框
      if (result.existingMachineMatch && !excludeSimilarMatch) {
        setPendingRecognitionResult({ result, imageDataUrl });
        setIsRecognizing(false);
        return;
      }

      // 直接套用（無相似機台，或已排除相似比對）
      applyRecognitionResultToForm(result);
    } catch (err) {
      console.error(err);
      showToast(`圖片辨識失敗：${getActionableErrorMessage(err)}`, 'error');
    } finally {
      setIsRecognizing(false);
    }
  };

  const handleAddMachineImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      const imageDataUrl = await compressImageFile(file);
      setUploadedImage(imageDataUrl);
      await applyNewMachineRecognition(imageDataUrl);
    }
    if (addMachineFileInputRef.current) addMachineFileInputRef.current.value = '';
  };

  return (
    <div className="space-y-6">
      {/* 相似機台提示 Modal */}
      {pendingRecognitionResult && (() => {
        const matched = pendingRecognitionResult.result.existingMachineMatch!.machine;
        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4">
            <div className="bg-white rounded-3xl card-shadow p-6 max-w-sm w-full space-y-4">
              <h3 className="font-bold text-ink text-base">偵測到疑似相同機台</h3>
              <p className="text-sm text-ink/70">
                AI 判斷此圖片與既有機台「<strong>{matched.name}</strong>」相似，
                請選擇處理方式：
              </p>

              {/* 既有機台摘要 */}
              <div className="bg-sand/40 rounded-2xl p-4 text-sm space-y-1">
                <p className="font-semibold text-ink">{matched.name}</p>
                {matched.defaultPrice > 0 && (
                  <p className="text-ink/60">¥{matched.defaultPrice}</p>
                )}
                {matched.variants?.length > 0 && (
                  <p className="text-ink/60 text-xs line-clamp-2">
                    {matched.variants.join('、')}
                  </p>
                )}
              </div>

              <div className="space-y-2">
                {/* 套用既有機台 */}
                <button
                  className="w-full py-3 px-4 rounded-2xl bg-accent text-white font-bold text-sm"
                  onClick={() => {
                    applyRecognitionResultToForm(pendingRecognitionResult.result, false);
                    setPendingRecognitionResult(null);
                  }}
                >
                  套用既有機台資料
                </button>

                {/* 不採用，保留 AI 辨識結果 */}
                <button
                  className="w-full py-3 px-4 rounded-2xl bg-sand/60 text-ink font-semibold text-sm"
                  onClick={() => {
                    applyRecognitionResultToForm(pendingRecognitionResult.result, true);
                    setPendingRecognitionResult(null);
                  }}
                >
                  不採用，使用 AI 辨識結果
                </button>

                {/* 重新辨識，排除相似機台 */}
                <button
                  className="w-full py-3 px-4 rounded-2xl border-2 border-ink/20 text-ink/70 font-semibold text-sm"
                  onClick={async () => {
                    const imageDataUrl = pendingRecognitionResult.imageDataUrl;
                    setPendingRecognitionResult(null);
                    await applyNewMachineRecognition(imageDataUrl, true);
                  }}
                >
                  重新辨識（排除相似機台）
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      <div className="bg-card-white p-6 rounded-3xl card-shadow">
        <h3 className="text-sm font-bold text-ink/40 uppercase tracking-widest mb-4">
          新增機台
        </h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mb-4">
          <input 
            type="text" 
            placeholder="機台名稱" 
            className="px-4 py-4 bg-background rounded-2xl border-none"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <input 
            type="number" 
            placeholder="預設日幣金額" 
            className="px-4 py-4 bg-background rounded-2xl border-none"
            value={price}
            onChange={(e) => setPrice(e.target.value)}
          />
        </div>

        <div className="mb-4">
          <div className="flex items-center justify-between mb-2">
            <label className="text-xs font-bold text-ink/40 uppercase tracking-widest">機台圖片辨識</label>
            <div className="flex items-center gap-2">
              <input
                ref={addMachineFileInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={handleAddMachineImageUpload}
              />
              {uploadedImage && (
                <button
                  onClick={() => applyNewMachineRecognition(uploadedImage)}
                  disabled={isRecognizing}
                  className="px-3 py-1.5 bg-background text-ink/60 rounded-xl text-xs font-bold flex items-center gap-1 hover:bg-ink/5 transition-colors disabled:opacity-50"
                >
                  <RefreshCw className={cn("w-3 h-3", isRecognizing && "animate-spin")} />
                  {isRecognizing ? '辨識中' : '重新辨識'}
                </button>
              )}
              <button
                onClick={() => addMachineFileInputRef.current?.click()}
                disabled={isRecognizing}
                className="px-3 py-1.5 bg-primary-blue/10 text-primary-blue rounded-xl text-xs font-bold flex items-center gap-1 hover:bg-primary-blue/20 transition-colors disabled:opacity-50"
              >
                <Upload className="w-3 h-3" />
                {isRecognizing ? '辨識中' : '上傳圖片辨識'}
              </button>
            </div>
          </div>
          {uploadedImage ? (
            <div className="relative group">
              <div className="w-full h-48 rounded-2xl overflow-hidden bg-background border border-divider">
                <img src={uploadedImage || undefined} alt="Machine" className="w-full h-full object-contain" referrerPolicy="no-referrer" />
              </div>
              <button
                onClick={() => setUploadedImage(null)}
                className="absolute top-2 right-2 p-2 bg-white/80 hover:bg-white rounded-full shadow-sm text-red-500 opacity-0 group-hover:opacity-100 transition-opacity"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </div>
          ) : (
            <div
              onClick={() => addMachineFileInputRef.current?.click()}
              className="w-full h-28 rounded-2xl border-2 border-dashed border-divider flex flex-col items-center justify-center text-ink/30 cursor-pointer hover:bg-background hover:border-primary-blue/30 transition-colors"
            >
              <Package className="w-7 h-7 mb-2 opacity-50" />
              <span className="text-sm font-bold">點擊上傳圖片，自動填入名稱、金額與款式</span>
            </div>
          )}
        </div>

        <div className="mb-4">
          <label className="text-xs font-bold text-ink/40 block mb-2 uppercase tracking-widest">款式管理</label>
          <div className="flex flex-wrap gap-2 mb-3">
            {variantList.map((v, index) => (
              <div key={index} className="relative group">
                {editingVariantIndex === index ? (
                  <input
                    autoFocus
                    type="text"
                    className="px-3 py-1.5 bg-card-white border border-primary-blue rounded-xl text-sm font-bold w-32 outline-none"
                    value={editingVariantValue}
                    onChange={(e) => setEditingVariantValue(e.target.value)}
                    onBlur={saveEditedVariant}
                    onKeyDown={(e) => e.key === 'Enter' && saveEditedVariant()}
                  />
                ) : (
                  <span 
                    onClick={() => startEditingVariant(index, v)}
                    className="flex items-center gap-1 px-3 py-1.5 bg-primary-blue/10 text-primary-blue rounded-xl text-sm font-bold cursor-pointer hover:bg-primary-blue/20 transition-colors"
                  >
                    {v}
                    <button 
                      onClick={(e) => {
                        e.stopPropagation();
                        removeVariant(v);
                      }} 
                      className="hover:text-red-500 ml-1"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </span>
                )}
              </div>
            ))}
            {variantList.length === 0 && <p className="text-xs text-ink/30 italic">尚未新增款式</p>}
          </div>
          <div className="flex gap-2">
            <input 
              type="text" 
              placeholder="輸入新款式名稱..." 
              className="flex-1 px-4 py-3 bg-background rounded-xl border-none text-sm"
              value={newVariant}
              onChange={(e) => setNewVariant(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && addVariant()}
            />
            <button 
              onClick={addVariant}
              className="px-4 py-3 bg-ink text-white rounded-xl text-sm font-bold"
            >
              新增
            </button>
          </div>
        </div>

        <div className="flex gap-2">
          <button 
            onClick={saveNewMachine}
            className="flex-1 py-4 bg-primary-blue text-white rounded-2xl font-bold"
          >
            儲存機台
          </button>
          {(name || price || variantList.length > 0) && (
            <button 
              onClick={reset}
              className="px-6 py-4 bg-background text-ink rounded-2xl font-bold"
            >
              重置
            </button>
          )}
        </div>
      </div>

      <div className="flex justify-between items-center">
        <h3 className="text-lg font-bold text-ink">機台列表</h3>
        <div className="flex items-center gap-2">
          <div className="relative">
            <input 
              type="text" 
              placeholder="搜尋機台..." 
              className="pl-10 pr-4 py-2 bg-background rounded-xl border-none text-sm w-48 sm:w-64"
              value={machineSearchTerm}
              onChange={(e) => setMachineSearchTerm(e.target.value)}
            />
            <Search className="w-4 h-4 text-ink/40 absolute left-3 top-1/2 -translate-y-1/2" />
          </div>
          <div className="flex bg-background rounded-xl p-1">
            <button onClick={() => setViewMode('list')} className={cn("p-2 rounded-lg transition-colors", viewMode === 'list' ? "bg-white shadow-sm" : "text-ink/40 hover:text-ink")}>
              <List className="w-4 h-4" />
            </button>
            <button onClick={() => setViewMode('grid-sm')} className={cn("p-2 rounded-lg transition-colors", viewMode === 'grid-sm' ? "bg-white shadow-sm" : "text-ink/40 hover:text-ink")}>
              <Grid2x2 className="w-4 h-4" />
            </button>
            <button onClick={() => setViewMode('grid-lg')} className={cn("p-2 rounded-lg transition-colors", viewMode === 'grid-lg' ? "bg-white shadow-sm" : "text-ink/40 hover:text-ink")}>
              <LayoutGrid className="w-4 h-4" />
            </button>
          </div>
          <button 
            onClick={bulkFillBlankRecognitionInfo}
            disabled={isBulkRecognizing}
            className="px-4 py-2 bg-orange-500 text-white rounded-xl text-sm font-bold flex items-center gap-2 hover:bg-orange-600 transition-colors disabled:opacity-50"
          >
            <RefreshCw className={cn("w-4 h-4", isBulkRecognizing && "animate-spin")} />
            <span className="hidden sm:inline">{isBulkRecognizing ? '辨識中' : '一鍵重新辨識空白資訊'}</span>
          </button>
        </div>
      </div>

      <div className={cn(
        "grid gap-4",
        viewMode === 'list' ? "grid-cols-1 sm:grid-cols-2" : 
        viewMode === 'grid-sm' ? "grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5" : 
        "grid-cols-1 sm:grid-cols-2 md:grid-cols-3"
      )}>
        {allMachineNames.map(machineName => {
          const config = machines.find(m => m.name === machineName);
          return (
            <div 
              key={machineName} 
              onClick={() => {
                if (config) {
                  setEditingMachine(config);
                } else {
                  // Try to guess JPY price from last order
                  let guessedPrice = '';
                  const lastOrderWithMachine = orders.find(o => o.items.some(i => i.machineName === machineName));
                  if (lastOrderWithMachine) {
                    const item = lastOrderWithMachine.items.find(i => i.machineName === machineName);
                    if (item) {
                      const ntPrice = item.price;
                      const map = settings?.priceMap || DEFAULT_PRICE_MAP;
                      const guessedJpy = Object.keys(map).find(k => map[parseInt(k)] === ntPrice) || 
                                        Object.keys(map).find(k => map[parseInt(k)] === ntPrice - 10);
                      if (guessedJpy) guessedPrice = guessedJpy;
                    }
                  }

                  // Try to find variants from orders for this machine
                  const variantsFromOrders = Array.from(new Set(
                    orders.flatMap(o => o.items.filter(i => i.machineName === machineName).map(i => i.variant || ''))
                  )).filter(v => v && !v.includes('(環保)'));
                  
                  setEditingMachine({
                    id: '',
                    name: machineName,
                    defaultPrice: guessedPrice ? parseInt(guessedPrice) : 0,
                    variants: variantsFromOrders,
                    variantDetails: createDefaultVariantDetails(variantsFromOrders),
                    imageUrl: null
                  });
                }
              }}
              className={cn(
                "bg-card-white rounded-3xl card-shadow flex cursor-pointer transition-all hover:scale-[1.02] overflow-hidden relative group",
                config ? "border-l-4 border-primary-blue" : "border-l-4 border-dashed border-ink/10",
                viewMode === 'list' ? "p-6 justify-between items-start" : "flex-col"
              )}
            >
              {viewMode !== 'list' && (
                <div className={cn(
                  "w-full bg-background flex items-center justify-center overflow-hidden",
                  viewMode === 'grid-sm' ? "h-24" : "h-48"
                )}>
                  {config?.imageUrl ? (
                    <img src={config.imageUrl || undefined} alt={machineName} className="w-full h-full object-cover" referrerPolicy="no-referrer" />
                  ) : (
                    <Package className="w-8 h-8 text-ink/10" />
                  )}
                </div>
              )}
              
              <div className={cn("flex-1 flex", viewMode === 'list' ? "gap-4" : "p-4 flex-col gap-2")}>
                {viewMode === 'list' && (
                  <div className="w-12 h-12 bg-background rounded-2xl flex items-center justify-center overflow-hidden flex-shrink-0">
                    {config?.imageUrl ? (
                      <img src={config.imageUrl || undefined} alt={machineName} className="w-full h-full object-cover" referrerPolicy="no-referrer" />
                    ) : (
                      <Package className="w-6 h-6 text-ink/20" />
                    )}
                  </div>
                )}
                <div className="flex-1">
                  <div className="flex items-center gap-2 mb-1">
                    <h4 className={cn("font-bold text-ink truncate", viewMode === 'grid-sm' ? "text-xs" : "text-base")} title={machineName}>{machineName}</h4>
                    {!config && <span className="text-[10px] bg-ink/5 text-ink/40 px-1.5 py-0.5 rounded flex-shrink-0">未設定</span>}
                  </div>
                  {config ? (
                    <>
                      <p className="text-xs text-ink/40 mb-2">預設金額: ¥{config.defaultPrice}</p>
                      {viewMode !== 'grid-sm' && (
                        <div className="flex flex-wrap gap-1">
                          {(config.variants || []).map((v: string) => {
                            const detail = normalizeVariantDetails([v], config.variantDetails)[v];
                            const title = [v, detail.feature, detail.originalName, ...(detail.aliases || [])].filter(Boolean).join(' / ');
                            return (
                              <span key={v} title={title} className="px-2 py-1 bg-background rounded text-[10px] font-bold text-ink/60">
                                {detail.feature ? `${v}：${detail.feature}` : v}
                              </span>
                            );
                          })}
                        </div>
                      )}
                    </>
                  ) : (
                    viewMode !== 'grid-sm' && <p className="text-xs text-ink/30 italic">點擊以設定預設金額與款式</p>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};


