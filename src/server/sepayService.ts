import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  PaymentOrder,
  SepayAdminConfig,
  SepayAuthType,
  SepayBankTemplate,
  SepayOrderStatus,
  SepayPublicConfig,
  SepayWebhookLog,
  VipPackageConfig,
  VipStatusInfo,
} from '../types';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(MODULE_DIR, '..', '..');

const CONFIG_FILE = path.resolve(ROOT_DIR, '.sepay-config.json');
const ORDERS_FILE = path.resolve(ROOT_DIR, '.sepay-orders.json');
const WEBHOOKS_FILE = path.resolve(ROOT_DIR, '.sepay-webhooks.json');
const VIPS_FILE = path.resolve(ROOT_DIR, '.sepay-vips.json');

const BOOTSTRAP_ADMIN_EMAILS = [
  'sonlyhongduc@gmail.com',
  'sonlyhongduc2003@gmail.com',
  'tytvtd@gmail.com',
  'bmassk3@gmail.com',
];

const DEFAULT_WEBHOOK_URL = 'https://tyt.slhd.id.vn/hooks/sepay-payment';

const RESERVED_WEBHOOK_PATH_PREFIXES = [
  '/api/sepay/',
  '/api/auth/',
  '/api/bhxh/',
  '/api/tools/',
  '/api/ai/',
  '/api/admin/',
  '/api/citizen-lookup',
  '/api/health',
  '/api/diagnostics',
  '/api/image-proxy',
  '/api/file-proxy',
  '/api/facebook-preview',
  '/api/app-metadata',
  '/api/health-news-rss',
  '/oauth/',
  '/src/',
  '/assets/',
  '/node_modules/',
  '/@',
];

export function normalizeConfiguredWebhookUrl(raw: unknown): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return DEFAULT_WEBHOOK_URL;
  if (/^(javascript|data|vbscript):/i.test(trimmed)) {
    throw new Error('Webhook URL không hợp lệ.');
  }
  if (trimmed.startsWith('/')) {
    const cleanPath = trimmed.replace(/\/+$/, '') || '/';
    if (cleanPath === '/') {
      throw new Error('Webhook URL không được trỏ vào đường dẫn gốc "/".');
    }
    if (RESERVED_WEBHOOK_PATH_PREFIXES.some(prefix => cleanPath === prefix.replace(/\/+$/, '') || cleanPath.startsWith(prefix))) {
      throw new Error('Đường dẫn Webhook URL trùng với endpoint hệ thống. Vui lòng chọn đường dẫn khác (ví dụ: /hooks/... hoặc /api/hooks/...).');
    }
    return cleanPath;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Webhook URL phải là URL hợp lệ (ví dụ: https://domain/hooks/ten-webhook) hoặc đường dẫn bắt đầu bằng "/".');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Webhook URL chỉ hỗ trợ giao thức http:// hoặc https://.');
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, '') || '/';
  if (cleanPath === '/') {
    throw new Error('Webhook URL cần có đường dẫn cụ thể (ví dụ: https://domain/hooks/sepay-payment).');
  }
  if (RESERVED_WEBHOOK_PATH_PREFIXES.some(prefix => cleanPath === prefix.replace(/\/+$/, '') || cleanPath.startsWith(prefix))) {
    throw new Error('Đường dẫn Webhook URL trùng với endpoint hệ thống. Vui lòng chọn đường dẫn khác (ví dụ: /hooks/... hoặc /api/hooks/...).');
  }
  return `${parsed.origin}${cleanPath}${parsed.search}`;
}

export function extractWebhookPathname(rawUrl?: string | null): string | null {
  const s = String(rawUrl || '').trim();
  if (!s) return null;
  try {
    const pathname = s.startsWith('/') ? s.split('?')[0] : new URL(s).pathname;
    const clean = pathname.replace(/\/+$/, '') || '/';
    if (clean === '/') return null;
    if (RESERVED_WEBHOOK_PATH_PREFIXES.some(prefix => clean === prefix.replace(/\/+$/, '') || clean.startsWith(prefix))) {
      return null;
    }
    return clean;
  } catch {
    return null;
  }
}

export function getConfiguredWebhookPaths(): string[] {
  const cfg = getStore().config;
  const set = new Set<string>(['/hooks/sepay-payment', '/api/hooks/sepay-payment']);
  const customPath = extractWebhookPathname(cfg.webhookUrl);
  if (customPath) {
    set.add(customPath);
    if (customPath.startsWith('/hooks/')) {
      set.add(`/api${customPath}`);
    } else if (customPath.startsWith('/api/hooks/')) {
      set.add(customPath.slice(4));
    }
  }
  return Array.from(set);
}

const DEFAULT_VIP_PACKAGES: VipPackageConfig[] = [
  {
    id: 'account_verify',
    name: 'Xác Minh Tài Khoản Chính Thức (Verified)',
    subtitle: 'Cấp trạng thái Tick Xanh Verified chính thức cho tài khoản Cá nhân hoặc Doanh nghiệp / Tổ chức',
    priceVnd: 50000,
    durationDays: 365,
    badgeText: 'Tick Xanh Verified',
    isPopular: true,
    isActive: true,
    features: [
      'Chứng minh là người thật đã được xác minh (hiển thị Tick Xanh Verified trên toàn hệ thống)',
    ],
  },
];

interface StoredSepayConfig extends SepayPublicConfig {
  authType: SepayAuthType;
  apiKey?: string;
  hmacSecret?: string;
  oauthClientId?: string;
  oauthClientSecret?: string;
}

interface StoredVipRecord {
  uid: string;
  userEmail?: string;
  userName?: string;
  isVip: boolean;
  vipTier: string;
  vipPackageName: string;
  vipActivatedAt: string;
  vipExpiresAt: string;
  vipOrderCode?: string;
  source: 'sepay' | 'admin';
  updatedAt: string;
}

interface SepayStore {
  config: StoredSepayConfig;
  orders: PaymentOrder[];
  webhooks: SepayWebhookLog[];
  vips: Record<string, StoredVipRecord>;
}

const globalForSepay = globalThis as typeof globalThis & {
  __tytSepayStore?: SepayStore;
};

function getEffectiveFilePath(filePath: string): string {
  if (process.env.VERCEL) {
    return path.resolve('/tmp', path.basename(filePath));
  }
  return filePath;
}

function readJsonFile<T>(filePath: string): T | null {
  try {
    const primary = getEffectiveFilePath(filePath);
    if (fs.existsSync(primary)) {
      const raw = fs.readFileSync(primary, 'utf-8');
      if (raw.trim()) return JSON.parse(raw) as T;
    }
    if (primary !== filePath && fs.existsSync(filePath)) {
      const raw = fs.readFileSync(filePath, 'utf-8');
      if (raw.trim()) return JSON.parse(raw) as T;
    }
    return null;
  } catch {
    return null;
  }
}

function writeJsonFile(filePath: string, data: unknown): void {
  try {
    const target = getEffectiveFilePath(filePath);
    fs.writeFileSync(target, JSON.stringify(data, null, 2), 'utf-8');
  } catch {
    // Ignore write failures on read-only serverless file systems (memory cache remains active)
  }
}

function normalizeOrderPrefix(raw: unknown): string {
  const cleaned = String(raw ?? '')
    .toUpperCase()
    .replace(/[^A-Z]/g, '')
    .slice(0, 5);
  return cleaned.length >= 2 ? cleaned : 'TYT';
}

function normalizeSuffixBounds(
  minRaw: unknown,
  maxRaw: unknown
): { minLen: number; maxLen: number } {
  const minLen = Math.max(2, Math.min(8, Math.round(Number(minRaw) || 2)));
  const maxLen = Math.max(minLen, Math.min(8, Math.round(Number(maxRaw) || 8)));
  return { minLen, maxLen };
}

function buildDefaultConfig(): StoredSepayConfig {
  const envApiKey = String(process.env.SEPAY_WEBHOOK_API_KEY || '').trim();
  const envHmacSecret = String(process.env.SEPAY_HMAC_SECRET || '').trim();
  const envOauthClientId = String(process.env.SEPAY_OAUTH_CLIENT_ID || '').trim();
  const envOauthClientSecret = String(process.env.SEPAY_OAUTH_CLIENT_SECRET || '').trim();
  return {
    enabled: true,
    bankCode: 'MBBank',
    bankName: 'MB Bank (Ngân hàng Quân Đội)',
    accountNumber: '0399998888',
    accountHolder: 'TRAM Y TE CO SO SLHD',
    subAccount: '',
    orderPrefix: 'TYT',
    orderSuffixMinLength: 2,
    orderSuffixMaxLength: 8,
    orderSuffixType: 'integer',
    webhookUrl: DEFAULT_WEBHOOK_URL,
    qrTemplate: 'compact',
    packages: DEFAULT_VIP_PACKAGES.map(p => ({ ...p, features: [...p.features] })),
    authType: envHmacSecret
      ? 'hmac_sha256'
      : envApiKey
      ? 'api_key'
      : envOauthClientId && envOauthClientSecret
      ? 'oauth2'
      : 'none',
    apiKey: envApiKey || '',
    hmacSecret: envHmacSecret || '',
    oauthClientId: envOauthClientId || '',
    oauthClientSecret: envOauthClientSecret || '',
    updatedAt: new Date().toISOString(),
  };
}

function normalizeQrTemplate(raw: unknown): SepayBankTemplate {
  const val = String(raw || '').trim().toLowerCase();
  if (val === 'qronly' || val === 'qr_only') return 'qronly';
  if (val === 'standee' || val === 'print') return 'standee';
  if (val === 'default' || val === 'standard') return 'default';
  if (val === 'compact' || val === 'compact2') return 'compact';
  return 'compact';
}

