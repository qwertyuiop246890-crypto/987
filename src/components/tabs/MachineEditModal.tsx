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
export const MachineEditModal = ({
  machine,
  machines,
  onClose,
  onSave,
  onDelete,
  orders,
  customers,
  settings,
  showToast,
  setConfirmModal
}: {
  machine: any;
  machines: any[];
  onClose: () => void;
  onSave: (data: any, oldName: string, variantMapping: Record<string, string>, syncWithOrders: boolean) => Promise<void>;
  onDelete: (machineId: string, machineName: string) => void;
  orders: Order[];
  customers: Customer[];
  settings: SystemSettings | null;
  showToast: (m: string, t?: 'success' | 'error') => void;
  setConfirmModal: (m: any) => void;
}) => {
  const [name, setName] = useState(machine.name);
  const [price, setPrice] = useState(machine.defaultPrice.toString());
  const [variantList, setVariantList] = useState<string[]>(machine.variants || []);
  const [variantDetails, setVariantDetails] = useState<Record<string, MachineVariantDetail>>(
    normalizeVariantDetails(machine.variants || [], machine.variantDetails)
  );
  const [newVariant, setNewVariant] = useState('');
  const [editingVariantIndex, setEditingVariantIndex] = useState<number | null>(null);
  const [editingVariantValue, setEditingVariantValue] = useState('');
  const [variantMapping, setVariantMapping] = useState<Record<string, string>>({});
  const [uploadedImage, setUploadedImage] = useState<string | null>(machine.imageUrl || null);
  const [isRecognizing, setIsRecognizing] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [editingItem, setEditingItem] = useState<{ orderId: string, item: OrderItem } | null>(null);

  const handleUpdateItem = async (orderId: string, updatedItem: OrderItem) => {
    try {
      const order = orders.find(o => o.id === orderId);
      if (!order) return;

      const oldItem = order.items.find(i => i.id === updatedItem.id);
      const qtyDiff = updatedItem.quantity - (oldItem?.quantity || 0);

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

  const machineOrders = orders
    .filter(o => o.items.some(i => i.machineName === machine.name))
    .map(o => ({
      ...o,
      items: o.items.filter(i => i.machineName === machine.name)
    }))
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

  const applyRecognitionToForm = async (imageDataUrl: string) => {
    setIsRecognizing(true);
    try {
      showToast('正在重新辨識機台圖片...');
      const result = await requestMachineRecognition(
        imageDataUrl,
        machines,
        { ocrModel: settings?.ocrModel }
      );
      const nextDetails = fillBlankVariantDetailsOnly(
        variantList,
        variantDetails,
        result.variants,
        result.variantDetails
      );

      setVariantDetails(nextDetails);
      showToast('已重新辨識，僅補上款式辨識資料的空白欄位');
    } catch (err) {
      console.error(err);
      showToast(`重新辨識失敗：${getActionableErrorMessage(err)}`, 'error');
    } finally {
      setIsRecognizing(false);
    }
  };

  const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      const imageDataUrl = await compressImageFile(file);
      setUploadedImage(imageDataUrl);
      await applyRecognitionToForm(imageDataUrl);
    }
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handlePaste = (e: ClipboardEvent) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    
    for (let i = 0; i < items.length; i++) {
      if (items[i].type.indexOf('image') !== -1) {
        const file = items[i].getAsFile();
        if (file) {
          e.preventDefault();
          compressImageFile(file).then(async (imageDataUrl) => {
            setUploadedImage(imageDataUrl);
            await applyRecognitionToForm(imageDataUrl);
          }).catch(err => {
            console.error(err);
            showToast(`圖片處理失敗：${getActionableErrorMessage(err)}`, 'error');
          });
          break;
        }
      }
    }
  };

  useEffect(() => {
    window.addEventListener('paste', handlePaste);
    return () => window.removeEventListener('paste', handlePaste);
  }, []);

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
        
        const originalName = Object.keys(variantMapping).find(key => variantMapping[key] === oldVal) || oldVal;
        setVariantMapping(prev => ({ ...prev, [originalName]: newVal }));
      }
      
      setEditingVariantIndex(null);
      setEditingVariantValue('');
    }
  };

  const [syncWithOrders, setSyncWithOrders] = useState(true);

  const handleSave = async () => {
    if (!name || !price) {
      showToast('請填寫名稱與金額', 'error');
      return;
    }
    await onSave({
      id: machine.id,
      name,
      defaultPrice: parseInt(price),
      variants: variantList,
      variantDetails: normalizeVariantDetails(variantList, variantDetails),
      imageUrl: uploadedImage
    }, machine.name, variantMapping, syncWithOrders);
    onClose();
  };

  return (
    <div className="fixed inset-0 z-[110] bg-black/50 flex items-center justify-center p-4">
      <div className="bg-background w-full max-w-4xl rounded-3xl shadow-2xl flex flex-col max-h-[90vh]">
        <div className="p-6 border-b border-divider flex justify-between items-center bg-card-white rounded-t-3xl">
          <h3 className="text-xl font-bold text-ink">編輯機台: {machine.name}</h3>
          <button onClick={onClose} className="p-2 hover:bg-background rounded-full transition-colors">
            <X className="w-6 h-6 text-ink/40" />
          </button>
        </div>
        
        <div className="p-6 overflow-y-auto flex-1 space-y-6">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="text-xs font-bold text-ink/40 block mb-2 uppercase tracking-widest">機台名稱</label>
              <input 
                type="text" 
                className="w-full px-4 py-3 bg-card-white rounded-2xl border border-divider"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </div>
            <div>
              <label className="text-xs font-bold text-ink/40 block mb-2 uppercase tracking-widest">預設日幣金額</label>
              <input 
                type="number" 
                className="w-full px-4 py-3 bg-card-white rounded-2xl border border-divider"
                value={price}
                onChange={(e) => setPrice(e.target.value)}
              />
            </div>
          </div>

          <div>
            <div className="flex justify-between items-center mb-2">
              <label className="text-xs font-bold text-ink/40 uppercase tracking-widest">機台圖片</label>
              <div className="flex items-center gap-2">
                <input 
                  type="file" 
                  accept="image/*" 
                  className="hidden" 
                  ref={fileInputRef}
                  onChange={handleImageUpload}
                />
                {uploadedImage && (
                  <button
                    onClick={() => uploadedImage && applyRecognitionToForm(uploadedImage)}
                    disabled={isRecognizing}
                    className="px-3 py-1.5 bg-card-white text-ink/60 rounded-xl text-xs font-bold flex items-center gap-1 hover:bg-ink/5 transition-colors disabled:opacity-50"
                  >
                    <RefreshCw className={cn("w-3 h-3", isRecognizing && "animate-spin")} />
                    {isRecognizing ? '辨識中' : '重新辨識'}
                  </button>
                )}
                <button 
                  onClick={() => fileInputRef.current?.click()}
                  disabled={isRecognizing}
                  className="px-3 py-1.5 bg-primary-blue/10 text-primary-blue rounded-xl text-xs font-bold flex items-center gap-1 hover:bg-primary-blue/20 transition-colors"
                >
                  <Upload className="w-3 h-3" />
                  {isRecognizing ? '辨識中' : '上傳圖片'}
                </button>
              </div>
            </div>
            {uploadedImage ? (
              <div className="relative group">
                <div className="w-full h-48 rounded-2xl overflow-hidden bg-card-white border border-divider">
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
                onClick={() => fileInputRef.current?.click()}
                className="w-full h-32 rounded-2xl border-2 border-dashed border-divider flex flex-col items-center justify-center text-ink/30 cursor-pointer hover:bg-card-white hover:border-primary-blue/30 transition-colors"
              >
                <Package className="w-8 h-8 mb-2 opacity-50" />
                <span className="text-sm font-bold">點擊上傳或貼上圖片</span>
              </div>
            )}
          </div>

          <div>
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
                className="flex-1 px-4 py-3 bg-card-white rounded-xl border border-divider text-sm"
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

          {variantList.length > 0 && (
            <div>
              <div className="flex items-center justify-between mb-3">
                <label className="text-xs font-bold text-ink/40 uppercase tracking-widest">款式辨識資料</label>
                <span className="text-xs text-ink/40">提供 AI 比對既有款式，避免重複翻譯</span>
              </div>
              <div className="space-y-3">
                {variantList.map(variant => {
                  const detail = variantDetails[variant] || { name: variant, aliases: [], active: true };
                  return (
                    <div key={variant} className="p-4 bg-card-white border border-divider rounded-2xl space-y-3">
                      <div className="flex items-center justify-between gap-3">
                        <div className="font-bold text-ink text-sm">{variant}</div>
                        <label className="flex items-center gap-2 text-xs font-bold text-ink/50">
                          <input
                            type="checkbox"
                            checked={detail.active !== false}
                            onChange={(e) => setVariantDetails(prev => ({
                              ...prev,
                              [variant]: { ...detail, active: e.target.checked }
                            }))}
                          />
                          啟用
                        </label>
                      </div>
                      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                        <input
                          type="text"
                          placeholder="原文名稱，例如 ベイマックス＆モチ"
                          className="px-3 py-2 bg-background rounded-xl border-none text-sm"
                          value={detail.originalName || ''}
                          onChange={(e) => setVariantDetails(prev => ({
                            ...prev,
                            [variant]: { ...detail, originalName: e.target.value }
                          }))}
                        />
                        <input
                          type="text"
                          placeholder="目視特徵，例如 杯麵抱著三色貓"
                          className="px-3 py-2 bg-background rounded-xl border-none text-sm"
                          value={detail.feature || ''}
                          onChange={(e) => setVariantDetails(prev => ({
                            ...prev,
                            [variant]: { ...detail, feature: e.target.value }
                          }))}
                        />
                        <input
                          type="text"
                          placeholder="別名，用 、 或逗號分隔"
                          className="px-3 py-2 bg-background rounded-xl border-none text-sm"
                          value={(detail.aliases || []).join('、')}
                          onChange={(e) => setVariantDetails(prev => ({
                            ...prev,
                            [variant]: {
                              ...detail,
                              aliases: e.target.value.split(/[、,，]/).map(alias => alias.trim()).filter(Boolean)
                            }
                          }))}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          <div className="pt-6 border-t border-divider">
            <h4 className="text-sm font-bold text-ink/40 uppercase tracking-widest mb-4">這台機台的扭蛋紀錄</h4>
            {machineOrders.length === 0 ? (
              <p className="text-center py-8 text-ink/30 font-medium">尚無顧客扭這台機台</p>
            ) : (
              <div className="space-y-3">
                {machineOrders.map(order => 
                  order.items.map(item => (
                    <div key={item.id} className="flex flex-col sm:flex-row sm:items-center justify-between p-4 bg-background rounded-2xl hover:bg-ink/5 transition-colors">
                      <div className="flex items-center gap-3">
                        <div className="w-10 h-10 bg-primary-blue/10 rounded-xl flex items-center justify-center text-primary-blue font-bold">
                          {item.quantity}
                        </div>
                        <div>
                          <div className="font-bold text-ink text-sm">
                            {order.customerName}
                          </div>
                          {item.variant ? (
                            <span className="text-xs text-ink/60 bg-white px-2 py-0.5 rounded-md mt-1 inline-block border border-divider">
                              {item.variant}
                            </span>
                          ) : (
                            <span className="text-xs text-ink/40 italic mt-1 inline-block">未指定款式</span>
                          )}
                        </div>
                      </div>
                      <div className="flex items-center justify-end gap-4 mt-3 sm:mt-0">
                        <div className="text-right">
                          <div className="text-xs text-ink/40">NT$ {item.subtotal}</div>
                          <div className="text-[10px] text-ink/30">{format(toZonedTime(new Date(order.createdAt), TAIWAN_TZ), 'yyyy/MM/dd HH:mm')}</div>
                        </div>
                        <button 
                          onClick={() => setEditingItem({ orderId: order.id, item })}
                          className="p-2 text-primary-blue hover:text-white hover:bg-primary-blue rounded-xl transition-all border border-primary-blue/20 bg-white"
                        >
                          <Save className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        </div>

        <div className="p-6 border-t border-divider bg-card-white rounded-b-3xl flex justify-between">
          <button 
            onClick={() => onDelete(machine.id, machine.name)}
            className="px-6 py-3 text-red-500 font-bold hover:bg-red-50 rounded-xl transition-colors"
          >
            刪除機台
          </button>
          <div className="flex gap-3">
            <button 
              onClick={onClose}
              className="px-6 py-3 text-ink/60 font-bold hover:bg-background rounded-xl transition-colors"
            >
              取消
            </button>
            <button 
              onClick={handleSave}
              className="px-6 py-3 bg-primary-blue text-white rounded-xl font-bold hover:bg-blue-600 transition-colors"
            >
              儲存{syncWithOrders ? '並同步訂單' : ''}
            </button>
          </div>
        </div>

        <div className="px-6 pb-6 flex items-center gap-3">
          <label className="flex items-center gap-2 cursor-pointer group">
            <div className="relative flex items-center justify-center w-5 h-5 rounded border-2 border-ink/20 group-hover:border-primary-blue transition-colors">
              <input 
                type="checkbox" 
                className="absolute opacity-0 w-full h-full cursor-pointer peer"
                checked={syncWithOrders}
                onChange={(e) => setSyncWithOrders(e.target.checked)}
              />
              <CheckCircle2 className="w-3.5 h-3.5 text-primary-blue opacity-0 peer-checked:opacity-100 transition-opacity" />
            </div>
            <span className="text-xs font-bold text-ink/40 group-hover:text-ink/60 transition-colors">同步更新現有訂單資料</span>
          </label>
        </div>
      </div>

      {/* Editing Item Modal */ }
      <AnimatePresence>
        {editingItem && (
          <div className="fixed inset-0 z-[120] bg-black/40 flex items-center justify-center p-4">
            <motion.div 
              initial={{ opacity: 0, scale: 0.95 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.95 }}
              className="bg-card-white w-full max-w-sm p-6 rounded-3xl shadow-2xl"
            >
              <h3 className="text-lg font-bold text-ink mb-4">編輯訂單項目</h3>
              <div className="space-y-4">
                <div>
                  <label className="text-xs font-bold text-ink/40 block mb-1">款式</label>
                  <SuggestiveInput 
                    value={editingItem.item.variant || ''}
                    onChange={(v) => setEditingItem({ ...editingItem, item: { ...editingItem.item, variant: v } })}
                    placeholder="輸入款式"
                    suggestions={variantList}
                  />
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="text-xs font-bold text-ink/40 block mb-1">數量</label>
                    <input 
                      type="number" className="w-full p-4 bg-background rounded-2xl border-none"
                      value={isNaN(editingItem.item.quantity) ? '' : editingItem.item.quantity}
                      onChange={(e) => {
                        const val = parseInt(e.target.value);
                        const newQty = isNaN(val) ? 1 : Math.max(1, val);
                        setEditingItem({ ...editingItem, item: { ...editingItem.item, quantity: newQty, subtotal: editingItem.item.price * newQty } })
                      }}
                    />
                  </div>
                  <div>
                    <label className="text-xs font-bold text-ink/40 block mb-1">單價 (NT$)</label>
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
                </div>
                <div className="pt-2 flex gap-2">
                  <button onClick={() => setEditingItem(null)} className="flex-1 py-4 bg-background text-ink rounded-2xl font-bold">取消</button>
                  <button 
                    onClick={() => {
                      setConfirmModal({
                        show: true,
                        title: '刪除項目',
                        message: `確定要刪除這筆訂單項目嗎？`,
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


