import React, { useEffect, useMemo, useState } from 'react';
import {
  CalendarClock,
  CheckCircle2,
  Clock,
  CreditCard,
  MessageCircle,
  Minus,
  Plus,
  Printer,
  Search,
  ShoppingBag,
  Sparkles,
  Tag,
  Utensils,
} from 'lucide-react';
import Aurora from '../components/reactbits/Aurora';
import BlurText from '../components/reactbits/BlurText';
import ClickSpark from '../components/reactbits/ClickSpark';
import CountUp from '../components/reactbits/CountUp';
import Magnet from '../components/reactbits/Magnet';
import PillNav from '../components/reactbits/PillNav';
import ShinyText from '../components/reactbits/ShinyText';
import SpotlightCard from '../components/reactbits/SpotlightCard';
import Stepper, { Step } from '../components/reactbits/Stepper';
import TiltedCard from '../components/reactbits/TiltedCard';
import { BrandCrest, DietaryMark, EmptyStateArt, GoldDivider } from '../components/CulinaryGraphics';
import { LuxuryModal } from '../components/LuxuryModal';
import { apiFetch, buildWhatsAppBillUrl, makeIdempotencyKey, type GatewayOrderResponse } from '../lib/api';
import type { BookingRecord, CartEntry, Order, PublicMenuPayload, RestaurantInfo } from '../lib/types';
import { money } from '../lib/utils';

const STATUS_TO_STEP: Record<string, number> = {
  Pending: 1,
  Confirmed: 2,
  Preparing: 3,
  Ready: 4,
  Served: 5,
};

