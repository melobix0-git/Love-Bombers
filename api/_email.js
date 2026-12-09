const RESEND_ENDPOINT = 'https://api.resend.com/emails';
const EMAIL_TIMEOUT_MS = 10_000;

function getResendConfig() {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  const from = process.env.RESEND_FROM_EMAIL?.trim();
  return apiKey && from ? { apiKey, from } : null;
}

export function getEmailStatus() {
  const apiKeyConfigured = Boolean(process.env.RESEND_API_KEY?.trim());
  const fromConfigured = Boolean(process.env.RESEND_FROM_EMAIL?.trim());
  return {
    provider: 'resend',
    configured: apiKeyConfigured && fromConfigured,
    apiKeyConfigured,
    fromConfigured,
  };
}

export async function sendEmail({ to, subject, html }) {
  const config = getResendConfig();
  if (!config || !to) return { sent: false, status: 'not_configured' };

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), EMAIL_TIMEOUT_MS);

  try {
    const response = await fetch(RESEND_ENDPOINT, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: config.from,
        to: [to],
        subject,
        html,
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      const result = await response.text().catch(() => '');
      console.error('Resend email delivery failed:', result);
      return { sent: false, status: 'delivery_failed' };
    }

    return { sent: true, status: 'sent' };
  } catch (error) {
    console.error('Resend email request failed:', error?.message || error);
    return { sent: false, status: 'delivery_failed' };
  } finally {
    clearTimeout(timeout);
  }
}
