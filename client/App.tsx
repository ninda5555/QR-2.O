import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ChefHat,
  LayoutDashboard,
  LogOut,
  QrCode,
  ReceiptIndianRupee,
  RefreshCw,
} from 'lucide-react';
import Dock, { type DockItemData } from './components/reactbits/Dock';
import StatusMark from './components/reactbits/StatusMark';
import SwipeToast from './components/reactbits/SwipeToast';
import { BrandCrest } from './components/CulinaryGraphics';
import { SandboxPaymentModal } from './components/LuxuryModal';
import { PrintStage } from './components/PrintStage';
import { apiFetch, loadExternalScript, type GatewayOrderResponse } from './lib/api';
import type { Order, PrintPayload, RestaurantInfo, StaffOverview, UserSession } from './lib/types';
import { CustomerView } from './views/CustomerView';
import { KitchenView } from './views/KitchenView';
import { LoginView } from './views/LoginView';
import { PosView } from './views/PosView';
import { StudioView } from './views/StudioView';

type AppView = 'customer' | 'pos' | 'kitchen' | 'studio';

interface ToastState {
  id: number;
  title: string;
  desc?: string;
  kind: 'ok' | 'err';
}

declare global {
  interface Window {
    Razorpay?: any;
  }
}

export default function App() {
  const initialParams = useMemo(() => new URLSearchParams(window.location.search), []);
  const initialViewParam = initialParams.get('view');
  const tableCode = initialParams.get('table') || 'T1';

  const [booting, setBooting] = useState(true);
  const [user, setUser] = useState<UserSession | null>(null);
  const [demoMode, setDemoMode] = useState(false);
  const [restaurant, setRestaurant] = useState<RestaurantInfo | null>(null);
  const [overview, setOverview] = useState<StaffOverview | null>(null);

  const [view, setView] = useState<AppView>(
    initialViewParam === 'customer' ? 'customer' : 'pos'
  );
  const [syncing, setSyncing] = useState(false);
  const [toast, setToast] = useState<ToastState | null>(null);

  const [activeGuestOrderCode, setActiveGuestOrderCode] = useState<string | null>(() => {
    try {
      return window.sessionStorage.getItem('ember_last_order') || null;
    } catch {
      return null;
    }
  });

  const [sandboxGw, setSandboxGw] = useState<GatewayOrderResponse | null>(null);
  const [printPayload, setPrintPayload] = useState<PrintPayload>(null);

  const showToast = useCallback((title: string, desc?: string, kind: 'ok' | 'err' = 'ok') => {
    setToast({ id: Date.now(), title, desc, kind });
  }, []);

  const triggerPrint = useCallback((payload: PrintPayload) => {
    setPrintPayload(payload);
    window.setTimeout(() => window.print(), 140);
  }, []);

  const loadOverview = useCallback(async (quiet = true) => {
    if (!quiet) setSyncing(true);
    try {
      const data = await apiFetch<StaffOverview>('/api/staff/overview');
      setOverview(data);
      setRestaurant(data.restaurant);
    } catch (err: any) {
      if (err?.status === 401) {
        setUser(null);
        setOverview(null);
      } else if (!quiet) {
        showToast('Sync error', err.message, 'err');
      }
    } finally {
      setSyncing(false);
    }
  }, [showToast]);

  // Boot session + verify Stripe Checkout return URL if present
  useEffect(() => {
    async function boot() {
      try {
        const health = await apiFetch<{ restaurant: RestaurantInfo; demoMode: boolean }>('/api/health');
        setRestaurant(health.restaurant);
        setDemoMode(Boolean(health.demoMode));

        if (initialViewParam !== 'customer') {
          const me = await apiFetch<{ user: UserSession | null; demoMode: boolean }>('/api/auth/me');
          setDemoMode(Boolean(me.demoMode));
          if (me.user) {
            setUser(me.user);
            if (me.user.roleKey === 'kitchen') setView('kitchen');
            await loadOverview(true);
          }
        }

        const stripeOrderId = initialParams.get('stripe_order');
        const stripeSessionId = initialParams.get('session_id');
        if (stripeOrderId && stripeSessionId) {
          try {
            const vRes = await apiFetch<{ order?: Order }>('/api/payments/verify', {
              method: 'POST',
              body: JSON.stringify({
                gateway: 'stripe',
                orderId: stripeOrderId,
                sessionId: stripeSessionId,
              }),
            });
            if (vRes.order) {
              setActiveGuestOrderCode(vRes.order.order_code);
              showToast('Payment Verified', `${vRes.order.order_code} marked PAID via Stripe.`, 'ok');
            }
            window.history.replaceState({}, '', `${window.location.pathname}?view=customer&table=${encodeURIComponent(tableCode)}`);
          } catch (err: any) {
            showToast('Stripe Verification Failed', err.message, 'err');
          }
        }
      } catch {
        // Silent boot tolerance
      } finally {
        setBooting(false);
      }
    }
    boot();
  }, [initialViewParam, initialParams, tableCode, loadOverview, showToast]);

  // Near-real-time visibility-aware sync polling for staff terminals
  useEffect(() => {
    if (!user || view === 'customer') return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        loadOverview(true);
      }
    }, 4500);
    return () => window.clearInterval(timer);
  }, [user, view, loadOverview]);

  async function launchGateway(gw: GatewayOrderResponse, contextOrderId: string) {
    if (gw.checkoutUrl) {
      window.location.href = gw.checkoutUrl;
      return;
    }

    if (!gw.testMode && gw.gateway === 'razorpay' && gw.keyId) {
      try {
        await loadExternalScript('https://checkout.razorpay.com/v1/checkout.js');
        const rzp = new window.Razorpay({
          key: gw.keyId,
          amount: gw.amount,
          currency: gw.currency,
          name: gw.restaurantName,
          description: `Bill ${gw.orderCode}`,
          order_id: gw.id,
          handler: async (resp: any) => {
            try {
              const v = await apiFetch<{ order?: Order }>('/api/payments/verify', {
                method: 'POST',
                body: JSON.stringify({
                  gateway: 'razorpay',
                  orderId: contextOrderId,
                  razorpayOrderId: resp.razorpay_order_id,
                  razorpayPaymentId: resp.razorpay_payment_id,
                  razorpaySignature: resp.razorpay_signature,
                }),
              });
              if (v.order) {
                setActiveGuestOrderCode(v.order.order_code);
                showToast('Razorpay Verified', `${v.order.order_code} is now PAID.`, 'ok');
              }
              if (user) await loadOverview(true);
            } catch (err: any) {
              showToast('Verification Failed', err.message, 'err');
            }
          },
          theme: { color: '#E5C178' },
        });
        rzp.open();
        return;
      } catch {
        // Fallback smoothly to sandbox check if external script blocked
      }
    }

    setSandboxGw({ ...gw, orderId: contextOrderId });
  }

  async function completeSandboxGateway(gw: GatewayOrderResponse) {
    const isStripe = gw.gateway === 'stripe';
    const paymentId = gw.simulatorHint?.samplePaymentId || gw.id;

    const sigRes = await apiFetch<{ razorpaySignature?: string; stripeSignature?: string }>(
      '/api/payments/razorpay/simulate-sign',
      {
        method: 'POST',
        body: JSON.stringify(
          isStripe
            ? { gateway: 'stripe', paymentIntentId: gw.id }
            : { razorpayOrderId: gw.id, razorpayPaymentId: paymentId }
        ),
      }
    );

    const verRes = await apiFetch<{ order?: Order }>('/api/payments/verify', {
      method: 'POST',
      body: JSON.stringify(
        isStripe
          ? { gateway: 'stripe', orderId: gw.orderId, paymentIntentId: gw.id, stripeSignature: sigRes.stripeSignature }
          : {
              gateway: 'razorpay',
              orderId: gw.orderId,
              razorpayOrderId: gw.id,
              razorpayPaymentId: paymentId,
              razorpaySignature: sigRes.razorpaySignature,
            }
      ),
    });

    setSandboxGw(null);
    if (verRes.order) {
      setActiveGuestOrderCode(verRes.order.order_code);
      showToast('Payment Verified', `${verRes.order.order_code} verified & settled.`, 'ok');
    }
    if (user) await loadOverview(true);
  }

  async function handleLogout() {
    await apiFetch('/api/auth/logout', { method: 'POST', body: JSON.stringify({}) }).catch(() => {});
    setUser(null);
    setOverview(null);
    setView('pos');
    showToast('Signed Out', 'Staff session locked safely.', 'ok');
  }

  const allowedViews = useMemo(() => {
    const role = user?.roleKey;
    return {
      pos: role === 'admin' || role === 'cashier' || role === 'waiter',
      kitchen: role === 'admin' || role === 'kitchen' || role === 'cashier' || role === 'waiter',
      studio: role === 'admin' || role === 'cashier',
    };
  }, [user?.roleKey]);

  const dockItems: DockItemData[] = useMemo(() => {
    const list: DockItemData[] = [];
    if (allowedViews.pos) {
      list.push({
        icon: <ReceiptIndianRupee className="w-5 h-5" />,
        label: 'Billing POS',
        active: view === 'pos',
        onClick: () => setView('pos'),
      });
    }
    if (allowedViews.kitchen) {
      list.push({
        icon: <ChefHat className="w-5 h-5" />,
        label: 'Kitchen KDS',
        active: view === 'kitchen',
        onClick: () => setView('kitchen'),
      });
    }
    if (allowedViews.studio) {
      list.push({
        icon: <LayoutDashboard className="w-5 h-5" />,
        label: 'Owner Studio',
        active: view === 'studio',
        onClick: () => setView('studio'),
      });
    }
    list.push({
      icon: <QrCode className="w-5 h-5" />,
      label: 'Guest Menu',
      active: view === 'customer',
      onClick: () => setView('customer'),
    });
    return list;
  }, [allowedViews, view]);

  if (booting) {
    return (
      <div className="min-h-screen bg-[#050608] flex items-center justify-center text-[#E5C178]">
        <StatusMark status="running" label="Initializing Atelier..." color="#E5C178" size={24} />
      </div>
    );
  }

  if (view === 'customer') {
    return (
      <>
        <CustomerView
          tableCode={tableCode}
          activeOrderCode={activeGuestOrderCode}
          onOrderCreated={(order) => {
            setActiveGuestOrderCode(order.order_code);
            try {
              window.sessionStorage.setItem('ember_last_order', order.order_code);
            } catch {}
          }}
          onLaunchGateway={launchGateway}
          onPrintOrder={(order) => triggerPrint({ kind: 'invoice', order })}
          onOpenStaffLogin={() => setView(user?.roleKey === 'kitchen' ? 'kitchen' : 'pos')}
          onToast={showToast}
        />
        <SandboxPaymentModal
          gatewayOrder={sandboxGw}
          onClose={() => setSandboxGw(null)}
          onComplete={completeSandboxGateway}
        />
        <PrintStage payload={printPayload} restaurant={restaurant} />
        {toast && (
          <div className="fixed top-4 right-4 z-50">
            <SwipeToast
              key={toast.id}
              open
              title={toast.title}
              description={toast.desc}
              background="#0B0E12"
              color="#FBF9F4"
              fuseColor={toast.kind === 'err' ? '#F43F5E' : '#E5C178'}
              duration={4200}
              onClose={() => setToast(null)}
            />
          </div>
        )}
      </>
    );
  }

  if (!user || !overview) {
    return (
      <>
        <LoginView
          restaurant={restaurant}
          demoMode={demoMode}
          onSuccess={async (loggedIn) => {
            setUser(loggedIn);
            setView(loggedIn.roleKey === 'kitchen' ? 'kitchen' : 'pos');
            await loadOverview(true);
            showToast('Terminal Unlocked', `Signed in as ${loggedIn.fullName} (${loggedIn.roleName || loggedIn.roleKey}).`, 'ok');
          }}
          onOpenGuestPreview={() => setView('customer')}
          onToast={showToast}
        />
        {toast && (
          <div className="fixed top-4 right-4 z-50">
            <SwipeToast
              key={toast.id}
              open
              title={toast.title}
              description={toast.desc}
              background="#0B0E12"
              color="#FBF9F4"
              fuseColor={toast.kind === 'err' ? '#F43F5E' : '#E5C178'}
              duration={4200}
              onClose={() => setToast(null)}
            />
          </div>
        )}
      </>
    );
  }

  return (
    <div className="min-h-screen bg-[#050608] text-[#FBF9F4] pb-28">
      {/* Minimalist Top Bar */}
      <header className="sticky top-0 z-30 border-b border-white/[0.08] bg-[#050608]/85 backdrop-blur-xl">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <BrandCrest className="w-8 h-8" />
            <div>
              <p className="font-architect text-base font-extrabold text-[#FBF9F4] leading-none">
                {overview.restaurant.name}
              </p>
              <p className="text-[11px] font-mono text-[#E5C178] mt-0.5">
                {user.fullName} • {user.roleName || user.roleKey}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {/* Compact inline nav pills for tablets / mobile */}
            <nav className="hidden md:flex items-center gap-1.5 mr-2">
              {dockItems.map((d) => (
                <button
                  key={d.label}
                  type="button"
                  onClick={d.onClick}
                  className={`px-3.5 py-1.5 rounded-xl text-xs font-extrabold transition flex items-center gap-1.5 ${
                    d.active
                      ? 'bg-[#E5C178] text-[#050608]'
                      : 'text-[#9CA3AF] hover:text-[#FBF9F4] hover:bg-white/5'
                  }`}
                >
                  {d.icon}
                  <span>{d.label}</span>
                </button>
              ))}
            </nav>

            <button
              type="button"
              onClick={() => loadOverview(false)}
              aria-label="Sync live data"
              className="p-2 rounded-xl border border-white/10 text-[#9CA3AF] hover:text-[#E5C178] hover:border-[#E5C178]/40 transition"
            >
              <RefreshCw className={`w-4 h-4 ${syncing ? 'animate-spin text-[#E5C178]' : ''}`} />
            </button>
            <button
              type="button"
              onClick={handleLogout}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-white/10 text-xs font-bold text-[#9CA3AF] hover:text-rose-300 hover:border-rose-500/40 transition"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Lock</span>
            </button>
          </div>
        </div>
      </header>

      {/* Active Workspace View */}
      <main className="max-w-7xl mx-auto px-4 sm:px-6 pt-6">
        {view === 'pos' && allowedViews.pos && (
          <PosView
            overview={overview}
            user={user}
            onReload={() => loadOverview(true)}
            onLaunchGateway={launchGateway}
            onPrintInvoice={(order) => triggerPrint({ kind: 'invoice', order })}
            onPrintKot={(order) => triggerPrint({ kind: 'kot', order })}
            onToast={showToast}
          />
        )}

        {view === 'kitchen' && allowedViews.kitchen && (
          <KitchenView
            overview={overview}
            onReload={() => loadOverview(true)}
            onPrintKot={(order) => triggerPrint({ kind: 'kot', order })}
            onToast={showToast}
          />
        )}

        {view === 'studio' && allowedViews.studio && (
          <StudioView
            overview={overview}
            user={user}
            onReload={() => loadOverview(true)}
            onPrint={triggerPrint}
            onToast={showToast}
          />
        )}
      </main>

      {/* React Bits Dock Floating Switcher */}
      <div className="fixed bottom-3 inset-x-0 z-30 flex justify-center pointer-events-none">
        <div className="pointer-events-auto">
          <Dock
            items={dockItems}
            theme="dark"
            accentColor="#E5C178"
            baseItemSize={46}
            magnification={60}
            panelHeight={62}
            showLabels
          />
        </div>
      </div>

      <SandboxPaymentModal
        gatewayOrder={sandboxGw}
        onClose={() => setSandboxGw(null)}
        onComplete={completeSandboxGateway}
      />

      <PrintStage payload={printPayload} restaurant={overview.restaurant} />

      {toast && (
        <div className="fixed top-20 right-4 z-50">
          <SwipeToast
            key={toast.id}
            open
            title={toast.title}
            description={toast.desc}
            background="#0B0E12"
            color="#FBF9F4"
            fuseColor={toast.kind === 'err' ? '#F43F5E' : '#E5C178'}
            duration={4200}
            onClose={() => setToast(null)}
          />
        </div>
      )}
    </div>
  );
}
