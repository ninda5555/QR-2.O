import React, { useMemo, useState } from 'react';
import {
  CheckCircle2,
  ChefHat,
  Clock,
  Flame,
  PackageX,
  Printer,
  ToggleLeft,
  ToggleRight,
} from 'lucide-react';
import BlurText from '../components/reactbits/BlurText';
import SpotlightCard from '../components/reactbits/SpotlightCard';
import { DietaryMark, EmptyStateArt } from '../components/CulinaryGraphics';
import { LuxuryModal } from '../components/LuxuryModal';
import { apiFetch } from '../lib/api';
import type { Order, StaffOverview } from '../lib/types';

function minutesElapsed(iso: string): number {
  const diff = Date.now() - new Date(iso).getTime();
  return Math.max(0, Math.floor(diff / 60000));
}

export function KitchenView({
  overview,
  onReload,
  onPrintKot,
  onToast,
}: {
  overview: StaffOverview;
  onReload: () => Promise<void>;
  onPrintKot: (order: Order) => void;
  onToast: (title: string, desc?: string, kind?: 'ok' | 'err') => void;
}) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [stockModalOpen, setStockModalOpen] = useState(false);

  const columns = useMemo(() => {
    const active = overview.orders.filter(
      (o) => !['Served', 'Cancelled'].includes(o.status)
    );
    return {
      queued: active.filter((o) => o.status === 'Pending' || o.status === 'Confirmed'),
      cooking: active.filter((o) => o.status === 'Preparing'),
      ready: active.filter((o) => o.status === 'Ready'),
    };
  }, [overview.orders]);

  const soldOutCount = overview.menuItems.filter((i) => !i.is_available).length;

  async function advanceOrder(orderId: string, nextStatus: Order['status']) {
    setBusyId(orderId);
    try {
      await apiFetch(`/api/staff/orders/${orderId}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status: nextStatus }),
      });
      onToast('Kitchen updated', `Ticket moved to ${nextStatus}.`, 'ok');
      await onReload();
    } catch (err: any) {
      onToast('Update failed', err.message, 'err');
    } finally {
      setBusyId(null);
    }
  }

  async function toggleDishStock(itemId: string, currentAvailable: boolean) {
    try {
      await apiFetch(`/api/staff/menu/items/${itemId}`, {
        method: 'PATCH',
        body: JSON.stringify({ isAvailable: !currentAvailable }),
      });
      onToast(
        !currentAvailable ? 'Dish Back in Stock' : 'Marked Sold Out',
        'Updated across POS & Guest QR menus.',
        'ok'
      );
      await onReload();
    } catch (err: any) {
      onToast('Stock update blocked', err.message, 'err');
    }
  }

  const colConfig = [
    {
      key: 'queued',
      title: 'Queued Tickets',
      nextStatus: 'Preparing' as const,
      cta: 'Start Cooking',
      badge: 'text-amber-300 border-amber-500/30 bg-amber-500/10',
      items: columns.queued,
    },
    {
      key: 'cooking',
      title: 'Now Cooking',
      nextStatus: 'Ready' as const,
      cta: 'Mark Ready',
      badge: 'text-[#F6E2B3] border-[#E5C178]/40 bg-[#E5C178]/15',
      items: columns.cooking,
    },
    {
      key: 'ready',
      title: 'Ready to Serve',
      nextStatus: 'Served' as const,
      cta: 'Served & Clear',
      badge: 'text-emerald-300 border-emerald-500/30 bg-emerald-500/10',
      items: columns.ready,
    },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="text-[11px] uppercase tracking-[0.22em] text-[#E5C178] font-bold">
            Live Pass &amp; Prep Screen
          </p>
          <BlurText
            text="Kitchen Display System"
            className="font-architect text-3xl sm:text-4xl font-extrabold text-[#FBF9F4]"
            trigger="load"
            delay={40}
          />
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-4 px-4 py-2.5 rounded-2xl atelier-glass border border-white/10 text-xs font-bold">
            <span className="flex items-center gap-1.5 text-amber-300">
              <Clock className="w-4 h-4" />
              {columns.queued.length} Queued
            </span>
            <span className="flex items-center gap-1.5 text-[#F6E2B3]">
              <Flame className="w-4 h-4" />
              {columns.cooking.length} Cooking
            </span>
            <span className="flex items-center gap-1.5 text-emerald-300">
              <CheckCircle2 className="w-4 h-4" />
              {columns.ready.length} Ready
            </span>
          </div>

          <button
            type="button"
            onClick={() => setStockModalOpen(true)}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-2xl border border-[#E5C178]/35 bg-[#E5C178]/10 hover:bg-[#E5C178]/20 text-xs font-extrabold text-[#F6E2B3] transition"
          >
            <PackageX className="w-4 h-4" />
            <span>86 / Stock Control {soldOutCount > 0 ? `(${soldOutCount} Out)` : ''}</span>
          </button>
        </div>
      </div>

      {/* 3-Column Clean Kanban */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        {colConfig.map((col) => (
          <section key={col.key} className="atelier-glass rounded-3xl p-4 sm:p-5 border border-white/10 flex flex-col gap-4">
            <div className="flex items-center justify-between pb-2 border-b border-white/10">
              <h2 className="font-architect text-lg font-extrabold text-[#FBF9F4] flex items-center gap-2">
                <ChefHat className="w-4 h-4 text-[#E5C178]" />
                <span>{col.title}</span>
              </h2>
              <span className={`px-2.5 py-0.5 rounded-full text-xs font-mono font-bold border ${col.badge}`}>
                {col.items.length}
              </span>
            </div>

            {col.items.length === 0 ? (
              <EmptyStateArt title="Pass Clear" subtitle={`No orders in ${col.title.toLowerCase()}.`} />
            ) : (
              <div className="space-y-3.5">
                {col.items.map((order) => {
                  const mins = minutesElapsed(order.created_at);
                  const slaBadge =
                    mins >= 20
                      ? 'bg-rose-500/20 text-rose-300 border-rose-500/40 animate-pulse'
                      : mins >= 12
                      ? 'bg-amber-500/20 text-amber-300 border-amber-500/30'
                      : 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30';

                  return (
                    <SpotlightCard
                      key={order.id}
                      spotlightColor="rgba(229, 193, 120, 0.16)"
                      className="rounded-2xl p-4 border border-white/10 bg-[#050608]/85 space-y-3"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-lg font-extrabold text-[#F6E2B3]">
                              {order.table_code || order.order_type.toUpperCase()}
                            </span>
                            {order.kots && order.kots.length > 1 && (
                              <span className="text-[10px] font-mono font-extrabold px-2 py-0.5 rounded-md bg-[#E5C178]/20 text-[#F6E2B3]">
                                {order.kots.length} Rounds
                              </span>
                            )}
                          </div>
                          <p className="text-[11px] font-mono text-[#9CA3AF]">
                            {order.order_code} • {order.kots?.[order.kots.length - 1]?.kot_number || 'KOT'}
                          </p>
                        </div>

                        <div className="flex items-center gap-1.5">
                          <span className={`px-2 py-1 rounded-lg text-xs font-mono font-extrabold border ${slaBadge}`}>
                            {mins}m
                          </span>
                          <button
                            type="button"
                            aria-label="Print KOT"
                            onClick={() => onPrintKot(order)}
                            className="p-2 rounded-lg bg-white/5 hover:bg-white/15 text-[#9CA3AF] hover:text-[#FBF9F4]"
                          >
                            <Printer className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>

                      <div className="space-y-1.5 border-y border-white/10 py-2.5">
                        {order.items.map((it) => (
                          <div key={it.id} className="text-sm">
                            <div className="flex items-start gap-2">
                              <span className="font-mono font-extrabold text-[#E5C178] min-w-6">
                                {it.quantity}x
                              </span>
                              <div className="flex-1">
                                <span className="font-bold text-[#FBF9F4] mr-1.5">{it.item_name}</span>
                                <DietaryMark type={it.dietary_type} />
                                {it.special_instructions && (
                                  <p className="text-xs text-amber-300 mt-0.5 font-semibold">
                                    Note: {it.special_instructions}
                                  </p>
                                )}
                              </div>
                            </div>
                          </div>
                        ))}
                        {order.notes && (
                          <p className="text-xs text-amber-200 bg-amber-500/10 border border-amber-500/25 rounded-lg px-2.5 py-1.5 mt-2 font-semibold">
                            Table Note: {order.notes}
                          </p>
                        )}
                      </div>

                      <button
                        type="button"
                        disabled={busyId === order.id}
                        onClick={() => advanceOrder(order.id, col.nextStatus)}
                        className="w-full py-2.5 px-4 rounded-xl bg-gradient-to-r from-[#E5C178] to-[#F6E2B3] text-[#050608] font-extrabold text-xs tracking-wide hover:brightness-105 disabled:opacity-60 transition"
                      >
                        {busyId === order.id ? 'Updating...' : col.cta}
                      </button>
                    </SpotlightCard>
                  );
                })}
              </div>
            )}
          </section>
        ))}
      </div>

      {/* Quick 86 / Sold Out Control Modal */}
      <LuxuryModal
        open={stockModalOpen}
        onClose={() => setStockModalOpen(false)}
        title="Chef 86 / Live Stock Toggle"
        subtitle="Mark unavailable ingredients immediately so QR & POS menus block orders"
      >
        <div className="space-y-2.5 max-h-[60vh] overflow-y-auto pr-1">
          {overview.menuItems.map((item) => {
            const avail = Boolean(item.is_available);
            return (
              <div
                key={item.id}
                className="flex items-center justify-between gap-3 rounded-xl bg-white/[0.03] border border-white/10 px-4 py-3"
              >
                <div className="flex items-center gap-2.5">
                  <DietaryMark type={item.dietary_type} />
                  <div>
                    <p className="text-sm font-bold text-[#FBF9F4]">{item.name}</p>
                    <p className="text-[11px] font-mono text-[#9CA3AF]">{item.prep_minutes}m prep</p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => toggleDishStock(item.id, avail)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-extrabold border transition ${
                    avail
                      ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                      : 'bg-rose-500/20 border-rose-500/40 text-rose-300'
                  }`}
                >
                  {avail ? <ToggleRight className="w-4 h-4" /> : <ToggleLeft className="w-4 h-4" />}
                  <span>{avail ? 'Available' : 'Sold Out'}</span>
                </button>
              </div>
            );
          })}
        </div>
      </LuxuryModal>
    </div>
  );
}