function getStore(): SepayStore {
  if (globalForSepay.__tytSepayStore) {
    return globalForSepay.__tytSepayStore;
  }
  const storedCfg = readJsonFile<Partial<StoredSepayConfig>>(CONFIG_FILE);
  const defaultCfg = buildDefaultConfig();
  const legacyPkgIds = new Set(['vip_monthly', 'vip_yearly', 'vip_enterprise']);
  const hasStoredPackages = Array.isArray(storedCfg?.packages) && storedCfg.packages.length > 0;
  const isLegacyVipSet =
    hasStoredPackages && storedCfg!.packages!.every(pkg => legacyPkgIds.has(pkg.id));
  const suffixBounds = normalizeSuffixBounds(
    storedCfg?.orderSuffixMinLength,
    storedCfg?.orderSuffixMaxLength
  );

  const mergedCfg: StoredSepayConfig = {
    ...defaultCfg,
    ...(storedCfg || {}),
    qrTemplate: normalizeQrTemplate(storedCfg?.qrTemplate ?? defaultCfg.qrTemplate),
    webhookUrl: String(storedCfg?.webhookUrl || defaultCfg.webhookUrl).trim() || DEFAULT_WEBHOOK_URL,
    orderPrefix: normalizeOrderPrefix(storedCfg?.orderPrefix || defaultCfg.orderPrefix),
    orderSuffixMinLength: suffixBounds.minLen,
    orderSuffixMaxLength: suffixBounds.maxLen,
    orderSuffixType: 'integer',
    packages:
      hasStoredPackages && !isLegacyVipSet
        ? storedCfg!.packages!
        : defaultCfg.packages,
    apiKey: String(storedCfg?.apiKey || process.env.SEPAY_WEBHOOK_API_KEY || '').trim(),
    hmacSecret: String(storedCfg?.hmacSecret || process.env.SEPAY_HMAC_SECRET || '').trim(),
    oauthClientId: String(storedCfg?.oauthClientId || process.env.SEPAY_OAUTH_CLIENT_ID || '').trim(),
    oauthClientSecret: String(storedCfg?.oauthClientSecret || process.env.SEPAY_OAUTH_CLIENT_SECRET || '').trim(),
  };

  const storedOrders = readJsonFile<PaymentOrder[]>(ORDERS_FILE);
  const storedWebhooks = readJsonFile<SepayWebhookLog[]>(WEBHOOKS_FILE);
  const storedVips = readJsonFile<Record<string, StoredVipRecord>>(VIPS_FILE);

  const store: SepayStore = {
    config: mergedCfg,
    orders: Array.isArray(storedOrders) ? storedOrders : [],
    webhooks: Array.isArray(storedWebhooks) ? storedWebhooks : [],
    vips: storedVips && typeof storedVips === 'object' ? storedVips : {},
  };

  globalForSepay.__tytSepayStore = store;
  return store;
}

function persistConfig(cfg: StoredSepayConfig): void {
  const store = getStore();
  store.config = cfg;
  writeJsonFile(CONFIG_FILE, cfg);
}

function persistOrders(orders: PaymentOrder[]): void {
  const store = getStore();
  store.orders = orders.slice(0, 500);
  writeJsonFile(ORDERS_FILE, store.orders);
}

function persistWebhooks(webhooks: SepayWebhookLog[]): void {
  const store = getStore();
  store.webhooks = webhooks.slice(0, 200);
  writeJsonFile(WEBHOOKS_FILE, store.webhooks);
}

function persistVips(vips: Record<string, StoredVipRecord>): void {
  const store = getStore();
  store.vips = vips;
  writeJsonFile(VIPS_FILE, store.vips);
}

function maskSecret(secret?: string): string {
  const s = String(secret || '').trim();
  if (!s) return '';
  if (s.length <= 6) return '••••••';
  return `${s.slice(0, 3)}••••••${s.slice(-3)}`;
}

export function buildSepayQrUrl(params: {
  bankCode: string;
  accountNumber: string;
  subAccount?: string;
  amountVnd: number;
  orderCode: string;
  qrTemplate?: SepayBankTemplate | string;
}): string {
  const effectiveAcc = String(params.subAccount || params.accountNumber || '').trim();
  const acc = encodeURIComponent(effectiveAcc);
  const bank = encodeURIComponent(String(params.bankCode || 'MBBank').trim());
  const amount = Math.max(0, Math.round(Number(params.amountVnd) || 0));
  const des = encodeURIComponent(String(params.orderCode || '').trim());
  const template = normalizeQrTemplate(params.qrTemplate);
  const base = `https://qr.sepay.vn/img?acc=${acc}&bank=${bank}&amount=${amount}&des=${des}`;
  return template === 'default' ? base : `${base}&template=${encodeURIComponent(template)}`;
}

export function getPublicSepayConfig(): SepayPublicConfig {
  const store = getStore();
  const cfg = store.config;
  const bounds = normalizeSuffixBounds(cfg.orderSuffixMinLength, cfg.orderSuffixMaxLength);
  const verifiedUids = Object.values(store.vips || {})
    .filter(rec => normalizeVipStatusRecord(rec).isVip)
    .map(rec => rec.uid)
    .filter(Boolean);
  return {
    enabled: Boolean(cfg.enabled),
    bankCode: cfg.bankCode,
    bankName: cfg.bankName,
    accountNumber: cfg.accountNumber,
    accountHolder: cfg.accountHolder,
    ...(cfg.subAccount ? { subAccount: cfg.subAccount } : {}),
    orderPrefix: normalizeOrderPrefix(cfg.orderPrefix),
    orderSuffixMinLength: bounds.minLen,
    orderSuffixMaxLength: bounds.maxLen,
    orderSuffixType: 'integer',
    webhookUrl: cfg.webhookUrl || DEFAULT_WEBHOOK_URL,
    qrTemplate: normalizeQrTemplate(cfg.qrTemplate),
    packages: cfg.packages.map(p => ({ ...p, features: [...p.features] })),
    verifiedUids,
    updatedAt: cfg.updatedAt,
  };
}

export function getAdminSepayConfig(): SepayAdminConfig {
  const cfg = getStore().config;
  const effectiveApiKey = cfg.apiKey || String(process.env.SEPAY_WEBHOOK_API_KEY || '').trim();
  const effectiveHmac = cfg.hmacSecret || String(process.env.SEPAY_HMAC_SECRET || '').trim();
  const effectiveOauthClientId = cfg.oauthClientId || String(process.env.SEPAY_OAUTH_CLIENT_ID || '').trim();
  const effectiveOauthClientSecret =
    cfg.oauthClientSecret || String(process.env.SEPAY_OAUTH_CLIENT_SECRET || '').trim();
  return {
    ...getPublicSepayConfig(),
    authType: cfg.authType,
    hasApiKey: Boolean(effectiveApiKey),
    apiKeyMasked: maskSecret(effectiveApiKey),
    hasHmacSecret: Boolean(effectiveHmac),
    hmacSecretMasked: maskSecret(effectiveHmac),
    oauthClientId: effectiveOauthClientId,
    hasOauthClientSecret: Boolean(effectiveOauthClientSecret),
    oauthClientSecretMasked: maskSecret(effectiveOauthClientSecret),
  };
}

interface FirebaseServerConfig {
  apiKey: string;
  projectId: string;
  firestoreDatabaseId: string;
}

function readFirebaseServerConfig(): FirebaseServerConfig {
  const envApiKey = String(
    process.env.FIREBASE_WEB_API_KEY ||
      process.env.FIREBASE_API_KEY ||
      process.env.VITE_FIREBASE_API_KEY ||
      ''
  ).trim();
  const envProjectId = String(
    process.env.FIREBASE_PROJECT_ID || process.env.VITE_FIREBASE_PROJECT_ID || ''
  ).trim();
  const envDatabaseId = String(
    process.env.FIREBASE_DATABASE_ID || process.env.VITE_FIREBASE_DATABASE_ID || ''
  ).trim();

  let fileCfg: Partial<FirebaseServerConfig> = {};
  try {
    const candidates = [
      path.resolve(process.cwd(), 'firebase-applet-config.json'),
      path.resolve(ROOT_DIR, 'firebase-applet-config.json'),
      path.resolve(MODULE_DIR, '..', '..', 'firebase-applet-config.json'),
    ];
    const cfgPath = candidates.find(p => fs.existsSync(p));
    if (cfgPath) {
      fileCfg = JSON.parse(fs.readFileSync(cfgPath, 'utf-8')) as Partial<FirebaseServerConfig>;
    }
  } catch {
    // ignore
  }

  return {
    apiKey: envApiKey || String(fileCfg.apiKey || '').trim(),
    projectId: envProjectId || String(fileCfg.projectId || '').trim(),
    firestoreDatabaseId:
      envDatabaseId || String(fileCfg.firestoreDatabaseId || '').trim() || '(default)',
  };
}

function extractBearerToken(req: any): string {
  const raw = String(req?.headers?.authorization || req?.headers?.Authorization || '').trim();
  if (!raw.toLowerCase().startsWith('bearer ')) return '';
  return raw.slice(7).trim();
}

export interface VerifiedCaller {
  uid: string;
  email?: string;
  displayName?: string;
  idToken: string;
}

export async function verifyAuthenticatedUser(req: any): Promise<VerifiedCaller> {
  const idToken = extractBearerToken(req);
  if (!idToken) {
    throw new Error('Vui lòng đăng nhập để thực hiện thao tác thanh toán.');
  }
  const fbCfg = readFirebaseServerConfig();
  if (!fbCfg.apiKey) {
    throw new Error('Máy chủ chưa cấu hình Firebase API Key để xác thực phiên người dùng.');
  }
  const resp = await fetch(
    `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(fbCfg.apiKey)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idToken }),
    }
  );
  const json = (await resp.json().catch(() => ({}))) as {
    users?: Array<{ localId?: string; email?: string; displayName?: string }>;
  };
  const user = json?.users?.[0];
  if (!resp.ok || !user?.localId) {
    throw new Error('Phiên đăng nhập không hợp lệ hoặc đã hết hạn.');
  }
  return {
    uid: String(user.localId),
    ...(user.email ? { email: String(user.email) } : {}),
    ...(user.displayName ? { displayName: String(user.displayName) } : {}),
    idToken,
  };
}

async function getFirestoreDocFields(
  fbCfg: FirebaseServerConfig,
  collectionName: string,
  docId: string,
  idToken?: string
): Promise<Record<string, any> | null> {
  if (!fbCfg.projectId || !docId) return null;
  const baseUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    fbCfg.projectId
  )}/databases/${encodeURIComponent(fbCfg.firestoreDatabaseId || '(default)')}/documents`;
  try {
    const headers: Record<string, string> = {};
    if (idToken) headers.Authorization = `Bearer ${idToken}`;
    const resp = await fetch(
      `${baseUrl}/${encodeURIComponent(collectionName)}/${encodeURIComponent(docId)}`,
      { method: 'GET', headers }
    );
    if (!resp.ok) return null;
    const json = (await resp.json().catch(() => null)) as { fields?: Record<string, any> } | null;
    if (!json?.fields) return null;
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(json.fields)) {
      if ('stringValue' in v) out[k] = String(v.stringValue);
      else if ('booleanValue' in v) out[k] = Boolean(v.booleanValue);
      else if ('integerValue' in v) out[k] = Number(v.integerValue);
      else if ('doubleValue' in v) out[k] = Number(v.doubleValue);
    }
    return out;
  } catch {
    return null;
  }
}