export function CustomerView({
  tableCode,
  activeOrderCode,
  onOrderCreated,
  onLaunchGateway,
  onPrintOrder,
  onOpenStaffLogin,
  onToast,
}: {
  tableCode: string;
  activeOrderCode: string | null;
  onOrderCreated: (order: Order) => void;
  onLaunchGateway: (gw: GatewayOrderResponse, contextOrderId: string) => void;
  onPrintOrder: (order: Order) => void;
  onOpenStaffLogin: () => void;
  onToast: (title: string, desc?: string, kind?: 'ok' | 'err') => void;
}) {
  const [menu, setMenu] = useState<PublicMenuPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [selectedCat, setSelectedCat] = useState<string>('all');
  const [vegOnly, setVegOnly] = useState(false);
  const [search, setSearch] = useState('');

  const [cart, setCart] = useState<CartEntry[]>([]);
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const [bookingOpen, setBookingOpen] = useState(false);

  const [guestName, setGuestName] = useState('');
  const [guestPhone, setGuestPhone] = useState('');
  const [couponCode, setCouponCode] = useState('');
  const [orderType, setOrderType] = useState<'dine_in' | 'takeaway'>(tableCode ? 'dine_in' : 'takeaway');
  const [paymentMode, setPaymentMode] = useState<'razorpay' | 'stripe' | 'cash'>('razorpay');
  const [marketingOptIn, setMarketingOptIn] = useState(false);
  const [orderNotes, setOrderNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [orderIdem, setOrderIdem] = useState(() => makeIdempotencyKey('qr'));

  const [trackedOrder, setTrackedOrder] = useState<Order | null>(null);
  const [bookingResult, setBookingResult] = useState<BookingRecord | null>(null);
  const [selectedSlotId, setSelectedSlotId] = useState('');
  const [slotGuests, setSlotGuests] = useState(2);
  const [bkName, setBkName] = useState('');
  const [bkPhone, setBkPhone] = useState('');
  const [bkNotes, setBkNotes] = useState('');
  const [bkIdem, setBkIdem] = useState(() => makeIdempotencyKey('bk'));
  const [bookingBusy, setBookingBusy] = useState(false);

  async function fetchMenu() {
    try {
      const data = await apiFetch<PublicMenuPayload>(
        `/api/public/menu${tableCode ? `?table=${encodeURIComponent(tableCode)}` : ''}`
      );
      setMenu(data);
      if (data.slots.length > 0 && !selectedSlotId) {
        const avail = data.slots.find((s) => Number(s.max_slots) - Number(s.booked_count) > 0) || data.slots[0];
        if (avail) setSelectedSlotId(avail.id);
      }
    } catch (err: any) {
      onToast('Menu unavailable', err.message, 'err');
    } finally {
      setLoading(false);
    }
  }

  async function refreshTrackedOrder(code: string) {
    try {
      const res = await apiFetch<{ order: Order }>(`/api/public/orders/${encodeURIComponent(code)}`);
      setTrackedOrder(res.order);
    } catch {
      // Guest ownership forbidden or expired silently ignored during passive poll
    }
  }

  useEffect(() => {
    fetchMenu();
  }, [tableCode]);

  useEffect(() => {
    const codeToPoll = trackedOrder?.order_code || activeOrderCode;
    if (!codeToPoll) return;
    refreshTrackedOrder(codeToPoll);
    const id = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        refreshTrackedOrder(codeToPoll);
      }
    }, 4500);
    return () => window.clearInterval(id);
  }, [trackedOrder?.order_code, activeOrderCode]);

  const restaurant: RestaurantInfo | null = menu?.restaurant || null;
  const sym = restaurant?.currency_symbol || '₹';

  const categoriesNav = useMemo(() => {
    const list = [{ label: 'All Dishes', href: '#all' }];
    for (const c of menu?.categories || []) {
      list.push({ label: c.name, href: `#${c.id}` });
    }
    return list;
  }, [menu?.categories]);

  const filteredItems = useMemo(() => {
    return (menu?.items || []).filter((item) => {
      if (selectedCat !== 'all' && item.category_id !== selectedCat) return false;
      if (vegOnly && item.dietary_type !== 'veg' && item.dietary_type !== 'vegan') return false;
      if (search.trim()) {
        const q = search.trim().toLowerCase();
        if (!item.name.toLowerCase().includes(q) && !(item.description || '').toLowerCase().includes(q)) {
          return false;
        }
      }
      return true;
    });
  }, [menu?.items, selectedCat, vegOnly, search]);

  const cartSummary = useMemo(() => {
    const count = cart.reduce((acc, c) => acc + c.quantity, 0);
    const subtotal = cart.reduce((acc, c) => acc + c.price * c.quantity, 0);
    return { count, subtotal };
  }, [cart]);

  function addItem(item: PublicMenuPayload['items'][number]) {
    if (!item.is_available) return;
    setCart((prev) => {
      const idx = prev.findIndex((p) => p.menuItemId === item.id);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = { ...next[idx], quantity: next[idx].quantity + 1 };
        return next;
      }
      return [
        ...prev,
        {
          menuItemId: item.id,
          name: item.name,
          price: Number(item.price),
          dietary_type: item.dietary_type,
          tax_rate: Number(item.tax_rate),
          quantity: 1,
          specialInstructions: '',
        },
      ];
    });
  }

  function updateQty(menuItemId: string, delta: number) {
    setCart((prev) =>
      prev
        .map((c) => (c.menuItemId === menuItemId ? { ...c, quantity: c.quantity + delta } : c))
        .filter((c) => c.quantity > 0)
    );
  }

  async function placeCustomerOrder(e: React.FormEvent) {
    e.preventDefault();
    if (cart.length === 0) return;
    if (!guestPhone.trim()) {
      onToast('Phone required', 'Enter your mobile number for order tracking & receipt.', 'err');
      return;
    }
    setSubmitting(true);
    try {
      const res = await apiFetch<{ order: Order }>('/api/public/orders', {
        method: 'POST',
        body: JSON.stringify({
          idempotencyKey: orderIdem,
          tableCode: orderType === 'dine_in' ? tableCode : undefined,
          orderType,
          customerName: guestName.trim() || 'Guest Diner',
          customerPhone: guestPhone.trim(),
          couponCode: couponCode.trim() || undefined,
          paymentMethod: paymentMode,
          marketingOptIn,
          notes: orderNotes.trim(),
          items: cart.map((c) => ({
            menuItemId: c.menuItemId,
            quantity: c.quantity,
            specialInstructions: c.specialInstructions,
          })),
        }),
      });
      setTrackedOrder(res.order);
      onOrderCreated(res.order);
      setCart([]);
      setCheckoutOpen(false);
      setOrderIdem(makeIdempotencyKey('qr'));

      if (paymentMode === 'razorpay' || paymentMode === 'stripe') {
        const gw = await apiFetch<GatewayOrderResponse>('/api/payments/create-order', {
          method: 'POST',
          body: JSON.stringify({
            orderId: res.order.id,
            gateway: paymentMode,
            tableCode,
            idempotencyKey: makeIdempotencyKey('pay'),
          }),
        });
        onLaunchGateway(gw, res.order.id);
      } else {
        onToast('Order sent to Kitchen', `${res.order.order_code} queued at ${tableCode || 'Counter'}.`, 'ok');
      }
    } catch (err: any) {
      onToast('Order error', err.message, 'err');
    } finally {
      setSubmitting(false);
    }
  }

  async function triggerPayUnpaidOrder() {
    if (!trackedOrder) return;
    try {
      const gw = await apiFetch<GatewayOrderResponse>('/api/payments/create-order', {
        method: 'POST',
        body: JSON.stringify({
          orderId: trackedOrder.id,
          gateway: restaurant?.payment_gateway || 'razorpay',
          tableCode,
          idempotencyKey: makeIdempotencyKey('pay'),
        }),
      });
      onLaunchGateway(gw, trackedOrder.id);
    } catch (err: any) {
      onToast('Payment error', err.message, 'err');
    }
  }

  async function submitSlotBooking(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedSlotId || !bkName.trim() || !bkPhone.trim()) {
      onToast('Details missing', 'Select a slot and enter guest name & phone.', 'err');
      return;
    }
    setBookingBusy(true);
    try {
      const res = await apiFetch<{ booking: BookingRecord }>('/api/public/bookings', {
        method: 'POST',
        body: JSON.stringify({
          idempotencyKey: bkIdem,
          slotId: selectedSlotId,
          guestCount: slotGuests,
          customerName: bkName.trim(),
          customerPhone: bkPhone.trim(),
          notes: bkNotes.trim(),
        }),
      });
      setBookingResult(res.booking);
      setBkIdem(makeIdempotencyKey('bk'));
      onToast('Table reserved', `Booking ${res.booking.booking_code} confirmed.`, 'ok');
      fetchMenu();
    } catch (err: any) {
      onToast('Reservation failed', err.message, 'err');
    } finally {
      setBookingBusy(false);
    }
  }

  return (
    <div className="relative min-h-screen bg-[#050608] text-[#FBF9F4] pb-28">
      <div className="pointer-events-none fixed inset-x-0 top-0 h-80 z-0 opacity-30">
        <Aurora colorStops={['#050608', '#E5C178', '#141923']} amplitude={0.7} blend={0.6} speed={0.4} />
      </div>

      {/* Header */}
      <header className="relative z-10 max-w-6xl mx-auto px-4 sm:px-6 pt-5 pb-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3.5">
          <BrandCrest className="w-10 h-10" />
          <div>
            <BlurText
              text={restaurant?.name || 'Laurel & Ember'}
              className="font-architect text-2xl sm:text-3xl font-extrabold text-[#FBF9F4]"
              trigger="load"
              delay={45}
            />
            <div className="flex items-center gap-2 mt-0.5">
              <ShinyText
                text={menu?.table ? `${menu.table.table_name} • ${menu.table.zone}` : 'Digital Table Dining'}
                color="#9CA3AF"
                shineColor="#F6E2B3"
                className="text-xs font-bold uppercase tracking-widest"
              />
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => setBookingOpen(true)}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-white/[0.05] hover:bg-[#E5C178]/15 border border-[#E5C178]/30 text-xs font-bold text-[#F6E2B3] transition"
          >
            <CalendarClock className="w-4 h-4" />
            <span>Book a Table</span>
          </button>
          <button
            type="button"
            onClick={onOpenStaffLogin}
            className="px-3.5 py-2.5 rounded-xl border border-white/10 text-xs font-bold text-[#9CA3AF] hover:text-[#FBF9F4] hover:border-white/25 transition"
          >
            Staff POS
          </button>
        </div>
      </header>

      <main className="relative z-10 max-w-6xl mx-auto px-4 sm:px-6 space-y-6">
        {/* Live Table Banner */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-center">
          <div className="lg:col-span-8 atelier-glass rounded-3xl p-6 sm:p-7 border border-[#E5C178]/20">
            <p className="text-[11px] uppercase tracking-[0.22em] text-[#E5C178] font-bold">
              Curated Tasting &amp; À La Carte
            </p>
            <h1 className="font-editorial italic text-3xl sm:text-4xl font-bold text-[#FBF9F4] mt-1">
              Scan, Customize &amp; Dine Seamlessly
            </h1>
            <p className="text-sm text-[#9CA3AF] mt-2 max-w-xl">
              Fresh wood-fired plates &amp; craft reductions prepared to order. Instant kitchen dispatch with encrypted UPI, Razorpay, Stripe, or counter pay.
            </p>
            {menu?.coupons && menu.coupons.length > 0 && (
              <div className="mt-4 flex flex-wrap gap-2">
                {menu.coupons.map((c) => (
                  <button
                    key={c.code}
                    type="button"
                    onClick={() => {
                      setCouponCode(c.code);
                      onToast('Promo selected', `${c.code} will apply at checkout.`);
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#E5C178]/10 border border-[#E5C178]/30 text-xs font-bold text-[#F6E2B3]"
                  >
                    <Tag className="w-3 h-3" />
                    <span>{c.code}</span>
                    <span className="text-[#9CA3AF] font-normal">
                      • {c.discount_type === 'percent' ? `${c.discount_value}% OFF` : `${sym}${c.discount_value} OFF`}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="lg:col-span-4 hidden sm:block">
            <TiltedCard
              containerHeight={164}
              containerWidth="100%"
              rotateAmplitude={8}
              scaleOnHover={1.02}
              glare={0.18}
              className="rounded-3xl"
            >
              <div className="w-full h-full atelier-card rounded-3xl p-6 flex flex-col justify-between border border-[#E5C178]/30">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold uppercase tracking-widest text-[#E5C178]">Assigned Table</span>
                  <Sparkles className="w-4 h-4 text-[#E5C178]" />
                </div>
                <div>
                  <p className="font-mono text-3xl font-extrabold text-[#FBF9F4]">
                    {menu?.table?.table_code || tableCode || 'T1'}
                  </p>
                  <p className="text-xs text-[#9CA3AF] mt-0.5">
                    {menu?.table ? `${menu.table.zone} • ${menu.table.capacity} Guests` : 'Direct Cloud Dining'}
                  </p>
                </div>
              </div>
            </TiltedCard>
          </div>
        </div>

        {/* Live Order Tracker when guest has active order */}
        {trackedOrder && (
          <section className="atelier-glass rounded-3xl p-6 border border-[#E5C178]/35 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-[11px] uppercase tracking-widest text-[#E5C178] font-bold">
                  Live Kitchen &amp; Billing Tracker
                </p>
                <div className="flex items-center gap-3 mt-1">
                  <h2 className="font-mono text-xl font-extrabold text-[#FBF9F4]">
                    {trackedOrder.order_code}
                  </h2>
                  <span
                    className={`px-2.5 py-0.5 rounded-full text-xs font-extrabold uppercase ${
                      trackedOrder.payment_status === 'paid'
                        ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                        : 'bg-amber-500/20 text-amber-300 border border-amber-500/30'
                    }`}
                  >
                    {trackedOrder.payment_status}
                  </span>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-2xl font-extrabold text-[#F6E2B3] mr-2">
                  <CountUp to={Number(trackedOrder.total_amount)} prefix={sym} decimals={2} duration={0.7} />
                </span>
                {trackedOrder.payment_status !== 'paid' && (
                  <button
                    type="button"
                    onClick={triggerPayUnpaidOrder}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-gradient-to-r from-[#E5C178] to-[#F6E2B3] text-[#050608] text-xs font-extrabold"
                  >
                    <CreditCard className="w-3.5 h-3.5" />
                    <span>Pay Now</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onPrintOrder(trackedOrder)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-white/15 text-xs font-bold hover:border-[#E5C178]/40"
                >
                  <Printer className="w-3.5 h-3.5" />
                  <span>Print Bill</span>
                </button>
                <a
                  href={buildWhatsAppBillUrl(trackedOrder, restaurant)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 text-emerald-300 text-xs font-bold"
                >
                  <MessageCircle className="w-3.5 h-3.5" />
                  <span>WhatsApp Bill</span>
                </a>
              </div>
            </div>

            <Stepper
              step={STATUS_TO_STEP[trackedOrder.status] || 1}
              disableStepIndicators
              showFooter={false}
              theme="dark"
              accentColor="#E5C178"
              frame={false}
            >
              <Step title="Received" description="Order logged securely" />
              <Step title="Confirmed" description="Sent to culinary line" />
              <Step title="Preparing" description="Chefs firing your plates" />
              <Step title="Ready" description="Plated & arriving shortly" />
              <Step title="Served" description="Enjoy your meal" />
            </Stepper>
          </section>
        )}

        <GoldDivider />

        {/* Filter Bar */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <PillNav
            items={categoriesNav}
            activeHref={`#${selectedCat}`}
            onItemClick={(item) => setSelectedCat((item.href || '#all').slice(1))}
            theme="dark"
            surface="glass"
            size="sm"
            highlightColor="#E5C178"
            highlightTextColor="#050608"
          />

          <div className="flex items-center gap-2.5">
            <div className="relative flex-1 md:w-64">
              <Search className="w-4 h-4 text-[#9CA3AF] absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search dishes..."
                className="w-full rounded-xl bg-[#0B0E12] border border-white/10 pl-10 pr-4 py-2.5 text-sm font-medium text-[#FBF9F4] placeholder:text-[#9CA3AF] focus:outline-none focus:border-[#E5C178]"
              />
            </div>
            <button
              type="button"
              onClick={() => setVegOnly((v) => !v)}
              className={`px-3.5 py-2.5 rounded-xl border text-xs font-extrabold transition ${
                vegOnly
                  ? 'bg-emerald-500/20 border-emerald-400 text-emerald-300'
                  : 'bg-[#0B0E12] border-white/10 text-[#9CA3AF] hover:text-[#FBF9F4]'
              }`}
            >
              Pure Veg
            </button>
          </div>
        </div>

        {/* Menu Grid */}
        {loading ? (
          <div className="py-16 text-center text-sm text-[#9CA3AF] font-semibold">
            Curating menu...
          </div>
        ) : filteredItems.length === 0 ? (
          <EmptyStateArt title="No matching dishes" subtitle="Clear filters or browse all culinary courses." />
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
            {filteredItems.map((item) => {
              const inCart = cart.find((c) => c.menuItemId === item.id);
              const soldOut = !item.is_available;
              return (
                <SpotlightCard
                  key={item.id}
                  spotlightColor="rgba(229, 193, 120, 0.22)"
                  borderGlow={0.35}
                  className={`rounded-3xl p-5 border border-[#E5C178]/15 bg-[#0B0E12]/90 flex flex-col justify-between ${
                    soldOut ? 'opacity-50' : ''
                  }`}
                >
                  <div>
                    <div className="flex items-start justify-between gap-2 mb-2.5">
                      <div className="flex items-center gap-2">
                        <DietaryMark type={item.dietary_type} />
                        {Boolean(item.is_featured) && (
                          <span className="text-[10px] uppercase tracking-widest px-2 py-0.5 rounded-full bg-[#E5C178]/15 text-[#F6E2B3] font-bold">
                            Chef Pick
                          </span>
                        )}
                      </div>
                      <span className="inline-flex items-center gap-1 text-[11px] font-mono text-[#9CA3AF]">
                        <Clock className="w-3 h-3" />
                        {item.prep_minutes}m
                      </span>
                    </div>

                    <h3 className="font-architect text-lg font-extrabold text-[#FBF9F4] leading-snug">
                      {item.name}
                    </h3>
                    <p className="text-xs text-[#9CA3AF] mt-1.5 line-clamp-2 leading-relaxed">
                      {item.description}
                    </p>
                  </div>

                  <div className="flex items-center justify-between pt-5 mt-4 border-t border-white/[0.07]">
                    <div>
                      <p className="font-mono text-lg font-extrabold tabular-nums text-[#F6E2B3]">
                        {money(item.price, sym)}
                      </p>
                      <p className="text-[10px] text-[#9CA3AF]">+{item.tax_rate}% GST</p>
                    </div>

                    {soldOut ? (
                      <span className="px-3 py-1.5 rounded-xl bg-rose-500/15 border border-rose-500/30 text-rose-300 text-xs font-bold">
                        Sold Out
                      </span>
                    ) : inCart ? (
                      <div className="inline-flex items-center gap-2 bg-[#E5C178] text-[#050608] rounded-xl px-2 py-1 font-extrabold">
                        <button
                          type="button"
                          aria-label={`Remove ${item.name}`}
                          onClick={() => updateQty(item.id, -1)}
                          className="p-1 hover:bg-black/10 rounded-lg"
                        >
                          <Minus className="w-3.5 h-3.5" />
                        </button>
                        <span className="font-mono text-sm min-w-5 text-center">{inCart.quantity}</span>
                        <button
                          type="button"
                          aria-label={`Add one more ${item.name}`}
                          onClick={() => updateQty(item.id, 1)}
                          className="p-1 hover:bg-black/10 rounded-lg"
                        >
                          <Plus className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ) : (
                      <ClickSpark sparkColor={['#E5C178', '#F6E2B3']} sparkCount={8}>
                        <button
                          type="button"
                          onClick={() => addItem(item)}
                          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#E5C178]/15 hover:bg-[#E5C178] text-[#F6E2B3] hover:text-[#050608] border border-[#E5C178]/40 text-xs font-extrabold transition"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          <span>Add</span>
                        </button>
                      </ClickSpark>
                    )}
                  </div>
                </SpotlightCard>
              );
            })}
          </div>
        )}
      </main>

      {/* Sticky Glass Floating Cart Bar */}
      {cartSummary.count > 0 && (
        <div className="fixed bottom-4 inset-x-0 z-30 px-4 flex justify-center">
          <div className="w-full max-w-xl atelier-glass rounded-2xl px-5 py-3.5 border border-[#E5C178]/40 shadow-2xl flex items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-[#E5C178]/20 border border-[#E5C178]/40 flex items-center justify-center text-[#F6E2B3]">
                <ShoppingBag className="w-5 h-5" />
              </div>
              <div>
                <p className="text-xs font-bold uppercase tracking-wider text-[#9CA3AF]">
                  {cartSummary.count} {cartSummary.count === 1 ? 'Dish' : 'Dishes'} Selected
                </p>
                <p className="font-mono text-lg font-extrabold text-[#F6E2B3]">
                  {money(cartSummary.subtotal, sym)} <span className="text-[11px] font-sans font-normal text-[#9CA3AF]">+ taxes</span>
                </p>
              </div>
            </div>

            <Magnet magnetStrength={0.15} padding={16}>
              <button
                type="button"
                onClick={() => setCheckoutOpen(true)}
                className="px-5 py-3 rounded-xl bg-gradient-to-r from-[#E5C178] to-[#F6E2B3] text-[#050608] font-extrabold text-sm hover:brightness-105 transition cursor-pointer"
              >
                Review &amp; Order
              </button>
            </Magnet>
          </div>
        </div>
      )}

      {/* Checkout Modal */}
      <LuxuryModal
        open={checkoutOpen}
        onClose={() => setCheckoutOpen(false)}
        title="Confirm Your Order"
        subtitle={tableCode ? `Serving at ${tableCode}` : 'Direct Kitchen Dispatch'}
      >
        <form onSubmit={placeCustomerOrder} className="space-y-4">
          <div className="max-h-44 overflow-y-auto space-y-2 pr-1">
            {cart.map((c) => (
              <div key={c.menuItemId} className="flex items-center justify-between gap-3 bg-white/[0.03] border border-white/10 rounded-xl px-3.5 py-2.5">
                <div>
                  <p className="text-sm font-bold text-[#FBF9F4]">{c.name}</p>
                  <p className="text-xs font-mono text-[#9CA3AF]">{money(c.price * c.quantity, sym)}</p>
                </div>
                <div className="flex items-center gap-2">
                  <button type="button" onClick={() => updateQty(c.menuItemId, -1)} className="p-1.5 rounded-lg bg-white/5 hover:bg-white/15">
                    <Minus className="w-3.5 h-3.5" />
                  </button>
                  <span className="font-mono font-bold text-sm">{c.quantity}</span>
                  <button type="button" onClick={() => updateQty(c.menuItemId, 1)} className="p-1.5 rounded-lg bg-white/5 hover:bg-white/15">
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-2 gap-3">
            <button
              type="button"
              onClick={() => setOrderType('dine_in')}
              className={`py-2.5 rounded-xl border text-xs font-bold flex items-center justify-center gap-1.5 ${
                orderType === 'dine_in' ? 'bg-[#E5C178] text-[#050608] border-[#E5C178]' : 'bg-white/5 border-white/10 text-[#9CA3AF]'
              }`}
            >
              <Utensils className="w-3.5 h-3.5" /> Dine-In ({tableCode || 'T1'})
            </button>
            <button
              type="button"
              onClick={() => setOrderType('takeaway')}
              className={`py-2.5 rounded-xl border text-xs font-bold flex items-center justify-center gap-1.5 ${
                orderType === 'takeaway' ? 'bg-[#E5C178] text-[#050608] border-[#E5C178]' : 'bg-white/5 border-white/10 text-[#9CA3AF]'
              }`}
            >
              <ShoppingBag className="w-3.5 h-3.5" /> Takeaway Pickup
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <input
              type="text"
              value={guestName}
              onChange={(e) => setGuestName(e.target.value)}
              placeholder="Your Name"
              className="rounded-xl bg-[#050608] border border-white/15 px-3.5 py-2.5 text-sm font-semibold focus:outline-none focus:border-[#E5C178]"
            />
            <input
              type="tel"
              required
              value={guestPhone}
              onChange={(e) => setGuestPhone(e.target.value)}
              placeholder="WhatsApp Mobile *"
              className="rounded-xl bg-[#050608] border border-white/15 px-3.5 py-2.5 text-sm font-mono font-semibold focus:outline-none focus:border-[#E5C178]"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <input
              type="text"
              value={couponCode}
              onChange={(e) => setCouponCode(e.target.value.toUpperCase())}
              placeholder="Promo Code (e.g. WELCOME10)"
              className="rounded-xl bg-[#050608] border border-white/15 px-3.5 py-2.5 text-xs font-mono uppercase focus:outline-none focus:border-[#E5C178]"
            />
            <input
              type="text"
              value={orderNotes}
              onChange={(e) => setOrderNotes(e.target.value)}
              placeholder="Chef note (spice level, allergy)"
              className="rounded-xl bg-[#050608] border border-white/15 px-3.5 py-2.5 text-xs focus:outline-none focus:border-[#E5C178]"
            />
          </div>

          <div className="grid grid-cols-3 gap-2">
            {[
              { id: 'razorpay', label: 'Razorpay / UPI' },
              { id: 'stripe', label: 'Stripe Card' },
              { id: 'cash', label: 'Pay at Counter' },
            ].map((pm) => (
              <button
                key={pm.id}
                type="button"
                onClick={() => setPaymentMode(pm.id as any)}
                className={`py-2.5 px-2 rounded-xl border text-xs font-bold transition ${
                  paymentMode === pm.id
                    ? 'border-[#E5C178] bg-[#E5C178]/15 text-[#F6E2B3]'
                    : 'border-white/10 bg-white/[0.02] text-[#9CA3AF]'
                }`}
              >
                {pm.label}
              </button>
            ))}
          </div>

          <label className="flex items-center gap-2 text-xs text-[#9CA3AF]">
            <input
              type="checkbox"
              checked={marketingOptIn}
              onChange={(e) => setMarketingOptIn(e.target.checked)}
              className="accent-[#E5C178]"
            />
            <span>Send digital bill &amp; chef specials on WhatsApp</span>
          </label>

          <button
            type="submit"
            disabled={submitting}
            className="w-full py-3.5 rounded-xl bg-gradient-to-r from-[#E5C178] to-[#F6E2B3] text-[#050608] font-extrabold text-sm hover:brightness-105 disabled:opacity-60 transition"
          >
            {submitting ? 'Dispatching...' : 'Place Order & Notify Kitchen'}
          </button>
        </form>
      </LuxuryModal>

      {/* Book Table Slot Modal */}
      <LuxuryModal
        open={bookingOpen}
        onClose={() => setBookingOpen(false)}
        title="Reserve Dining Table"
        subtitle="Real-time locked seating inventory"
      >
        {bookingResult ? (
          <div className="space-y-4">
            <div className="rounded-2xl bg-emerald-950/30 border border-emerald-500/30 p-5 space-y-2">
              <div className="flex items-center gap-2 text-emerald-300 font-bold text-sm">
                <CheckCircle2 className="w-5 h-5" />
                <span>Reservation Confirmed</span>
              </div>
              <p className="font-mono text-2xl font-extrabold text-[#FBF9F4]">{bookingResult.booking_code}</p>
              <p className="text-xs text-[#9CA3AF]">
                {bookingResult.slot_date} • {bookingResult.slot_label} • {bookingResult.guest_count} Guests
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setBookingResult(null);
                setBookingOpen(false);
              }}
              className="w-full py-3 rounded-xl bg-[#E5C178] text-[#050608] font-extrabold text-sm"
            >
              Done
            </button>
          </div>
        ) : (
          <form onSubmit={submitSlotBooking} className="space-y-4">
            <div className="space-y-2 max-h-44 overflow-y-auto">
              {(menu?.slots || []).map((slot) => {
                const rem = Number(slot.remaining ?? Number(slot.max_slots) - Number(slot.booked_count));
                const full = rem <= 0;
                return (
                  <button
                    key={slot.id}
                    type="button"
                    disabled={full}
                    onClick={() => setSelectedSlotId(slot.id)}
                    className={`w-full text-left p-3.5 rounded-xl border transition flex items-center justify-between ${
                      selectedSlotId === slot.id
                        ? 'border-[#E5C178] bg-[#E5C178]/15'
                        : 'border-white/10 bg-white/[0.03]'
                    } ${full ? 'opacity-45 cursor-not-allowed' : ''}`}
                  >
                    <div>
                      <p className="font-bold text-sm text-[#FBF9F4]">{slot.slot_label}</p>
                      <p className="text-xs text-[#9CA3AF]">{slot.slot_date}</p>
                    </div>
                    <span className={`text-xs font-mono font-bold ${full ? 'text-rose-400' : 'text-emerald-400'}`}>
                      {full ? 'Slot Full' : `${rem} left`}
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <input
                type="text"
                required
                value={bkName}
                onChange={(e) => setBkName(e.target.value)}
                placeholder="Guest Name *"
                className="sm:col-span-2 rounded-xl bg-[#050608] border border-white/15 px-3.5 py-2.5 text-sm"
              />
              <input
                type="number"
                min={1}
                max={20}
                value={slotGuests}
                onChange={(e) => setSlotGuests(Number(e.target.value || 2))}
                placeholder="Party"
                className="rounded-xl bg-[#050608] border border-white/15 px-3.5 py-2.5 text-sm font-mono"
              />
            </div>
            <input
              type="tel"
              required
              value={bkPhone}
              onChange={(e) => setBkPhone(e.target.value)}
              placeholder="Phone Number *"
              className="w-full rounded-xl bg-[#050608] border border-white/15 px-3.5 py-2.5 text-sm font-mono"
            />
            <input
              type="text"
              value={bkNotes}
              onChange={(e) => setBkNotes(e.target.value)}
              placeholder="Occasion / seating preference"
              className="w-full rounded-xl bg-[#050608] border border-white/15 px-3.5 py-2.5 text-sm"
            />
            <button
              type="submit"
              disabled={bookingBusy}
              className="w-full py-3.5 rounded-xl bg-gradient-to-r from-[#E5C178] to-[#F6E2B3] text-[#050608] font-extrabold text-sm"
            >
              {bookingBusy ? 'Locking Table...' : 'Confirm Reservation'}
            </button>
          </form>
        )}
      </LuxuryModal>
    </div>
  );
}
