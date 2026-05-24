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

const sanitizeCustomerNameInput = (value: string) => value.replace(/@/g, '');

export const CreateOrder = ({ 
  customers, 
  orders,
  machines,
  settings, 
  setActiveTab,
  showToast
}: { 
  customers: Customer[], 
  orders: Order[],
  machines: any[],
  settings: SystemSettings | null,
  setActiveTab: (t: string) => void,
  showToast: (m: string, t?: 'success' | 'error') => void
}) => {
  const [customerName, setCustomerName] = useState('');
  const [machineName, setMachineName] = useState('');
  const [price, setPrice] = useState<number>(100);
  const [orderItems, setOrderItems] = useState([{ id: crypto.randomUUID(), variant: '', note: '', quantity: 1, isEco: false }]);
  const [callTime, setCallTime] = useState(() => getCurrentDateTimeInputValue());
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [uploadedImage, setUploadedImage] = useState<string | null>(null);
  const [aiVariantDetails, setAiVariantDetails] = useState<Record<string, MachineVariantDetail>>({});
  const [aiCandidate, setAiCandidate] = useState<{
    source: 'exact-image' | 'similar-image' | 'ai';
    machineName: string;
    price: number;
    variants: string[];
    variantDetails: Record<string, MachineVariantDetail>;
    existingMachine?: any;
    similarity?: number;
    factCheckNotes?: string;
    sources?: string[];
  } | null>(null);
  const [isFullscreenImage, setIsFullscreenImage] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const applyAiCandidate = async (candidate = aiCandidate) => {
    if (!candidate) return;
    try {
      if (candidate.existingMachine?.id) {
        const undoSnapshot = await createRestoreSnapshot();
        const variantsToSave = candidate.variants.length > 0
          ? candidate.variants
          : normalizeVariantNames(candidate.existingMachine.variants || []);
        const detailsToSave = normalizeVariantDetails(variantsToSave, candidate.variantDetails);
        await updateDoc(dbDoc('machines', candidate.existingMachine.id), {
          variants: variantsToSave,
          variantDetails: detailsToSave,
          updatedAt: new Date().toISOString()
        });
        await addOperationLog(
          'machine_variant_details_update',
          'machine',
          `${candidate.existingMachine.name} 補上款式辨識資料`,
          candidate.existingMachine.name,
          {
            undoSnapshot,
            variants: variantsToSave
          }
        );
      }

      setMachineName(candidate.existingMachine?.name || candidate.machineName);
      setPrice(candidate.existingMachine?.defaultPrice || candidate.price || price);
      setAiVariantDetails(candidate.variantDetails);
      setOrderItems((candidate.variants.length > 0 ? candidate.variants : ['']).map((variant) => ({
        id: crypto.randomUUID(),
        variant,
        note: '',
        quantity: 0,
        isEco: false
      })));
      setAiCandidate(null);
      showToast(candidate.existingMachine ? `已套用既有機台「${candidate.existingMachine.name}」並補上結構化資料` : '已套用 AI 建議，請確認後新增');
    } catch (err) {
      console.error(err);
      showToast(`候選套用失敗：${getActionableErrorMessage(err)}`, 'error');
    }
  };

  const processImage = async (file: File) => {
    setIsAnalyzing(true);
    showToast('正在分析圖片...', 'success');

    try {
      const compressedDataUrl = await compressImageFile(file, 1024, 1024, 0.85);
      const suggestExistingMachine = (machine: any, source: 'exact-image' | 'similar-image', message: string, similarity?: number) => {
        setUploadedImage(compressedDataUrl);
        setAiCandidate({
          source,
          machineName: machine.name,
          price: machine.defaultPrice,
          variants: machine.variants || [],
          variantDetails: normalizeVariantDetails(machine.variants || [], machine.variantDetails),
          existingMachine: machine,
          similarity,
          factCheckNotes: message
        });
        showToast(message, 'success');
      };
      
      // 檢查是否已經上傳過相同的圖片 (精確匹配)
      const existingMachineByImg = machines.find(m => m.imageUrl === compressedDataUrl);
      if (existingMachineByImg) {
        suggestExistingMachine(existingMachineByImg, 'exact-image', `已找到相同圖片：請確認是否套用既有機台「${existingMachineByImg.name}」`);
        setIsAnalyzing(false);
        return;
      }

      // 進階檢查：相似度高達 90% 以上 (差異 <= 6)
      const targetHash = await calculateHash(compressedDataUrl);
      if (targetHash) {
        const hashPromises = machines.map(async (m) => {
          if (m.imageUrl) {
            const h = await calculateHash(m.imageUrl);
            return { machine: m, hash: h };
          }
          return null;
        });
        const hashes = await Promise.all(hashPromises);
        
        let bestMatch = null;
        let lowestDist = 64;
        for (const item of hashes) {
          if (item && item.hash) {
            const dist = hashDistance(targetHash, item.hash);
            if (dist < lowestDist) {
              lowestDist = dist;
              bestMatch = item.machine;
            }
          }
        }

        if (bestMatch && lowestDist <= 6) {
          const similarity = Math.round((1 - lowestDist / 64) * 100);
          suggestExistingMachine(bestMatch, 'similar-image', `圖片相似度 ${similarity}%：請確認是否套用既有機台「${bestMatch.name}」`, similarity);
          setIsAnalyzing(false);
          return;
        }
      }

      setUploadedImage(compressedDataUrl);
      const result = await requestMachineRecognition(compressedDataUrl, machines, {
        ocrModel: settings?.ocrModel
      });
      const aiMachineName = result.machineName || '';
      const aiVariants = result.variants;
      const detectedVariantDetails = result.variantDetails;
      const existingMachineByName = result.existingMachineMatch?.machine;

      if (existingMachineByName) {
        const candidateVariants = existingMachineByName.variants && existingMachineByName.variants.length > 0 ? existingMachineByName.variants : aiVariants;
        const mergedDetails = mergeVariantDetailsForExistingMachine(
          candidateVariants,
          existingMachineByName.variantDetails,
          aiVariants,
          detectedVariantDetails
        );
        setAiCandidate({
          source: 'ai',
          machineName: existingMachineByName.name,
          price: existingMachineByName.defaultPrice,
          variants: candidateVariants,
          variantDetails: mergedDetails,
          existingMachine: existingMachineByName,
          similarity: result.existingMachineMatch?.score,
          factCheckNotes: result.factCheckNotes,
          sources: result.sources
        });
        showToast(`AI 找到疑似既有機台「${existingMachineByName.name}」（比對 ${result.existingMachineMatch?.score}%），請確認後套用`, 'success');
      } else {
        setAiCandidate({
          source: 'ai',
          machineName: aiMachineName,
          price: Number(result.price) || price,
          variants: aiVariants,
          variantDetails: detectedVariantDetails,
          factCheckNotes: result.factCheckNotes,
          sources: result.sources
        });
        showToast('圖片分析完成，請確認候選結果後套用', 'success');
      }
      setIsAnalyzing(false);
    } catch (err) {
      console.error(err);
      showToast(`圖片分析失敗：${getActionableErrorMessage(err)}`, 'error');
      setIsAnalyzing(false);
    }
  };

  const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      await processImage(file);
    }
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  useEffect(() => {
    const handlePaste = async (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      
      for (let i = 0; i < items.length; i++) {
        if (items[i].type.indexOf('image') !== -1) {
          const file = items[i].getAsFile();
          if (file) {
            e.preventDefault();
            await processImage(file);
            break;
          }
        }
      }
    };

    window.addEventListener('paste', handlePaste);
    return () => window.removeEventListener('paste', handlePaste);
  }, [settings]);

  // Auto-fill price and variants when machine name changes
  useEffect(() => {
    if (!machineName) return;
    const machine = machines.find(m => m.name === machineName);
    if (machine) {
      setPrice(machine.defaultPrice);
    } else {
      const lastOrderWithMachine = orders.find(o => o.items.some(i => i.machineName === machineName));
      if (lastOrderWithMachine) {
        const item = lastOrderWithMachine.items.find(i => i.machineName === machineName);
        if (item) {
          const baseTwdPrice = item.price - (item.variant?.includes('(環保)') ? 10 : 0);
          const currentPriceMap = settings?.priceMap || DEFAULT_PRICE_MAP;
          const jpyPriceStr = Object.keys(currentPriceMap).find(key => currentPriceMap[parseInt(key)] === baseTwdPrice);
          if (jpyPriceStr) {
            setPrice(parseInt(jpyPriceStr));
          }
        }
      }
    }
  }, [machineName, machines, orders, settings]);

  const submitOrder = async (mode: 'same_cust' | 'same_item' | 'same_both' | 'new') => {
    const trimmedName = sanitizeCustomerNameInput(customerName).replace(/\s+/g, '');
    
    let totalAddedQuantity = 0;
    const newVariantsToSave = new Set<string>();

    for (const orderItem of orderItems) {
      if (orderItem.variant.trim()) {
        newVariantsToSave.add(orderItem.variant.trim());
      }
      if (orderItem.quantity > 0) {
        totalAddedQuantity += orderItem.quantity;
      }
    }

    if (!machineName) {
      showToast('請填寫機台名稱', 'error');
      return;
    }

    if (totalAddedQuantity > 0 && !trimmedName) {
      showToast('請填寫顧客名稱', 'error');
      return;
    }

    if (totalAddedQuantity === 0 && newVariantsToSave.size === 0 && !uploadedImage) {
      showToast('請至少輸入一個數量大於0的項目，或輸入款式/上傳圖片以建立機台資料', 'error');
      return;
    }
    
    const now = new Date().toISOString();
    const orderCallTime = fromDateTimeInputValue(callTime, now);
    
    try {
      const undoSnapshot = await createRestoreSnapshot();
      const batch = writeBatch(db);
      let customerId: string | undefined;
      let existingOrder: Order | undefined;
      let newCustomerRef: any = null;
      let newCustomerBase: Omit<Customer, 'id'> | null = null;
      let orderCustomerName = trimmedName;

      if (totalAddedQuantity > 0) {
        // 1. Find or Create Customer
        let customer = findCustomerByName(customers, trimmedName);
        customerId = customer?.id;
        orderCustomerName = customer?.name || trimmedName;

        if (!customer) {
          const newCustRef = dbDoc('customers');
          const newCust: Omit<Customer, 'id'> = {
            name: orderCustomerName,
            aliases: [],
            totalSpent: 0,
            totalItems: 0,
            createdAt: now,
            lastOrderAt: now
          };
          customerId = newCustRef.id;
          customer = { id: customerId, ...newCust };
          newCustomerRef = newCustRef;
          newCustomerBase = newCust;
        }

        // 2. Find existing pending order for this customer to consolidate
        existingOrder = orders.find(o => o.customerId === customerId && o.status === 'pending');
      }
      
      let updatedItems = existingOrder ? [...existingOrder.items] : [];
      let totalAddedAmount = 0;

      for (const orderItem of orderItems) {
        if (orderItem.quantity <= 0) continue;
        
        const itemPrice = (settings?.priceMap?.[price] || DEFAULT_PRICE_MAP[price] || 0) + (orderItem.isEco ? 10 : 0);
        const subtotal = itemPrice * orderItem.quantity;
        const finalVariant = orderItem.variant + (orderItem.isEco ? ' (環保)' : '');
        
        totalAddedAmount += subtotal;

        updatedItems.push({
          id: Math.random().toString(36).substr(2, 9),
          machineName,
          price: itemPrice,
          quantity: orderItem.quantity,
          variant: finalVariant,
          note: orderItem.note?.trim() || '',
          subtotal,
          createdAt: now,
          callTime: orderCallTime,
          isChecked: false
        });
      }

      if (totalAddedQuantity > 0 && customerId) {
        if (newCustomerRef && newCustomerBase) {
          batch.set(newCustomerRef, {
            ...newCustomerBase,
            totalSpent: totalAddedAmount,
            totalItems: totalAddedQuantity,
            lastOrderAt: now
          });
        }

        if (existingOrder) {
          batch.update(dbDoc('orders', existingOrder.id), {
            items: updatedItems,
            totalAmount: existingOrder.totalAmount + totalAddedAmount,
            updatedAt: now
          });
        } else {
          // Create new order
          const orderRef = dbDoc('orders');
          const newOrder: Omit<Order, 'id'> = {
            customerId: customerId!,
            customerName: orderCustomerName,
            items: updatedItems,
            totalAmount: totalAddedAmount,
            status: 'pending',
            createdAt: now,
            updatedAt: now
          };
          batch.set(orderRef, newOrder);
        }
        
        // 3. Update customer stats
        if (!newCustomerRef) {
          batch.update(dbDoc('customers', customerId!), {
            totalSpent: increment(totalAddedAmount),
            totalItems: increment(totalAddedQuantity),
            lastOrderAt: now
          });
        }
      }

      // 4. Update Machine Variants and Image
      const machine = machines.find(m => m.name === machineName);
      if (machine) {
        const variantsToAdd = Array.from(newVariantsToSave).filter(v => !machine.variants.includes(v));
        const nextVariants = variantsToAdd.length > 0 ? [...machine.variants, ...variantsToAdd] : machine.variants;
        const mergedVariantDetails = normalizeVariantDetails(nextVariants, {
          ...normalizeVariantDetails(machine.variants || [], machine.variantDetails),
          ...aiVariantDetails
        });
        const updates: any = { updatedAt: now };
        if (variantsToAdd.length > 0) {
          updates.variants = nextVariants;
        }
        if (Object.keys(aiVariantDetails).length > 0 || variantsToAdd.length > 0) {
          updates.variantDetails = mergedVariantDetails;
        }
        if (uploadedImage && machine.imageUrl !== uploadedImage) {
          updates.imageUrl = uploadedImage;
        }
        if (Object.keys(updates).length > 1) { // more than just updatedAt
          batch.update(dbDoc('machines', machine.id), updates);
        }
      } else {
        const machineRef = dbDoc('machines');
        const newMachine: any = {
          name: machineName,
          defaultPrice: parseInt(price as any) || 0,
          variants: Array.from(newVariantsToSave),
          variantDetails: normalizeVariantDetails(Array.from(newVariantsToSave), aiVariantDetails),
          createdAt: now,
          updatedAt: now
        };
        if (uploadedImage) {
          newMachine.imageUrl = uploadedImage;
        }
        batch.set(machineRef, newMachine);
      }

      await batch.commit();
      await addOperationLog(
        totalAddedQuantity > 0 ? 'order_create' : 'machine_create',
        totalAddedQuantity > 0 ? 'order' : 'machine',
        totalAddedQuantity > 0
          ? `${trimmedName} 新增 ${totalAddedQuantity} 顆，NT$${totalAddedAmount}`
          : `建立機台資料：${machineName}`,
        totalAddedQuantity > 0 ? trimmedName : machineName,
        { undoSnapshot, machineName, quantity: totalAddedQuantity, amount: totalAddedAmount, mode, callTime: orderCallTime }
      );
      showToast(totalAddedQuantity > 0 ? '訂單已更新/建立！' : '機台資料已建立！');
      setCallTime(getCurrentDateTimeInputValue());

      // Handle Modes
      if (mode === 'same_cust') {
        // Clear items, keep customer
        setMachineName('');
        setOrderItems([{ id: crypto.randomUUID(), variant: '', note: '', quantity: 1, isEco: false }]);
        setUploadedImage(null);
        setAiVariantDetails({});
      } else if (mode === 'same_item') {
        // Keep items, clear customer
        setCustomerName('');
      } else if (mode === 'same_both') {
        // Keep all - just stay here
      } else {
        // New - clear all
        setCustomerName('');
        setMachineName('');
        setOrderItems([{ id: crypto.randomUUID(), variant: '', note: '', quantity: 1, isEco: false }]);
        setUploadedImage(null);
        setAiVariantDetails({});
        setActiveTab('create');
      }
    } catch (err: any) {
      console.error(err);
      showToast(`新增失敗：${getActionableErrorMessage(err)}`, 'error');
      try {
        handleLocalDataError(err, OperationType.WRITE, 'orders_submit');
      } catch {
        // handleLocalDataError 會拋出錯誤給全域監聽；這裡保留 toast，不讓提交事件再次崩潰。
      }
    }
  };

  const customerSuggestions = getCustomerNameSuggestions(customers);
  const machineSuggestions = Array.from(new Set([
    ...machines.map(m => m.name),
    ...orders.flatMap(o => o.items.map(i => i.machineName))
  ]));
  const latestOrder = [...orders].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())[0];
  const latestMachineName = latestOrder?.items?.[latestOrder.items.length - 1]?.machineName || '';
  const quickMachines = Array.from(
    orders.flatMap(order => order.items).reduce((map, item) => {
      map.set(item.machineName, (map.get(item.machineName) || 0) + item.quantity);
      return map;
    }, new Map<string, number>())
  )
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([name]) => name);
  const adjustCallTimeMinutes = (minutes: number) => {
    const base = callTime ? new Date(callTime) : new Date();
    if (Number.isNaN(base.getTime())) {
      setCallTime(getCurrentDateTimeInputValue());
      return;
    }
    base.setMinutes(base.getMinutes() + minutes);
    setCallTime(toDateTimeInputValue(base.toISOString()));
  };
  
  const selectedMachine = machines.find(m => m.name === machineName);
  const variantSuggestions = selectedMachine 
    ? Array.from(new Set([
        ...(selectedMachine.variants || []),
        ...orders.flatMap(o => o.items).filter(i => i.machineName === machineName).map(i => i.variant).filter(Boolean)
      ]))
    : Array.from(new Set(
        orders
          .flatMap(o => o.items)
          .filter(i => i.machineName === machineName)
          .map(i => i.variant || '')
      )).filter(v => v && !v.includes('(環保)'));

  return (
    <div className="space-y-6 pb-24">
      <div className="bg-card-white p-6 rounded-3xl card-shadow">
        <h3 className="text-sm font-bold text-ink/40 uppercase tracking-widest mb-4">輸入顧客名稱</h3>
        <SuggestiveInput 
          value={customerName}
          onChange={(value) => setCustomerName(sanitizeCustomerNameInput(value))}
          placeholder="輸入或選擇顧客名稱..."
          suggestions={customerSuggestions}
        />
        <div className="mt-3 flex flex-wrap gap-2">
          {latestOrder?.customerName && (
            <button
              onClick={() => setCustomerName(sanitizeCustomerNameInput(latestOrder.customerName))}
              className="rounded-xl bg-background px-3 py-2 text-xs font-bold text-ink/60"
            >
              上一位：{latestOrder.customerName}
            </button>
          )}
          <button
            onClick={() => setCustomerName('')}
            className="rounded-xl bg-background px-3 py-2 text-xs font-bold text-ink/40"
          >
            清空顧客
          </button>
        </div>
        <div className="mt-4">
          <label className="text-xs font-bold text-ink/40 block mb-2">喊單時間</label>
          <input
            type="datetime-local"
            value={callTime}
            onChange={(e) => setCallTime(e.target.value)}
            className="w-full px-4 py-3 bg-background rounded-xl border-none text-ink outline-none focus:ring-2 focus:ring-primary-blue"
          />
          <div className="mt-2 flex flex-wrap gap-2">
            <button onClick={() => setCallTime(getCurrentDateTimeInputValue())} className="rounded-lg bg-background px-3 py-1.5 text-[10px] font-bold text-ink/50">現在</button>
            <button onClick={() => adjustCallTimeMinutes(1)} className="rounded-lg bg-background px-3 py-1.5 text-[10px] font-bold text-ink/50">+1 分</button>
            <button onClick={() => adjustCallTimeMinutes(5)} className="rounded-lg bg-background px-3 py-1.5 text-[10px] font-bold text-ink/50">+5 分</button>
            <button onClick={() => adjustCallTimeMinutes(-1)} className="rounded-lg bg-background px-3 py-1.5 text-[10px] font-bold text-ink/50">-1 分</button>
          </div>
          <p className="text-[10px] text-ink/30 mt-2">預設當下時間；新增成功後會自動更新為新的當下時間。</p>
        </div>
      </div>

      <div className="bg-card-white p-6 rounded-3xl card-shadow">
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-4">
            <div className="w-12 h-12 bg-background rounded-2xl flex items-center justify-center overflow-hidden flex-shrink-0 shadow-sm">
              <Package className="w-6 h-6 text-ink/20" />
            </div>
            <h3 className="text-sm font-bold text-ink/40 uppercase tracking-widest">機台與款式</h3>
          </div>
          <div>
            <input 
              type="file" 
              accept="image/*" 
              className="hidden" 
              ref={fileInputRef}
              onChange={handleImageUpload}
            />
            <div className="flex flex-col items-end gap-1">
              <button 
                onClick={() => fileInputRef.current?.click()}
                disabled={isAnalyzing}
                className="px-4 py-2 bg-primary-blue/10 text-primary-blue rounded-xl text-sm font-bold flex items-center gap-2 hover:bg-primary-blue/20 transition-colors disabled:opacity-50"
              >
                {isAnalyzing ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
                {isAnalyzing ? '分析中...' : '圖片辨識'}
              </button>
              <span className="text-[10px] text-ink/30 font-bold">支援 Ctrl+V 貼上圖片</span>
            </div>
          </div>
        </div>

        {uploadedImage && (
          <div className="mb-6 relative group cursor-pointer" onClick={() => setIsFullscreenImage(true)}>
            <div className="w-full h-80 sm:h-96 rounded-2xl overflow-hidden bg-background border border-divider relative">
              <img src={uploadedImage || undefined} alt="Uploaded" className="w-full h-full object-contain" referrerPolicy="no-referrer" />
              <div className="absolute inset-0 bg-black/0 group-hover:bg-black/10 transition-colors flex items-center justify-center">
                <span className="bg-black/50 text-white px-3 py-1 rounded-full text-xs opacity-0 group-hover:opacity-100 transition-opacity">點擊放大</span>
              </div>
            </div>
            <button 
              onClick={(e) => {
                e.stopPropagation();
                setUploadedImage(null);
                setAiVariantDetails({});
                setAiCandidate(null);
              }}
              className="absolute top-2 right-2 p-2 bg-white/80 hover:bg-white rounded-full shadow-sm text-red-500 opacity-0 group-hover:opacity-100 transition-opacity"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          </div>
        )}

        {aiCandidate && (
          <div className="mb-6 rounded-3xl border border-primary-blue/20 bg-primary-blue/5 p-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div className="min-w-0">
                <p className="text-xs font-bold text-primary-blue">AI 候選確認</p>
                <h4 className="mt-1 break-words text-lg font-bold text-ink">
                  {aiCandidate.existingMachine ? `疑似既有機台：${aiCandidate.existingMachine.name}` : aiCandidate.machineName || '未命名機台'}
                </h4>
                <p className="mt-1 text-xs font-medium text-ink/50">
                  {aiCandidate.similarity ? `圖片相似度 ${aiCandidate.similarity}%；` : ''}
                  價格 ¥{aiCandidate.price || price}；款式 {aiCandidate.variants.length} 筆。套用後才會進入目前表單，儲存前仍可修改。
                </p>
              </div>
              <div className="flex gap-2">
                <button
                  onClick={() => setAiCandidate(null)}
                  className="rounded-xl bg-card-white px-4 py-2 text-xs font-bold text-ink/60"
                >
                  不採用
                </button>
                <button
                  onClick={() => applyAiCandidate()}
                  className="rounded-xl bg-primary-blue px-4 py-2 text-xs font-bold text-white"
                >
                  套用候選
                </button>
              </div>
            </div>
            {aiCandidate.existingMachine?.imageUrl && (
              <div className="mt-3 overflow-hidden rounded-2xl bg-card-white">
                <img src={aiCandidate.existingMachine.imageUrl || undefined} alt="既有機台圖片" className="h-40 w-full object-contain" referrerPolicy="no-referrer" />
              </div>
            )}
            <div className="mt-3 grid gap-2">
              {aiCandidate.variants.map(variant => {
                const detail = aiCandidate.variantDetails[variant];
                return (
                  <div key={variant} className="rounded-2xl bg-card-white p-3 text-xs">
                    <p className="font-bold text-ink">{variant}</p>
                    <p className="mt-1 text-ink/50">
                      {[
                        detail?.originalName ? `原文：${detail.originalName}` : '',
                        detail?.feature ? `特徵：${detail.feature}` : '',
                        detail?.aliases?.length ? `別名：${detail.aliases.join('、')}` : ''
                      ].filter(Boolean).join(' / ') || '尚無結構化補充'}
                    </p>
                  </div>
                );
              })}
            </div>
            {aiCandidate.factCheckNotes && (
              <p className="mt-3 rounded-2xl bg-card-white p-3 text-xs font-medium leading-relaxed text-ink/55">
                {aiCandidate.factCheckNotes}
              </p>
            )}
            {aiCandidate.sources && aiCandidate.sources.length > 0 && (
              <div className="mt-3 flex flex-wrap gap-2">
                {aiCandidate.sources.map(source => (
                  <a key={source} href={source} target="_blank" rel="noreferrer" className="rounded-lg bg-card-white px-2 py-1 text-[10px] font-bold text-primary-blue">
                    來源
                  </a>
                ))}
              </div>
            )}
          </div>
        )}

        <div className="grid grid-cols-1 gap-4 mb-4">
          <SuggestiveInput 
            value={machineName}
            onChange={(value) => {
              setMachineName(value);
              const selected = machines.find(m => m.name === value);
              if (selected) {
                setAiVariantDetails(normalizeVariantDetails(selected.variants || [], selected.variantDetails));
              }
            }}
            placeholder="輸入機台名稱 (例: 吉伊卡哇)"
            suggestions={machineSuggestions}
          />
          <div className="flex flex-wrap gap-2">
            {latestMachineName && (
              <button
                onClick={() => setMachineName(latestMachineName)}
                className="rounded-xl bg-background px-3 py-2 text-xs font-bold text-ink/60"
              >
                上一台：{latestMachineName}
              </button>
            )}
            {quickMachines.map(name => (
              <button
                key={name}
                onClick={() => setMachineName(name)}
                className="rounded-xl bg-primary-blue/10 px-3 py-2 text-xs font-bold text-primary-blue"
              >
                {name}
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-4 mb-6">
          {orderItems.map((item, index) => (
            <div key={item.id} className="flex flex-col gap-3 p-4 bg-background rounded-2xl">
              <div className="flex items-center justify-between">
                <h4 className="text-xs font-bold text-ink/40">款式 {index + 1}</h4>
                {orderItems.length > 1 && (
                  <button onClick={() => setOrderItems(orderItems.filter(i => i.id !== item.id))} className="text-red-400 hover:text-red-500 p-1">
                    <Trash2 className="w-4 h-4" />
                  </button>
                )}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="relative">
                  <SuggestiveInput 
                    value={item.variant}
                    onChange={(v) => {
                      const newItems = [...orderItems];
                      newItems[index].variant = v;
                      setOrderItems(newItems);
                    }}
                    placeholder="輸入款式 (選填)"
                    suggestions={variantSuggestions}
                  />
                </div>
                <input
                  value={item.note}
                  onChange={(e) => {
                    const newItems = [...orderItems];
                    newItems[index].note = e.target.value;
                    setOrderItems(newItems);
                  }}
                  placeholder="備註，例如：缺件、保留、特殊狀況"
                  className="w-full px-4 py-4 bg-card-white rounded-2xl border-none focus:ring-2 focus:ring-primary-blue"
                />
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-4">
                    <button onClick={() => {
                      const newItems = [...orderItems];
                      newItems[index].quantity = Math.max(0, newItems[index].quantity - 1);
                      setOrderItems(newItems);
                    }} className="w-10 h-10 bg-card-white rounded-full flex items-center justify-center shadow-sm">-</button>
                    <span className="text-xl font-bold w-8 text-center">{item.quantity}</span>
                    <button onClick={() => {
                      const newItems = [...orderItems];
                      newItems[index].quantity++;
                      setOrderItems(newItems);
                    }} className="w-10 h-10 bg-card-white rounded-full flex items-center justify-center shadow-sm">+</button>
                  </div>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input 
                      type="checkbox" 
                      checked={item.isEco} 
                      onChange={(e) => {
                        const newItems = [...orderItems];
                        newItems[index].isEco = e.target.checked;
                        setOrderItems(newItems);
                      }}
                      className="w-4 h-4 rounded text-primary-blue focus:ring-primary-blue"
                    />
                    <span className="text-xs font-bold text-ink/60">環保費 (+$10)</span>
                  </label>
                </div>
              </div>
            </div>
          ))}
          <button 
            onClick={() => setOrderItems([...orderItems, { id: crypto.randomUUID(), variant: '', note: '', quantity: 1, isEco: false }])}
            className="w-full py-3 border-2 border-dashed border-ink/20 text-ink/40 rounded-2xl font-bold text-sm hover:bg-ink/5 transition-colors flex items-center justify-center gap-2"
          >
            <Plus className="w-4 h-4" /> 新增款式
          </button>
        </div>

        {Object.keys(aiVariantDetails).length > 0 && (
          <div className="mb-6 rounded-2xl bg-primary-blue/5 p-4">
            <div className="mb-3 flex items-center justify-between gap-3">
              <p className="text-xs font-bold text-primary-blue">AI 已填入款式辨識資料</p>
              <p className="text-[10px] font-bold text-ink/35">儲存後可到機台編輯修改</p>
            </div>
            <div className="space-y-2">
              {Array.from(new Set(orderItems.map(item => item.variant.trim()).filter(Boolean)))
                .map(variant => {
                  const detail = aiVariantDetails[variant];
                  if (!detail) return null;
                  return (
                    <div key={variant} className="rounded-xl bg-card-white p-3 text-xs">
                      <p className="font-bold text-ink">{variant}</p>
                      <p className="mt-1 text-ink/50">
                        {[
                          detail.originalName ? `原文：${detail.originalName}` : '',
                          detail.feature ? `特徵：${detail.feature}` : '',
                          detail.aliases?.length ? `別名：${detail.aliases.join('、')}` : ''
                        ].filter(Boolean).join(' / ') || '已建立預設辨識資料'}
                      </p>
                    </div>
                  );
                })}
            </div>
          </div>
        )}
        
        <div className="flex flex-wrap gap-2 mb-6">
          {Object.keys(settings?.priceMap || DEFAULT_PRICE_MAP).map(p => parseInt(p)).sort((a, b) => a - b).map(p => (
            <button
              key={p}
              onClick={() => setPrice(p)}
              className={cn(
                "px-4 py-3 rounded-xl text-sm font-bold transition-all min-w-[80px]",
                price === p ? "bg-ink text-white shadow-md" : "bg-background text-ink"
              )}
            >
              ¥{p}
            </button>
          ))}
        </div>

        <div className="flex items-center justify-between bg-background p-4 rounded-2xl mb-6">
          <div className="flex flex-col gap-2">
            <p className="text-sm font-bold text-ink/60">訂單總計</p>
            <p className="text-xs text-ink/40">共 {orderItems.reduce((sum, item) => sum + item.quantity, 0)} 項商品</p>
          </div>
          <div className="text-right">
            <p className="text-xs text-ink/50 font-bold">單價基準</p>
            <p className="text-xl font-bold text-ink">
              NT${settings?.priceMap?.[price] || DEFAULT_PRICE_MAP[price] || 0}
            </p>
            <p className="text-[10px] text-ink/30">總計: NT${
              orderItems.reduce((sum, item) => sum + ((settings?.priceMap?.[price] || DEFAULT_PRICE_MAP[price] || 0) + (item.isEco ? 10 : 0)) * item.quantity, 0)
            }</p>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <button 
            onClick={() => submitOrder('same_cust')}
            className="p-4 bg-orange-500 text-white rounded-2xl text-center transition-all active:scale-95 shadow-lg shadow-orange-500/20"
          >
            <p className="font-bold text-sm">同客續加</p>
            <p className="text-[10px] opacity-80">(清商品/留顧客)</p>
          </button>
          <button 
            onClick={() => submitOrder('same_item')}
            className="p-4 bg-stone-500 text-white rounded-2xl text-center transition-all active:scale-95 shadow-lg shadow-stone-500/20"
          >
            <p className="font-bold text-sm">同品換客</p>
            <p className="text-[10px] opacity-80">(留商品/清顧客)</p>
          </button>
          <button 
            onClick={() => submitOrder('same_both')}
            className="p-4 bg-green-500 text-white rounded-2xl text-center transition-all active:scale-95 shadow-lg shadow-green-500/20"
          >
            <p className="font-bold text-sm">同品同客</p>
            <p className="text-[10px] opacity-80">(全留/方便換款)</p>
          </button>
          <button 
            onClick={() => submitOrder('new')}
            className="p-4 bg-blue-500 text-white rounded-2xl text-center transition-all active:scale-95 shadow-lg shadow-blue-500/20"
          >
            <p className="font-bold text-sm">全新加單</p>
            <p className="text-[10px] opacity-80">(清空全部/留在首頁)</p>
          </button>
        </div>
      </div>
      <AnimatePresence>
        {isFullscreenImage && uploadedImage && (
          <div 
            className="fixed inset-0 z-[100] bg-black/90 flex items-center justify-center p-4 cursor-pointer"
            onClick={() => setIsFullscreenImage(false)}
          >
            <motion.img 
              initial={{ scale: 0.9, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.9, opacity: 0 }}
              src={uploadedImage || undefined} 
              alt="Fullscreen" 
              className="max-w-full max-h-full object-contain rounded-lg"
              referrerPolicy="no-referrer"
            />
          </div>
        )}
      </AnimatePresence>
    </div>
  );
};


