import { auth } from '../../localData';
import type { MachineVariantDetail } from '../../types';
import { getGoogleAuthRedirectUri } from '../../hooks/useGoogleDrive';
import {
  findExistingMachineByAiResult,
  formatMachineForAiPrompt,
  normalizeMachineLookupText
} from '../../utils/machineSearch';
import {
  normalizeAiVariantDetails,
  normalizeCustomerAliases,
  normalizeVariantDetails,
  normalizeVariantKey,
  normalizeVariantNames,
  optionalText
} from '../../utils/normalize';
export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

interface LocalDataErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  userInfo: {
    userId: string | undefined;
    email: string | null | undefined;
    emailVerified: boolean | undefined;
    isAnonymous: boolean | undefined;
    tenantId: string | null | undefined;
    providerInfo: {
      providerId: string;
      displayName: string | null;
      email: string | null;
      photoUrl: string | null;
    }[];
  }
}

export const safeJsonStringify = (value: unknown, space?: number) => {
  const seen = new WeakSet<object>();
  return JSON.stringify(value, (_key, current) => {
    if (current && typeof current === 'object') {
      if (seen.has(current)) {
        return '[Circular]';
      }
      seen.add(current);
    }
    return current;
  }, space) ?? '';
};

export const handleLocalDataError = (error: unknown, operationType: OperationType, path: string | null) => {
  const errInfo: LocalDataErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    userInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo: (auth.currentUser?.providerData || []).map(provider => ({
        providerId: provider.providerId,
        displayName: provider.displayName,
        email: provider.email,
        photoUrl: provider.photoURL
      })) || []
    },
    operationType,
    path
  };
  console.error('Local Data Error: ', safeJsonStringify(errInfo));
  window.dispatchEvent(new CustomEvent('local-data-error', { detail: errInfo }));
  throw new Error(safeJsonStringify(errInfo));
};

const GEMINI_MACHINE_RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    isDuplicateSeries: { type: 'BOOLEAN' },
    matchedMachineName: { type: 'STRING', nullable: true },
    machineName: { type: 'STRING' },
    variants: { type: 'ARRAY', items: { type: 'STRING' } },
    price: { type: 'NUMBER', nullable: true },
    variantDetails: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          name: { type: 'STRING' },
          originalName: { type: 'STRING' },
          feature: { type: 'STRING' },
          aliases: { type: 'ARRAY', items: { type: 'STRING' } }
        }
      }
    }
  },
  required: ['isDuplicateSeries', 'matchedMachineName', 'machineName', 'price', 'variants', 'variantDetails']
};

const extractGeminiProxyText = (payload: any) => {
  if (typeof payload?.text === 'string') return payload.text;
  const parts = payload?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) return '';
  return parts.map((part: any) => typeof part?.text === 'string' ? part.text : '').join('');
};

const callGeminiProxy = async (body: Record<string, any>) => {
  const response = await fetch('/api/gemini-proxy', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = typeof payload?.error === 'string' ? payload.error : response.statusText;
    throw new Error(`Gemini API proxy failed (${response.status})：${message}`);
  }
  return payload;
};

const findMachineByRecognizedName = (machines: any[], name: string) => {
  const target = normalizeMachineLookupText(name);
  if (!target) return null;
  return machines.find(machine => normalizeMachineLookupText(machine?.name || '') === target) ||
    machines.find(machine => normalizeMachineLookupText(machine?.name || '').includes(target) ||
      target.includes(normalizeMachineLookupText(machine?.name || ''))) ||
    null;
};

