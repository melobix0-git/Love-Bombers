import { createHash } from 'node:crypto';
import {
  getInvitation,
  getStoredValue,
  saveInvitation,
  saveStoredValue,
  StorageNotConfiguredError,
} from './_storage.js';
import { enforceRateLimit, RateLimitError } from './_rate_limit.js';
import {
  createTransactionReference,
  getPlanDetails,
  getWebhookHash,
  normalizeCurrency,
  initializeFlutterwavePayment,
  PaymentConfigurationError,
  PaymentProviderError,
  verifyFlutterwaveTransaction,
} from './_payment.js';
import { PRO_FEATURES } from './_pro.js';

const PENDING_PREFIX = 'love-bomber:payment:pending:';
const CUSTOMER_PREFIX = 'love-bomber:payment:customer:';
const COMPLETED_PREFIX = 'love-bomber:payment:completed:';
const PENDING_TTL_SECONDS = 2 * 60 * 60;
const CUSTOMER_TTL_SECONDS = 400 * 24 * 60 * 60;

class PaymentApiError extends Error {
  constructor(status, message, code = 'PAYMENT_ERROR') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function text(value, fallback = '', maxLength = 160) {
  if (typeof value !== 'string') return fallback;
  return value.trim().slice(0, maxLength);
}

function email(value) {
  const candidate = text(value, '', 160).toLowerCase();
  return candidate && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(candidate) ? candidate : '';
}

function phone(value) {
  const candidate = text(value, '', 30);
  return candidate && /^[+\d][\d\s().-]{6,28}$/.test(candidate) ? candidate : '';
}

function hashToken(value) {
  return createHash('sha256').update(value).digest('hex');
}

function hashEmail(value) {
  return createHash('sha256').update(value.toLowerCase()).digest('hex');
}

function pendingKey(txRef) {
  return `${PENDING_PREFIX}${txRef}`;
}

function customerKey(customerEmail) {
  return `${CUSTOMER_PREFIX}${hashEmail(customerEmail)}`;
}

function completedKey(txRef) {
  return `${COMPLETED_PREFIX}${txRef}`;
}

function parseBody(req) {
  if (!req.body) return {};
  if (typeof req.body === 'object') return req.body;
  try {
    return JSON.parse(req.body);
  } catch {
    throw new PaymentApiError(400, 'Request body must be valid JSON.', 'INVALID_JSON');
  }
}

function requestHeader(req, name) {
  const value = req.headers?.[name] || req.headers?.[name.toLowerCase()];
  return Array.isArray(value) ? value[0] : String(value || '').trim();
}

function baseUrl(req) {
  const configured = process.env.APP_URL?.trim().replace(/\/$/, '');
  if (configured) return configured;
  const protocol = requestHeader(req, 'x-forwarded-proto') || 'https';
  const host = requestHeader(req, 'x-forwarded-host') || requestHeader(req, 'host') || 'localhost';
  return `${protocol}://${host}`;
}

function invitationUrl(id, req) {
  return `${baseUrl(req)}/?id=${encodeURIComponent(id)}`;
}

function statusUrl(id, token, req) {
  return `${baseUrl(req)}/?mode=status&id=${encodeURIComponent(id)}&token=${encodeURIComponent(token)}`;
}

function isExpired(invitation) {
  return invitation?.expiresAt && new Date(invitation.expiresAt).getTime() <= Date.now();
}

function hasValidManageToken(invitation, token) {
  return Boolean(token && invitation?.manageTokenHash && hashToken(token) === invitation.manageTokenHash);
}

function hasActivePro(invitation) {
  if (!invitation?.pro?.active) return false;
  return !invitation.pro.activeUntil || new Date(invitation.pro.activeUntil).getTime() > Date.now();
}

function successfulTransaction(data) {
  return String(data?.status || '').toLowerCase() === 'successful';
}

function sameAmount(data, pending) {
  return Number.isFinite(Number(data?.amount))
    && Math.abs(Number(data.amount) - Number(pending.amount)) < 0.000001;
}

function sameCurrency(data, pending) {
  return String(data?.currency || '').toUpperCase() === String(pending.currency || '').toUpperCase();
}

function sameCustomer(data, pending) {
  const transactionEmail = email(data?.customer?.email);
  return !transactionEmail || transactionEmail === pending.customerEmail;
}

async function getPendingPayment(txRef) {
  if (!txRef) return null;
  return getStoredValue(pendingKey(txRef));
}

async function findPendingPayment(txRef, transactionData, isWebhook) {
  const direct = await getPendingPayment(txRef);
  if (direct) return { pending: direct, matchedBy: 'transaction' };
  if (!isWebhook) return { pending: null, matchedBy: '' };

  const transactionEmail = email(transactionData?.customer?.email);
  if (!transactionEmail) return { pending: null, matchedBy: '' };
  const customerRecord = await getStoredValue(customerKey(transactionEmail));
  if (!customerRecord) return { pending: null, matchedBy: '' };
  return {
    pending: { ...customerRecord, txRef: txRef || transactionData?.tx_ref || '', allowDifferentTxRef: true },
    matchedBy: 'customer',
  };
}

async function initializePayment(body, req) {
  const invitationId = text(body.invitationId, '', 80);
  const token = text(body.token, '', 160);
  const plan = body.plan === 'creator' ? 'creator' : body.plan === 'invitation' ? 'invitation' : '';
  const requestedCurrency = text(body.currency, '', 3).toUpperCase();
  const customerEmail = email(body.customerEmail);
  if (!invitationId || !token) throw new PaymentApiError(400, 'A private status token is required.', 'PAYMENT_ACCESS_REQUIRED');
  if (!plan) throw new PaymentApiError(422, 'Choose a valid Pro plan.', 'PLAN_INVALID');
  if (requestedCurrency && !normalizeCurrency(requestedCurrency)) throw new PaymentApiError(422, 'Choose a supported payment currency.', 'CURRENCY_INVALID');
  if (!customerEmail) throw new PaymentApiError(422, 'A valid email is required for payment receipts.', 'CUSTOMER_EMAIL_INVALID');

  const invitation = await getInvitation(invitationId);
  if (!invitation || !hasValidManageToken(invitation, token)) {
    throw new PaymentApiError(403, 'That private status link is not valid.', 'PAYMENT_ACCESS_DENIED');
  }
  if (isExpired(invitation)) throw new PaymentApiError(410, 'This invitation has expired.', 'INVITATION_EXPIRED');
  if (hasActivePro(invitation)) throw new PaymentApiError(409, 'Pro is already active for this invitation.', 'PRO_ALREADY_ACTIVE');

  const details = getPlanDetails(plan, requestedCurrency);
  const txRef = createTransactionReference();
  const pending = {
    txRef,
    invitationId,
    manageTokenHash: hashToken(token),
    customerEmail,
    customerName: invitation.myName || 'Love Bomber creator',
    customerPhone: phone(invitation.senderPhone),
    plan: details.plan,
    amount: details.amount,
    currency: details.currency,
    accessDays: details.accessDays,
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + PENDING_TTL_SECONDS * 1000).toISOString(),
  };

