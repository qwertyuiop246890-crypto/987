import { OperationLog, Order, OrderItem } from '../types';

export type TimelineFilterType = 'createdAt' | 'callTime' | 'updatedAt' | 'releaseAt' | 'transferAt' | 'exchangeAt';

/** 將 ISO 時間轉成 datetime-local input 可使用的字串。 */
export const toDateTimeInputValue = (value?: string) => {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (num: number) => String(num).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
};

/** 將 datetime-local input 值轉回 ISO 字串，無效時回傳 fallback。 */
export const fromDateTimeInputValue = (value: string, fallback: string) => {
  if (!value) return fallback;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? fallback : date.toISOString();
};

/** 取得目前時間並轉成 datetime-local input 可使用的格式。 */
export const getCurrentDateTimeInputValue = () => toDateTimeInputValue(new Date().toISOString());

/** 安全取得時間戳，無效時間一律視為 0。 */
export const getTimeValue = (value?: string) => {
  const time = value ? new Date(value).getTime() : 0;
  return Number.isFinite(time) ? time : 0;
};

/** 操作紀錄依建立時間由新到舊排序。 */
export const sortOperationLogsByTimeDesc = (logs: OperationLog[]) =>
  [...logs].sort((a, b) => getTimeValue(b.createdAt) - getTimeValue(a.createdAt));

/** 依照篩選類型取出訂單品項應使用的時間。 */
export const getItemTimelineValue = (
  item: OrderItem,
  order: Pick<Order, 'createdAt' | 'updatedAt'>,
  type: TimelineFilterType
) => {
  if (type === 'createdAt') return item.createdAt || order.createdAt;
  if (type === 'callTime') return item.callTime || item.createdAt || order.createdAt;
  if (type === 'updatedAt') return item.updatedAt || order.updatedAt || item.createdAt || order.createdAt;
  if (type === 'releaseAt') return item.releaseAt;
  if (type === 'transferAt') return item.transferAt;
  if (type === 'exchangeAt') return item.exchangeAt;
  return item.createdAt || order.createdAt;
};
