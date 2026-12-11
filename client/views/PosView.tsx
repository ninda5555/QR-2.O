import React, { useMemo, useState } from 'react';
import {
  Banknote,
  ChevronDown,
  ChevronUp,
  CreditCard,
  Layers,
  MessageCircle,
  Minus,
  Plus,
  Printer,
  ReceiptText,
  Search,
  ShieldAlert,
  Smartphone,
  Split,
  Sparkles,
  Trash2,
} from 'lucide-react';
import BlurText from '../components/reactbits/BlurText';
import ClickSpark from '../components/reactbits/ClickSpark';
import CountUp from '../components/reactbits/CountUp';
import HoldButton from '../components/reactbits/HoldButton';
import Magnet from '../components/reactbits/Magnet';
import PillNav from '../components/reactbits/PillNav';
import SpotlightCard from '../components/reactbits/SpotlightCard';
import { DietaryMark, EmptyStateArt } from '../components/CulinaryGraphics';
import { LuxuryModal } from '../components/LuxuryModal';
import { apiFetch, buildWhatsAppBillUrl, makeIdempotencyKey, type GatewayOrderResponse } from '../lib/api';
import type { CartEntry, MenuItem, Order, StaffOverview, UserSession } from '../lib/types';
import { money } from '../lib/utils';