export async function verifyAdminCaller(req: any): Promise<VerifiedCaller> {
  const caller = await verifyAuthenticatedUser(req);
  const emailLower = (caller.email || '').trim().toLowerCase();
  if (emailLower && BOOTSTRAP_ADMIN_EMAILS.includes(emailLower)) {
    return caller;
  }
  const fbCfg = readFirebaseServerConfig();
  const userDoc = await getFirestoreDocFields(fbCfg, 'users', caller.uid, caller.idToken);
  const role = String(userDoc?.role || '').toLowerCase();
  if (role === 'admin' || role === 'super_admin') {
    return caller;
  }
  const adminDoc = await getFirestoreDocFields(fbCfg, 'admins', caller.uid, caller.idToken);
  if (adminDoc && (adminDoc.role === 'admin' || adminDoc.role === 'super_admin' || adminDoc.uid === caller.uid)) {
    return caller;
  }
  throw new Error('Bạn không có quyền Quản trị viên để cấu hình SePay hoặc chỉnh số tiền đơn hàng.');
}

function normalizeVipStatusRecord(rec?: StoredVipRecord | null): VipStatusInfo {
  if (!rec || !rec.isVip) {
    return { isVip: false, source: 'none' };
  }
  const nowMs = Date.now();
  const expiresMs = rec.vipExpiresAt ? new Date(rec.vipExpiresAt).getTime() : 0;
  if (expiresMs && Number.isFinite(expiresMs) && expiresMs <= nowMs) {
    return {
      isVip: false,
      vipTier: rec.vipTier,
      vipPackageName: rec.vipPackageName,
      vipActivatedAt: rec.vipActivatedAt,
      vipExpiresAt: rec.vipExpiresAt,
      vipOrderCode: rec.vipOrderCode,
      source: rec.source,
    };
  }
  return {
    isVip: true,
    vipTier: rec.vipTier,
    vipPackageName: rec.vipPackageName,
    vipActivatedAt: rec.vipActivatedAt,
    vipExpiresAt: rec.vipExpiresAt,
    vipOrderCode: rec.vipOrderCode,
    source: rec.source,
  };
}

export async function getUserVipStatus(req: any): Promise<VipStatusInfo> {
  const caller = await verifyAuthenticatedUser(req);
  const store = getStore();
  const memVip = normalizeVipStatusRecord(store.vips[caller.uid]);
  if (memVip.isVip) {
    return memVip;
  }
  // Check Firestore user profile in case Admin granted VIP from Firestore directly
  const fbCfg = readFirebaseServerConfig();
  const userDoc = await getFirestoreDocFields(fbCfg, 'users', caller.uid, caller.idToken);
  if (userDoc?.isVip) {
    const expiresAt = String(userDoc.vipExpiresAt || '');
    const expiresMs = expiresAt ? new Date(expiresAt).getTime() : 0;
    if (!expiresMs || expiresMs > Date.now()) {
      return {
        isVip: true,
        vipTier: String(userDoc.vipTier || 'account_verify'),
        vipPackageName: String(userDoc.vipPackageName || 'Xác Minh Tài Khoản Chính Thức (Verified)'),
        vipActivatedAt: String(userDoc.vipActivatedAt || ''),
        ...(expiresAt ? { vipExpiresAt: expiresAt } : {}),
        ...(userDoc.vipOrderCode ? { vipOrderCode: String(userDoc.vipOrderCode) } : {}),
        source: 'admin',
      };
    }
  }
  return { isVip: false, source: 'none' };
}

function generateOrderCode(
  prefix: string,
  minLen = 2,
  maxLen = 8,
  existingOrders: PaymentOrder[] = []
): string {
  const cleanPrefix = normalizeOrderPrefix(prefix);
  const bounds = normalizeSuffixBounds(minLen, maxLen);
  const targetLen = bounds.maxLen;
  const minInt = Math.pow(10, targetLen - 1);
  const maxInt = Math.pow(10, targetLen);

  for (let attempt = 0; attempt < 25; attempt++) {
    const digits = String(crypto.randomInt(minInt, maxInt));
    const candidate = `${cleanPrefix}${digits}`;
    if (!existingOrders.some(o => o.orderCode === candidate)) {
      return candidate;
    }
  }

  const fallbackDigits = String(Date.now()).slice(-targetLen).padStart(targetLen, '1');
  return `${cleanPrefix}${fallbackDigits}`;
}

export async function createUserPaymentOrder(req: any): Promise<{ ok: true; order: PaymentOrder; config: SepayPublicConfig }> {
  const caller = await verifyAuthenticatedUser(req);
  const currentVip = await getUserVipStatus(req);
  if (currentVip.isVip) {
    throw new Error(
      'Tài khoản của bạn đã được xác minh chính thức (Verified) và đang còn hiệu lực nên không thể mua lại gói Verify.'
    );
  }

  const store = getStore();
  const cfg = store.config;
  if (!cfg.enabled) {
    throw new Error('Cổng thanh toán SePay hiện đang tạm tắt bởi Quản trị viên.');
  }

  const body = parseBody(req);
  const packageId = String(body.packageId || '').trim();
  const pkg = cfg.packages.find(p => p.id === packageId && p.isActive);
  if (!pkg) {
    throw new Error('Gói xác minh tài khoản không tồn tại hoặc đang ngừng cung cấp.');
  }

  // Server-authoritative pricing: client cannot tamper with amountVnd
  const amountVnd = Math.max(1000, Math.round(Number(pkg.priceVnd) || 0));
  const orderCode = generateOrderCode(
    cfg.orderPrefix,
    cfg.orderSuffixMinLength,
    cfg.orderSuffixMaxLength,
    store.orders
  );
  const now = new Date().toISOString();
  const userName = String(body.userName || caller.displayName || caller.email || 'Người dùng').trim().slice(0, 120);

  const order: PaymentOrder = {
    id: orderCode,
    orderCode,
    uid: caller.uid,
    ...(caller.email ? { userEmail: caller.email } : {}),
    userName,
    packageId: pkg.id,
    packageName: pkg.name,
    orderType: 'vip_package',
    amountVnd,
    currency: 'VND',
    status: 'pending',
    description: `Thanh toán ${pkg.name} (${orderCode})`,
    durationDays: pkg.durationDays,
    qrUrl: buildSepayQrUrl({
      bankCode: cfg.bankCode,
      accountNumber: cfg.accountNumber,
      subAccount: cfg.subAccount,
      amountVnd,
      orderCode,
      qrTemplate: cfg.qrTemplate,
    }),
    createdAt: now,
    updatedAt: now,
  };

  persistOrders([order, ...store.orders]);
  return { ok: true, order, config: getPublicSepayConfig() };
}

export async function listUserOrders(req: any): Promise<{ ok: true; orders: PaymentOrder[]; vipStatus: VipStatusInfo }> {
  const caller = await verifyAuthenticatedUser(req);
  const store = getStore();
  const orders = store.orders
    .filter(o => o.uid === caller.uid)
    .map(o => ({
      ...o,
      qrUrl: buildSepayQrUrl({
        bankCode: store.config.bankCode,
        accountNumber: store.config.accountNumber,
        subAccount: store.config.subAccount,
        amountVnd: o.amountVnd,
        orderCode: o.orderCode,
        qrTemplate: store.config.qrTemplate,
      }),
    }));
  const vipStatus = await getUserVipStatus(req);
  return { ok: true, orders, vipStatus };
}

export async function getUserOrderStatus(req: any, orderCodeParam?: string): Promise<{
  ok: true;
  order: PaymentOrder;
  vipStatus: VipStatusInfo;
}> {
  const caller = await verifyAuthenticatedUser(req);
  const store = getStore();
  const code = String(orderCodeParam || parseBody(req).orderCode || req?.query?.orderCode || '')
    .trim()
    .toUpperCase();
  const order = store.orders.find(o => o.orderCode === code);
  if (!order) {
    throw new Error('Không tìm thấy mã đơn hàng.');
  }
  if (order.uid !== caller.uid) {
    // Allow admins to check any order too
    await verifyAdminCaller(req).catch(() => {
      throw new Error('Bạn không có quyền xem đơn hàng này.');
    });
  }
  const vipStatus = await getUserVipStatus(req);
  return {
    ok: true,
    order: {
      ...order,
      qrUrl: buildSepayQrUrl({
        bankCode: store.config.bankCode,
        accountNumber: store.config.accountNumber,
        subAccount: store.config.subAccount,
        amountVnd: order.amountVnd,
        orderCode: order.orderCode,
        qrTemplate: store.config.qrTemplate,
      }),
    },
    vipStatus,
  };
}

export async function getAdminSepayState(req: any): Promise<{
  ok: true;
  config: SepayAdminConfig;
  orders: PaymentOrder[];
  webhooks: SepayWebhookLog[];
  vips: StoredVipRecord[];
}> {
  await verifyAdminCaller(req);
  const store = getStore();
  const orders = store.orders.map(o => ({
    ...o,
    qrUrl: buildSepayQrUrl({
      bankCode: store.config.bankCode,
      accountNumber: store.config.accountNumber,
      subAccount: store.config.subAccount,
      amountVnd: o.amountVnd,
      orderCode: o.orderCode,
      qrTemplate: store.config.qrTemplate,
    }),
  }));
  return {
    ok: true,
    config: getAdminSepayConfig(),
    orders,
    webhooks: store.webhooks,
    vips: Object.values(store.vips).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
  };
}