export const requestMachineRecognition = async (
  imageDataUrl: string,
  machines: any[],
  options: { ocrModel?: string; excludeSimilarMatch?: boolean } = {}
) => {
  const base64String = imageDataUrl.split(',')[1] || imageDataUrl;
  const response = await callGeminiProxy({
    model: options.ocrModel || 'gemini-2.5-flash',
    contents: [{
      role: 'user',
      parts: [
        {
          inlineData: {
            data: base64String,
            mimeType: 'image/jpeg'
          }
        },
        {
          text: `請分析此扭蛋機台圖片，並嚴格依照 JSON 格式回傳。
請仔細比對下方 <database> 標籤內的既有機台資料。若此圖片中的商品系列與既有資料庫重合度達 80% 以上，即判定為「重複機台」，此時必須嚴格繼承既有的中文名稱與款式譯名。

<database>
${machines.map(formatMachineForAiPrompt).join('\n')}
</database>`
        }
      ]
    }],
    generationConfig: {
      responseMimeType: 'application/json',
      responseSchema: GEMINI_MACHINE_RESPONSE_SCHEMA
    },
    systemInstruction: {
      parts: [{
        text: `你是精通日文與台灣玩具圈用語的扭蛋進銷存辨識專家。請根據圖片可見資訊辨識機台名稱、價格、完整款式，並用繁體中文回傳 JSON。

【核心任務：重複機台判定】
重複機台的定義：只要圖片中機台販售的「商品系列、款式」與既有資料庫中的機台高度吻合（款式重合度達 80% 以上），不論其物理位置、機台外觀貼紙或店鋪為何，一律視為「重複機台（已有相同系列）」。

【規則 1：重複機台處理邏輯】
1. 當判定為「重複機台」時：
   - "isDuplicateSeries" 必須填入 true。
   - "matchedMachineName" 必須精確填入資料庫中的既有機台名稱。
   - "machineName" 必須完全複製資料庫名稱，逐字照錄，不得重新翻譯。
2. 當判定為「全新商品/全新機台」時：
   - "isDuplicateSeries" 必須填入 false。
   - "matchedMachineName" 填入 null。
   - "machineName" 依據【規則 3】進行翻譯命名。

【規則 2：用語標準】
使用台灣玩具圈譯名，不可使用中國大陸用語。
常見對照：Baymax = 杯麵（非大白）、MY MELODY = 美樂蒂、ESTHER BUNNY = 艾絲樂兔、ぷっくり = 胖嘟嘟、めじるし = 標記、アクセサリー = 飾品。
英文、日文、台灣譯名視為同一概念，優先以台灣譯名輸出。

【規則 3：全新機台命名規範】
格式為：主角色/主題 + 商品類型（如：杯麵 吊飾、美樂蒂 扭蛋）。去除行銷贅字，保留核心商品名。
商品類型不同（例如：吊飾 ≠ 扭蛋 ≠ 手指偶 ≠ 擺飾）時，視為不同商品系列。

【規則 4：款式名稱 (variants)】
1. 既有款式：若資料庫已有，必須逐字照用。
2. 全新款式：格式為「角色或款式名稱 + 目視可辨特徵」，不可只寫角色名。

【輸出格式（嚴格遵守此 JSON 結構，不得新增或省略欄位）】
{
  "isDuplicateSeries": true, 
  "matchedMachineName": "資料庫中的既有機台名稱",
  "machineName": "最終確認的機台名稱",
  "price": 500,
  "variants": ["款式一", "款式二"],
  "variantDetails": [
    {
      "name": "款式一",
      "originalName": "日文原文",
      "feature": "目視特徵描述",
      "aliases": ["English name", "日文", "其他別名"]
    }
  ]
}`
      }]
    }
  });

  const result = JSON.parse(extractGeminiProxyText(response) || '{}');
  const isDuplicateSeries = result.isDuplicateSeries === true;
  const matchedMachineName = optionalText(result.matchedMachineName);
  const aiMachineName = optionalText(result.machineName);
  const aiVariants = normalizeVariantNames(result.variants || (result.variant ? [result.variant] : []));
  const variantDetails = normalizeAiVariantDetails(aiVariants, result.variantDetails);
  const duplicateMachine = isDuplicateSeries
    ? findMachineByRecognizedName(machines, matchedMachineName || aiMachineName)
    : null;
  const existingMachineMatch = duplicateMachine
    ? { machine: duplicateMachine, score: 100, source: 'gemini-duplicate-series' }
    : options.excludeSimilarMatch
    ? null
    : findExistingMachineByAiResult(machines, aiMachineName, aiVariants, Number(result.price) || 0);
  return {
    isDuplicateSeries,
    matchedMachineName,
    machineName: aiMachineName,
    price: Number(result.price) || 0,
    variants: aiVariants,
    variantDetails,
    existingMachineMatch,
    factCheckNotes: optionalText(result.factCheckNotes),
    sources: Array.isArray(result.sources) ? result.sources : []
  };
};

export const createDefaultVariantDetails = (variants: string[]): Record<string, MachineVariantDetail> => (
  variants.reduce<Record<string, MachineVariantDetail>>((acc, variant) => {
    acc[variant] = { name: variant, aliases: [], active: true };
    return acc;
  }, {})
);

export const inferVariantFeatureFromName = (variant: string) => {
  const parts = variant.trim().split(/\s+/).filter(Boolean);
  return parts.length > 1 ? parts.slice(1).join(' ') : undefined;
};

