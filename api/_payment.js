import { randomBytes } from 'node:crypto';

const FLUTTERWAVE_API = 'https://api.flutterwave.com/v3';
const PAYMENT_TIMEOUT_MS = 12_000;
const DEFAULT_CURRENCY = 'USD';
const SUPPORTED_CURRENCIES = ['USD', 'NGN'];
const DEFAULT_INVITATION_ACCESS_DAYS = 365;
const DEFAULT_CREATOR_ACCESS_DAYS = 31;

export class PaymentConfigurationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PaymentConfigurationError';
  }
}

export class PaymentProviderError extends Error {
  constructor(message, options = {}) {
    super(message, options);
    this.name = 'PaymentProviderError';
  }
}

function configuredValue(name) {
  return process.env[name]?.trim() || '';
}

function positiveAmount(name) {
  const value = Number(configuredValue(name));
  return Number.isFinite(value) && value > 0 ? value : null;
}

function accessDays(name, fallback) {
  const value = Number.parseInt(configuredValue(name) || String(fallback), 10);
  return Number.isFinite(value) ? Math.min(Math.max(value, 1), 730) : fallback;
}

export function normalizeCurrency(value = '') {
  const candidate = String(value || '').trim().toUpperCase();
  return SUPPORTED_CURRENCIES.includes(candidate) ? candidate : '';
}

function defaultCurrency() {
  return normalizeCurrency(configuredValue('PAYMENT_CURRENCY')) || DEFAULT_CURRENCY;
}

function amountFor(plan, currency) {
  const suffix = currency.toUpperCase();
  const currencySpecificName = plan === 'invitation'
    ? `PRO_INVITATION_AMOUNT_${suffix}`
    : `PRO_CREATOR_MONTHLY_AMOUNT_${suffix}`;
  const currencySpecific = positiveAmount(currencySpecificName);
  if (currencySpecific) return currencySpecific;

  // Keep the original variable names as a backwards-compatible fallback for the configured default currency.
  if (currency === defaultCurrency()) {
    return positiveAmount(plan === 'invitation' ? 'PRO_INVITATION_AMOUNT' : 'PRO_CREATOR_MONTHLY_AMOUNT');
  }
  return null;
}

function creatorPlanFor(currency) {
  const currencySpecific = configuredValue(`FLW_PAYMENT_PLAN_CREATOR_${currency}`);
  if (currencySpecific) return currencySpecific;
  return currency === defaultCurrency() ? configuredValue('FLW_PAYMENT_PLAN_CREATOR') : '';
}

export function getPaymentStatus() {
  const secretKeyConfigured = Boolean(configuredValue('FLW_SECRET_KEY'));
  const webhookHashConfigured = Boolean(configuredValue('FLW_WEBHOOK_HASH'));
  const currencies = Object.fromEntries(SUPPORTED_CURRENCIES.map((currency) => {
    const oneTimeAmountConfigured = Boolean(amountFor('invitation', currency));
    const subscriptionAmountConfigured = Boolean(amountFor('creator', currency));
    const paymentPlanConfigured = Boolean(creatorPlanFor(currency));
    return [currency, {
      oneTimeConfigured: secretKeyConfigured && oneTimeAmountConfigured,
      subscriptionConfigured: secretKeyConfigured && subscriptionAmountConfigured && paymentPlanConfigured,
    }];
  }));
  const anyConfigured = Object.values(currencies).some((currency) => currency.oneTimeConfigured || currency.subscriptionConfigured);

  return {
    provider: 'flutterwave',
    currency: defaultCurrency(),
    supportedCurrencies: SUPPORTED_CURRENCIES,
    configured: anyConfigured,
    webhookConfigured: webhookHashConfigured,
    currencies,
  };
}

