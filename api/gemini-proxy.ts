type ApiRequest = {
  method?: string;
  headers: Record<string, string | string[] | undefined>;
  body?: unknown;
};

type ApiResponse = {
  status: (code: number) => ApiResponse;
  setHeader: (name: string, value: string) => void;
  json: (payload: unknown) => void;
  end: () => void;
};

type GeminiProxyBody = {
  model?: string;
  contents?: unknown[];
  generationConfig?: unknown;
  systemInstruction?: unknown;
};

export const config = {
  api: {
    bodyParser: {
      sizeLimit: '5mb'
    }
  }
};

const MAX_BODY_BYTES = 5 * 1024 * 1024;

interface RateLimitEntry {
  count: number;
  windowStart: number;
}

const rateLimitMap = new Map<string, RateLimitEntry>();
const RATE_LIMIT_MAX = 30;
const RATE_LIMIT_WINDOW_MS = 60 * 60 * 1000;

const getHeader = (headers: ApiRequest['headers'], name: string) => {
  const value = headers[name] ?? headers[name.toLowerCase()];
  return Array.isArray(value) ? value[0] : value;
};

const getAllowedOrigins = () => {
  const origins = new Set<string>([
    'https://cuibo-gasha.vercel.app',
    'http://localhost:3000',
    'http://127.0.0.1:3000',
    'http://127.0.0.1:4173'
  ]);
  if (process.env.VERCEL_URL) {
    origins.add(`https://${process.env.VERCEL_URL}`);
  }
  return origins;
};

const applyCors = (req: ApiRequest, res: ApiResponse) => {
  const origin = getHeader(req.headers, 'origin');
  const allowedOrigins = getAllowedOrigins();
  if (origin && allowedOrigins.has(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
  }
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
};

const shuffle = <T,>(items: T[]) => {
  const next = [...items];
  for (let index = next.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(Math.random() * (index + 1));
    [next[index], next[swapIndex]] = [next[swapIndex], next[index]];
  }
  return next;
};

const getGeminiKeys = () => [
  process.env.GEMINI_API_KEY,
  process.env.GEMINI_API_KEY_2,
  process.env.GEMINI_API_KEY_3,
  process.env.GEMINI_API_KEY_4,
  process.env.GEMINI_API_KEY_5
].filter((key): key is string => Boolean(key));

const getErrorMessage = async (response: Response) => {
  const text = await response.text().catch(() => '');
  if (!text) return response.statusText;
  try {
    const parsed = JSON.parse(text);
    return parsed?.error?.message || text;
  } catch {
    return text;
  }
};

export default async function handler(req: ApiRequest, res: ApiResponse) {
  applyCors(req, res);

  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }

  const ip = getHeader(req.headers, 'x-forwarded-for')?.split(',')[0]?.trim() || 'unknown';
  const now = Date.now();
  const entry = rateLimitMap.get(ip);

  if (entry && now - entry.windowStart < RATE_LIMIT_WINDOW_MS) {
    if (entry.count >= RATE_LIMIT_MAX) {
      res.status(429).json({ error: 'Too many requests. Please try again later.' });
      return;
    }
    entry.count += 1;
  } else {
    rateLimitMap.set(ip, { count: 1, windowStart: now });
  }

  // 注意：此 in-memory Map 僅限制同一個 Vercel function instance 的請求次數。
  // 由於 Vercel Serverless Function 是無狀態且可能有多個 instance，
  // 此機制適合防止基本濫用，但無法保證跨 instance 的精確計數。

  if (req.method !== 'POST') {
    res.status(405).json({ error: '只接受 POST 請求。' });
    return;
  }

  const contentType = getHeader(req.headers, 'content-type') || '';
  if (!contentType.toLowerCase().includes('application/json')) {
    res.status(415).json({ error: 'Content-Type 必須是 application/json。' });
    return;
  }

  const contentLength = Number(getHeader(req.headers, 'content-length') || 0);
  if (contentLength > MAX_BODY_BYTES) {
    res.status(413).json({ error: '請求內容超過 5MB，請先壓縮圖片後再辨識。' });
    return;
  }

  const body = req.body as GeminiProxyBody;
  const bodyBytes = Buffer.byteLength(JSON.stringify(body || {}), 'utf8');
  if (bodyBytes > MAX_BODY_BYTES) {
    res.status(413).json({ error: '請求內容超過 5MB，請先壓縮圖片後再辨識。' });
    return;
  }

  const model = typeof body?.model === 'string' ? body.model : 'gemini-2.5-flash';
  if (!/^[a-zA-Z0-9._-]+$/.test(model)) {
    res.status(400).json({ error: 'Gemini model 名稱格式不正確。' });
    return;
  }

  if (!Array.isArray(body?.contents) || body.contents.length === 0) {
    res.status(400).json({ error: '缺少 Gemini contents。' });
    return;
  }

  const keys = shuffle(getGeminiKeys());
  if (keys.length === 0) {
    res.status(500).json({ error: '伺服器尚未設定 Gemini API Key。' });
    return;
  }

  let lastError = 'Gemini API 呼叫失敗。';
  for (const key of keys) {
    const geminiResponse = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(key)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: body.contents,
          generationConfig: body.generationConfig,
          systemInstruction: body.systemInstruction
        })
      }
    );

    if (geminiResponse.ok) {
      const payload = await geminiResponse.json();
      res.status(200).json(payload);
      return;
    }

    lastError = await getErrorMessage(geminiResponse);
    // 403/429 通常代表權限或額度問題，立即嘗試下一把 key。
    if (![403, 429].includes(geminiResponse.status)) {
      break;
    }
  }

  res.status(502).json({ error: lastError });
}