  await saveStoredValue(pendingKey(txRef), pending, PENDING_TTL_SECONDS);
  try {
    const checkout = await initializeFlutterwavePayment({
      transactionReference: txRef,
      plan: details.plan,
      amount: details.amount,
      currency: details.currency,
      customer: {
        email: customerEmail,
        name: pending.customerName,
        phone: pending.customerPhone,
      },
      redirectUrl: `${baseUrl(req)}/?payment=return`,
      paymentPlanId: details.paymentPlanId,
      invitationId,
    });
    await saveStoredValue(pendingKey(txRef), { ...pending, checkoutUrl: checkout.checkoutUrl }, PENDING_TTL_SECONDS);

    if (plan === 'creator') {
      try {
        await saveStoredValue(customerKey(customerEmail), {
          ...pending,
          checkoutUrl: checkout.checkoutUrl,
          lastTransactionId: '',
        }, CUSTOMER_TTL_SECONDS);
      } catch (error) {
        console.error('Could not store creator subscription mapping:', error);
      }
    }

    return {
      txRef,
      checkoutUrl: checkout.checkoutUrl,
      plan,
      amount: details.amount,
      currency: details.currency,
    };
  } catch (error) {
    try {
      await saveStoredValue(pendingKey(txRef), { ...pending, status: 'provider_error' }, PENDING_TTL_SECONDS);
    } catch (recordError) {
      console.error('Could not mark failed payment intent:', recordError);
    }
    throw error;
  }
}