export function getPlanDetails(plan, requestedCurrency = '') {
  const currency = normalizeCurrency(requestedCurrency) || defaultCurrency();
  const secretKey = configuredValue('FLW_SECRET_KEY');
  if (!secretKey) throw new PaymentConfigurationError('Flutterwave is not configured yet.');

  if (plan === 'invitation') {
    const amount = amountFor('invitation', currency);
    if (!amount) throw new PaymentConfigurationError(`The one-time Pro price for ${currency} is not configured yet.`);
    return {
      plan,
      amount,
      currency,
      accessDays: accessDays('PRO_INVITATION_ACCESS_DAYS', DEFAULT_INVITATION_ACCESS_DAYS),
      paymentPlanId: '',
    };
  }

  if (plan === 'creator') {
    const amount = amountFor('creator', currency);
    const paymentPlanId = creatorPlanFor(currency);
    if (!amount || !paymentPlanId) {
      throw new PaymentConfigurationError(`The recurring Pro plan for ${currency} is not configured yet.`);
    }
    return {
      plan,
      amount,
      currency,
      accessDays: accessDays('PRO_CREATOR_ACCESS_DAYS', DEFAULT_CREATOR_ACCESS_DAYS),
      paymentPlanId,
    };
  }

  throw new PaymentConfigurationError('That Pro plan is not available.');
}

export function createTransactionReference() {
  return `lb_${Date.now().toString(36)}_${randomBytes(8).toString('hex')}`;
}

async function flutterwaveRequest(path, options = {}) {
  const secretKey = configuredValue('FLW_SECRET_KEY');
  if (!secretKey) throw new PaymentConfigurationError('Flutterwave is not configured yet.');

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), PAYMENT_TIMEOUT_MS);

  try {
    const response = await fetch(`${FLUTTERWAVE_API}${path}`, {
      ...options,
      headers: {
        Authorization: `Bearer ${secretKey}`,
        'Content-Type': 'application/json',
        ...(options.headers || {}),
      },
      signal: controller.signal,
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || result.status !== 'success') {
      const message = result.message || 'Flutterwave request failed.';
      throw new PaymentProviderError(message);
    }
    return result;
  } catch (error) {
    if (error instanceof PaymentConfigurationError || error instanceof PaymentProviderError) throw error;
    throw new PaymentProviderError(`Flutterwave request failed: ${error?.message || error}`, { cause: error });
  } finally {
    clearTimeout(timeout);
  }
}

export async function initializeFlutterwavePayment({
  transactionReference,
  plan,
  amount,
  currency,
  customer,
  redirectUrl,
  paymentPlanId = '',
  invitationId,
}) {
  const payload = {
    tx_ref: transactionReference,
    amount,
    currency,
    redirect_url: redirectUrl,
    payment_options: 'card,banktransfer,ussd',
    customer: {
      email: customer.email,
      name: customer.name || 'Love Bomber creator',
      ...(customer.phone ? { phonenumber: customer.phone } : {}),
    },
    customizations: {
      title: 'Love Bomber Pro',
      description: plan === 'creator' ? 'Love Bomber Pro creator plan' : 'Unlock this Love Bomber invitation',
      logo: `${new URL(redirectUrl).origin}/love-bomber-logo.svg`,
    },
    meta: {
      invitation_id: invitationId,
      plan,
      currency,
    },
  };
  if (paymentPlanId) payload.payment_plan = paymentPlanId;

  const result = await flutterwaveRequest('/payments', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  if (!result.data?.link) throw new PaymentProviderError('Flutterwave did not return a checkout link.');
  return { checkoutUrl: result.data.link, providerReference: result.data.id || '' };
}

export async function verifyFlutterwaveTransaction(transactionId) {
  const safeId = String(transactionId || '').trim();
  if (!/^\d+$/.test(safeId)) throw new PaymentProviderError('Flutterwave returned an invalid transaction ID.');
  const result = await flutterwaveRequest(`/transactions/${encodeURIComponent(safeId)}/verify`, { method: 'GET' });
  if (!result.data) throw new PaymentProviderError('Flutterwave did not return transaction details.');
  return result.data;
}

export function getWebhookHash() {
  return configuredValue('FLW_WEBHOOK_HASH');
}