export async function saveAdminSepayConfig(req: any): Promise<{ ok: true; config: SepayAdminConfig }> {
  await verifyAdminCaller(req);
  const body = parseBody(req);
  const store = getStore();
  const prev = store.config;

  const allowedAuthTypes: SepayAuthType[] = ['api_key', 'hmac_sha256', 'oauth2', 'none'];
  const nextAuthType = allowedAuthTypes.includes(body.authType) ? body.authType : prev.authType;
  const nextTemplate =
    body.qrTemplate !== undefined
      ? normalizeQrTemplate(body.qrTemplate)
      : normalizeQrTemplate(prev.qrTemplate);

  let nextPackages = prev.packages;
  if (Array.isArray(body.packages) && body.packages.length > 0) {
    nextPackages = body.packages.slice(0, 12).map((item: any, idx: number) => ({
      id: String(item.id || `vip_custom_${idx + 1}`).trim().slice(0, 64),
      name: String(item.name || 'Gói VIP').trim().slice(0, 120),
      subtitle: item.subtitle ? String(item.subtitle).trim().slice(0, 240) : '',
      priceVnd: Math.max(1000, Math.round(Number(item.priceVnd) || 49000)),
      durationDays: Math.max(1, Math.min(3650, Math.round(Number(item.durationDays) || 30))),
      badgeText: item.badgeText ? String(item.badgeText).trim().slice(0, 40) : '',
      isPopular: Boolean(item.isPopular),
      isActive: item.isActive !== false,
      features: Array.isArray(item.features)
        ? item.features.map((f: unknown) => String(f || '').trim()).filter(Boolean).slice(0, 12)
        : [],
    }));
  }

  const nextApiKey =
    typeof body.apiKey === 'string' && body.apiKey.trim()
      ? body.apiKey.trim()
      : body.clearApiKey
      ? ''
      : prev.apiKey || '';

  const nextHmacSecret =
    typeof body.hmacSecret === 'string' && body.hmacSecret.trim()
      ? body.hmacSecret.trim()
      : body.clearHmacSecret
      ? ''
      : prev.hmacSecret || '';

  const nextOauthClientId =
    typeof body.oauthClientId === 'string'
      ? body.oauthClientId.trim().slice(0, 120)
      : prev.oauthClientId || '';

  const nextOauthClientSecret =
    typeof body.oauthClientSecret === 'string' && body.oauthClientSecret.trim()
      ? body.oauthClientSecret.trim()
      : body.clearOauthClientSecret
      ? ''
      : prev.oauthClientSecret || '';

  const rawPrefixInput =
    typeof body.orderPrefix === 'string' ? body.orderPrefix.trim().toUpperCase() : prev.orderPrefix;
  const lettersOnlyPrefix = rawPrefixInput.replace(/[^A-Z]/g, '').slice(0, 5);
  if (typeof body.orderPrefix === 'string' && (lettersOnlyPrefix.length < 2 || lettersOnlyPrefix.length > 5)) {
    throw new Error('Tiền tố mã thanh toán phải gồm 2–5 ký tự chữ cái (A-Z), ví dụ: TYT.');
  }
  const suffixBounds = normalizeSuffixBounds(
    body.orderSuffixMinLength ?? prev.orderSuffixMinLength,
    body.orderSuffixMaxLength ?? prev.orderSuffixMaxLength
  );

  const nextWebhookUrl =
    body.webhookUrl !== undefined
      ? normalizeConfiguredWebhookUrl(body.webhookUrl)
      : prev.webhookUrl || DEFAULT_WEBHOOK_URL;

  const nextCfg: StoredSepayConfig = {
    enabled: typeof body.enabled === 'boolean' ? body.enabled : prev.enabled,
    bankCode: String(body.bankCode || prev.bankCode).trim().slice(0, 40) || 'MBBank',
    bankName: String(body.bankName || prev.bankName).trim().slice(0, 120) || 'MB Bank',
    accountNumber: String(body.accountNumber || prev.accountNumber).trim().slice(0, 40),
    accountHolder: String(body.accountHolder || prev.accountHolder).trim().slice(0, 120),
    subAccount: typeof body.subAccount === 'string' ? body.subAccount.trim().slice(0, 40) : prev.subAccount,
    orderPrefix: lettersOnlyPrefix.length >= 2 ? lettersOnlyPrefix : normalizeOrderPrefix(prev.orderPrefix),
    orderSuffixMinLength: suffixBounds.minLen,
    orderSuffixMaxLength: suffixBounds.maxLen,
    orderSuffixType: 'integer',
    webhookUrl: nextWebhookUrl,
    qrTemplate: nextTemplate,
    packages: nextPackages,
    authType: nextAuthType,
    apiKey: nextApiKey,
    hmacSecret: nextHmacSecret,
    oauthClientId: nextOauthClientId,
    oauthClientSecret: nextOauthClientSecret,
    updatedAt: new Date().toISOString(),
  };

  persistConfig(nextCfg);
  return { ok: true, config: getAdminSepayConfig() };
}

export async function createAdminCustomOrder(req: any): Promise<{ ok: true; order: PaymentOrder }> {
  const admin = await verifyAdminCaller(req);
  const body = parseBody(req);
  const store = getStore();
  const cfg = store.config;

  const targetUid = String(body.uid || admin.uid).trim();
  const userName = String(body.userName || 'Khách hàng / Doanh nghiệp').trim().slice(0, 120);
  const userEmail = body.userEmail ? String(body.userEmail).trim().slice(0, 160) : undefined;
  const packageId = String(body.packageId || 'custom_order').trim();
  const matchedPkg = cfg.packages.find(p => p.id === packageId);
  const packageName =
    String(body.packageName || matchedPkg?.name || 'Đơn hàng thanh toán tùy chỉnh').trim().slice(0, 140);
  const amountVnd = Math.max(1000, Math.round(Number(body.amountVnd) || 0));
  const durationDays = Math.max(0, Math.min(3650, Math.round(Number(body.durationDays ?? matchedPkg?.durationDays ?? 30))));
  const orderType: 'vip_package' | 'custom_order' =
    body.orderType === 'vip_package' || matchedPkg ? 'vip_package' : 'custom_order';
  const orderCode = body.orderCode
    ? String(body.orderCode).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 24)
    : generateOrderCode(
        cfg.orderPrefix,
        cfg.orderSuffixMinLength,
        cfg.orderSuffixMaxLength,
        store.orders
      );

  if (store.orders.some(o => o.orderCode === orderCode)) {
    throw new Error(`Mã đơn hàng ${orderCode} đã tồn tại.`);
  }

  const now = new Date().toISOString();
  const order: PaymentOrder = {
    id: orderCode,
    orderCode,
    uid: targetUid,
    ...(userEmail ? { userEmail } : {}),
    userName,
    packageId,
    packageName,
    orderType,
    amountVnd,
    currency: 'VND',
    status: 'pending',
    description: String(body.description || `Thanh toán đơn hàng ${orderCode}`).trim().slice(0, 240),
    customAmountConfiguredByAdmin: true,
    durationDays,
    ...(body.adminNote ? { adminNote: String(body.adminNote).trim().slice(0, 240) } : {}),
    qrUrl: buildSepayQrUrl({
      bankCode: cfg.bankCode,
      accountNumber: cfg.accountNumber,
      subAccount: cfg.subAccount,
      amountVnd,
      orderCode,
      qrTemplate: cfg.qrTemplate,
    }),
    createdAt: now,
    updatedAt: now,
  };

  persistOrders([order, ...store.orders]);
  return { ok: true, order };
}

export async function updateAdminOrder(req: any, orderCodeParam?: string): Promise<{ ok: true; order: PaymentOrder }> {
  await verifyAdminCaller(req);
  const body = parseBody(req);
  const store = getStore();
  const code = String(orderCodeParam || body.orderCode || '')
    .trim()
    .toUpperCase();
  const existing = store.orders.find(o => o.orderCode === code);
  if (!existing) {
    throw new Error('Không tìm thấy đơn hàng.');
  }
  throw new Error('Đơn hàng đã tạo không thể sửa thông tin.');
}

export async function deleteAdminOrder(
  req: any,
  orderCodeParam?: string
): Promise<{ ok: true; deletedOrderCode: string }> {
  await verifyAdminCaller(req);
  const body = parseBody(req);
  const store = getStore();
  const code = String(orderCodeParam || body.orderCode || req?.query?.orderCode || '')
    .trim()
    .toUpperCase();
  if (!code) {
    throw new Error('Thiếu mã đơn hàng cần xóa.');
  }
  const exists = store.orders.some(o => o.orderCode === code);
  if (!exists) {
    throw new Error(`Không tìm thấy đơn hàng ${code} để xóa.`);
  }
  const nextOrders = store.orders.filter(o => o.orderCode !== code);
  persistOrders(nextOrders);
  return { ok: true, deletedOrderCode: code };
}

export async function deleteUserOrder(
  req: any,
  orderCodeParam?: string
): Promise<{ ok: true; deletedOrderCode: string }> {
  const caller = await verifyAuthenticatedUser(req);
  const body = parseBody(req);
  const store = getStore();
  const code = String(orderCodeParam || body.orderCode || req?.query?.orderCode || '')
    .trim()
    .toUpperCase();
  if (!code) {
    throw new Error('Thiếu mã đơn hàng cần xóa.');
  }
  const existing = store.orders.find(o => o.orderCode === code);
  if (!existing) {
    throw new Error(`Không tìm thấy đơn hàng ${code}.`);
  }
  if (existing.uid !== caller.uid) {
    await verifyAdminCaller(req).catch(() => {
      throw new Error('Bạn không có quyền xóa đơn hàng này.');
    });
  }
  const nextOrders = store.orders.filter(o => o.orderCode !== code);
  persistOrders(nextOrders);
  return { ok: true, deletedOrderCode: code };
}