export function PosView({
  overview,
  user,
  onReload,
  onLaunchGateway,
  onPrintInvoice,
  onPrintKot,
  onToast,
}: {
  overview: StaffOverview;
  user: UserSession;
  onReload: () => Promise<void>;
  onLaunchGateway: (gw: GatewayOrderResponse, contextOrderId: string) => void;
  onPrintInvoice: (order: Order) => void;
  onPrintKot: (order: Order) => void;
  onToast: (title: string, desc?: string, kind?: 'ok' | 'err') => void;
}) {
  const sym = overview.restaurant?.currency_symbol || '₹';
  const canCollectMoney = user.roleKey === 'admin' || user.roleKey === 'cashier';

  const [selectedCat, setSelectedCat] = useState('all');
  const [vegOnly, setVegOnly] = useState(false);
  const [search, setSearch] = useState('');

  const [orderType, setOrderType] = useState<'dine_in' | 'takeaway' | 'delivery' | 'quick_bill'>('dine_in');
  const [selectedTableCode, setSelectedTableCode] = useState<string>(overview.tables[0]?.table_code || 'T1');
  const [appendTargetOrderId, setAppendTargetOrderId] = useState<string | null>(null);
  const [cart, setCart] = useState<CartEntry[]>([]);

  const [extrasOpen, setExtrasOpen] = useState(false);
  const [couponCode, setCouponCode] = useState('');
  const [manualDiscType, setManualDiscType] = useState<'percent' | 'flat'>('percent');
  const [manualDiscVal, setManualDiscVal] = useState('');
  const [serviceRate, setServiceRate] = useState(
    String(overview.restaurant?.default_service_charge_rate ?? 0)
  );
  const [packagingFee, setPackagingFee] = useState('0');
  const [splitCount, setSplitCount] = useState(1);
  const [custName, setCustName] = useState('');
  const [custPhone, setCustPhone] = useState('');
  const [custGstin, setCustGstin] = useState('');
  const [notes, setNotes] = useState('');
  const [draftIdem, setDraftIdem] = useState(() => makeIdempotencyKey('pos'));
  const [creating, setCreating] = useState(false);

  const [inspectOrderId, setInspectOrderId] = useState<string | null>(null);
  const [payAmountInput, setPayAmountInput] = useState('');
  const [payBusy, setPayBusy] = useState(false);
  const [voidModalOpen, setVoidModalOpen] = useState(false);
  const [voidReason, setVoidReason] = useState('');

  const openUnpaidByTable = useMemo(() => {
    const map = new Map<string, Order>();
    for (const o of overview.orders) {
      if (o.table_code && o.status !== 'Cancelled' && o.payment_status !== 'paid') {
        if (!map.has(o.table_code)) map.set(o.table_code, o);
      }
    }
    return map;
  }, [overview.orders]);

  const openOrders = useMemo(
    () => overview.orders.filter((o) => o.status !== 'Cancelled' && o.payment_status !== 'paid'),
    [overview.orders]
  );

  const activeInspectedOrder = useMemo(
    () => overview.orders.find((o) => o.id === inspectOrderId) || openOrders[0] || null,
    [overview.orders, inspectOrderId, openOrders]
  );

  const appendTargetOrder = useMemo(
    () => (appendTargetOrderId ? overview.orders.find((o) => o.id === appendTargetOrderId) || null : null),
    [overview.orders, appendTargetOrderId]
  );

  const categoriesNav = useMemo(() => {
    return [
      { label: 'All Menu', href: '#all' },
      ...overview.categories.map((c) => ({ label: c.name, href: `#${c.id}` })),
    ];
  }, [overview.categories]);

  const filteredMenu = useMemo(() => {
    return overview.menuItems.filter((item) => {
      if (selectedCat !== 'all' && item.category_id !== selectedCat) return false;
      if (vegOnly && item.dietary_type !== 'veg' && item.dietary_type !== 'vegan') return false;
      if (search.trim()) {
        const q = search.trim().toLowerCase();
        if (!item.name.toLowerCase().includes(q)) return false;
      }
      return true;
    });
  }, [overview.menuItems, selectedCat, vegOnly, search]);

  const estimate = useMemo(() => {
    const sub = cart.reduce((s, c) => s + c.price * c.quantity, 0);
    const dv = Number(manualDiscVal || 0);
    const disc = dv > 0 ? (manualDiscType === 'percent' ? (sub * Math.min(100, dv)) / 100 : Math.min(sub, dv)) : 0;
    const base = Math.max(0, sub - disc);
    const gst = overview.restaurant?.tax_inclusive
      ? 0
      : cart.reduce((s, c) => {
          const share = sub > 0 ? (c.price * c.quantity * (base / sub)) : 0;
          return s + (share * c.tax_rate) / 100;
        }, 0);
    const svc = (base * Math.max(0, Number(serviceRate || 0))) / 100;
    const pkg = Math.max(0, Number(packagingFee || 0));
    const total = Math.round(base + gst + svc + pkg);
    return { sub, disc, gst, svc, pkg, total };
  }, [cart, manualDiscType, manualDiscVal, serviceRate, packagingFee, overview.restaurant?.tax_inclusive]);

  function addDish(item: MenuItem) {
    if (!item.is_available) {
      onToast('Sold Out', `${item.name} is currently 86'd by Kitchen.`, 'err');
      return;
    }
    setCart((prev) => {
      const idx = prev.findIndex((c) => c.menuItemId === item.id);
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

  function updateQty(id: string, delta: number) {
    setCart((prev) =>
      prev
        .map((c) => (c.menuItemId === id ? { ...c, quantity: c.quantity + delta } : c))
        .filter((c) => c.quantity > 0)
    );
  }

  function handleSelectTable(tableCode: string) {
    setSelectedTableCode(tableCode);
    setOrderType('dine_in');
    const existing = openUnpaidByTable.get(tableCode);
    if (existing) {
      setAppendTargetOrderId(existing.id);
      setInspectOrderId(existing.id);
    } else {
      setAppendTargetOrderId(null);
    }
  }

  async function submitPosTicket() {
    if (cart.length === 0) return;
    setCreating(true);
    try {
      if (appendTargetOrder && appendTargetOrder.payment_status !== 'paid' && appendTargetOrder.status !== 'Cancelled') {
        const res = await apiFetch<{ order: Order; kotNumber: string }>(
          `/api/staff/orders/${appendTargetOrder.id}/items`,
          {
            method: 'POST',
            body: JSON.stringify({
              items: cart.map((c) => ({
                menuItemId: c.menuItemId,
                quantity: c.quantity,
                specialInstructions: c.specialInstructions,
              })),
            }),
          }
        );
        onToast('Round added & KOT fired', `${res.kotNumber} added to ${res.order.order_code}.`, 'ok');
        setCart([]);
        setInspectOrderId(res.order.id);
        await onReload();
      } else {
        const res = await apiFetch<{ order: Order }>('/api/staff/orders', {
          method: 'POST',
          body: JSON.stringify({
            idempotencyKey: draftIdem,
            orderType,
            tableCode: orderType === 'dine_in' ? selectedTableCode : undefined,
            couponCode: couponCode.trim() || undefined,
            manualDiscountType: manualDiscVal ? manualDiscType : undefined,
            manualDiscountValue: Number(manualDiscVal || 0),
            serviceChargeRate: Number(serviceRate || 0),
            packagingCharge: Number(packagingFee || 0),
            splitCount,
            customerName: custName.trim() || undefined,
            customerPhone: custPhone.trim() || undefined,
            customerGstin: custGstin.trim() || undefined,
            notes: notes.trim(),
            items: cart.map((c) => ({
              menuItemId: c.menuItemId,
              quantity: c.quantity,
              specialInstructions: c.specialInstructions,
            })),
          }),
        });
        onToast('KOT & Invoice Created', `${res.order.order_code} (${money(res.order.total_amount, sym)})`, 'ok');
        setCart([]);
        setManualDiscVal('');
        setCouponCode('');
        setNotes('');
        setDraftIdem(makeIdempotencyKey('pos'));
        setInspectOrderId(res.order.id);
        setAppendTargetOrderId(res.order.table_code ? res.order.id : null);
        await onReload();
      }
    } catch (err: any) {
      onToast('Billing Error', err.message, 'err');
    } finally {
      setCreating(false);
    }
  }

  async function settleCounterPayment(provider: 'cash' | 'upi_counter' | 'card_counter') {
    if (!activeInspectedOrder) return;
    const balance = Math.max(0, Number(activeInspectedOrder.total_amount) - Number(activeInspectedOrder.paid_amount));
    if (balance <= 0) return;
    const amt = payAmountInput.trim() ? Number(payAmountInput) : balance;
    setPayBusy(true);
    try {
      await apiFetch(`/api/staff/orders/${activeInspectedOrder.id}/pay`, {
        method: 'POST',
        body: JSON.stringify({
          provider,
          amount: amt,
          idempotencyKey: makeIdempotencyKey('settle'),
        }),
      });
      setPayAmountInput('');
      onToast('Payment Settled', `${money(amt, sym)} recorded via ${provider.replace('_', ' ').toUpperCase()}.`, 'ok');
      await onReload();
    } catch (err: any) {
      onToast('Settlement Error', err.message, 'err');
    } finally {
      setPayBusy(false);
    }
  }

  async function sendGatewayPay() {
    if (!activeInspectedOrder) return;
    setPayBusy(true);
    try {
      const gw = await apiFetch<GatewayOrderResponse>('/api/payments/create-order', {
        method: 'POST',
        body: JSON.stringify({
          orderId: activeInspectedOrder.id,
          gateway: overview.restaurant?.payment_gateway || 'razorpay',
          idempotencyKey: makeIdempotencyKey('posgw'),
        }),
      });
      onLaunchGateway(gw, activeInspectedOrder.id);
    } catch (err: any) {
      onToast('Gateway Error', err.message, 'err');
    } finally {
      setPayBusy(false);
    }
  }

  async function submitVoidOrder(e: React.FormEvent) {
    e.preventDefault();
    if (!activeInspectedOrder || voidReason.trim().length < 3) {
      onToast('Reason required', 'Enter at least 3 characters for audit trail.', 'err');
      return;
    }
    try {
      await apiFetch(`/api/staff/orders/${activeInspectedOrder.id}/void`, {
        method: 'POST',
        body: JSON.stringify({ reason: voidReason.trim() }),
      });
      setVoidModalOpen(false);
      setVoidReason('');
      setInspectOrderId(null);
      setAppendTargetOrderId(null);
      onToast('Invoice Voided', 'Recorded in Owner Void Audit log.', 'ok');
      await onReload();
    } catch (err: any) {
      onToast('Void failed', err.message, 'err');
    }
  }

  return (
    <div className="space-y-6">
      {/* Top Row: Heading + Active Shift Badge */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="text-[11px] uppercase tracking-[0.22em] text-[#E5C178] font-bold">
            3-Second Counter Terminal
          </p>
          <BlurText
            text="Super Billing & Running Tabs"
            className="font-architect text-3xl sm:text-4xl font-extrabold text-[#FBF9F4]"
            trigger="load"
            delay={40}
          />
        </div>
        <div className="flex flex-wrap items-center gap-2.5 text-xs font-bold">
          <span
            className={`px-3.5 py-2 rounded-xl border ${
              overview.activeShift
                ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300'
                : 'border-amber-500/35 bg-amber-500/10 text-amber-300'
            }`}
          >
            {overview.activeShift
              ? `Shift Open • Drawer ${money(overview.activeShift.expected_cash, sym)}`
              : 'Shift Closed (Open in Studio to track drawer)'}
          </span>
        </div>
      </div>

      {/* Floor Table Selector Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        {overview.tables.map((t) => {
          const openTab = openUnpaidByTable.get(t.table_code);
          const isSelected = orderType === 'dine_in' && selectedTableCode === t.table_code;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => handleSelectTable(t.table_code)}
              className={`text-left p-3.5 rounded-2xl border transition ${
                isSelected
                  ? 'border-[#E5C178] bg-[#E5C178]/15 shadow-lg'
                  : openTab
                  ? 'border-amber-500/40 bg-amber-500/10 hover:border-amber-400'
                  : 'border-white/10 bg-[#0B0E12] hover:border-[#E5C178]/35'
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="font-mono text-base font-extrabold text-[#FBF9F4]">{t.table_code}</span>
                <span className="text-[10px] uppercase font-bold text-[#9CA3AF]">{t.capacity}P</span>
              </div>
              <p className="text-[11px] font-semibold mt-1 truncate text-[#9CA3AF]">{t.zone}</p>
              {openTab ? (
                <p className="text-xs font-mono font-extrabold text-[#F6E2B3] mt-1">
                  Tab {money(openTab.total_amount - openTab.paid_amount, sym)}
                </p>
              ) : (
                <p className="text-[11px] font-bold text-emerald-400 mt-1 capitalize">{t.status}</p>
              )}
            </button>
          );
        })}
      </div>

      {/* 60 / 40 Split Terminal */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Left 60% (7 cols): Menu Tap Grid */}
        <div className="xl:col-span-7 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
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
            <div className="flex items-center gap-2">
              <div className="relative">
                <Search className="w-4 h-4 text-[#9CA3AF] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Quick dish search..."
                  className="rounded-xl bg-[#0B0E12] border border-white/10 pl-9 pr-3 py-2 text-xs font-semibold text-[#FBF9F4] focus:outline-none focus:border-[#E5C178]"
                />
              </div>
              <button
                type="button"
                onClick={() => setVegOnly((v) => !v)}
                className={`px-3 py-2 rounded-xl border text-xs font-bold ${
                  vegOnly ? 'border-emerald-400 bg-emerald-500/20 text-emerald-300' : 'border-white/10 bg-[#0B0E12] text-[#9CA3AF]'
                }`}
              >
                Veg
              </button>
            </div>
          </div>

          {filteredMenu.length === 0 ? (
            <EmptyStateArt title="No dishes matched" subtitle="Reset category or search query." />
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3.5">
              {filteredMenu.map((item) => {
                const count = cart.find((c) => c.menuItemId === item.id)?.quantity || 0;
                const soldOut = !item.is_available;
                return (
                  <SpotlightCard
                    key={item.id}
                    spotlightColor="rgba(229, 193, 120, 0.2)"
                    onClick={() => addDish(item)}
                    className={`rounded-2xl p-4 border text-left cursor-pointer transition select-none flex flex-col justify-between min-h-32 ${
                      count > 0
                        ? 'border-[#E5C178] bg-[#E5C178]/10'
                        : 'border-white/10 bg-[#0B0E12] hover:border-[#E5C178]/40'
                    } ${soldOut ? 'opacity-45 cursor-not-allowed' : ''}`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <DietaryMark type={item.dietary_type} />
                      {count > 0 ? (
                        <span className="px-2 py-0.5 rounded-full bg-[#E5C178] text-[#050608] text-xs font-mono font-extrabold">
                          {count}
                        </span>
                      ) : soldOut ? (
                        <span className="text-[10px] font-bold text-rose-400 uppercase">Out</span>
                      ) : null}
                    </div>
                    <div className="pt-2">
                      <p className="font-architect text-sm font-extrabold text-[#FBF9F4] leading-snug line-clamp-2">
                        {item.name}
                      </p>
                      <p className="font-mono text-sm font-extrabold text-[#F6E2B3] mt-1">
                        {money(item.price, sym)}
                      </p>
                    </div>
                  </SpotlightCard>
                );
              })}
            </div>
          )}
        </div>

        {/* Right 40% (5 cols): Running Draft Bill & Active Settlement */}
        <div className="xl:col-span-5 space-y-5">
          <div className="atelier-glass rounded-3xl p-5 sm:p-6 border border-[#E5C178]/25 space-y-4">
            {/* Order Type Pills */}
            <div className="flex flex-wrap gap-2">
              {(
                [
                  { id: 'dine_in', label: 'Dine-In' },
                  { id: 'takeaway', label: 'Takeaway' },
                  { id: 'quick_bill', label: 'Quick Bill' },
                ] as const
              ).map((mode) => (
                <button
                  key={mode.id}
                  type="button"
                  onClick={() => {
                    setOrderType(mode.id);
                    if (mode.id !== 'dine_in') setAppendTargetOrderId(null);
                  }}
                  className={`flex-1 py-2 px-3 rounded-xl text-xs font-extrabold border transition ${
                    orderType === mode.id
                      ? 'bg-[#E5C178] text-[#050608] border-[#E5C178]'
                      : 'bg-white/[0.04] border-white/10 text-[#9CA3AF]'
                  }`}
                >
                  {mode.label}
                </button>
              ))}
            </div>

            {/* Running Table Tab Toggle Banner */}
            {orderType === 'dine_in' && openUnpaidByTable.has(selectedTableCode) && (
              <div className="rounded-2xl bg-amber-500/10 border border-amber-500/35 p-3.5 text-xs space-y-2">
                <div className="flex items-center justify-between font-bold text-amber-200">
                  <span className="flex items-center gap-1.5">
                    <Layers className="w-4 h-4" />
                    Table {selectedTableCode} has Open Tab ({openUnpaidByTable.get(selectedTableCode)?.order_code})
                  </span>
                </div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setAppendTargetOrderId(openUnpaidByTable.get(selectedTableCode)!.id)}
                    className={`flex-1 py-1.5 px-2.5 rounded-lg font-extrabold border ${
                      appendTargetOrderId
                        ? 'bg-[#E5C178] text-[#050608] border-[#E5C178]'
                        : 'bg-black/30 border-white/15 text-[#9CA3AF]'
                    }`}
                  >
                    + Add Next Round to Tab
                  </button>
                  <button
                    type="button"
                    onClick={() => setAppendTargetOrderId(null)}
                    className={`flex-1 py-1.5 px-2.5 rounded-lg font-extrabold border ${
                      !appendTargetOrderId
                        ? 'bg-[#E5C178] text-[#050608] border-[#E5C178]'
                        : 'bg-black/30 border-white/15 text-[#9CA3AF]'
                    }`}
                  >
                    Start Separate Bill
                  </button>
                </div>
              </div>
            )}

            {/* Cart Items */}
            {cart.length === 0 ? (
              <div className="py-8 text-center text-xs text-[#9CA3AF] border border-dashed border-white/10 rounded-2xl">
                Tap dishes on the left to build a KOT &amp; GST bill
              </div>
            ) : (
              <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
                {cart.map((c) => (
                  <div
                    key={c.menuItemId}
                    className="rounded-xl bg-[#050608]/80 border border-white/10 p-3 flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-bold text-[#FBF9F4] truncate">{c.name}</p>
                      <p className="text-xs font-mono text-[#9CA3AF]">
                        {money(c.price, sym)} × {c.quantity} = {money(c.price * c.quantity, sym)}
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => updateQty(c.menuItemId, -1)}
                        className="p-1.5 rounded-lg bg-white/5 hover:bg-white/15"
                      >
                        <Minus className="w-3.5 h-3.5" />
                      </button>
                      <span className="font-mono text-sm font-bold w-5 text-center">{c.quantity}</span>
                      <button
                        type="button"
                        onClick={() => updateQty(c.menuItemId, 1)}
                        className="p-1.5 rounded-lg bg-white/5 hover:bg-white/15"
                      >
                        <Plus className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* Collapsible Discounts / Guest / GSTIN / Dutch Split */}
            {!appendTargetOrder && (
              <div className="border border-white/10 rounded-2xl overflow-hidden">
                <button
                  type="button"
                  onClick={() => setExtrasOpen((o) => !o)}
                  className="w-full px-4 py-2.5 flex items-center justify-between text-xs font-bold text-[#9CA3AF] hover:text-[#FBF9F4] bg-white/[0.02]"
                >
                  <span>Discounts, Guest B2B GSTIN &amp; Split ÷ {splitCount}</span>
                  {extrasOpen ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                </button>
                {extrasOpen && (
                  <div className="p-3.5 space-y-2.5 border-t border-white/10 bg-[#050608]/60 text-xs">
                    <div className="grid grid-cols-3 gap-2">
                      <input
                        type="text"
                        value={couponCode}
                        onChange={(e) => setCouponCode(e.target.value.toUpperCase())}
                        placeholder="Coupon"
                        className="rounded-lg bg-[#0B0E12] border border-white/10 px-2.5 py-2 font-mono uppercase"
                      />
                      <select
                        value={manualDiscType}
                        onChange={(e) => setManualDiscType(e.target.value as any)}
                        aria-label="Discount type"
                        className="rounded-lg bg-[#0B0E12] border border-white/10 px-2 py-2"
                      >
                        <option value="percent">Disc %</option>
                        <option value="flat">Disc Flat</option>
                      </select>
                      <input
                        type="number"
                        min={0}
                        value={manualDiscVal}
                        onChange={(e) => setManualDiscVal(e.target.value)}
                        placeholder="0"
                        className="rounded-lg bg-[#0B0E12] border border-white/10 px-2.5 py-2 font-mono"
                      />
                    </div>
                    <div className="grid grid-cols-3 gap-2">
                      <div>
                        <label className="text-[10px] text-[#9CA3AF]">Service %</label>
                        <input
                          type="number"
                          min={0}
                          max={30}
                          value={serviceRate}
                          onChange={(e) => setServiceRate(e.target.value)}
                          className="w-full rounded-lg bg-[#0B0E12] border border-white/10 px-2.5 py-1.5 font-mono"
                        />
                      </div>
                      <div>
                        <label className="text-[10px] text-[#9CA3AF]">Packaging</label>
                        <input
                          type="number"
                          min={0}
                          value={packagingFee}
                          onChange={(e) => setPackagingFee(e.target.value)}
                          className="w-full rounded-lg bg-[#0B0E12] border border-white/10 px-2.5 py-1.5 font-mono"
                        />
                      </div>
                      <div>
                        <label className="text-[10px] text-[#9CA3AF]">Split ÷ Guests</label>
                        <input
                          type="number"
                          min={1}
                          max={20}
                          value={splitCount}
                          onChange={(e) => setSplitCount(Math.max(1, Number(e.target.value || 1)))}
                          className="w-full rounded-lg bg-[#0B0E12] border border-white/10 px-2.5 py-1.5 font-mono"
                        />
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <input
                        type="text"
                        value={custName}
                        onChange={(e) => setCustName(e.target.value)}
                        placeholder="Guest Name"
                        className="rounded-lg bg-[#0B0E12] border border-white/10 px-2.5 py-2"
                      />
                      <input
                        type="tel"
                        value={custPhone}
                        onChange={(e) => setCustPhone(e.target.value)}
                        placeholder="Mobile"
                        className="rounded-lg bg-[#0B0E12] border border-white/10 px-2.5 py-2 font-mono"
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <input
                        type="text"
                        value={custGstin}
                        onChange={(e) => setCustGstin(e.target.value.toUpperCase())}
                        placeholder="B2B GSTIN (Optional)"
                        className="rounded-lg bg-[#0B0E12] border border-white/10 px-2.5 py-2 font-mono uppercase"
                      />
                      <input
                        type="text"
                        value={notes}
                        onChange={(e) => setNotes(e.target.value)}
                        placeholder="Kitchen note"
                        className="rounded-lg bg-[#0B0E12] border border-white/10 px-2.5 py-2"
                      />
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Total Summary */}
            <div className="border-t border-white/10 pt-3 flex items-end justify-between">
              <div>
                <p className="text-xs text-[#9CA3AF] font-semibold">
                  {appendTargetOrder ? 'New Round Estimate' : 'Estimated Total (incl. GST)'}
                </p>
                {splitCount > 1 && estimate.total > 0 && (
                  <p className="text-xs font-mono text-[#E5C178] mt-0.5">
                    {money(estimate.total / splitCount, sym)} × {splitCount} guests
                  </p>
                )}
              </div>
              <div className="font-mono text-3xl font-extrabold tabular-nums text-[#F6E2B3]">
                <CountUp to={estimate.total} prefix={sym} duration={0.4} />
              </div>
            </div>

            <div className="flex gap-2">
              {cart.length > 0 && (
                <button
                  type="button"
                  aria-label="Clear cart"
                  onClick={() => setCart([])}
                  className="p-3.5 rounded-xl border border-white/15 text-[#9CA3AF] hover:text-rose-400"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              )}
              <ClickSpark sparkColor={['#E5C178', '#F6E2B3']} sparkCount={10}>
                <Magnet magnetStrength={0.14} padding={16} wrapperClassName="flex-1" innerClassName="w-full">
                  <button
                    type="button"
                    disabled={cart.length === 0 || creating}
                    onClick={submitPosTicket}
                    className="w-full py-3.5 px-5 rounded-xl bg-gradient-to-r from-[#E5C178] to-[#F6E2B3] text-[#050608] font-extrabold text-sm flex items-center justify-center gap-2 hover:brightness-105 disabled:opacity-45 transition cursor-pointer"
                  >
                    <Sparkles className="w-4 h-4" />
                    <span>
                      {creating
                        ? 'Dispatching...'
                        : appendTargetOrder
                        ? `Fire Round KOT -> ${appendTargetOrder.order_code}`
                        : 'Send to Kitchen & Generate Bill'}
                    </span>
                  </button>
                </Magnet>
              </ClickSpark>
            </div>
          </div>

          {/* Open Bills Settlement Panel */}
          {activeInspectedOrder && (
            <div className="atelier-card rounded-3xl p-5 sm:p-6 border border-white/10 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="text-[10px] uppercase tracking-widest text-[#E5C178] font-bold">
                    Counter Settlement &amp; Receipts
                  </span>
                  <div className="flex items-center gap-2 mt-0.5">
                    <h3 className="font-mono text-lg font-extrabold text-[#FBF9F4]">
                      {activeInspectedOrder.invoice_number || activeInspectedOrder.order_code}
                    </h3>
                    <span className="text-xs px-2 py-0.5 rounded-full bg-white/10 font-bold text-[#E5C178]">
                      {activeInspectedOrder.table_code || activeInspectedOrder.order_type}
                    </span>
                  </div>
                </div>

                {openOrders.length > 1 && (
                  <select
                    value={activeInspectedOrder.id}
                    onChange={(e) => setInspectOrderId(e.target.value)}
                    aria-label="Switch active bill"
                    className="rounded-xl bg-[#050608] border border-white/15 px-3 py-1.5 text-xs font-mono"
                  >
                    {openOrders.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.table_code || 'Counter'} • {o.order_code} ({money(o.total_amount - o.paid_amount, sym)} due)
                      </option>
                    ))}
                  </select>
                )}
              </div>

              <div className="grid grid-cols-3 gap-2 text-center bg-[#050608]/80 rounded-2xl p-3 border border-white/10">
                <div>
                  <p className="text-[10px] uppercase text-[#9CA3AF] font-bold">Total Bill</p>
                  <p className="font-mono text-sm font-extrabold text-[#FBF9F4]">
                    {money(activeInspectedOrder.total_amount, sym)}
                  </p>
                </div>
                <div>
                  <p className="text-[10px] uppercase text-[#9CA3AF] font-bold">Paid</p>
                  <p className="font-mono text-sm font-extrabold text-emerald-400">
                    {money(activeInspectedOrder.paid_amount, sym)}
                  </p>
                </div>
                <div>
                  <p className="text-[10px] uppercase text-[#9CA3AF] font-bold">Balance Due</p>
                  <p className="font-mono text-sm font-extrabold text-[#F6E2B3]">
                    {money(Math.max(0, activeInspectedOrder.total_amount - activeInspectedOrder.paid_amount), sym)}
                  </p>
                </div>
              </div>

              {Number(activeInspectedOrder.split_count) > 1 && (
                <p className="text-xs font-mono text-[#E5C178] flex items-center gap-1.5">
                  <Split className="w-3.5 h-3.5" />
                  <span>
                    Dutch Split ÷ {activeInspectedOrder.split_count}:{' '}
                    {money(activeInspectedOrder.total_amount / activeInspectedOrder.split_count, sym)} per guest
                  </span>
                </p>
              )}

              {canCollectMoney &&
                activeInspectedOrder.payment_status !== 'paid' &&
                activeInspectedOrder.status !== 'Cancelled' && (
                  <div className="space-y-2.5 pt-1">
                    <div className="flex items-center gap-2">
                      <input
                        type="number"
                        min={1}
                        step="0.01"
                        value={payAmountInput}
                        onChange={(e) => setPayAmountInput(e.target.value)}
                        placeholder={`Custom Split Amt (blank = full ${sym}${Math.max(0, activeInspectedOrder.total_amount - activeInspectedOrder.paid_amount)})`}
                        className="flex-1 rounded-xl bg-[#050608] border border-white/15 px-3 py-2 text-xs font-mono"
                      />
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                      <button
                        type="button"
                        disabled={payBusy}
                        onClick={() => settleCounterPayment('cash')}
                        className="py-2.5 px-2 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/35 text-emerald-300 text-xs font-extrabold flex items-center justify-center gap-1.5"
                      >
                        <Banknote className="w-3.5 h-3.5" /> Cash
                      </button>
                      <button
                        type="button"
                        disabled={payBusy}
                        onClick={() => settleCounterPayment('upi_counter')}
                        className="py-2.5 px-2 rounded-xl bg-[#E5C178]/15 hover:bg-[#E5C178]/25 border border-[#E5C178]/40 text-[#F6E2B3] text-xs font-extrabold flex items-center justify-center gap-1.5"
                      >
                        <Smartphone className="w-3.5 h-3.5" /> UPI
                      </button>
                      <button
                        type="button"
                        disabled={payBusy}
                        onClick={() => settleCounterPayment('card_counter')}
                        className="py-2.5 px-2 rounded-xl bg-white/10 hover:bg-white/15 border border-white/20 text-[#FBF9F4] text-xs font-extrabold flex items-center justify-center gap-1.5"
                      >
                        <CreditCard className="w-3.5 h-3.5" /> Card
                      </button>
                      <button
                        type="button"
                        disabled={payBusy}
                        onClick={sendGatewayPay}
                        className="py-2.5 px-2 rounded-xl bg-gradient-to-r from-[#E5C178] to-[#F6E2B3] text-[#050608] text-xs font-extrabold flex items-center justify-center gap-1"
                      >
                        Gateway
                      </button>
                    </div>
                  </div>
                )}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-white/10">
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => onPrintInvoice(activeInspectedOrder)}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-white/15 text-xs font-bold hover:border-[#E5C178]/40"
                  >
                    <ReceiptText className="w-3.5 h-3.5" /> 80mm Bill
                  </button>
                  <button
                    type="button"
                    onClick={() => onPrintKot(activeInspectedOrder)}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-white/15 text-xs font-bold hover:border-[#E5C178]/40"
                  >
                    <Printer className="w-3.5 h-3.5" /> KOT
                  </button>
                  <a
                    href={buildWhatsAppBillUrl(activeInspectedOrder, overview.restaurant)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 text-emerald-300 text-xs font-bold"
                  >
                    <MessageCircle className="w-3.5 h-3.5" /> Share
                  </a>
                </div>

                {canCollectMoney && activeInspectedOrder.status !== 'Cancelled' && (
                  <HoldButton
                    size="sm"
                    holdTime={900}
                    backgroundColor="#231217"
                    fillColor="#F43F5E"
                    textColor="#FDA4AF"
                    fillTextColor="#050608"
                    radius={12}
                    icon={<ShieldAlert className="w-3.5 h-3.5" />}
                    onHold={() => setVoidModalOpen(true)}
                  >
                    Hold to Void
                  </HoldButton>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Void Reason Modal (Zero native prompt()) */}
      <LuxuryModal
        open={voidModalOpen}
        onClose={() => setVoidModalOpen(false)}
        title="Void & Refund Invoice"
        subtitle={`Logged under Owner Audit • ${activeInspectedOrder?.order_code || ''}`}
        maxWidth="max-w-md"
      >
        <form onSubmit={submitVoidOrder} className="space-y-4">
          <input
            type="text"
            required
            minLength={3}
            value={voidReason}
            onChange={(e) => setVoidReason(e.target.value)}
            placeholder="Mandatory void reason (e.g. Guest cancelled dish)"
            className="w-full rounded-xl bg-[#050608] border border-white/15 px-4 py-3 text-sm"
          />
          <div className="flex gap-3">
            <button
              type="button"
              onClick={() => setVoidModalOpen(false)}
              className="flex-1 py-2.5 rounded-xl border border-white/15 text-xs font-bold text-[#9CA3AF]"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="flex-1 py-2.5 rounded-xl bg-rose-500 text-white text-xs font-extrabold"
            >
              Confirm Void
            </button>
          </div>
        </form>
      </LuxuryModal>
    </div>
  );
}
