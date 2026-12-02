import { getEmailStatus } from './_email.js';
import { getPaymentStatus } from './_payment.js';
import { checkStorage, StorageNotConfiguredError } from './_storage.js';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ ok: false, error: 'Method not allowed.' });
  }

  try {
    const storage = await checkStorage();
    return res.status(200).json({
      ok: true,
      storage,
      email: getEmailStatus(),
      payment: getPaymentStatus(),
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    if (error instanceof StorageNotConfiguredError) {
      return res.status(503).json({
        ok: false,
        code: 'STORAGE_NOT_CONFIGURED',
        email: getEmailStatus(),
        payment: getPaymentStatus(),
        error: 'Durable invitation storage is not configured.',
      });
    }

    console.error('Health check failed:', error);
    return res.status(503).json({
      ok: false,
      code: 'STORAGE_UNAVAILABLE',
      email: getEmailStatus(),
      payment: getPaymentStatus(),
      error: 'Storage is unavailable.',
    });
  }
}