export async function deleteAdminWebhookLog(
  req: any,
  logIdParam?: string
): Promise<{ ok: true; deletedId?: string; clearedAll?: boolean; remainingCount: number }> {
  await verifyAdminCaller(req);
  const body = parseBody(req);
  const store = getStore();
  if (body.clearAll === true) {
    persistWebhooks([]);
    return { ok: true, clearedAll: true, remainingCount: 0 };
  }
  const id = String(logIdParam || body.id || req?.query?.id || '').trim();
  if (!id) {
    throw new Error('Thiếu mã nhật ký webhook cần xóa.');
  }
  const exists = store.webhooks.some(w => w.id === id);
  if (!exists) {
    throw new Error('Không tìm thấy bản ghi nhật ký webhook cần xóa.');
  }
  const nextLogs = store.webhooks.filter(w => w.id !== id);
  persistWebhooks(nextLogs);
  return { ok: true, deletedId: id, remainingCount: nextLogs.length };
}

export async function checkAdminOrderPayment(req: any): Promise<{
  ok: true;
  order: PaymentOrder;
  paid: boolean;
  matched: boolean;
  checkedAt: string;
  message: string;
}> {
  await verifyAdminCaller(req);
  const body = parseBody(req);
  const store = getStore();
  const code = String(body.orderCode || req?.query?.orderCode || '')
    .trim()
    .toUpperCase();
  if (!code) {
    throw new Error('Thiếu mã đơn hàng cần kiểm tra.');
  }

  const orderIdx = store.orders.findIndex(o => o.orderCode === code);
  if (orderIdx < 0) {
    throw new Error(`Không tìm thấy đơn hàng ${code}.`);
  }

  let order = store.orders[orderIdx];
  const checkedAt = new Date().toISOString();

  const buildFreshQrOrder = (ord: PaymentOrder): PaymentOrder => ({
    ...ord,
    qrUrl: buildSepayQrUrl({
      bankCode: store.config.bankCode,
      accountNumber: store.config.accountNumber,
      subAccount: store.config.subAccount,
      amountVnd: ord.amountVnd,
      orderCode: ord.orderCode,
      qrTemplate: store.config.qrTemplate,
    }),
  });

  if (order.status === 'paid') {
    if (order.uid && (order.orderType === 'vip_package' || (order.durationDays || 0) > 0)) {
      const existingVip = store.vips[order.uid];
      if (!existingVip?.isVip || existingVip.vipOrderCode !== order.orderCode) {
        activateVipForUser({
          uid: order.uid,
          userEmail: order.userEmail,
          userName: order.userName,
          vipTier: order.packageId,
          vipPackageName: order.packageName,
          durationDays: order.durationDays || 365,
          orderCode: order.orderCode,
          source: 'sepay',
        });
      }
    }
    return {
      ok: true,
      order: buildFreshQrOrder(order),
      paid: true,
      matched: true,
      checkedAt,
      message: `Đơn ${order.orderCode} đã thanh toán thành công (${order.paidAmountVnd ? `${order.paidAmountVnd.toLocaleString('vi-VN')} đ` : 'đã xác nhận'}) và đã kích hoạt Verify.`,
    };
  }

  // 1. Re-scan real incoming SePay webhooks recorded in log (ignore demo/test auth methods)
  const matchingIncomingLogs = store.webhooks.filter(w => {
    if (w.transferType !== 'in') return false;
    if (w.authMethod === 'demo_simulate' || w.authMethod === 'admin_manual_test') return false;
    const text = `${w.matchedOrderCode || ''} ${w.code || ''} ${w.content || ''} ${w.description || ''}`.toUpperCase();
    return text.includes(order.orderCode.toUpperCase());
  });

  if (matchingIncomingLogs.length > 0) {
    const bestLog = matchingIncomingLogs.reduce((best, cur) =>
      cur.transferAmount > best.transferAmount ? cur : best
    );
    const isPaid = bestLog.transferAmount >= order.amountVnd;
    const nextStatus: SepayOrderStatus = isPaid ? 'paid' : 'underpaid';

    const updatedOrder: PaymentOrder = buildFreshQrOrder({
      ...order,
      status: nextStatus,
      sepayTransactionId: bestLog.sepayTransactionId || order.sepayTransactionId,
      sepayReferenceCode: bestLog.referenceCode || order.sepayReferenceCode,
      sepayGateway: bestLog.gateway || order.sepayGateway,
      paidAmountVnd: bestLog.transferAmount,
      ...(isPaid ? { paidAt: checkedAt } : {}),
      updatedAt: checkedAt,
    });

    const nextOrders = [...store.orders];
    nextOrders[orderIdx] = updatedOrder;
    persistOrders(nextOrders);

    const nextLogs = store.webhooks.map(w =>
      w.id === bestLog.id
        ? {
            ...w,
            matchedOrderCode: updatedOrder.orderCode,
            matchStatus: isPaid ? ('matched_paid' as const) : ('underpaid' as const),
          }
        : w
    );
    persistWebhooks(nextLogs);

    if (isPaid && updatedOrder.uid && (updatedOrder.orderType === 'vip_package' || (updatedOrder.durationDays || 0) > 0)) {
      activateVipForUser({
        uid: updatedOrder.uid,
        userEmail: updatedOrder.userEmail,
        userName: updatedOrder.userName,
        vipTier: updatedOrder.packageId,
        vipPackageName: updatedOrder.packageName,
        durationDays: updatedOrder.durationDays || 365,
        orderCode: updatedOrder.orderCode,
        source: 'sepay',
      });
    }

    return {
      ok: true,
      order: updatedOrder,
      paid: isPaid,
      matched: true,
      checkedAt,
      message: isPaid
        ? `Đã đối soát giao dịch SePay #${bestLog.sepayTransactionId}: đơn ${updatedOrder.orderCode} đã thanh toán đủ và kích hoạt Verify.`
        : `Đã tìm thấy giao dịch #${bestLog.sepayTransactionId} nhưng số tiền chuyển (${bestLog.transferAmount.toLocaleString('vi-VN')} đ) nhỏ hơn giá trị đơn (${updatedOrder.amountVnd.toLocaleString('vi-VN')} đ).`,
    };
  }

  // 2. Optional direct SePay User API transaction check if SEPAY_USER_API_TOKEN is configured
  const sepayUserToken = String(process.env.SEPAY_USER_API_TOKEN || '').trim();
  if (sepayUserToken) {
    try {
      const qs = new URLSearchParams({ limit: '25' });
      if (store.config.accountNumber) {
        qs.set('account_number', store.config.accountNumber);
      }
      const resp = await fetch(`https://my.sepay.vn/userapi/transactions/list?${qs.toString()}`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${sepayUserToken}`,
          'Content-Type': 'application/json',
        },
      });
      if (resp.ok) {
        const json = (await resp.json().catch(() => null)) as { transactions?: Array<Record<string, any>> } | null;
        const txList = Array.isArray(json?.transactions) ? json!.transactions : [];
        const matchedTx = txList.find(tx => {
          const amountIn = Number(tx.amount_in || 0);
          if (amountIn <= 0) return false;
          const searchStr = `${tx.transaction_content || ''} ${tx.reference_number || ''} ${tx.code || ''}`.toUpperCase();
          return searchStr.includes(order.orderCode.toUpperCase());
        });
        if (matchedTx) {
          const amountIn = Math.max(0, Number(matchedTx.amount_in) || 0);
          const isPaid = amountIn >= order.amountVnd;
          const sepayTxId = Number(matchedTx.id || 0);
          const updatedOrder: PaymentOrder = buildFreshQrOrder({
            ...order,
            status: isPaid ? 'paid' : 'underpaid',
            sepayTransactionId: sepayTxId || order.sepayTransactionId,
            sepayReferenceCode: matchedTx.reference_number ? String(matchedTx.reference_number) : order.sepayReferenceCode,
            sepayGateway: matchedTx.bank_brand_name ? String(matchedTx.bank_brand_name) : store.config.bankCode,
            paidAmountVnd: amountIn,
            ...(isPaid ? { paidAt: checkedAt } : {}),
            updatedAt: checkedAt,
          });
          const nextOrders = [...store.orders];
          nextOrders[orderIdx] = updatedOrder;
          persistOrders(nextOrders);

          const logEntry: SepayWebhookLog = {
            id: `wh_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
            sepayTransactionId: sepayTxId,
            gateway: updatedOrder.sepayGateway || store.config.bankCode,
            transactionDate: String(matchedTx.transaction_date || checkedAt),
            accountNumber: String(matchedTx.account_number || store.config.accountNumber),
            subAccount: matchedTx.sub_account ? String(matchedTx.sub_account) : null,
            code: order.orderCode,
            content: String(matchedTx.transaction_content || ''),
            transferType: 'in',
            transferAmount: amountIn,
            accumulated: matchedTx.accumulated !== undefined ? Number(matchedTx.accumulated) : undefined,
            referenceCode: matchedTx.reference_number ? String(matchedTx.reference_number) : undefined,
            description: 'Kiểm tra trực tiếp qua SePay API',
            matchedOrderCode: updatedOrder.orderCode,
            matchStatus: isPaid ? 'matched_paid' : 'underpaid',
            authMethod: 'sepay_api_direct',
            receivedAt: checkedAt,
          };
          persistWebhooks([logEntry, ...store.webhooks]);

          if (isPaid && updatedOrder.uid && (updatedOrder.orderType === 'vip_package' || (updatedOrder.durationDays || 0) > 0)) {
            activateVipForUser({
              uid: updatedOrder.uid,
              userEmail: updatedOrder.userEmail,
              userName: updatedOrder.userName,
              vipTier: updatedOrder.packageId,
              vipPackageName: updatedOrder.packageName,
              durationDays: updatedOrder.durationDays || 365,
              orderCode: updatedOrder.orderCode,
              source: 'sepay',
            });
          }

          return {
            ok: true,
            order: updatedOrder,
            paid: isPaid,
            matched: true,
            checkedAt,
            message: isPaid
              ? `Đã xác nhận giao dịch thật từ SePay (#${sepayTxId}): đơn ${updatedOrder.orderCode} đã thanh toán và kích hoạt Verify.`
              : `Đã tìm thấy giao dịch #${sepayTxId} nhưng số tiền chuyển (${amountIn.toLocaleString('vi-VN')} đ) chưa đủ ${updatedOrder.amountVnd.toLocaleString('vi-VN')} đ.`,
          };
        }
      }
    } catch {
      // Non-fatal fallback to current order state
    }
  }

  order = buildFreshQrOrder(order);
  return {
    ok: true,
    order,
    paid: false,
    matched: false,
    checkedAt,
    message:
      order.status === 'underpaid'
        ? `Đơn ${order.orderCode} hiện ở trạng thái Chuyển thiếu tiền (${(order.paidAmountVnd || 0).toLocaleString('vi-VN')} đ / ${order.amountVnd.toLocaleString('vi-VN')} đ).`
        : order.status === 'cancelled'
        ? `Đơn ${order.orderCode} đã bị hủy.`
        : `Đơn ${order.orderCode} đang chờ thanh toán — chưa ghi nhận giao dịch chuyển khoản thật khớp từ SePay.`,
  };
}

