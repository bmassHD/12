import {
  addFundExpense,
  adminMarkOrderPaid,
  checkAdminOrderPayment,
  createAdminCustomOrder,
  createUserPaymentOrder,
  deleteAdminFund,
  deleteAdminOrder,
  deleteAdminWebhookLog,
  deleteUserOrder,
  getAdminFundsState,
  getAdminSepayState,
  getPublicSepayConfig,
  getUserOrderStatus,
  getUserVipStatus,
  listUserOrders,
  saveAdminFund,
  saveAdminSepayConfig,
  simulateSepayDemoPayment,
  testAdminWebhookEndpoint,
  updateAdminOrder,
  updateAdminUserVip,
} from '../../src/server/sepayService';

function resolveAction(req: any): string {
  const raw = req.query?.action;
  if (typeof raw === 'string' && raw.trim()) return raw.trim().toLowerCase();
  if (Array.isArray(raw) && raw[0]) return String(raw[0]).trim().toLowerCase();
  try {
    const pathname = new URL(req.url || '', 'http://localhost').pathname;
    const parts = pathname.split('/').filter(Boolean);
    const sepayIdx = parts.indexOf('sepay');
    if (sepayIdx >= 0) {
      return parts.slice(sepayIdx + 1).join('/').toLowerCase();
    }
    return (parts[parts.length - 1] || '').toLowerCase();
  } catch {
    return '';
  }
}

export default async function handler(req: any, res: any) {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  const action = resolveAction(req);

  try {
    if (action === 'public-config' && req.method === 'GET') {
      return res.status(200).json({ ok: true, config: getPublicSepayConfig() });
    }
    if (action === 'my-vip-status' && req.method === 'GET') {
      const vipStatus = await getUserVipStatus(req);
      return res.status(200).json({ ok: true, vipStatus });
    }
    if (action === 'orders') {
      if (req.method === 'GET') {
        return res.status(200).json(await listUserOrders(req));
      }
      if (req.method === 'POST') {
        return res.status(200).json(await createUserPaymentOrder(req));
      }
      if (req.method === 'DELETE') {
        return res.status(200).json(await deleteUserOrder(req));
      }
    }
    if (action === 'order-delete' && (req.method === 'POST' || req.method === 'DELETE')) {
      return res.status(200).json(await deleteUserOrder(req));
    }
    if (action.startsWith('orders/') && !action.endsWith('/status') && req.method === 'DELETE') {
      const orderCode = action.split('/')[1] || '';
      return res.status(200).json(await deleteUserOrder(req, orderCode));
    }
    if (action.startsWith('orders/') && action.endsWith('/status') && req.method === 'GET') {
      const orderCode = action.split('/')[1] || '';
      return res.status(200).json(await getUserOrderStatus(req, orderCode));
    }
    if (action === 'order-status' && req.method === 'GET') {
      return res.status(200).json(await getUserOrderStatus(req));
    }
    if (action === 'demo-simulate' && req.method === 'POST') {
      return res.status(200).json(await simulateSepayDemoPayment(req));
    }
    if (action === 'admin-state' && req.method === 'GET') {
      return res.status(200).json(await getAdminSepayState(req));
    }
    if (action === 'admin-config' && req.method === 'POST') {
      return res.status(200).json(await saveAdminSepayConfig(req));
    }
    if (action === 'admin-orders' && req.method === 'POST') {
      return res.status(200).json(await createAdminCustomOrder(req));
    }
    if (action === 'admin-order-update' && (req.method === 'PATCH' || req.method === 'POST')) {
      return res.status(200).json(await updateAdminOrder(req));
    }
    if (action === 'admin-order-delete' && (req.method === 'POST' || req.method === 'DELETE')) {
      return res.status(200).json(await deleteAdminOrder(req));
    }
    if (action.startsWith('admin/orders/') && req.method === 'DELETE') {
      const orderCode = action.split('/')[2] || '';
      return res.status(200).json(await deleteAdminOrder(req, orderCode));
    }
    if (action === 'admin-vip' && req.method === 'POST') {
      return res.status(200).json(await updateAdminUserVip(req));
    }
    if (action === 'admin-order-check' && req.method === 'POST') {
      return res.status(200).json(await checkAdminOrderPayment(req));
    }
    if (action === 'admin-webhook-delete' && (req.method === 'POST' || req.method === 'DELETE')) {
      return res.status(200).json(await deleteAdminWebhookLog(req));
    }
    if (action.startsWith('admin/webhooks/') && req.method === 'DELETE') {
      const logId = action.split('/')[2] || '';
      return res.status(200).json(await deleteAdminWebhookLog(req, logId));
    }
    if (action === 'admin-test-webhook' && req.method === 'POST') {
      return res.status(200).json(await testAdminWebhookEndpoint(req));
    }
    if (action === 'admin-order-mark-paid' && req.method === 'POST') {
      return res.status(200).json(await adminMarkOrderPaid(req));
    }
    if (action === 'admin-funds') {
      if (req.method === 'GET') {
        return res.status(200).json(await getAdminFundsState(req));
      }
      if (req.method === 'POST') {
        return res.status(200).json(await saveAdminFund(req));
      }
      if (req.method === 'DELETE') {
        return res.status(200).json(await deleteAdminFund(req));
      }
    }
    if (action === 'admin-funds/expense' && req.method === 'POST') {
      return res.status(200).json(await addFundExpense(req));
    }
    return res.status(404).json({ ok: false, error: 'Endpoint SePay không tồn tại.' });
  } catch (err: any) {
    const msg = err?.message || 'Lỗi xử lý yêu cầu SePay.';
    const status = msg.includes('đăng nhập') || msg.includes('hết hạn') ? 401 : msg.includes('quyền') ? 403 : 400;
    return res.status(status).json({ ok: false, error: msg });
  }
}
