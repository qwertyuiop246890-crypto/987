import { DEFAULT_NOTIFICATION_TEMPLATE, DEFAULT_PRICE_MAP } from '../constants';
import { Customer, Machine, MachineVariantDetail, OperationLog, Order, OrderItem, Release, SystemSettings } from '../types';

export const optionalIsoString = (value: unknown) => typeof value === 'string' && value ? value : undefined;

export const optionalText = (value: unknown) => typeof value === 'string' && value.trim() ? value.trim() : undefined;

export const normalizeOrderItem = (item: any): OrderItem => {
  const price = Number(item?.price) || 0;
  const quantity = Number(item?.quantity) || 0;
  return {
    ...item,
    id: item?.id || crypto.randomUUID(),
    machineName: typeof item?.machineName === 'string' ? item.machineName : '',
    price,
    quantity,
    note: typeof item?.note === 'string' ? item.note : '',
    subtotal: Number(item?.subtotal) || price * quantity,
    createdAt: typeof item?.createdAt === 'string' ? item.createdAt : new Date().toISOString(),
    callTime: optionalIsoString(item?.callTime),
    releaseAt: optionalIsoString(item?.releaseAt),
    transferAt: optionalIsoString(item?.transferAt),
    exchangeAt: optionalIsoString(item?.exchangeAt),
    sourceCustomerId: optionalIsoString(item?.sourceCustomerId),
    sourceCustomerName: optionalIsoString(item?.sourceCustomerName),
    targetCustomerId: optionalIsoString(item?.targetCustomerId),
    targetCustomerName: optionalIsoString(item?.targetCustomerName),
    updatedAt: optionalIsoString(item?.updatedAt),
    operationChecks: item?.operationChecks && typeof item.operationChecks === 'object' && !Array.isArray(item.operationChecks)
      ? {
          release: Boolean(item.operationChecks.release),
          transfer: Boolean(item.operationChecks.transfer),
          exchange: Boolean(item.operationChecks.exchange)
        }
      : {}
  };
};

export const normalizeCustomerNameKey = (value: string) => value.replace(/\s+/g, '').toLowerCase();

export const normalizeCustomerAliases = (aliases: unknown): string[] => {
  if (!Array.isArray(aliases)) return [];
  return Array.from(new Set(
    aliases
      .filter((alias: unknown) => typeof alias === 'string')
      .map((alias: string) => alias.trim())
      .filter(Boolean)
  ));
};

export const normalizeCustomer = (id: string, data: any): Customer => ({
  id,
  ...data,
  name: typeof data?.name === 'string' ? data.name : '',
  aliases: normalizeCustomerAliases(data?.aliases),
  totalSpent: Number(data?.totalSpent) || 0,
  totalItems: Number(data?.totalItems) || 0,
  createdAt: typeof data?.createdAt === 'string' ? data.createdAt : new Date().toISOString(),
  lastOrderAt: typeof data?.lastOrderAt === 'string' ? data.lastOrderAt : new Date().toISOString()
});

export const normalizeVariantNames = (variants: unknown): string[] => {
  if (!Array.isArray(variants)) return [];
  return Array.from(new Set(
    variants
      .filter((variant: unknown) => typeof variant === 'string')
      .map((variant: string) => variant.trim())
      .filter(Boolean)
  ));
};

export const normalizeVariantKey = (value: string) => value.replace(/\s+/g, '').toLowerCase();

const inferVariantFeatureFromName = (variant: string) => {
  const parts = variant.trim().split(/\s+/).filter(Boolean);
  return parts.length > 1 ? parts.slice(1).join(' ') : undefined;
};

export const normalizeVariantDetails = (variants: string[], rawDetails: any): Record<string, MachineVariantDetail> => {
  const source = rawDetails && typeof rawDetails === 'object' && !Array.isArray(rawDetails) ? rawDetails : {};
  return variants.reduce<Record<string, MachineVariantDetail>>((acc, variant) => {
    const raw = source[variant] && typeof source[variant] === 'object' && !Array.isArray(source[variant])
      ? source[variant]
      : {};
    acc[variant] = {
      name: optionalText(raw.name) || variant,
      originalName: optionalText(raw.originalName),
      feature: optionalText(raw.feature) || inferVariantFeatureFromName(variant),
      aliases: normalizeCustomerAliases(raw.aliases),
      active: raw.active === false ? false : true
    };
    return acc;
  }, {});
};