export async function updateAdminUserVip(req: any): Promise<{ ok: true; vip: StoredVipRecord }> {
  await verifyAdminCaller(req);
  const body = parseBody(req);
  const uid = String(body.uid || '').trim();
  if (!uid) {
    throw new Error('Thiếu UID tài khoản.');
  }
  const grant = body.isVip !== false;
  if (!grant) {
    const store = getStore();
    const existing = store.vips[uid];
    const revoked: StoredVipRecord = {
      uid,
      userEmail: existing?.userEmail || (body.userEmail ? String(body.userEmail) : undefined),
      userName: existing?.userName || (body.userName ? String(body.userName) : undefined),
      isVip: false,
      vipTier: existing?.vipTier || 'none',
      vipPackageName: existing?.vipPackageName || '',
      vipActivatedAt: existing?.vipActivatedAt || '',
      vipExpiresAt: new Date().toISOString(),
      source: 'admin',
      updatedAt: new Date().toISOString(),
    };
    persistVips({ ...store.vips, [uid]: revoked });
    return { ok: true, vip: revoked };
  }

  const vip = activateVipForUser({
    uid,
    userEmail: body.userEmail ? String(body.userEmail) : undefined,
    userName: body.userName ? String(body.userName) : undefined,
    vipTier: String(body.vipTier || 'account_verify').trim(),
    vipPackageName: String(body.vipPackageName || 'Xác Minh Tài Khoản Chính Thức (Verified)').trim(),
    durationDays: Math.max(1, Math.min(3650, Math.round(Number(body.durationDays) || 365))),
    orderCode: body.orderCode ? String(body.orderCode) : undefined,
    source: 'admin',
  });
  return { ok: true, vip };
}

function activateVipForUser(params: {
  uid: string;
  userEmail?: string;
  userName?: string;
  vipTier: string;
  vipPackageName: string;
  durationDays: number;
  orderCode?: string;
  source: 'sepay' | 'admin';
}): StoredVipRecord {
  const store = getStore();
  const now = new Date();
  const existing = store.vips[params.uid];
  let baseMs = now.getTime();
  if (existing?.isVip && existing.vipExpiresAt) {
    const prevExp = new Date(existing.vipExpiresAt).getTime();
    if (Number.isFinite(prevExp) && prevExp > baseMs) {
      baseMs = prevExp;
    }
  }
  const expiresAt = new Date(baseMs + Math.max(1, params.durationDays) * 86_400_000).toISOString();
  const record: StoredVipRecord = {
    uid: params.uid,
    ...(params.userEmail || existing?.userEmail ? { userEmail: params.userEmail || existing?.userEmail } : {}),
    ...(params.userName || existing?.userName ? { userName: params.userName || existing?.userName } : {}),
    isVip: true,
    vipTier: params.vipTier || 'account_verify',
    vipPackageName: params.vipPackageName || 'Xác Minh Tài Khoản Chính Thức (Verified)',
    vipActivatedAt: existing?.vipActivatedAt || now.toISOString(),
    vipExpiresAt: expiresAt,
    ...(params.orderCode ? { vipOrderCode: params.orderCode } : {}),
    source: params.source,
    updatedAt: now.toISOString(),
  };
  persistVips({ ...store.vips, [params.uid]: record });
  return record;
}

function parseBody(req: any): Record<string, any> {
  const raw = req?.body;
  if (!raw) return {};
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }
  return typeof raw === 'object' ? raw : {};
}

function constantTimeEquals(aStr: string, bStr: string): boolean {
  const a = Buffer.from(aStr, 'utf8');
  const b = Buffer.from(bStr, 'utf8');
  if (a.length !== b.length || a.length === 0) return false;
  return crypto.timingSafeEqual(a, b);
}

interface OAuthTokenPayload {
  sub: string;
  typ: 'access' | 'refresh';
  scope: string;
  iat: number;
  exp: number;
}

function signSepayOAuthToken(payload: OAuthTokenPayload, secret: string): string {
  const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(encodedPayload, 'utf8').digest('base64url');
  return `${encodedPayload}.${sig}`;
}

function verifySepayOAuthToken(
  token: string,
  secret: string,
  expectedTyp: 'access' | 'refresh',
  expectedClientId?: string
): { valid: boolean; payload?: OAuthTokenPayload; error?: string } {
  const parts = String(token || '').trim().split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return { valid: false, error: 'Định dạng Bearer Token OAuth 2.0 không hợp lệ.' };
  }
  const [encodedPayload, incomingSig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', secret)
    .update(encodedPayload, 'utf8')
    .digest('base64url');
  if (!constantTimeEquals(incomingSig, expectedSig)) {
    return { valid: false, error: 'Chữ ký Token OAuth 2.0 không hợp lệ.' };
  }
  try {
    const decoded = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8')) as OAuthTokenPayload;
    const nowSec = Math.floor(Date.now() / 1000);
    if (!decoded || decoded.typ !== expectedTyp) {
      return { valid: false, error: 'Loại Token OAuth 2.0 không phù hợp.' };
    }
    if (!decoded.exp || decoded.exp <= nowSec) {
      return { valid: false, error: 'Token OAuth 2.0 đã hết hạn.' };
    }
    if (expectedClientId && decoded.sub !== expectedClientId) {
      return { valid: false, error: 'Client ID trong Token OAuth 2.0 không khớp.' };
    }
    return { valid: true, payload: decoded };
  } catch {
    return { valid: false, error: 'Không thể giải mã Token OAuth 2.0.' };
  }
}

function parseOAuthRequestBody(req: any): Record<string, any> {
  const raw = req?.body;
  if (!raw) return {};
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed.startsWith('{')) {
      try {
        const parsed = JSON.parse(trimmed);
        return parsed && typeof parsed === 'object' ? parsed : {};
      } catch {
        return {};
      }
    }
    const params = new URLSearchParams(trimmed);
    const out: Record<string, string> = {};
    params.forEach((v, k) => {
      out[k] = v;
    });
    return out;
  }
  return typeof raw === 'object' ? raw : {};
}

