import localforage from 'localforage';

localforage.config({ name: 'CuiboGasha_DB' });

type DocData = Record<string, unknown>;
type CollectionState = Record<string, DocData>;
type DbState = Record<string, CollectionState>;

interface RefObject {
  type: 'collection' | 'doc' | 'query';
  path: string;
  id?: string;
  orderByField?: string;
  orderByDir?: 'asc' | 'desc';
}

interface DocSnapshot {
  id: string;
  ref: RefObject;
  data: () => DocData | undefined;
  exists: () => boolean;
}

interface DocRef {
  id: string;
  ref: RefObject;
  data: () => DocData;
  exists: () => boolean;
}

interface CollectionSnapshot {
  docs: DocRef[];
}

type SnapshotCallback = (snapshot: CollectionSnapshot | DocSnapshot) => void;

interface ListenerEntry {
  callback: SnapshotCallback;
  ref?: RefObject;
}

interface BatchOperation {
  type: 'set' | 'update' | 'delete';
  ref: RefObject;
  data?: DocData;
  options?: { merge?: boolean };
}

interface IncrementValue {
  _isIncrement: true;
  val: number;
}

const dbState: DbState = {};
const listeners: Record<string, ListenerEntry[]> = {};

function collectionName(path: string) {
  const parts = path.split('/').filter(Boolean);
  return parts[parts.length - 1] || path;
}