async function settlePayment({ transactionId, txRef = '', token = '', req, isWebhook = false }) {
  const transactionData = await verifyFlutterwaveTransaction(transactionId);
  const providerTxRef = text(transactionData.tx_ref, '', 200);
  const reference = providerTxRef || text(txRef, '', 200);
  const { pending, matchedBy } = await findPendingPayment(reference, transactionData, isWebhook);

  if (!pending) {
    throw new PaymentApiError(404, 'That payment could not be matched to an invitation.', 'PAYMENT_NOT_FOUND');
  }
  if (!isWebhook && !hasValidManageToken({ manageTokenHash: pending.manageTokenHash }, token)) {
    throw new PaymentApiError(403, 'That payment confirmation link is not valid.', 'PAYMENT_ACCESS_DENIED');
  }
  if (!successfulTransaction(transactionData)) {
    throw new PaymentApiError(402, 'The payment was not completed.', 'PAYMENT_NOT_SUCCESSFUL');
  }
  if (!sameAmount(transactionData, pending) || !sameCurrency(transactionData, pending) || !sameCustomer(transactionData, pending)) {
    throw new PaymentApiError(400, 'The payment details could not be verified.', 'PAYMENT_DETAILS_MISMATCH');
  }
  if (!pending.allowDifferentTxRef && providerTxRef && providerTxRef !== pending.txRef) {
    throw new PaymentApiError(400, 'The payment reference could not be verified.', 'PAYMENT_REFERENCE_MISMATCH');
  }

  const invitation = await getInvitation(pending.invitationId);
  if (!invitation) throw new PaymentApiError(404, 'The invitation for this payment could not be found.', 'INVITATION_NOT_FOUND');
  if (isExpired(invitation)) throw new PaymentApiError(410, 'This invitation has expired.', 'INVITATION_EXPIRED');

  const transactionReference = providerTxRef || pending.txRef;
  const paymentId = String(transactionData.id || transactionId);
  const activeUntil = new Date(Date.now() + pending.accessDays * 24 * 60 * 60 * 1000).toISOString();
  const currentExpiry = new Date(invitation.expiresAt || 0).getTime();
  const extendedExpiresAt = new Date(Math.max(
    Number.isFinite(currentExpiry) ? currentExpiry : 0,
    new Date(activeUntil).getTime(),
  )).toISOString();
  const alreadyApplied = invitation.pro?.transactionId === paymentId && hasActivePro(invitation);
  const updated = alreadyApplied
    ? invitation
    : {
      ...invitation,
      pro: {
        active: true,
        plan: pending.plan,
        features: PRO_FEATURES,
        transactionId: paymentId,
        txRef: transactionReference,
        purchasedAt: invitation.pro?.purchasedAt || new Date().toISOString(),
        activeUntil,
      },
      expiresAt: extendedExpiresAt,
      updatedAt: new Date().toISOString(),
    };

  if (!alreadyApplied) await saveInvitation(invitation.id, updated);
  await saveStoredValue(completedKey(transactionReference), {
    invitationId: invitation.id,
    plan: pending.plan,
    transactionId: paymentId,
    completedAt: new Date().toISOString(),
    activeUntil: updated.pro.activeUntil,
  }, Math.max(pending.accessDays * 24 * 60 * 60, PENDING_TTL_SECONDS));

  if (pending.plan === 'creator' && pending.customerEmail) {
    await saveStoredValue(customerKey(pending.customerEmail), {
      ...pending,
      lastTransactionId: paymentId,
      lastTxRef: transactionReference,
      activeUntil: updated.pro.activeUntil,
    }, CUSTOMER_TTL_SECONDS);
  }

  const result = {
    invitationId: invitation.id,
    invitationLink: invitationUrl(invitation.id, req),
    plan: pending.plan,
    activeUntil: updated.pro.activeUntil,
    transactionId: paymentId,
    matchedBy,
  };
  if (token && hasValidManageToken(invitation, token)) result.statusLink = statusUrl(invitation.id, token, req);
  return result;
}