export function handleSepayOAuthToken(req: any): SepayWebhookResult {
  const cfg = getStore().config;
  const expectedClientId = String(
    cfg.oauthClientId || process.env.SEPAY_OAUTH_CLIENT_ID || ''
  ).trim();
  const expectedClientSecret = String(
    cfg.oauthClientSecret || process.env.SEPAY_OAUTH_CLIENT_SECRET || ''
  ).trim();

  if (!expectedClientId || !expectedClientSecret) {
    return {
      statusCode: 400,
      body: {
        error: 'invalid_client',
        error_description: 'OAuth 2.0 Client ID và Client Secret chưa được cấu hình trên máy chủ.',
      },
    };
  }

  const body = parseOAuthRequestBody(req);
  const authHeader = String(req?.headers?.authorization || req?.headers?.Authorization || '').trim();
  let basicClientId = '';
  let basicClientSecret = '';
  if (authHeader.toLowerCase().startsWith('basic ')) {
    try {
      const decoded = Buffer.from(authHeader.slice(6).trim(), 'base64').toString('utf8');
      const colonIdx = decoded.indexOf(':');
      if (colonIdx >= 0) {
        basicClientId = decodeURIComponent(decoded.slice(0, colonIdx));
        basicClientSecret = decodeURIComponent(decoded.slice(colonIdx + 1));
      }
    } catch {
      // ignore malformed basic header
    }
  }

  const incomingClientId = String(
    basicClientId || body.client_id || body.clientId || ''
  ).trim();
  const incomingClientSecret = String(
    basicClientSecret || body.client_secret || body.clientSecret || ''
  ).trim();
  const incomingRefreshToken = String(
    body.refresh_token || body.refreshToken || ''
  ).trim();
  const grantType = String(
    body.grant_type || (incomingRefreshToken ? 'refresh_token' : 'client_credentials')
  )
    .trim()
    .toLowerCase();

  const usesCamelCaseClient =
    Boolean(body.clientId || body.clientSecret || body.refreshToken) && !body.grant_type;

  if (grantType === 'refresh_token') {
    if (!incomingRefreshToken) {
      return {
        statusCode: 400,
        body: {
          error: 'invalid_request',
          error_description: 'Thiếu refresh_token.',
        },
      };
    }
    if (incomingClientId && !constantTimeEquals(incomingClientId, expectedClientId)) {
      return {
        statusCode: 401,
        body: {
          error: 'invalid_client',
          error_description: 'Client ID không hợp lệ.',
        },
      };
    }
    const verifiedRefresh = verifySepayOAuthToken(
      incomingRefreshToken,
      expectedClientSecret,
      'refresh',
      expectedClientId
    );
    if (!verifiedRefresh.valid) {
      return {
        statusCode: 401,
        body: {
          error: 'invalid_grant',
          error_description: verifiedRefresh.error || 'Refresh token không hợp lệ hoặc đã hết hạn.',
        },
      };
    }
  } else if (grantType === 'client_credentials' || grantType === 'password') {
    if (
      !incomingClientId ||
      !incomingClientSecret ||
      !constantTimeEquals(incomingClientId, expectedClientId) ||
      !constantTimeEquals(incomingClientSecret, expectedClientSecret)
    ) {
      return {
        statusCode: 401,
        body: {
          error: 'invalid_client',
          error_description: 'client_id hoặc client_secret không chính xác.',
        },
      };
    }
  } else {
    return {
      statusCode: 400,
      body: {
        error: 'unsupported_grant_type',
        error_description: 'Chỉ hỗ trợ grant_type=client_credentials hoặc grant_type=refresh_token.',
      },
    };
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const accessExpiresIn = 3600;
  const refreshExpiresIn = 30 * 86400;

  const accessToken = signSepayOAuthToken(
    {
      sub: expectedClientId,
      typ: 'access',
      scope: 'webhook',
      iat: nowSec,
      exp: nowSec + accessExpiresIn,
    },
    expectedClientSecret
  );
  const refreshToken = signSepayOAuthToken(
    {
      sub: expectedClientId,
      typ: 'refresh',
      scope: 'webhook',
      iat: nowSec,
      exp: nowSec + refreshExpiresIn,
    },
    expectedClientSecret
  );

  return {
    statusCode: 200,
    body: {
      access_token: accessToken,
      token_type: 'Bearer',
      expires_in: accessExpiresIn,
      refresh_token: refreshToken,
      scope: 'webhook',
      ...(usesCamelCaseClient
        ? {
            data: {
              accessToken,
              refreshToken,
              expiredIn: accessExpiresIn,
            },
          }
        : {}),
    },
  };
}

function verifyWebhookAuth(req: any, cfg: StoredSepayConfig): { ok: boolean; method: string; error?: string } {
  const authType = cfg.authType || 'none';
  if (authType === 'none') {
    return { ok: true, method: 'none' };
  }

  if (authType === 'api_key') {
    const expectedKey = String(cfg.apiKey || process.env.SEPAY_WEBHOOK_API_KEY || '').trim();
    if (!expectedKey) {
      return { ok: false, method: 'api_key', error: 'SePay API Key chưa được cấu hình trên máy chủ.' };
    }
    const authHeader = String(req?.headers?.authorization || req?.headers?.Authorization || '').trim();
    // Official SePay API Key format: Authorization: Apikey YOUR_API_KEY
    if (!authHeader || !/^Apikey\s+/i.test(authHeader)) {
      return {
        ok: false,
        method: 'api_key',
        error: 'Thiếu hoặc sai định dạng header Authorization: Apikey YOUR_API_KEY.',
      };
    }
    const incomingKey = authHeader.replace(/^Apikey\s+/i, '').trim();
    if (!incomingKey || !constantTimeEquals(incomingKey, expectedKey)) {
      return { ok: false, method: 'api_key', error: 'API Key xác thực SePay Webhook không hợp lệ.' };
    }
    return { ok: true, method: 'api_key' };
  }

  if (authType === 'oauth2') {
    const expectedClientId = String(
      cfg.oauthClientId || process.env.SEPAY_OAUTH_CLIENT_ID || ''
    ).trim();
    const expectedSecret = String(
      cfg.oauthClientSecret || process.env.SEPAY_OAUTH_CLIENT_SECRET || ''
    ).trim();
    if (!expectedClientId || !expectedSecret) {
      return {
        ok: false,
        method: 'oauth2',
        error: 'OAuth 2.0 Client ID và Client Secret chưa được cấu hình đầy đủ trên máy chủ.',
      };
    }
    const authHeader = String(req?.headers?.authorization || req?.headers?.Authorization || '').trim();
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    const token = match ? match[1].trim() : '';
    if (!token) {
      return { ok: false, method: 'oauth2', error: 'Thiếu header Authorization: Bearer {access_token}.' };
    }
    const verified = verifySepayOAuthToken(
      token,
      expectedSecret,
      'access',
      expectedClientId
    );
    if (!verified.valid) {
      return { ok: false, method: 'oauth2', error: verified.error || 'OAuth 2.0 Access Token không hợp lệ.' };
    }
    return { ok: true, method: 'oauth2' };
  }

  if (authType === 'hmac_sha256') {
    const secret = String(cfg.hmacSecret || process.env.SEPAY_HMAC_SECRET || '').trim();
    if (!secret) {
      return { ok: false, method: 'hmac_sha256', error: 'SePay HMAC Secret chưa được cấu hình trên máy chủ.' };
    }
    // Official SePay HMAC-SHA256 specification:
    // Headers: X-SePay-Signature: sha256={hex_hash} & X-SePay-Timestamp: {unix_seconds}
    // Signed payload: `${timestamp}.${rawBody}`
    const sigHeader = String(req?.headers?.['x-sepay-signature'] || '').trim();
    const tsHeader = String(req?.headers?.['x-sepay-timestamp'] || '').trim();

    if (!tsHeader || !/^\d+$/.test(tsHeader)) {
      return {
        ok: false,
        method: 'hmac_sha256',
        error: 'Thiếu hoặc sai định dạng header X-SePay-Timestamp (Unix timestamp giây).',
      };
    }
    const tsNum = Number(tsHeader);
    const nowSec = Math.floor(Date.now() / 1000);
    if (!Number.isFinite(tsNum) || Math.abs(nowSec - tsNum) > 300) {
      return {
        ok: false,
        method: 'hmac_sha256',
        error: 'X-SePay-Timestamp đã hết hạn hoặc chênh lệch quá 300 giây.',
      };
    }

    const sigMatch = sigHeader.match(/^sha256=([a-f0-9]{64})$/i);
    if (!sigMatch) {
      return {
        ok: false,
        method: 'hmac_sha256',
        error: 'Thiếu hoặc sai định dạng header X-SePay-Signature (chuẩn: sha256={hex_64}).',
      };
    }
    const incomingHex = sigMatch[1].toLowerCase();

    let rawBodyStr = '';
    if (req?.rawBody !== undefined && req.rawBody !== null) {
      rawBodyStr = Buffer.isBuffer(req.rawBody) ? req.rawBody.toString('utf8') : String(req.rawBody);
    } else if (typeof req?.body === 'string') {
      rawBodyStr = req.body;
    } else {
      rawBodyStr = JSON.stringify(req?.body ?? {});
    }

    const payloadToSign = `${tsHeader}.${rawBodyStr}`;
    const expectedHex = crypto
      .createHmac('sha256', secret)
      .update(payloadToSign, 'utf8')
      .digest('hex')
      .toLowerCase();

    if (!constantTimeEquals(incomingHex, expectedHex)) {
      return { ok: false, method: 'hmac_sha256', error: 'Chữ ký HMAC-SHA256 (X-SePay-Signature) không khớp.' };
    }
    return { ok: true, method: 'hmac_sha256' };
  }

  return { ok: false, method: authType, error: 'Phương thức xác thực không được hỗ trợ.' };
}

function extractOrderCodeFromWebhook(payload: Record<string, any>, store: SepayStore): string {
  const directCode = String(payload.code || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
  if (directCode && store.orders.some(o => o.orderCode === directCode)) {
    return directCode;
  }

  const searchSpace = `${String(payload.code || '')} ${String(payload.content || '')} ${String(
    payload.description || ''
  )}`.toUpperCase();

  // Check against known orders first (most reliable for custom/variable codes)
  for (const ord of store.orders) {
    if (ord.orderCode && searchSpace.includes(ord.orderCode)) {
      return ord.orderCode;
    }
  }

  // Fallback regex using configured prefix (2-5 letters) + integer suffix (2-8 digits)
  const prefix = normalizeOrderPrefix(store.config.orderPrefix);
  const { minLen, maxLen } = normalizeSuffixBounds(
    store.config.orderSuffixMinLength,
    store.config.orderSuffixMaxLength
  );
  const regex = new RegExp(`\\b(${prefix}\\d{${minLen},${maxLen}})\\b`, 'i');
  const match = searchSpace.match(regex);
  if (match?.[1]) {
    return match[1].toUpperCase();
  }
  return directCode;
}

export interface SepayWebhookResult {
  statusCode: number;
  body: Record<string, any>;
}

export function processSepayWebhook(
  req: any,
  options?: { bypassHeaderAuth?: boolean; authMethodLabel?: string }
): SepayWebhookResult {
  const store = getStore();
  const cfg = store.config;

  const authCheck = options?.bypassHeaderAuth
    ? { ok: true, method: options.authMethodLabel || 'demo_simulate' }
    : verifyWebhookAuth(req, cfg);

  if (!authCheck.ok) {
    return {
      statusCode: 401,
      body: { success: false, message: authCheck.error || 'Unauthorized' },
    };
  }

  const payload = parseBody(req);
  const sepayTxId = Number(payload.id || 0);
  const transferType = String(payload.transferType || '').toLowerCase() === 'out' ? 'out' : 'in';
  const transferAmount = Math.max(0, Number(payload.transferAmount) || 0);
  const gateway = String(payload.gateway || 'Bank').trim();
  const transactionDate = String(payload.transactionDate || new Date().toISOString()).trim();
  const accountNumber = String(payload.accountNumber || '').trim();
  const subAccount = payload.subAccount ? String(payload.subAccount).trim() : null;
  const content = String(payload.content || '').trim();
  const referenceCode = payload.referenceCode ? String(payload.referenceCode).trim() : '';
  const description = payload.description ? String(payload.description).trim() : '';
  const accumulated = payload.accumulated !== undefined ? Number(payload.accumulated) : undefined;
  const now = new Date().toISOString();

  // Deduplication check on id (> 0)
  if (
    sepayTxId > 0 &&
    store.webhooks.some(
      w => w.sepayTransactionId === sepayTxId && w.matchStatus !== 'duplicate_ignored'
    )
  ) {
    const dupLog: SepayWebhookLog = {
      id: `wh_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      sepayTransactionId: sepayTxId,
      gateway,
      transactionDate,
      accountNumber,
      subAccount,
      code: payload.code ? String(payload.code) : null,
      content,
      transferType,
      transferAmount,
      accumulated,
      referenceCode,
      description,
      matchStatus: 'duplicate_ignored',
      authMethod: authCheck.method,
      receivedAt: now,
    };
    persistWebhooks([dupLog, ...store.webhooks]);
    return {
      statusCode: 200,
      body: { success: true, duplicate: true, message: 'Giao dịch đã được xử lý trước đó.' },
    };
  }

  if (transferType !== 'in') {
    const outLog: SepayWebhookLog = {
      id: `wh_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      sepayTransactionId: sepayTxId,
      gateway,
      transactionDate,
      accountNumber,
      subAccount,
      code: payload.code ? String(payload.code) : null,
      content,
      transferType,
      transferAmount,
      accumulated,
      referenceCode,
      description,
      matchStatus: 'ignored_out',
      authMethod: authCheck.method,
      receivedAt: now,
    };
    persistWebhooks([outLog, ...store.webhooks]);
    return {
      statusCode: 200,
      body: { success: true, ignored: true, reason: 'outgoing_transfer' },
    };
  }

  const matchedOrderCode = extractOrderCodeFromWebhook(payload, store);
  const orderIdx = matchedOrderCode
    ? store.orders.findIndex(o => o.orderCode === matchedOrderCode)
    : -1;

  if (orderIdx < 0) {
    const unmatchedLog: SepayWebhookLog = {
      id: `wh_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      sepayTransactionId: sepayTxId,
      gateway,
      transactionDate,
      accountNumber,
      subAccount,
      code: payload.code ? String(payload.code) : null,
      content,
      transferType,
      transferAmount,
      accumulated,
      referenceCode,
      description,
      ...(matchedOrderCode ? { matchedOrderCode } : {}),
      matchStatus: 'unmatched',
      authMethod: authCheck.method,
      receivedAt: now,
    };
    persistWebhooks([unmatchedLog, ...store.webhooks]);
    return {
      statusCode: 200,
      body: {
        success: true,
        matched: false,
        orderCode: matchedOrderCode || null,
        message: 'Đã tiếp nhận webhook giao dịch nhưng chưa khớp mã đơn hàng chờ thanh toán.',
      },
    };
  }

  const order = store.orders[orderIdx];
  const isPaid = transferAmount >= order.amountVnd;
  const nextStatus: SepayOrderStatus = isPaid ? 'paid' : 'underpaid';

  const updatedOrder: PaymentOrder = {
    ...order,
    status: order.status === 'paid' ? 'paid' : nextStatus,
    sepayTransactionId: sepayTxId || order.sepayTransactionId,
    sepayReferenceCode: referenceCode || order.sepayReferenceCode,
    sepayGateway: gateway || order.sepayGateway,
    paidAmountVnd: transferAmount,
    ...(isPaid ? { paidAt: now } : {}),
    updatedAt: now,
  };

  const nextOrders = [...store.orders];
  nextOrders[orderIdx] = updatedOrder;
  persistOrders(nextOrders);

  let activatedVip: StoredVipRecord | undefined;
  if (isPaid && updatedOrder.uid && (updatedOrder.orderType === 'vip_package' || (updatedOrder.durationDays || 0) > 0)) {
    activatedVip = activateVipForUser({
      uid: updatedOrder.uid,
      userEmail: updatedOrder.userEmail,
      userName: updatedOrder.userName,
      vipTier: updatedOrder.packageId,
      vipPackageName: updatedOrder.packageName,
      durationDays: updatedOrder.durationDays || 30,
      orderCode: updatedOrder.orderCode,
      source: 'sepay',
    });
  }

  const logEntry: SepayWebhookLog = {
    id: `wh_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
    sepayTransactionId: sepayTxId,
    gateway,
    transactionDate,
    accountNumber,
    subAccount,
    code: payload.code ? String(payload.code) : matchedOrderCode,
    content,
    transferType,
    transferAmount,
    accumulated,
    referenceCode,
    description,
    matchedOrderCode: updatedOrder.orderCode,
    matchStatus: isPaid ? 'matched_paid' : 'underpaid',
    authMethod: authCheck.method,
    receivedAt: now,
  };
  persistWebhooks([logEntry, ...store.webhooks]);

  return {
    statusCode: 200,
    body: {
      success: true,
      matched: true,
      order: updatedOrder,
      vipActivated: Boolean(activatedVip),
      vipStatus: activatedVip ? normalizeVipStatusRecord(activatedVip) : undefined,
    },
  };
}

export async function simulateSepayDemoPayment(req: any): Promise<Record<string, any>> {
  await verifyAdminCaller(req);
  const body = parseBody(req);
  const store = getStore();
  const code = String(body.orderCode || '').trim().toUpperCase();
  if (!code) {
    throw new Error('Thiếu mã đơn hàng để chạy Sandbox thành công.');
  }

  const orderIdx = store.orders.findIndex(o => o.orderCode === code);
  if (orderIdx < 0) {
    throw new Error(`Không tìm thấy đơn hàng ${code}.`);
  }

  const order = store.orders[orderIdx];
  if (order.status === 'cancelled') {
    throw new Error(`Đơn hàng ${code} đã bị hủy.`);
  }

  const buildFreshQr = (ord: PaymentOrder): PaymentOrder => ({
    ...ord,
    qrUrl: buildSepayQrUrl({
      bankCode: store.config.bankCode,
      accountNumber: store.config.accountNumber,
      subAccount: store.config.subAccount,
      amountVnd: ord.amountVnd,
      orderCode: ord.orderCode,
      qrTemplate: store.config.qrTemplate,
    }),
  });

  if (order.status === 'paid') {
    let existingVip = order.uid ? store.vips[order.uid] : undefined;
    if (order.uid && (!existingVip?.isVip || existingVip.vipOrderCode !== order.orderCode) && (order.orderType === 'vip_package' || (order.durationDays || 0) > 0)) {
      existingVip = activateVipForUser({
        uid: order.uid,
        userEmail: order.userEmail,
        userName: order.userName,
        vipTier: order.packageId,
        vipPackageName: order.packageName,
        durationDays: order.durationDays || 365,
        orderCode: order.orderCode,
        source: 'admin',
      });
    }
    return {
      ok: true,
      sandbox: true,
      order: buildFreshQr(order),
      vipStatus: normalizeVipStatusRecord(existingVip),
    };
  }

  const now = new Date().toISOString();
  const sandboxTxId = 900000000 + crypto.randomInt(100000, 99999999);
  const sandboxRef = `SANDBOX-${order.orderCode}`;

  const updatedOrder: PaymentOrder = buildFreshQr({
    ...order,
    status: 'paid',
    sepayTransactionId: sandboxTxId,
    sepayReferenceCode: sandboxRef,
    sepayGateway: store.config.bankCode || 'SePay Sandbox',
    paidAmountVnd: order.amountVnd,
    paidAt: now,
    updatedAt: now,
    adminNote: order.adminNote
      ? `${order.adminNote} · Sandbox thành công (Admin)`
      : 'Sandbox thành công (Admin)',
  });

  const nextOrders = [...store.orders];
  nextOrders[orderIdx] = updatedOrder;
  persistOrders(nextOrders);

  let activatedVip: StoredVipRecord | undefined;
  if (updatedOrder.uid && (updatedOrder.orderType === 'vip_package' || (updatedOrder.durationDays || 0) > 0)) {
    activatedVip = activateVipForUser({
      uid: updatedOrder.uid,
      userEmail: updatedOrder.userEmail,
      userName: updatedOrder.userName,
      vipTier: updatedOrder.packageId,
      vipPackageName: updatedOrder.packageName,
      durationDays: updatedOrder.durationDays || 365,
      orderCode: updatedOrder.orderCode,
      source: 'admin',
    });
  }

  const sandboxLog: SepayWebhookLog = {
    id: `wh_sandbox_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
    sepayTransactionId: sandboxTxId,
    gateway: `${store.config.bankCode || 'MBBank'} (Sandbox Admin)`,
    transactionDate: now,
    accountNumber: store.config.subAccount || store.config.accountNumber,
    subAccount: store.config.subAccount || null,
    code: updatedOrder.orderCode,
    content: `SANDBOX ${updatedOrder.orderCode}`,
    transferType: 'in',
    transferAmount: updatedOrder.amountVnd,
    referenceCode: sandboxRef,
    description: 'Sandbox thành công kích hoạt trực tiếp bởi Admin',
    matchedOrderCode: updatedOrder.orderCode,
    matchStatus: 'matched_paid',
    authMethod: 'admin_sandbox',
    receivedAt: now,
  };
  persistWebhooks([sandboxLog, ...store.webhooks]);

  return {
    ok: true,
    sandbox: true,
    order: updatedOrder,
    vipStatus: normalizeVipStatusRecord(activatedVip),
  };
}

export async function testAdminWebhookEndpoint(req: any): Promise<Record<string, any>> {
  await verifyAdminCaller(req);
  throw new Error('Chức năng gửi thử nghiệm Webhook giả lập đã tắt. Hệ thống đã đưa vào hoạt động chính thức và chỉ tiếp nhận thông báo chuyển khoản thực tế từ SePay.');
}

export async function adminMarkOrderPaid(req: any): Promise<{ ok: true; order: PaymentOrder }> {
  await verifyAdminCaller(req);
  const body = parseBody(req);
  const store = getStore();
  const code = String(body.orderCode || '').trim().toUpperCase();
  const orderIdx = store.orders.findIndex(o => o.orderCode === code);
  if (orderIdx < 0) {
    throw new Error(`Không tìm thấy đơn hàng ${code}.`);
  }
  const order = store.orders[orderIdx];
  const now = new Date().toISOString();
  const updatedOrder: PaymentOrder = {
    ...order,
    status: 'paid',
    paidAmountVnd: order.amountVnd,
    paidAt: now,
    updatedAt: now,
    adminNote: body.adminNote ? String(body.adminNote).trim() : (order.adminNote ? `${order.adminNote} · Xác nhận thủ công bởi Admin` : 'Xác nhận thủ công bởi Admin'),
  };
  const nextOrders = [...store.orders];
  nextOrders[orderIdx] = updatedOrder;
  persistOrders(nextOrders);

  if (updatedOrder.uid && (updatedOrder.orderType === 'vip_package' || (updatedOrder.durationDays || 0) > 0)) {
    activateVipForUser({
      uid: updatedOrder.uid,
      userEmail: updatedOrder.userEmail,
      userName: updatedOrder.userName,
      vipTier: updatedOrder.packageId,
      vipPackageName: updatedOrder.packageName,
      durationDays: updatedOrder.durationDays || 365,
      orderCode: updatedOrder.orderCode,
      source: 'admin',
    });
  }

  return { ok: true, order: updatedOrder };
}