function sanitizeDoc(path: string, data: DocData): DocData {
  if (!data || typeof data !== 'object') return {};

  // 此函式保留原本 Firestore 模擬層的寬鬆清洗邏輯，只把外部簽名收斂為 DocData。
  const next = { ...data } as Record<string, any>;
  const now = new Date().toISOString();
  const name = collectionName(path);

  if (name === 'customers') {
    next.name = typeof next.name === 'string' ? next.name : '';
    next.aliases = Array.isArray(next.aliases)
      ? Array.from(new Set(next.aliases.filter((alias: unknown) => typeof alias === 'string').map((alias: string) => alias.trim()).filter(Boolean)))
      : [];
    next.tags = Array.isArray(next.tags)
      ? Array.from(new Set(
          next.tags
            .filter((tag: unknown) => typeof tag === 'string' && (tag as string).trim())
            .map((tag: unknown) => (tag as string).trim())
        ))
      : [];
    next.totalSpent = Number(next.totalSpent) || 0;
    next.totalItems = Number(next.totalItems) || 0;
    next.createdAt = typeof next.createdAt === 'string' ? next.createdAt : now;
    next.lastOrderAt = typeof next.lastOrderAt === 'string' ? next.lastOrderAt : now;
  }

  if (name === 'orders') {
    next.customerId = typeof next.customerId === 'string' ? next.customerId : '';
    next.customerName = typeof next.customerName === 'string' ? next.customerName : '';
    next.items = Array.isArray(next.items) ? next.items.map((item: any) => {
      const price = Number(item?.price) || 0;
      const quantity = Number(item?.quantity) || 0;
      return {
        ...item,
        id: item?.id || crypto.randomUUID(),
        machineName: typeof item?.machineName === 'string' ? item.machineName : '',
        price,
        quantity,
        subtotal: Number(item?.subtotal) || price * quantity,
        createdAt: typeof item?.createdAt === 'string' ? item.createdAt : now,
        updatedAt: typeof item?.updatedAt === 'string' ? item.updatedAt : undefined,
        callTime: typeof item?.callTime === 'string' ? item.callTime : undefined,
        releaseAt: typeof item?.releaseAt === 'string' ? item.releaseAt : undefined,
        transferAt: typeof item?.transferAt === 'string' ? item.transferAt : undefined,
        exchangeAt: typeof item?.exchangeAt === 'string' ? item.exchangeAt : undefined,
        sourceCustomerId: typeof item?.sourceCustomerId === 'string' ? item.sourceCustomerId : undefined,
        sourceCustomerName: typeof item?.sourceCustomerName === 'string' ? item.sourceCustomerName : undefined,
        targetCustomerId: typeof item?.targetCustomerId === 'string' ? item.targetCustomerId : undefined,
        targetCustomerName: typeof item?.targetCustomerName === 'string' ? item.targetCustomerName : undefined,
        isReleased: Boolean(item?.isReleased),
        releaseQuantity: Number(item?.releaseQuantity) || 0,
        isChecked: Boolean(item?.isChecked),
        operationChecks: item?.operationChecks && typeof item.operationChecks === 'object' && !Array.isArray(item.operationChecks)
          ? {
              release: Boolean(item.operationChecks.release),
              transfer: Boolean(item.operationChecks.transfer),
              exchange: Boolean(item.operationChecks.exchange)
            }
          : {}
      };
    }) : [];
    next.totalAmount = Number(next.totalAmount) || next.items.reduce((sum: number, item: any) => sum + (Number(item.subtotal) || 0), 0);
    next.status = ['pending', 'completed', 'cancelled'].includes(next.status) ? next.status : 'pending';
    next.createdAt = typeof next.createdAt === 'string' ? next.createdAt : now;
    next.updatedAt = typeof next.updatedAt === 'string' ? next.updatedAt : now;
  }

  if (name === 'machines') {
    next.name = typeof next.name === 'string' ? next.name : '';
    next.defaultPrice = Number(next.defaultPrice) || 0;
    next.variants = Array.isArray(next.variants)
      ? Array.from(new Set(next.variants.filter((variant: unknown) => typeof variant === 'string').map((variant: string) => variant.trim()).filter(Boolean)))
      : [];
    const rawVariantDetails = next.variantDetails && typeof next.variantDetails === 'object' && !Array.isArray(next.variantDetails)
      ? next.variantDetails
      : {};
    next.variantDetails = next.variants.reduce((acc: Record<string, any>, variant: string) => {
      const raw = rawVariantDetails[variant] && typeof rawVariantDetails[variant] === 'object' && !Array.isArray(rawVariantDetails[variant])
        ? rawVariantDetails[variant]
        : {};
      acc[variant] = {
        name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : variant,
        originalName: typeof raw.originalName === 'string' && raw.originalName.trim() ? raw.originalName.trim() : undefined,
        feature: typeof raw.feature === 'string' && raw.feature.trim() ? raw.feature.trim() : undefined,
        aliases: Array.isArray(raw.aliases)
          ? Array.from(new Set(raw.aliases.filter((alias: unknown) => typeof alias === 'string').map((alias: string) => alias.trim()).filter(Boolean)))
          : [],
        active: raw.active === false ? false : true
      };
      return acc;
    }, {});
    next.createdAt = typeof next.createdAt === 'string' ? next.createdAt : now;
    next.updatedAt = typeof next.updatedAt === 'string' ? next.updatedAt : now;
  }

  if (name === 'releases') {
    next.orderId = typeof next.orderId === 'string' ? next.orderId : '';
    next.itemId = typeof next.itemId === 'string' ? next.itemId : '';
    next.customerName = typeof next.customerName === 'string' ? next.customerName : '';
    next.machineName = typeof next.machineName === 'string' ? next.machineName : '';
    next.quantity = Number(next.quantity) || 0;
    next.price = Number(next.price) || 0;
    next.status = ['pending', 'completed', 'cancelled'].includes(next.status) ? next.status : 'pending';
    next.createdAt = typeof next.createdAt === 'string' ? next.createdAt : now;
    next.releaseAt = typeof next.releaseAt === 'string' ? next.releaseAt : next.createdAt;
    next.transferredAt = typeof next.transferredAt === 'string' ? next.transferredAt : undefined;
    next.transferTargetCustomerId = typeof next.transferTargetCustomerId === 'string' ? next.transferTargetCustomerId : undefined;
    next.transferTargetCustomerName = typeof next.transferTargetCustomerName === 'string' ? next.transferTargetCustomerName : undefined;
    next.rawIds = Array.isArray(next.rawIds) ? next.rawIds.filter((id: unknown) => typeof id === 'string') : undefined;
  }

  if (name === 'settings') {
    next.notificationTemplate = typeof next.notificationTemplate === 'string' ? next.notificationTemplate : '';
    next.priceMap = next.priceMap && typeof next.priceMap === 'object' && !Array.isArray(next.priceMap) ? next.priceMap : {};
    next.lastBackupAt = typeof next.lastBackupAt === 'string' ? next.lastBackupAt : now;
    next.lastDriveBackupAt = typeof next.lastDriveBackupAt === 'string' ? next.lastDriveBackupAt : undefined;
    next.ocrModel = typeof next.ocrModel === 'string' && next.ocrModel ? next.ocrModel : 'gemini-2.5-flash';
  }

  if (name === 'operationLogs') {
    next.action = typeof next.action === 'string' ? next.action : 'unknown';
    next.targetType = typeof next.targetType === 'string' ? next.targetType : 'system';
    next.targetName = typeof next.targetName === 'string' ? next.targetName : undefined;
    next.message = typeof next.message === 'string' ? next.message : '';
    next.details = next.details && typeof next.details === 'object' && !Array.isArray(next.details) ? next.details : undefined;
    const rootQuantity = Number(next.quantity);
    const detailQuantity = Number((next.details as Record<string, unknown> | undefined)?.quantity);
    next.quantity = Number.isFinite(rootQuantity)
      ? rootQuantity
      : (Number.isFinite(detailQuantity) ? detailQuantity : undefined);
    next.createdAt = typeof next.createdAt === 'string' ? next.createdAt : now;
  }

  return next;
}

