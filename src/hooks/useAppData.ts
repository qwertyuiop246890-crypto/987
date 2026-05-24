import { Dispatch, SetStateAction, useEffect, useRef, useState } from 'react';
import { onSnapshot, orderBy, query, setDoc } from '../localDb';
import { col, dbDoc } from '../localData';
import { DEFAULT_NOTIFICATION_TEMPLATE, DEFAULT_PRICE_MAP } from '../constants';
import {
  normalizeCustomer,
  normalizeMachine,
  normalizeOperationLog,
  normalizeOrder,
  normalizeRelease,
  normalizeSettings
} from '../utils/normalize';
import { sortOperationLogsByTimeDesc } from '../utils/dateTime';
import { Customer, Machine, OperationLog, Order, Release, SystemSettings } from '../types';

type UseAppDataResult = {
  customers: Customer[];
  orders: Order[];
  machines: Machine[];
  releases: Release[];
  operationLogs: OperationLog[];
  settings: SystemSettings | null;
  loading: boolean;
  setCustomers: Dispatch<SetStateAction<Customer[]>>;
  setOrders: Dispatch<SetStateAction<Order[]>>;
  setMachines: Dispatch<SetStateAction<Machine[]>>;
  setReleases: Dispatch<SetStateAction<Release[]>>;
  setOperationLogs: Dispatch<SetStateAction<OperationLog[]>>;
  setSettings: Dispatch<SetStateAction<SystemSettings | null>>;
};

const safeDocs = (snapshot: any) => Array.isArray(snapshot?.docs) ? snapshot.docs : [];

const reportSubscriptionError = (collectionName: string, error: unknown) => {
  console.error(`Local data subscription failed: ${collectionName}`, error);
};

/**
 * 集中管理本地資料庫六個集合的即時訂閱。
 */
export const useAppData = (): UseAppDataResult => {
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [machines, setMachines] = useState<Machine[]>([]);
  const [releases, setReleases] = useState<Release[]>([]);
  const [operationLogs, setOperationLogs] = useState<OperationLog[]>([]);
  const [settings, setSettings] = useState<SystemSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const readyRef = useRef({ customers: false, orders: false });

  useEffect(() => {
    const markReady = (name: 'customers' | 'orders') => {
      readyRef.current[name] = true;
      if (readyRef.current.customers && readyRef.current.orders) {
        setLoading(false);
      }
    };

    const unsubCustomers = onSnapshot(query(col('customers'), orderBy('createdAt', 'desc')), (snapshot: any) => {
      setCustomers(safeDocs(snapshot).map((item: any) => normalizeCustomer(item.id, item.data())));
      markReady('customers');
    }, (error: unknown) => reportSubscriptionError('customers', error));

    const unsubOrders = onSnapshot(query(col('orders'), orderBy('createdAt', 'desc')), (snapshot: any) => {
      setOrders(safeDocs(snapshot).map((item: any) => normalizeOrder(item.id, item.data())));
      markReady('orders');
    }, (error: unknown) => reportSubscriptionError('orders', error));

    const unsubMachines = onSnapshot(query(col('machines'), orderBy('name', 'asc')), (snapshot: any) => {
      setMachines(safeDocs(snapshot).map((item: any) => normalizeMachine(item.id, item.data())));
    }, (error: unknown) => reportSubscriptionError('machines', error));

    const unsubReleases = onSnapshot(query(col('releases'), orderBy('createdAt', 'desc')), (snapshot: any) => {
      setReleases(safeDocs(snapshot).map((item: any) => normalizeRelease(item.id, item.data())));
    }, (error: unknown) => reportSubscriptionError('releases', error));

    const unsubOperationLogs = onSnapshot(query(col('operationLogs'), orderBy('createdAt', 'desc')), (snapshot: any) => {
      const logs = safeDocs(snapshot).map((item: any) => normalizeOperationLog(item.id, item.data()));
      setOperationLogs(sortOperationLogsByTimeDesc(logs).slice(0, 500));
    }, (error: unknown) => reportSubscriptionError('operationLogs', error));

    const unsubSettings = onSnapshot(dbDoc('settings', 'global'), (snapshot: any) => {
      if (snapshot.exists()) {
        setSettings(normalizeSettings(snapshot.id, snapshot.data()));
        return;
      }

      const defaultSettings: Omit<SystemSettings, 'id'> = {
        notificationTemplate: DEFAULT_NOTIFICATION_TEMPLATE,
        priceMap: DEFAULT_PRICE_MAP,
        lastBackupAt: new Date().toISOString()
      };
      setDoc(dbDoc('settings', 'global'), defaultSettings)
        .catch(error => reportSubscriptionError('settings/global', error));
    }, (error: unknown) => reportSubscriptionError('settings/global', error));

    return () => {
      unsubCustomers();
      unsubOrders();
      unsubMachines();
      unsubReleases();
      unsubOperationLogs();
      unsubSettings();
    };
  }, []);

  return {
    customers,
    orders,
    machines,
    releases,
    operationLogs,
    settings,
    loading,
    setCustomers,
    setOrders,
    setMachines,
    setReleases,
    setOperationLogs,
    setSettings
  };
};
