import { useCallback } from 'react';
import { DEFAULT_NOTIFICATION_TEMPLATE } from '../constants';
import type { Customer, Order, OrderItem, SystemSettings } from '../types';

interface UseCustomerNotificationDeps {
  orders: Order[];
  settings: SystemSettings | null;
  showToast: (message: string, type?: 'success' | 'error') => void;
}

const groupItemsForNotification = (items: OrderItem[]) => {
  const grouped: OrderItem[] = [];
  items.forEach((item) => {
    const existing = grouped.find((groupedItem) =>
      groupedItem.machineName === item.machineName &&
      (groupedItem.variant || '') === (item.variant || '') &&
      (groupedItem.note || '') === (item.note || '') &&
      groupedItem.price === item.price
    );
    if (existing) {
      existing.quantity += item.quantity;
      existing.subtotal += item.subtotal;
    } else {
      grouped.push({ ...item });
    }
  });

  grouped.sort((a, b) => {
    if (a.machineName === b.machineName) {
      const aTime = a.createdAt ? new Date(a.createdAt).getTime() : 0;
      const bTime = b.createdAt ? new Date(b.createdAt).getTime() : 0;
      return aTime - bTime;
    }
    return a.machineName.localeCompare(b.machineName, 'zh-Hant');
  });

  return grouped;
};

const copyText = async (text: string) => {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.style.position = 'fixed';
    textarea.style.left = '-9999px';
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    document.execCommand('copy');
    document.body.removeChild(textarea);
  }
};

// 顧客通知文案複製邏輯集中於 Hook，避免 App.tsx 承擔細節。
export function useCustomerNotification({
  orders,
  settings,
  showToast
}: UseCustomerNotificationDeps) {
  const copyCustomerNotification = useCallback(async (customer: Customer) => {
    const notificationTemplate = settings?.notificationTemplate || DEFAULT_NOTIFICATION_TEMPLATE;
    const customerOrders = orders.filter((order) => order.customerId === customer.id);
    const allItems = groupItemsForNotification(customerOrders.flatMap((order) => order.items));

    const itemsText = allItems
      .map((item) => `${item.machineName} ${item.variant ? `(${item.variant})` : ''} x ${item.quantity} $${item.subtotal}${item.note ? ` 備註：${item.note}` : ''}`)
      .join('\n');

    let text = notificationTemplate;
    if (text && (text.includes('{customerName}') || text.includes('{items}') || text.includes('{totalAmount}'))) {
      text = text.replace(/{customerName}/g, customer.name);
      text = text.replace(/{items}/g, itemsText);
      text = text.replace(/{totalAmount}/g, customer.totalSpent.toLocaleString());
      text = text.replace(/{orderId}/g, customerOrders.map((order) => order.id).join(', '));
    } else {
      const upperPart = `親愛的 ${customer.name} 您好，\n您本次的連線購物明細如下：\n\n${itemsText}\n----------------\n消費總額：$${customer.totalSpent.toLocaleString()}`;
      text = text ? `${upperPart}\n\n${text}` : upperPart;
    }

    await copyText(text);
    showToast('已複製通知文字！');
  }, [orders, settings, showToast]);

  return { copyCustomerNotification };
}