function sanitizeCollection(path: string) {
  if (!dbState[path]) return;
  for (const id of Object.keys(dbState[path])) {
    dbState[path][id] = sanitizeDoc(path, dbState[path][id]);
  }
}

async function loadCollection(path: string) {
  if (!dbState[path]) {
    const data = await localforage.getItem<CollectionState>(path) || {};
    dbState[path] = data;
    sanitizeCollection(path);
  }
}

async function saveCollection(path: string) {
  await localforage.setItem(path, dbState[path]);
  notifyListeners(path);
}

function resolveIncrementFields(path: string, id: string, data: DocData): DocData {
  const resolvedData: DocData = { ...data };
  for (const key in resolvedData) {
    const val = resolvedData[key] as IncrementValue | unknown;
    if (val && typeof val === 'object' && (val as IncrementValue)._isIncrement) {
      const current = (dbState[path]?.[id]?.[key] as any) || 0;
      resolvedData[key] = current + (val as IncrementValue).val;
    }
  }
  return resolvedData;
}

function getSortedCollectionEntries(path: string, ref?: RefObject) {
  const entries = Object.entries(dbState[path] || {});
  if (ref?.orderByField) {
    entries.sort((a, b) => {
      const va = (a[1] as Record<string, any>)?.[ref.orderByField as string] || 0;
      const vb = (b[1] as Record<string, any>)?.[ref.orderByField as string] || 0;
      if (ref.orderByDir === 'desc') return va < vb ? 1 : -1;
      return va > vb ? 1 : -1;
    });
  }
  return entries;
}

function getCollectionDocs(path: string, ref?: RefObject): DocRef[] {
  return getSortedCollectionEntries(path, ref).map(([id, data]) => ({
    id,
    ref: { type: 'doc', path, id },
    data: () => data,
    exists: () => true
  }));
}

function notifyListeners(path: string) {
  // Collection listeners
  if (listeners[path]) {
    listeners[path].forEach(listener => listener.callback({ docs: getCollectionDocs(path, listener.ref) }));
  }

  // Doc listeners
  if (dbState[path]) {
    Object.keys(dbState[path]).forEach(id => {
      const docPath = `${path}/${id}`;
      if (listeners[docPath]) {
        listeners[docPath].forEach(listener => listener.callback({
          id,
          ref: { type: 'doc', path, id },
          data: () => dbState[path][id],
          exists: () => !!dbState[path][id]
        }));
      }
    });
  }
}

export const collection: (db: unknown, path: string) => RefObject = (_db, path) => ({ type: 'collection', path });

export const doc: (db: unknown, path: string | RefObject, id?: string) => RefObject = (_db, path, id) => {
  if (typeof path === 'object' && path.type === 'collection') {
    return { type: 'doc', path: path.path, id: id || crypto.randomUUID() };
  }

  if (typeof path !== 'string') {
    return { type: 'doc', path: path.path, id: id || path.id || crypto.randomUUID() };
  }

  if (id) {
    return { type: 'doc', path, id };
  }

  let finalPath = path;
  let finalId: string = crypto.randomUUID();
  if (path.includes('/')) {
    const parts = path.split('/');
    finalId = parts.pop() || crypto.randomUUID();
    finalPath = parts.join('/');
  }
  return { type: 'doc', path: finalPath, id: finalId };
};

export const onSnapshot: (ref: RefObject, onNext: SnapshotCallback, onError?: (error: Error) => void) => () => void = (ref, onNext, _onError) => {
  const isCol = ref.type === 'collection' || ref.type === 'query';
  const path = ref.path;
  const listenPath = isCol ? path : `${path}/${ref.id}`;

  if (!listeners[listenPath]) listeners[listenPath] = [];
  listeners[listenPath].push({ callback: onNext, ref });

  // Initial load
  loadCollection(path).then(() => {
    if (isCol) {
      onNext({ docs: getCollectionDocs(path, ref) });
    } else {
      const data = dbState[path]?.[ref.id as string];
      onNext({
        id: ref.id as string,
        ref: { type: 'doc', path: ref.path, id: ref.id },
        data: () => data,
        exists: () => !!data
      });
    }
  });

  return () => {
    listeners[listenPath] = listeners[listenPath].filter(listener => listener.callback !== onNext);
  };
};

export const setDoc: (ref: RefObject, data: DocData, options?: { merge?: boolean }) => Promise<void> = async (ref, data, options) => {
  await loadCollection(ref.path);
  const resolvedData = resolveIncrementFields(ref.path, ref.id as string, data);
  if (options && options.merge) {
    dbState[ref.path][ref.id as string] = sanitizeDoc(ref.path, { ...dbState[ref.path][ref.id as string], ...resolvedData });
  } else {
    dbState[ref.path][ref.id as string] = sanitizeDoc(ref.path, resolvedData);
  }
  await saveCollection(ref.path);
};

