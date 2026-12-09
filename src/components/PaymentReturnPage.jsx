import { useEffect, useState } from 'react';

function readPaymentToken(txRef) {
  if (!txRef) return '';
  try {
    return window.sessionStorage.getItem(`love-bomber:payment-token:${txRef}`) || '';
  } catch {
    return '';
  }
}

export default function PaymentReturnPage({ txRef = '', transactionId = '', paymentStatus = '' }) {
  const wasCancelled = Boolean(paymentStatus && paymentStatus !== 'successful');
  const token = readPaymentToken(txRef);
  const initialState = wasCancelled ? 'cancelled' : !txRef || !transactionId || !token ? 'error' : 'loading';
  const initialMessage = wasCancelled
    ? 'No payment was completed. Your free invitation is still safe.'
    : !txRef || !transactionId
      ? 'The payment confirmation link is incomplete. Check your private status link for the invitation.'
      : !token
        ? 'We could not find the private confirmation token on this device. Open the payment from the same browser or use your saved status link.'
        : 'Confirming your payment securely…';
  const [state, setState] = useState(initialState);
  const [message, setMessage] = useState(initialMessage);
  const [payment, setPayment] = useState(null);

  useEffect(() => {
    if (wasCancelled || !txRef || !transactionId || !token) return undefined;

    const controller = new AbortController();
    fetch('/api/payments', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'verify', txRef, transactionId, token }),
      signal: controller.signal,
    })
      .then(async (response) => {
        const data = await response.json().catch(() => ({}));
        if (!response.ok || !data.success) throw new Error(data.error || 'We could not verify the payment.');
        return data;
      })
      .then((data) => {
        try {
          window.sessionStorage.removeItem(`love-bomber:payment-token:${txRef}`);
        } catch {
          // Ignore storage permission errors.
        }
        setPayment(data);
        setState('success');
        setMessage('Pro is now active for your invitation.');
      })
      .catch((error) => {
        if (error.name === 'AbortError') return;
        setState('error');
        setMessage(error.message);
      });

    return () => controller.abort();
  }, [token, transactionId, txRef, wasCancelled]);

  return (
    <div className="container state-main payment-return-container">
      <section className={`card state-card payment-return-card payment-${state}`} role="status" aria-live="polite">
        <div className="state-icon" aria-hidden="true">{state === 'success' ? '✨' : state === 'cancelled' ? '💛' : state === 'loading' ? '⏳' : '💌'}</div>
        <p className="eyebrow">LOVE BOMBER PRO</p>
        <h1 className="title">{state === 'success' ? 'Pro is ready' : state === 'cancelled' ? 'Payment cancelled' : state === 'loading' ? 'One moment' : 'Payment needs attention'}</h1>
        <p className="state-message">{message}</p>

        {state === 'success' && payment && (
          <div className="payment-return-actions">
            <a className="btn state-action" href={payment.invitationLink}>Open invitation</a>
            {payment.statusLink && <a className="btn secondary-btn" href={payment.statusLink}>Open private status</a>}
            <p className="field-help">Use the private status link to edit your new Pro details.</p>
          </div>
        )}
        {state !== 'success' && <a className="btn state-action" href={window.location.pathname}>Create a free invitation</a>}
      </section>
    </div>
  );
}
