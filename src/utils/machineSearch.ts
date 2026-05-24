import { normalizeCustomerAliases, normalizeVariantDetails, normalizeVariantNames, optionalText } from './normalize';

export const MACHINE_ALIAS_REPLACEMENTS: Array<[RegExp, string]> = [
  [/my\s*melody|マイメロディ|美樂蒂/g, '美樂蒂'],
  [/esther\s*bunny|エスターバニー|艾絲樂兔|艾絲特兔/g, '艾絲樂兔'],
  [/ぷっくり|胖嘟嘟|澎澎|立體/g, '胖嘟嘟'],
  [/めじるし|めじるしアクセサリー|marker|marking|標記|標誌/g, '標記'],
  [/accessories|accessory|アクセサリー|吊飾|掛飾|飾品/g, '飾品'],
  [/kuromi|クロミ|酷洛米|庫洛米/g, '酷洛米'],
  [/cinnamoroll|シナモロール|大耳狗|玉桂狗/g, '大耳狗'],
  [/pochacco|ポチャッコ|帕恰狗|帕恰狗/g, '帕恰狗'],
  [/pompompurin|ポムポムプリン|布丁狗/g, '布丁狗'],
  [/hello\s*kitty|ハローキティ|凱蒂貓|kitty/g, '凱蒂貓']
];

export const MACHINE_MATCH_TERMS = [
  '美樂蒂',
  '艾絲樂兔',
  '胖嘟嘟',
  '標記',
  '飾品',
  '酷洛米',
  '大耳狗',
  '帕恰狗',
  '布丁狗',
  '凱蒂貓'
];

export const normalizeMachineLookupText = (value: string) => {
  let normalized = String(value || '').toLowerCase();
  MACHINE_ALIAS_REPLACEMENTS.forEach(([pattern, replacement]) => {
    normalized = normalized.replace(pattern, replacement);
  });
  return normalized.replace(/[\s　x×✕＋+&＆♡❤♥・･\-—＿_（）()【】\[\]「」『』:：/／.,，。]+/g, '');
};

export const getMachineLookupSource = (machine: any) => {
  const variants = normalizeVariantNames(machine?.variants);
  const details = normalizeVariantDetails(variants, machine?.variantDetails);
  return [
    machine?.name,
    ...variants,
    ...variants.flatMap(variant => {
      const detail = details[variant];
      return [
        detail?.originalName,
        detail?.feature,
        ...(detail?.aliases || [])
      ];
    })
  ].filter(Boolean).join(' ');
};

