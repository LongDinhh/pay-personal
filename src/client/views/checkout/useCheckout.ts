import { useCallback, useEffect, useRef, useState } from 'react';
import type { PublicPaymentCheckout as Checkout, RealtimeEventPayload } from '../../../shared/types';
import { api } from '../../api';
import { checkoutState, countdown, sameOrder } from './state';

type LoadError = 'missing' | 'changed' | 'offline';

export function useCheckout(slug: string) {
  const [checkout, setCheckout] = useState<Checkout | null>(null);
  const [error, setError] = useState<LoadError | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkedAt, setCheckedAt] = useState('');
  const [now, setNow] = useState(Date.now);
  const order = useRef<Checkout | null>(null);
  const sequence = useRef(0);
  const pending = useRef(false);

  const load = useCallback(async (reason: 'auto' | 'manual' | 'update' = 'auto') => {
    if (pending.current && reason === 'auto') return;
    const request = ++sequence.current;
    pending.current = true;
    setChecking(reason === 'manual');
    try {
      const { data } = await api.getPublicPayLink(slug);
      if (sequence.current !== request) return;
      if (!sameOrder(slug, order.current, data)) {
        setError('changed');
        return;
      }
      order.current = data;
      setCheckout(data);
      setError(null);
      setNow(Date.now());
      if (reason === 'manual') setCheckedAt(new Date().toLocaleTimeString('vi-VN'));
    } catch (err) {
      if (sequence.current !== request) return;
      setError(err instanceof Error && err.message === 'Không tìm thấy liên kết thanh toán' ? 'missing' : 'offline');
    } finally {
      if (sequence.current === request) {
        pending.current = false;
        setChecking(false);
      }
    }
  }, [slug]);

  useEffect(() => {
    void load();
    return () => { sequence.current++; pending.current = false; };
  }, [load]);

  const state = checkout && checkoutState(checkout);
  const active = state === 'pending' || state === 'underpaid';
  const expires = active && checkout ? checkout.expires_at : null;
  const timer = countdown(expires, now);
  const live = useCheckoutSocket(slug, active, load);

  useEffect(() => {
    if (!active) return;
    const refresh = () => { void load(); };
    const visible = () => {
      if (document.visibilityState === 'visible') {
        setNow(Date.now());
        void load('update');
      }
    };
    const interval = window.setInterval(refresh, live ? 30000 : 3000);
    window.addEventListener('online', refresh);
    document.addEventListener('visibilitychange', visible);
    return () => {
      window.removeEventListener('online', refresh);
      document.removeEventListener('visibilitychange', visible);
      window.clearInterval(interval);
    };
  }, [active, live, load]);

  useEffect(() => {
    if (!expires) return;
    if (timer === '') {
      void load('update');
      return;
    }
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [expires, timer === '', load]);

  return { checkout, error, checking, checkedAt, timer, state, active, retry: () => void load('manual') };
}

// Frames invalidate the display; only GET for the bound order supplies amounts
// or a receipt. A slow poll cannot overwrite a newer refresh.
function useCheckoutSocket(slug: string, enabled: boolean, load: (reason: 'update') => void) {
  const [live, setLive] = useState(false);

  useEffect(() => {
    if (!enabled || typeof WebSocket === 'undefined') return;
    let disposed = false;
    let socket: WebSocket | undefined;
    let retry: number | undefined;
    let heartbeat: number | undefined;
    let attempt = 0;

    const connect = () => {
      const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
      try {
        socket = new WebSocket(`${protocol}//${location.host}/api/public/pay/${encodeURIComponent(slug)}/ws`);
      } catch {
        return; // The polling interval remains active.
      }
      socket.onopen = () => {
        if (disposed) return;
        attempt = 0;
        setLive(true);
        heartbeat = window.setInterval(() => {
          if (socket?.readyState === WebSocket.OPEN) socket.send('ping');
        }, 25000);
      };
      socket.onmessage = event => {
        if (disposed || typeof event.data !== 'string' || event.data === 'pong') return;
        try {
          const msg = JSON.parse(event.data) as RealtimeEventPayload;
          if (msg.type === 'payment_link.updated' && msg.payment_link?.slug === slug.toLowerCase()) load('update');
        } catch { /* Ignore malformed frames. */ }
      };
      socket.onclose = () => {
        if (disposed) return;
        setLive(false);
        window.clearInterval(heartbeat);
        retry = window.setTimeout(connect, Math.min(15000, 2000 * 1.6 ** attempt++));
      };
      socket.onerror = () => { if (!disposed) setLive(false); };
    };

    connect();
    return () => {
      disposed = true;
      setLive(false);
      window.clearTimeout(retry);
      window.clearInterval(heartbeat);
      socket?.close(1000, 'Checkout unmount');
    };
  }, [slug, enabled, load]);

  return live;
}