export const mergeVariantDetailsForExistingMachine = (
  existingVariants: string[],
  existingRawDetails: any,
  aiVariants: string[],
  aiDetails: Record<string, MachineVariantDetail>
) => {
  const existingDetails = normalizeVariantDetails(existingVariants, existingRawDetails);
  const aiDetailsByKey = new Map(
    aiVariants
      .map(variant => [normalizeVariantKey(variant), aiDetails[variant]] as const)
      .filter((entry): entry is readonly [string, MachineVariantDetail] => Boolean(entry[1]))
  );

  return existingVariants.reduce<Record<string, MachineVariantDetail>>((acc, variant, index) => {
    const current = existingDetails[variant] || { name: variant, aliases: [], active: true };
    const incoming =
      aiDetails[variant] ||
      aiDetailsByKey.get(normalizeVariantKey(variant)) ||
      (aiVariants.length === existingVariants.length ? aiDetails[aiVariants[index]] : undefined);

    acc[variant] = {
      ...current,
      name: variant,
      originalName: incoming?.originalName || current.originalName,
      feature: incoming?.feature || current.feature || inferVariantFeatureFromName(variant),
      aliases: normalizeCustomerAliases([...(current.aliases || []), ...(incoming?.aliases || [])]),
      active: current.active === false ? false : true
    };
    return acc;
  }, {});
};

export const fillBlankVariantDetailsOnly = (
  existingVariants: string[],
  existingRawDetails: any,
  aiVariants: string[],
  aiDetails: Record<string, MachineVariantDetail>
) => {
  const existingDetails = normalizeVariantDetails(existingVariants, existingRawDetails);
  const aiDetailsByKey = new Map(
    aiVariants
      .map(variant => [normalizeVariantKey(variant), aiDetails[variant]] as const)
      .filter((entry): entry is readonly [string, MachineVariantDetail] => Boolean(entry[1]))
  );

  return existingVariants.reduce<Record<string, MachineVariantDetail>>((acc, variant, index) => {
    const current = existingDetails[variant] || { name: variant, aliases: [], active: true };
    const incoming =
      aiDetails[variant] ||
      aiDetailsByKey.get(normalizeVariantKey(variant)) ||
      (aiVariants.length === existingVariants.length ? aiDetails[aiVariants[index]] : undefined);

    acc[variant] = {
      ...current,
      name: variant,
      originalName: current.originalName || incoming?.originalName,
      feature: current.feature || incoming?.feature,
      aliases: (current.aliases || []).length > 0
        ? current.aliases
        : normalizeCustomerAliases(incoming?.aliases || []),
      active: current.active === false ? false : true
    };
    return acc;
  }, {});
};

export const getActionableErrorMessage = (error: unknown) => {
  const raw = error instanceof Error ? error.message : String(error || '');
  const lower = raw.toLowerCase();
  if (lower.includes('quota') || lower.includes('storage') || lower.includes('exceeded')) {
    return '本地儲存空間不足。請先匯出備份，刪除瀏覽器快取中不需要的資料，或改用另一個瀏覽器再匯入。';
  }
  if (lower.includes('invalid authentication') || lower.includes('unauthenticated') || lower.includes('401')) {
    return 'Google 授權已失效。請先登出雲端再重新登入，然後重試備份操作。';
  }
  if (lower.includes('popup') || lower.includes('blocked')) {
    return 'Google 授權視窗被瀏覽器阻擋。請允許此網站開啟彈出視窗後重試。';
  }
  if (lower.includes('redirect_uri_mismatch')) {
    return `Google OAuth 網址設定不一致。請到 Google Cloud 加入 Redirect URI：${getGoogleAuthRedirectUri()}`;
  }
  if (lower.includes('cannot read properties') || lower.includes('map')) {
    return '資料格式有損壞或缺少清單欄位。請改用最近一份正常備份匯入，或先匯出目前資料讓我檢查。';
  }
  if (lower.includes('json') || lower.includes('syntax')) {
    return '備份檔格式不是有效 JSON。請確認選到的是 cuibo_gasha_backup 開頭的備份檔。';
  }
  return raw || '發生未知錯誤。請先匯出目前資料，再重新整理頁面後重試。';
};


export const formatDateTime = (dateStr?: string) => {
  if (!dateStr) return '未知時間';
  const date = new Date(dateStr);
  return `${date.getMonth() + 1}/${date.getDate()} ${date.getHours().toString().padStart(2, '0')}:${date.getMinutes().toString().padStart(2, '0')}`;
};
