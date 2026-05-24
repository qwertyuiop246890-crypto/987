/** 台灣時區，用於所有訂單、列印與備份時間格式化。 */
export const TAIWAN_TZ = 'Asia/Taipei';

/** 顧客通知文案的預設範本，設定不存在時會自動使用。 */
export const DEFAULT_NOTIFICATION_TEMPLATE = `可以先幫我搭波卻可
有誤的話～請趕快跟我說！
₊⊹ 若是沒有漏掉的商品 ₊⊹
₊⊹ 若是還有扭蛋 ₊⊹
請等我第二個通知
網址：
找到自己名字後完成下單就可以嚕
𐙚 收到所有連結後請盡速完成付款
 不要耽誤到最佳的賞味期限唷
💡 小小提醒：
再麻煩於 ？號前幫我完成付款，以免影響您之後的購買權益哦！
如果期間內有困難無法付款，請務必提早私訊告知我。若是無故拖延或於約定時間未付款，以後就只能「預先儲值」才能幫您代購喊單了，再請大家多多配合與體諒 ♡

⚝ p.s. 前一次連線有開箱分享的朋友~
下單後請幫我備註一下：開箱禮
𝐭𝐡𝐚𝐧𝐤 𝐲𝐨𝐮 („• ֊ •„)੭`;

/** 日幣售價對應台幣喊單金額的預設表。 */
export const DEFAULT_PRICE_MAP: Record<number, number> = {
  100: 50,
  200: 80,
  300: 120,
  400: 140,
  500: 170,
  600: 190,
  700: 250,
  800: 270,
  1000: 360,
  1500: 450
};

/** 匯入與還原時會整批取代的本地資料集合。 */
export const IMPORT_COLLECTIONS = [
  { key: 'customers', path: 'local/customers' },
  { key: 'orders', path: 'local/orders' },
  { key: 'machines', path: 'local/machines' },
  { key: 'releases', path: 'local/releases' },
  { key: 'operationLogs', path: 'local/operationLogs' },
] as const;

/** App 允許記憶與切換的頁籤代號。 */
export const APP_TABS = new Set(['create', 'orders', 'customers', 'machines', 'print', 'dashboard', 'settings']);

/** Google Drive 備份使用的 appDataFolder 授權範圍。 */
export const GOOGLE_DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.appdata';

/** 儲存使用者輸入 Google OAuth Client ID 的 localStorage key。 */
export const GOOGLE_CLIENT_ID_STORAGE_KEY = 'cuibo_gasha_google_client_id';

/** Google OAuth redirect 狀態值的 sessionStorage key。 */
export const GOOGLE_DRIVE_REDIRECT_STATE_KEY = 'cuibo_gasha_drive_redirect_state';

/** Google OAuth redirect 後需續做動作的 sessionStorage key。 */
export const GOOGLE_DRIVE_REDIRECT_ACTION_KEY = 'cuibo_gasha_drive_redirect_action';

/** 行動端 OAuth redirect 暫存資訊的 localStorage key。 */
export const GOOGLE_DRIVE_REDIRECT_PENDING_KEY = 'cuibo_gasha_drive_redirect_pending';

/** Google Drive access token 的 sessionStorage/localStorage key。 */
export const GOOGLE_DRIVE_TOKEN_STORAGE_KEY = 'cuibo_gasha_drive_token';

/** Google Drive 下載後待確認匯入資料的 localforage key。 */
export const GOOGLE_DRIVE_PENDING_IMPORT_KEY = 'cuibo_gasha_drive_pending_import';

/** 匯入完成後要回到的頁籤暫存 key。 */
export const POST_IMPORT_TAB_KEY = 'cuibo_gasha_post_import_tab';

/** 目前所在頁籤的暫存 key。 */
export const ACTIVE_TAB_STORAGE_KEY = 'cuibo_gasha_active_tab';

/** 使用者在雲端備份清單中選取備份檔的 localStorage key。 */
export const SELECTED_DRIVE_BACKUP_KEY = 'cuibo_gasha_selected_drive_backup';
