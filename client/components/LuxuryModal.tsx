import React, { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { ShieldCheck, X, Lock, Sparkles } from 'lucide-react';
import type { GatewayOrderResponse } from '../lib/api';
import { money } from '../lib/utils';

export function LuxuryModal({
  open,
  title,
  subtitle,
  onClose,
  children,
  maxWidth = 'max-w-lg',
}: {
  open: boolean;
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: React.ReactNode;
  maxWidth?: string;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-md"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.2 }}
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) onClose();
          }}
        >
          <motion.div
            role="dialog"
            aria-modal="true"
            className={`w-full ${maxWidth} atelier-glass rounded-3xl p-6 sm:p-7 shadow-2xl border border-[#E5C178]/25 text-[#FBF9F4] max-h-[90vh] overflow-y-auto`}
            initial={{ opacity: 0, scale: 0.96, y: 12 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 8 }}
            transition={{ type: 'spring', stiffness: 360, damping: 30 }}
          >
            <div className="flex items-start justify-between gap-4 mb-5">
              <div>
                <h3 className="font-architect text-2xl font-extrabold tracking-tight text-[#FBF9F4]">
                  {title}
                </h3>
                {subtitle && <p className="text-sm text-[#9CA3AF] mt-1">{subtitle}</p>}
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close modal"
                className="p-2 rounded-xl border border-white/10 text-[#9CA3AF] hover:text-[#FBF9F4] hover:border-[#E5C178]/40 transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            {children}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

export function SandboxPaymentModal({
  gatewayOrder,
  onClose,
  onComplete,
}: {
  gatewayOrder: GatewayOrderResponse | null;
  onClose: () => void;
  onComplete: (gw: GatewayOrderResponse) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);

  if (!gatewayOrder) return null;

  const isStripe = gatewayOrder.gateway === 'stripe';
  return (
    <LuxuryModal
      open={Boolean(gatewayOrder)}
      onClose={onClose}
      title={isStripe ? 'Stripe Sandbox Checkout' : 'Razorpay Sandbox Checkout'}
      subtitle="Cryptographically HMAC-verified backend test payment"
      maxWidth="max-w-md"
    >
      <div className="space-y-5">
        <div className="rounded-2xl bg-[#050608]/90 border border-[#E5C178]/20 p-5 space-y-2">
          <div className="flex items-center justify-between text-xs uppercase tracking-widest text-[#9CA3AF] font-semibold">
            <span>{gatewayOrder.restaurantName}</span>
            <span className="font-mono text-[#E5C178]">{gatewayOrder.orderCode}</span>
          </div>
          <div className="pt-1">
            <span className="text-3xl font-mono font-extrabold tabular-nums text-[#F6E2B3]">
              {money(gatewayOrder.displayAmountInr)}
            </span>
          </div>
          <div className="text-xs text-[#9CA3AF] font-mono break-all pt-1">
            Gateway Ref: {gatewayOrder.id}
          </div>
        </div>

        <div className="flex items-start gap-3 text-xs text-[#9CA3AF] bg-emerald-950/25 border border-emerald-500/20 rounded-xl p-3.5">
          <Lock className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
          <span>
            Signature verification runs inside an atomic Postgres transaction. Replace API keys in Owner Studio → Setup anytime for live settlement.
          </span>
        </div>

        <div className="flex gap-3">
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="flex-1 py-3 px-4 rounded-xl border border-white/15 font-bold text-sm text-[#9CA3AF] hover:text-[#FBF9F4] transition-colors"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await onComplete(gatewayOrder);
              } finally {
                setBusy(false);
              }
            }}
            className="flex-[2] py-3 px-5 rounded-xl bg-gradient-to-r from-[#E5C178] to-[#F6E2B3] text-[#050608] font-extrabold text-sm flex items-center justify-center gap-2 hover:brightness-105 disabled:opacity-60 transition"
          >
            <ShieldCheck className="w-4 h-4" />
            <span>{busy ? 'Verifying Signature...' : 'Authorize Test Payment'}</span>
            <Sparkles className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </LuxuryModal>
  );
}
