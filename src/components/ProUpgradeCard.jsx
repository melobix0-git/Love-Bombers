import { useState } from 'react';
import { PRO_FEATURES } from '../pro';

export default function ProUpgradeCard({ invitationId, manageToken, senderEmail = '', isPro = false }) {
  const [plan, setPlan] = useState('invitation');
  const [currency, setCurrency] = useState('USD');
  const [customerEmail, setCustomerEmail] = useState(senderEmail);
  const [isStarting, setIsStarting] = useState(false);
  const [error, setError] = useState('');

  if (isPro) {
    return (
      <section className="pro-card pro-active-card" aria-label="Love Bomber Pro is active">
        <p className="eyebrow">LOVE BOMBER PRO</p>
        <h2>More room for the little details ✨</h2>
        <p>Your premium invitation tools are active. Edit the invitation to add planning notes or choose a premium theme.</p>
      </section>
    );
  }

  const startCheckout = async () => {
    if (!customerEmail.trim() || !/^\S+@\S+\.\S+$/.test(customerEmail.trim())) {
      setError('Add a valid email so Flutterwave can send your payment receipt.');
      return;
    }
    setError('');
    setIsStarting(true);

    try {
      const response = await fetch('/api/payments', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'initialize',
          invitationId,
          token: manageToken,
          plan,
          currency,
          customerEmail: customerEmail.trim(),
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.success || !data.checkoutUrl || !data.txRef) {
        throw new Error(data.error || 'Pro checkout is not available yet.');
      }
      try {
        window.sessionStorage.setItem(`love-bomber:payment-token:${data.txRef}`, manageToken);
      } catch {
        // Payment can still continue; the webhook will settle the invitation if storage is unavailable.
      }
      window.location.assign(data.checkoutUrl);
    } catch (checkoutError) {
      setError(checkoutError.message);
      setIsStarting(false);
    }
  };

  return (
    <section className="pro-card" aria-label="Unlock Love Bomber Pro">
      <p className="eyebrow">OPTIONAL PRO UPGRADE</p>
      <h2>Make the invitation even more yours ✨</h2>
      <p>Keep the free invitation, or unlock a few thoughtful extras for this invitation.</p>
      <ul className="pro-feature-list">
        {PRO_FEATURES.map((feature) => <li key={feature}>✓ {feature}</li>)}
      </ul>

      <span className="pro-control-label">Payment currency</span>
      <div className="pro-currency-options" role="group" aria-label="Choose payment currency">
        <button type="button" className={currency === 'USD' ? 'selected' : ''} onClick={() => setCurrency('USD')}>
          <strong>USD</strong><span>International</span>
        </button>
        <button type="button" className={currency === 'NGN' ? 'selected' : ''} onClick={() => setCurrency('NGN')}>
          <strong>NGN</strong><span>Nigeria</span>
        </button>
      </div>

      <label htmlFor="pro-customer-email">Receipt email</label>
      <input id="pro-customer-email" type="email" placeholder="you@example.com" value={customerEmail} onChange={(event) => setCustomerEmail(event.target.value)} />

      <div className="pro-plan-options" role="group" aria-label="Choose a Pro plan">
        <button type="button" className={plan === 'invitation' ? 'selected' : ''} onClick={() => setPlan('invitation')}>
          <strong>One-time</strong><span>Unlock this invitation</span>
        </button>
        <button type="button" className={plan === 'creator' ? 'selected' : ''} onClick={() => setPlan('creator')}>
          <strong>Monthly</strong><span>Keep creator tools active</span>
        </button>
      </div>

      {error && <p className="form-error" role="alert">{error}</p>}
      <button type="button" className="btn pro-upgrade-btn" onClick={startCheckout} disabled={isStarting || !invitationId || !manageToken}>
        {isStarting ? 'Opening secure checkout…' : 'Unlock Pro with Flutterwave'}
      </button>
      <p className="field-help">You will review the final price on Flutterwave. Your card or bank details never reach Love Bomber.</p>
    </section>
  );
}
