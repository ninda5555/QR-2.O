import React, { useState } from 'react';
import { ArrowRight, Delete, KeyRound, Lock, QrCode, ShieldCheck } from 'lucide-react';
import Aurora from '../components/reactbits/Aurora';
import BlurText from '../components/reactbits/BlurText';
import Magnet from '../components/reactbits/Magnet';
import ShinyText from '../components/reactbits/ShinyText';
import ClickSpark from '../components/reactbits/ClickSpark';
import { BrandCrest, GoldDivider } from '../components/CulinaryGraphics';
import { apiFetch } from '../lib/api';
import type { RestaurantInfo, UserSession } from '../lib/types';

const DEV_ROLE_EMAILS = [
  { label: 'Owner', email: import.meta.env.VITE_DEV_OWNER_EMAIL || '' },
  { label: 'Cashier', email: import.meta.env.VITE_DEV_CASHIER_EMAIL || '' },
  { label: 'Kitchen', email: import.meta.env.VITE_DEV_KITCHEN_EMAIL || '' },
  { label: 'Waiter', email: import.meta.env.VITE_DEV_WAITER_EMAIL || '' },
].filter((r) => Boolean(r.email));

export function LoginView({
  restaurant,
  demoMode,
  onSuccess,
  onOpenGuestPreview,
  onToast,
}: {
  restaurant: RestaurantInfo | null;
  demoMode: boolean;
  onSuccess: (user: UserSession) => Promise<void>;
  onOpenGuestPreview: () => void;
  onToast: (title: string, desc?: string, kind?: 'ok' | 'err') => void;
}) {
  const [email, setEmail] = useState('');
  const [pin, setPin] = useState('');
  const [loading, setLoading] = useState(false);

  const showEmailShortcuts = demoMode && !import.meta.env.PROD;

  async function submitLogin(e?: React.FormEvent) {
    if (e) e.preventDefault();
    if (!email.trim() || !pin.trim()) {
      onToast('Credentials required', 'Enter staff email and PIN to unlock.', 'err');
      return;
    }
    setLoading(true);
    try {
      const res = await apiFetch<{ user: UserSession }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email: email.trim(), pin }),
      });
      setPin('');
      await onSuccess(res.user);
    } catch (err: any) {
      onToast('Access denied', err.message || 'Invalid credentials.', 'err');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="relative min-h-screen flex items-center justify-center p-4 sm:p-8 overflow-hidden bg-[#050608]">
      <div className="pointer-events-none fixed inset-0 z-0 opacity-35">
        <Aurora
          colorStops={['#0B0E12', '#E5C178', '#1C222D']}
          amplitude={0.85}
          blend={0.55}
          speed={0.45}
          opacity={0.7}
        />
      </div>

      <div className="relative z-10 w-full max-w-4xl grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        {/* Left editorial welcome */}
        <div className="lg:col-span-6 atelier-glass rounded-3xl p-8 sm:p-10 flex flex-col justify-between border border-[#E5C178]/20">
          <div className="space-y-6">
            <div className="flex items-center gap-3.5">
              <BrandCrest className="w-11 h-11" />
              <div>
                <p className="text-[11px] uppercase tracking-[0.26em] text-[#E5C178] font-bold">
                  Hospitality Atelier
                </p>
                <p className="text-xs text-[#9CA3AF]">Zero-Trust Super Billing &amp; Dining OS</p>
              </div>
            </div>

            <div className="space-y-3 pt-2">
              <BlurText
                text={restaurant?.name || 'Laurel & Ember'}
                className="font-architect text-4xl sm:text-5xl font-extrabold text-[#FBF9F4] leading-[1.05]"
                animateBy="words"
                trigger="load"
                delay={60}
              />
              <p className="font-editorial italic text-2xl text-[#E5C178] font-bold">
                Precision POS, Live Kitchen Display &amp; Instant Guest Ordering
              </p>
            </div>

            <GoldDivider />

            <div className="space-y-3 text-sm text-[#9CA3AF]">
              <div className="flex items-center gap-2.5 text-[#FBF9F4]/90 font-semibold">
                <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
                <span>HttpOnly Rotating Sessions &amp; Row-Locked Transactions</span>
              </div>
              <p className="text-xs leading-relaxed">
                Cashiers settle split or multi-round table bills in 3 seconds. Chefs clear queued KOTs live. Guests scan QR standees over 4G/5G without Wi-Fi setup.
              </p>
            </div>
          </div>

          <div className="pt-8 mt-6 border-t border-white/10 flex flex-wrap items-center justify-between gap-3">
            <ShinyText
              text="Guest QR Experience Live"
              color="#9CA3AF"
              shineColor="#F6E2B3"
              speed={3.2}
              className="text-xs font-bold uppercase tracking-widest"
            />
            <button
              type="button"
              onClick={onOpenGuestPreview}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-[#E5C178]/35 bg-[#E5C178]/10 text-[#F6E2B3] text-xs font-extrabold hover:bg-[#E5C178]/20 transition"
            >
              <QrCode className="w-4 h-4" />
              <span>Preview Guest QR Menu</span>
            </button>
          </div>
        </div>

        {/* Right sign-in panel */}
        <div className="lg:col-span-6 atelier-card rounded-3xl p-8 sm:p-10 flex flex-col justify-center">
          <div className="mb-6">
            <span className="inline-flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-[0.22em] text-[#E5C178]">
              <Lock className="w-3.5 h-3.5" />
              Staff Terminal Sign-In
            </span>
            <h2 className="font-architect text-2xl font-extrabold text-[#FBF9F4] mt-1.5">
              Unlock Workstation
            </h2>
          </div>

          {showEmailShortcuts && DEV_ROLE_EMAILS.length > 0 && (
            <div className="mb-5">
              <p className="text-[11px] uppercase tracking-wider text-[#9CA3AF] font-bold mb-2">
                Select Role Profile (Enter PIN below)
              </p>
              <div className="grid grid-cols-4 gap-2">
                {DEV_ROLE_EMAILS.map((r) => (
                  <button
                    key={r.email}
                    type="button"
                    onClick={() => setEmail(r.email)}
                    className={`py-2 px-2 rounded-xl text-xs font-bold border transition ${
                      email === r.email
                        ? 'bg-[#E5C178] text-[#050608] border-[#E5C178]'
                        : 'bg-white/5 text-[#FBF9F4] border-white/10 hover:border-[#E5C178]/40'
                    }`}
                  >
                    {r.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          <form onSubmit={submitLogin} className="space-y-4">
            <div>
              <label htmlFor="staff-email" className="block text-xs font-bold uppercase tracking-wider text-[#9CA3AF] mb-1.5">
                Staff Email
              </label>
              <input
                id="staff-email"
                type="email"
                autoComplete="username"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="name@restaurant.com"
                className="w-full rounded-xl bg-[#050608] border border-white/15 px-4 py-3 text-sm font-semibold text-[#FBF9F4] placeholder:text-white/25 focus:outline-none focus:border-[#E5C178]"
              />
            </div>

            <div>
              <label htmlFor="staff-pin" className="block text-xs font-bold uppercase tracking-wider text-[#9CA3AF] mb-1.5">
                Security PIN
              </label>
              <div className="relative">
                <input
                  id="staff-pin"
                  type="password"
                  autoComplete="current-password"
                  maxLength={72}
                  value={pin}
                  onChange={(e) => setPin(e.target.value)}
                  placeholder="Enter staff PIN"
                  className="w-full rounded-xl bg-[#050608] border border-white/15 px-4 py-3 pr-10 text-base font-mono font-bold tracking-[0.2em] text-[#FBF9F4] placeholder:tracking-normal placeholder:font-sans placeholder:text-sm placeholder:text-white/25 focus:outline-none focus:border-[#E5C178]"
                />
                <KeyRound className="w-4 h-4 text-[#9CA3AF] absolute right-3.5 top-1/2 -translate-y-1/2" />
              </div>
            </div>

            {/* Tactile touchscreen keypad */}
            <div className="grid grid-cols-3 gap-2 pt-1">
              {['1', '2', '3', '4', '5', '6', '7', '8', '9', 'Clear', '0', 'Del'].map((key) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => {
                    if (key === 'Clear') setPin('');
                    else if (key === 'Del') setPin((p) => p.slice(0, -1));
                    else if (pin.length < 16) setPin((p) => p + key);
                  }}
                  className="h-11 rounded-xl bg-white/[0.04] hover:bg-[#E5C178]/15 border border-white/10 hover:border-[#E5C178]/40 text-sm font-mono font-bold text-[#FBF9F4] flex items-center justify-center transition"
                >
                  {key === 'Del' ? <Delete className="w-4 h-4" /> : key}
                </button>
              ))}
            </div>

            <div className="pt-2">
              <ClickSpark sparkColor={['#E5C178', '#F6E2B3']} sparkCount={10}>
                <Magnet magnetStrength={0.18} padding={24} wrapperClassName="w-full" innerClassName="w-full">
                  <button
                    type="submit"
                    disabled={loading}
                    className="w-full py-3.5 px-6 rounded-xl bg-gradient-to-r from-[#E5C178] to-[#F6E2B3] text-[#050608] font-extrabold text-sm tracking-wide flex items-center justify-center gap-2 hover:brightness-105 disabled:opacity-60 transition cursor-pointer"
                  >
                    <span>{loading ? 'Verifying Session...' : 'Unlock Terminal'}</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                </Magnet>
              </ClickSpark>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