export const scoreMachineCandidateMatch = (
  machine: any,
  aiMachineName: string,
  aiVariants: string[],
  aiPrice: number = 0
): number => {
  const inputText = normalizeMachineLookupText([aiMachineName, ...aiVariants].join(' '));
  const machineText = normalizeMachineLookupText(getMachineLookupSource(machine));
  if (!inputText || !machineText) return 0;

  // ── 機台名稱相似度 ──────────────────────────────────────────
  const normalizedAiName = normalizeMachineLookupText(aiMachineName || '');
  const normalizedMachineName = normalizeMachineLookupText(machine?.name || '');
  let nameScore = 0;
  if (normalizedAiName && normalizedMachineName) {
    if (normalizedAiName === normalizedMachineName) {
      nameScore = 100;
    } else if (
      normalizedAiName.includes(normalizedMachineName) ||
      normalizedMachineName.includes(normalizedAiName)
    ) {
      nameScore = 80;
    } else {
      // 計算名稱共享字元比例（以較短者為基準）
      const shorter = normalizedAiName.length < normalizedMachineName.length
        ? normalizedAiName : normalizedMachineName;
      const longer = normalizedAiName.length >= normalizedMachineName.length
        ? normalizedAiName : normalizedMachineName;
      let matchedChars = 0;
      for (const ch of shorter) {
        if (longer.includes(ch)) matchedChars++;
      }
      const ratio = shorter.length > 0 ? matchedChars / shorter.length : 0;
      nameScore = ratio >= 0.8 ? 60 : ratio >= 0.6 ? 40 : 0;
    }
  }

  // ── 款式詞彙重疊（Jaccard） ────────────────────────────────
  const machineVariants = normalizeVariantNames(machine?.variants || []);
  const aiNormSet = new Set(aiVariants.map(v => normalizeMachineLookupText(v)).filter(Boolean));
  const machNormSet = new Set(machineVariants.map(v => normalizeMachineLookupText(v)).filter(Boolean));
  let variantJaccard = 0;
  if (aiNormSet.size > 0 && machNormSet.size > 0) {
    const intersectionSize = [...aiNormSet].filter(v => machNormSet.has(v)).length;
    const unionSize = new Set([...aiNormSet, ...machNormSet]).size;
    variantJaccard = intersectionSize / unionSize;
  }

  // ── 特徵詞彙比對（語意 alias 詞彙）────────────────────────
  const matchedTerms = MACHINE_MATCH_TERMS.filter(term => {
    const t = normalizeMachineLookupText(term);
    return inputText.includes(t) && machineText.includes(t);
  });
  const termScore = matchedTerms.length >= 4 ? 90
    : matchedTerms.length >= 3 ? 75
    : matchedTerms.length >= 2 ? 55
    : matchedTerms.length === 1 ? 30
    : 0;

  // ── 價格吻合加分 ──────────────────────────────────────────
  const machinePrice = Number(machine?.defaultPrice) || 0;
  const priceBonus = (aiPrice > 0 && machinePrice > 0 && aiPrice === machinePrice) ? 10 : 0;

  // ── 全文相同 → 直接 100 ──────────────────────────────────
  if (inputText === machineText) return 100;
  if (inputText.includes(machineText) || machineText.includes(inputText)) return 95;

  // ── 加權合成分數 ─────────────────────────────────────────
  // 名稱分數佔最大比重；款式重疊和語意詞彙為副信號
  // 必須「名稱分數 >= 40」或「variantJaccard >= 0.5」才納入計算
  // 避免只有單一 Sanrio 角色就觸發誤判
  if (nameScore < 40 && variantJaccard < 0.5 && termScore < 55) return 0;

  const composite = (nameScore * 0.5) + (termScore * 0.3) + (variantJaccard * 100 * 0.2) + priceBonus;
  return Math.round(composite);
};

export const findExistingMachineByAiResult = (
  machines: any[],
  aiMachineName: string,
  aiVariants: string[],
  aiPrice: number = 0
) => {
  const ranked = machines
    .map(machine => ({
      machine,
      score: scoreMachineCandidateMatch(machine, aiMachineName, aiVariants, aiPrice)
    }))
    .sort((a, b) => b.score - a.score);
  return ranked[0]?.score >= 86 ? ranked[0] : null;
};

export const hasBlankVariantRecognitionInfo = (machine: any) => {
  const variants = normalizeVariantNames(machine?.variants);
  if (!machine?.imageUrl || variants.length === 0) return false;
  const rawDetails = machine?.variantDetails && typeof machine.variantDetails === 'object' ? machine.variantDetails : {};
  return variants.some(variant => {
    const raw = rawDetails[variant] && typeof rawDetails[variant] === 'object' && !Array.isArray(rawDetails[variant])
      ? rawDetails[variant]
      : {};
    return !optionalText(raw.originalName) ||
      !optionalText(raw.feature) ||
      normalizeCustomerAliases(raw.aliases).length === 0;
  });
};

export const formatMachineForAiPrompt = (machine: any) => {
  const variants = normalizeVariantNames(machine?.variants);
  if (variants.length === 0) return `- ${machine.name}：尚無款式`;
  const details = normalizeVariantDetails(variants, machine?.variantDetails);
  return `- ${machine.name}：${variants.map(variant => {
    const detail = details[variant];
    const parts = [variant];
    if (detail.feature) parts.push(`特徵：${detail.feature}`);
    if (detail.originalName) parts.push(`原文：${detail.originalName}`);
    if (detail.aliases && detail.aliases.length > 0) parts.push(`別名：${detail.aliases.join('、')}`);
    if (detail.active === false) parts.push('停用');
    return parts.join(' / ');
  }).join('、')}`;
};