export const updateDoc: (ref: RefObject, data: DocData) => Promise<void> = async (ref, data) => {
  await loadCollection(ref.path);
  const resolvedData = resolveIncrementFields(ref.path, ref.id as string, data);
  dbState[ref.path][ref.id as string] = sanitizeDoc(ref.path, { ...dbState[ref.path][ref.id as string], ...resolvedData });
  await saveCollection(ref.path);
};

export const deleteDoc: (ref: RefObject) => Promise<void> = async (ref) => {
  await loadCollection(ref.path);
  if (dbState[ref.path] && dbState[ref.path][ref.id as string]) {
    delete dbState[ref.path][ref.id as string];
    await saveCollection(ref.path);
  }
};

export const getDoc: (ref: RefObject) => Promise<DocSnapshot> = async (ref) => {
  await loadCollection(ref.path);
  const data = dbState[ref.path]?.[ref.id as string];
  return {
    id: ref.id as string,
    ref: { type: 'doc', path: ref.path, id: ref.id },
    data: () => data,
    exists: () => !!data
  };
};

export const getDocs: (ref: RefObject) => Promise<{ docs: DocRef[] }> = async (ref) => {
  await loadCollection(ref.path);
  const docs = Object.entries(dbState[ref.path] || {}).map(([id, data]) => ({
    id,
    ref: { type: 'doc' as const, path: ref.path, id },
    data: () => data,
    exists: () => true
  }));
  return { docs };
};

const yieldToBrowser = () => new Promise<void>(resolve => setTimeout(resolve, 0));

export const replaceCollection: (path: string, items: Array<{ id: string } & DocData>) => Promise<void> = async (path, items) => {
  const next: CollectionState = {};
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    if (!item?.id) continue;
    const { id, ...rest } = item;
    next[id] = sanitizeDoc(path, rest);
    if (index > 0 && index % 25 === 0) {
      await yieldToBrowser();
    }
  }
  dbState[path] = next;
  await saveCollection(path);
};

export const query: (colRef: RefObject, ...ops: RefObject[]) => RefObject = (colRef, ...ops) => {
  const q: RefObject = { ...colRef, type: 'query' };
  for (const op of ops) {
    const opLike = op as unknown as { type?: string; field?: string; dir?: 'asc' | 'desc' };
    if (opLike.type === 'orderBy') {
      q.orderByField = opLike.field;
      q.orderByDir = opLike.dir;
    }
  }
  return q;
};

export const orderBy: (field: string, dir?: string) => RefObject = (field, dir = 'asc') => ({
  type: 'orderBy',
  field,
  dir
} as unknown as RefObject);

export const serverTimestamp = () => new Date().toISOString();

export const increment: (val: number) => IncrementValue = (val) => ({ _isIncrement: true, val });

export const enableNetwork = async () => {};
export const disableNetwork = async () => {};
export const waitForPendingWrites = async () => {};
export const getDocFromServer = getDoc;

export const writeBatch: (db: unknown) => {
  set: (ref: RefObject, data: DocData, options?: { merge?: boolean }) => void;
  update: (ref: RefObject, data: DocData) => void;
  delete: (ref: RefObject) => void;
  commit: () => Promise<void>;
} = (_db) => {
  const operations: BatchOperation[] = [];
  return {
    set: (ref, data, options) => {
      operations.push({ type: 'set', ref, data, options });
    },
    update: (ref, data) => {
      operations.push({ type: 'update', ref, data });
    },
    delete: (ref) => {
      operations.push({ type: 'delete', ref });
    },
    commit: async () => {
      const changedPaths = new Set<string>();

      for (const op of operations) {
        await loadCollection(op.ref.path);

        if (op.type === 'set') {
          const resolvedData = resolveIncrementFields(op.ref.path, op.ref.id as string, op.data as DocData);
          if (op.options && op.options.merge) {
            dbState[op.ref.path][op.ref.id as string] = sanitizeDoc(op.ref.path, {
              ...dbState[op.ref.path][op.ref.id as string],
              ...resolvedData
            });
          } else {
            dbState[op.ref.path][op.ref.id as string] = sanitizeDoc(op.ref.path, resolvedData);
          }
        }

        if (op.type === 'update') {
          const resolvedData = resolveIncrementFields(op.ref.path, op.ref.id as string, op.data as DocData);
          dbState[op.ref.path][op.ref.id as string] = sanitizeDoc(op.ref.path, {
            ...dbState[op.ref.path][op.ref.id as string],
            ...resolvedData
          });
        }

        if (op.type === 'delete' && dbState[op.ref.path]?.[op.ref.id as string]) {
          delete dbState[op.ref.path][op.ref.id as string];
        }

        changedPaths.add(op.ref.path);
      }

      for (const path of changedPaths) {
        await saveCollection(path);
      }
    }
  };
};