async function handleWebhook(req) {
  const expectedHash = getWebhookHash();
  const receivedHash = requestHeader(req, 'verif-hash');
  if (!expectedHash) throw new PaymentApiError(503, 'Payment webhooks are not configured.', 'WEBHOOK_NOT_CONFIGURED');
  if (!receivedHash || receivedHash !== expectedHash) {
    throw new PaymentApiError(401, 'Webhook signature is not valid.', 'WEBHOOK_UNAUTHORIZED');
  }

  const body = parseBody(req);
  if (body.event !== 'charge.completed' || !body.data?.id) {
    return { received: true, processed: false };
  }

  try {
    const result = await settlePayment({
      transactionId: body.data.id,
      txRef: text(body.data.tx_ref, '', 200),
      req,
      isWebhook: true,
    });
    return { received: true, processed: true, invitationId: result.invitationId };
  } catch (error) {
    if (error instanceof PaymentApiError && ['PAYMENT_NOT_SUCCESSFUL', 'PAYMENT_NOT_FOUND'].includes(error.code)) {
      console.warn('Flutterwave webhook was acknowledged without entitlement:', error.message);
      return { received: true, processed: false };
    }
    throw error;
  }
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  try {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return res.status(405).json({ ok: false, error: 'Method not allowed.' });
    }
    enforceRateLimit(req);

    if (requestHeader(req, 'verif-hash')) {
      const webhookResult = await handleWebhook(req);
      return res.status(200).json({ ok: true, ...webhookResult });
    }

    const body = parseBody(req);
    if (body.action === 'initialize') {
      const payment = await initializePayment(body, req);
      return res.status(200).json({ success: true, ...payment });
    }
    if (body.action === 'verify') {
      const txRef = text(body.txRef, '', 200);
      const transactionId = text(body.transactionId, '', 40);
      const token = text(body.token, '', 160);
      if (!txRef || !transactionId || !token) {
        throw new PaymentApiError(400, 'Payment confirmation details are incomplete.', 'PAYMENT_CONFIRMATION_INCOMPLETE');
      }
      const payment = await settlePayment({ transactionId, txRef, token, req });
      return res.status(200).json({ success: true, ...payment });
    }

    throw new PaymentApiError(400, 'Invalid payment action.', 'PAYMENT_ACTION_INVALID');
  } catch (error) {
    if (error instanceof RateLimitError) {
      res.setHeader('Retry-After', String(error.retryAfter));
      return res.status(429).json({ error: error.message, code: 'RATE_LIMITED' });
    }
    if (error instanceof StorageNotConfiguredError) {
      return res.status(503).json({ error: 'Durable invitation storage is not configured.', code: 'STORAGE_NOT_CONFIGURED' });
    }
    if (error instanceof PaymentConfigurationError) {
      return res.status(503).json({ error: error.message, code: 'PAYMENT_NOT_CONFIGURED' });
    }
    if (error instanceof PaymentProviderError) {
      console.error('Flutterwave payment error:', error);
      return res.status(502).json({ error: 'The payment provider is unavailable. Please try again.', code: 'PAYMENT_PROVIDER_ERROR' });
    }
    if (error instanceof PaymentApiError) {
      return res.status(error.status).json({ error: error.message, code: error.code });
    }

    console.error('Payment API error:', error);
    return res.status(500).json({ error: 'Something went wrong with payment verification.', code: 'PAYMENT_SERVER_ERROR' });
  }
}