export const normalizeAiVariantDetails = (variants: string[], rawDetails: any): Record<string, MachineVariantDetail> => {
  const source = Array.isArray(rawDetails)
    ? rawDetails.reduce<Record<string, any>>((acc, item) => {
        const name = optionalText(item?.name) || optionalText(item?.variant) || optionalText(item?.variantName);
        if (name) acc[name] = item;
        return acc;
      }, {})
    : rawDetails;
  return normalizeVariantDetails(variants, source);
};

export const normalizeOrder = (id: string, data: any): Order => {
  const items = Array.isArray(data?.items) ? data.items.map(normalizeOrderItem) : [];
  return {
    id,
    ...data,
    customerId: typeof data?.customerId === 'string' ? data.customerId : '',
    customerName: typeof data?.customerName === 'string' ? data.customerName : '',
    items,
    totalAmount: Number(data?.totalAmount) || items.reduce((sum, item) => sum + item.subtotal, 0),
    status: ['pending', 'completed', 'cancelled'].includes(data?.status) ? data.status : 'pending',
    createdAt: typeof data?.createdAt === 'string' ? data.createdAt : new Date().toISOString(),
    updatedAt: typeof data?.updatedAt === 'string' ? data.updatedAt : new Date().toISOString()
  };
};

export const normalizeMachine = (id: string, data: any): Machine => {
  const variants = normalizeVariantNames(data?.variants);
  return {
    id,
    ...data,
    name: typeof data?.name === 'string' ? data.name : '',
    defaultPrice: Number(data?.defaultPrice) || 0,
    variants,
    variantDetails: normalizeVariantDetails(variants, data?.variantDetails),
    createdAt: typeof data?.createdAt === 'string' ? data.createdAt : new Date().toISOString(),
    updatedAt: typeof data?.updatedAt === 'string' ? data.updatedAt : new Date().toISOString()
  };
};

export const normalizeRelease = (id: string, data: any): Release => ({
  id,
  ...data,
  orderId: typeof data?.orderId === 'string' ? data.orderId : '',
  itemId: typeof data?.itemId === 'string' ? data.itemId : '',
  customerName: typeof data?.customerName === 'string' ? data.customerName : '',
  machineName: typeof data?.machineName === 'string' ? data.machineName : '',
  quantity: Number(data?.quantity) || 0,
  price: Number(data?.price) || 0,
  status: ['pending', 'completed', 'cancelled'].includes(data?.status) ? data.status : 'pending',
  createdAt: typeof data?.createdAt === 'string' ? data.createdAt : new Date().toISOString(),
  releaseAt: optionalIsoString(data?.releaseAt),
  transferredAt: optionalIsoString(data?.transferredAt),
  transferTargetCustomerId: optionalIsoString(data?.transferTargetCustomerId),
  transferTargetCustomerName: optionalIsoString(data?.transferTargetCustomerName)
});

export const normalizeSettings = (id: string, data: any): SystemSettings => ({
  id,
  ...data,
  notificationTemplate: typeof data?.notificationTemplate === 'string' ? data.notificationTemplate : DEFAULT_NOTIFICATION_TEMPLATE,
  priceMap: data?.priceMap && typeof data.priceMap === 'object' && !Array.isArray(data.priceMap) ? data.priceMap : DEFAULT_PRICE_MAP,
  lastBackupAt: typeof data?.lastBackupAt === 'string' ? data.lastBackupAt : undefined,
  lastDriveBackupAt: optionalIsoString(data?.lastDriveBackupAt),
  ocrModel: typeof data?.ocrModel === 'string' && data.ocrModel ? data.ocrModel : 'gemini-2.5-flash'
});

export const normalizeOperationLog = (id: string, data: any): OperationLog => ({
  id,
  action: typeof data?.action === 'string' ? data.action : 'unknown',
  targetType: typeof data?.targetType === 'string' ? data.targetType : 'system',
  targetName: optionalIsoString(data?.targetName),
  message: typeof data?.message === 'string' ? data.message : '',
  quantity: typeof data?.quantity === 'number'
    ? data.quantity
    : (data?.details?.quantity !== undefined && Number.isFinite(Number(data.details.quantity)) ? Number(data.details.quantity) : undefined),
  details: data?.details && typeof data.details === 'object' && !Array.isArray(data.details) ? data.details : undefined,
  createdAt: typeof data?.createdAt === 'string' ? data.createdAt : new Date().toISOString()
});
