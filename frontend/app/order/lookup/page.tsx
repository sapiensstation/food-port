'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { apiFetch } from '@/lib/api';
import GlassCard from '@/components/ui/GlassCard';
import Button from '@/components/ui/Button';

export default function OrderLookupPage() {
  const router = useRouter();
  const [token, setToken] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  async function handleLookup() {
    const num = parseInt(token.trim(), 10);
    if (!num || num < 1) {
      setError('Enter a valid token number');
      return;
    }
    setError('');
    setLoading(true);
    try {
      // Was a raw fetch reading `data.id` from the response body, but every API response
      // is wrapped as { success, data } by ResponseTransformInterceptor — so `id` was
      // undefined and the customer was sent to /order/track/undefined. apiFetch unwraps
      // the envelope and throws on a non-ok status.
      const order = await apiFetch<{ id: string }>(`/orders/by-token/${num}`);
      router.push(`/order/track/${order.id}`);
    } catch {
      setError('Order not found');
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center p-6">
      <GlassCard className="w-full max-w-sm p-8 space-y-6">
        <div className="text-center">
          <h1 className="font-heading text-3xl text-brand-white tracking-widest mb-1">FIND ORDER</h1>
          <p className="text-sm text-brand-dim">Enter your token number to track your order</p>
        </div>

        <div>
          <input
            type="number"
            value={token}
            onChange={(e) => { setToken(e.target.value); setError(''); }}
            onKeyDown={(e) => e.key === 'Enter' && handleLookup()}
            placeholder="Token #"
            autoFocus
            className="w-full bg-brand-bg border border-black/10 rounded-xl px-4 py-3 text-2xl font-mono text-brand-orange text-center focus:outline-none focus:border-brand-orange/60 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
          />
          {error && <p className="text-xs text-red-400 mt-1.5 text-center">{error}</p>}
        </div>

        <Button onClick={handleLookup} size="lg" loading={loading} className="w-full font-heading tracking-widest" disabled={!token.trim()}>
          TRACK ORDER
        </Button>
      </GlassCard>
    </div>
  );
}
