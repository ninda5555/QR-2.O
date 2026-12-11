import React, { useEffect, useMemo, useState } from 'react';
import {
  Award,
  Banknote,
  CalendarPlus,
  Database,
  Download,
  FileSpreadsheet,
  KeyRound,
  Lock,
  Plus,
  Printer,
  QrCode,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  UserPlus,
  Wallet,
} from 'lucide-react';
import BlurText from '../components/reactbits/BlurText';
import CountUp from '../components/reactbits/CountUp';
import HoldButton from '../components/reactbits/HoldButton';
import MagicBento, { type MagicBentoItem } from '../components/reactbits/MagicBento';
import PillNav from '../components/reactbits/PillNav';
import SlideCommit from '../components/reactbits/SlideCommit';
import Stepper, { Step } from '../components/reactbits/Stepper';
import TiltedCard from '../components/reactbits/TiltedCard';
import { DietaryMark } from '../components/CulinaryGraphics';
import { LuxuryModal } from '../components/LuxuryModal';
import { apiFetch } from '../lib/api';
import type { MenuItem, Order, PrintPayload, StaffOverview, UserSession } from '../lib/types';
import { money } from '../lib/utils';

type StudioSection = 'pulse' | 'tables' | 'bills' | 'menu' | 'setup';

export function StudioView({
  overview,
  user,
  onReload,
  onPrint,
  onToast,
}: {
  overview: StaffOverview;
  user: UserSession;
  onReload: () => Promise<void>;
  onPrint: (payload: PrintPayload) => void;
  onToast: (title: string, desc?: string, kind?: 'ok' | 'err') => void;
}) {
  const isAdmin = user.roleKey === 'admin';
  const sym = overview.restaurant?.currency_symbol || '₹';

  const [section, setSection] = useState<StudioSection>('pulse');
  const [bentoCols, setBentoCols] = useState(() =>
    typeof window !== 'undefined' ? (window.innerWidth >= 1024 ? 4 : window.innerWidth >= 640 ? 2 : 1) : 4
  );

  useEffect(() => {
    const onResize = () => {
      setBentoCols(window.innerWidth >= 1024 ? 4 : window.innerWidth >= 640 ? 2 : 1);
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // QR Preview state
  const [qrTableCode, setQrTableCode] = useState(overview.tables[0]?.table_code || 'T1');
  const [qrData, setQrData] = useState<{ url: string; svg: string } | null>(null);

  // Add Table & Slot
  const [newTableCode, setNewTableCode] = useState('');
  const [newTableZone, setNewTableZone] = useState('Main Hall');
  const [newTableSeats, setNewTableSeats] = useState(4);
  const [slotDate, setSlotDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [slotLabel, setSlotLabel] = useState('Evening First (7:30 PM)');
  const [slotCap, setSlotCap] = useState(6);

  // Shift & Void Modals
  const [openShiftModal, setOpenShiftModal] = useState(false);
  const [openingFloat, setOpeningFloat] = useState('2000');
  const [cashMoveModal, setCashMoveModal] = useState(false);
  const [moveType, setMoveType] = useState<'cash_in' | 'cash_out' | 'expense'>('expense');
  const [moveAmt, setMoveAmt] = useState('');
  const [moveReason, setMoveReason] = useState('');
  const [closeShiftModal, setCloseShiftModal] = useState(false);
  const [actualCash, setActualCash] = useState('');
  const [closeNotes, setCloseNotes] = useState('');
  const [voidTarget, setVoidTarget] = useState<Order | null>(null);
  const [voidReason, setVoidReason] = useState('');

  // Menu & Coupon Modals
  const [dishModalOpen, setDishModalOpen] = useState(false);
  const [editingDish, setEditingDish] = useState<MenuItem | null>(null);
  const [dishName, setDishName] = useState('');
  const [dishDesc, setDishDesc] = useState('');
  const [dishPrice, setDishPrice] = useState('');
  const [dishTax, setDishTax] = useState('5');
  const [dishPrep, setDishPrep] = useState('15');
  const [dishCat, setDishCat] = useState(overview.categories[0]?.id || '');
  const [dishDiet, setDishDiet] = useState<'veg' | 'non_veg' | 'egg' | 'vegan'>('veg');
  const [couponModalOpen, setCouponModalOpen] = useState(false);
  const [cpCode, setCpCode] = useState('');
  const [cpType, setCpType] = useState<'percent' | 'flat'>('percent');
  const [cpVal, setCpVal] = useState('10');
  const [cpMin, setCpMin] = useState('400');

  // Setup & Staff & Handover
  const [restForm, setRestForm] = useState({
    name: overview.restaurant.name || '',
    legal_name: overview.restaurant.legal_name || '',
    gstin: overview.restaurant.gstin || '',
    fssai_number: overview.restaurant.fssai_number || '',
    phone: overview.restaurant.phone || '',
    address: overview.restaurant.address || '',
    default_cgst_rate: String(overview.restaurant.default_cgst_rate ?? 2.5),
    default_sgst_rate: String(overview.restaurant.default_sgst_rate ?? 2.5),
    default_service_charge_rate: String(overview.restaurant.default_service_charge_rate ?? 0),
    receipt_footer: overview.restaurant.receipt_footer || '',
    public_base_url: overview.restaurant.public_base_url || '',
    payment_gateway: overview.restaurant.payment_gateway || 'razorpay',
    razorpay_key_id: overview.restaurant.razorpay_key_id || '',
    razorpay_key_secret: '',
    razorpay_webhook_secret: '',
    n8n_webhook_base_url: overview.restaurant.n8n_webhook_base_url || '',
  });
  const [addStaffModal, setAddStaffModal] = useState(false);
  const [stName, setStName] = useState('');
  const [stEmail, setStEmail] = useState('');
  const [stRole, setStRole] = useState('cashier');
  const [stPin, setStPin] = useState('');
  const [changePinModal, setChangePinModal] = useState(false);
  const [curPin, setCurPin] = useState('');
  const [newPin, setNewPin] = useState('');

  const [handoverModal, setHandoverModal] = useState(false);
  const [hoStep, setHoStep] = useState(1);
  const [hoRestName, setHoRestName] = useState(overview.restaurant.name || '');
  const [hoEmail, setHoEmail] = useState('');
  const [hoPubUrl, setHoPubUrl] = useState(overview.restaurant.public_base_url || overview.lanUrl || '');
  const [hoCurPin, setHoCurPin] = useState('');
  const [hoNewPin, setHoNewPin] = useState('');
  const [hoWipeDemo, setHoWipeDemo] = useState(true);

  useEffect(() => {
    apiFetch<{ url: string; svg: string }>(`/api/public/qr/${encodeURIComponent(qrTableCode)}`)
      .then((res) => setQrData({ url: res.url, svg: res.svg }))
      .catch(() => {});
  }, [qrTableCode, overview.restaurant.public_base_url]);

  const navItems = useMemo(() => {
    const items = [
      { label: 'Pulse', href: '#pulse' },
      { label: 'Floor & QRs', href: '#tables' },
      { label: 'Bills & Shifts', href: '#bills' },
    ];
    if (isAdmin) {
      items.push({ label: 'Menu & Offers', href: '#menu' });
      items.push({ label: 'Setup & Backups', href: '#setup' });
    }
    return items;
  }, [isAdmin]);

  const metrics = useMemo(() => {
    const validOrders = overview.orders.filter((o) => o.status !== 'Cancelled');
    const paidRev = validOrders.reduce((s, o) => s + Number(o.paid_amount || 0), 0);
    const totalBilled = validOrders.reduce((s, o) => s + Number(o.total_amount || 0), 0);
    const receivables = Math.max(0, totalBilled - paidRev);
    const gstCollected = validOrders.reduce((s, o) => s + Number(o.tax_amount || 0), 0);
    const avgTicket = validOrders.length > 0 ? totalBilled / validOrders.length : 0;
    return { paidRev, receivables, gstCollected, avgTicket, orderCount: validOrders.length };
  }, [overview.orders]);

  const bentoItems: MagicBentoItem[] = useMemo(
    () => [
      {
        label: 'Verified Revenue',
        title: money(metrics.paidRev, sym),
        description: `${metrics.orderCount} non-cancelled tickets`,
        icon: <Banknote className="w-5 h-5 text-[#E5C178]" />,
        visual: 'analytics',
      },
      {
        label: 'Open Table Tabs',
        title: money(metrics.receivables, sym),
        description: 'Unsettled balances across active tables',
        icon: <Wallet className="w-5 h-5 text-amber-300" />,
      },
      {
        label: 'GST Liability (CGST+SGST)',
        title: money(metrics.gstCollected, sym),
        description: `Avg ticket ${money(metrics.avgTicket, sym)}`,
        icon: <FileSpreadsheet className="w-5 h-5 text-emerald-300" />,
      },
      {
        label: 'Void / Loss Audit',
        title: `${overview.voidAudit?.count ?? 0} Voids`,
        description: `${money(overview.voidAudit?.amount ?? 0, sym)} cancelled (PIN & reason logged)`,
        icon: <ShieldAlert className="w-5 h-5 text-rose-400" />,
      },
    ],
    [metrics, sym, overview.voidAudit]
  );

  function openNewDishModal() {
    setEditingDish(null);
    setDishName('');
    setDishDesc('');
    setDishPrice('');
    setDishTax('5');
    setDishPrep('15');
    setDishCat(overview.categories[0]?.id || '');
    setDishDiet('veg');
    setDishModalOpen(true);
  }

  function openEditDishModal(d: MenuItem) {
    setEditingDish(d);
    setDishName(d.name);
    setDishDesc(d.description);
    setDishPrice(String(d.price));
    setDishTax(String(d.tax_rate));
    setDishPrep(String(d.prep_minutes));
    setDishCat(d.category_id);
    setDishDiet(d.dietary_type);
    setDishModalOpen(true);
  }

  async function saveDish(e: React.FormEvent) {
    e.preventDefault();
    try {
      const payload = {
        name: dishName,
        description: dishDesc,
        price: Number(dishPrice),
        taxRate: Number(dishTax),
        prepMinutes: Number(dishPrep),
        categoryId: dishCat,
        dietaryType: dishDiet,
      };
      if (editingDish) {
        await apiFetch(`/api/staff/menu/items/${editingDish.id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        onToast('Dish updated', dishName, 'ok');
      } else {
        await apiFetch('/api/staff/menu/items', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        onToast('Dish added', dishName, 'ok');
      }
      setDishModalOpen(false);
      await onReload();
    } catch (err: any) {
      onToast('Menu error', err.message, 'err');
    }
  }

  async function createSnapshot() {
    try {
      const res = await apiFetch<{ backup: string }>('/api/staff/backups/run', { method: 'POST' });
      onToast('Snapshot Verified', res.backup, 'ok');
      await onReload();
    } catch (err: any) {
      onToast('Backup failed', err.message, 'err');
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="text-[11px] uppercase tracking-[0.22em] text-[#E5C178] font-bold">
            Executive Owner Studio
          </p>
          <BlurText
            text={overview.restaurant.name}
            className="font-architect text-3xl sm:text-4xl font-extrabold text-[#FBF9F4]"
            trigger="load"
            delay={40}
          />
        </div>

        <PillNav
          items={navItems}
          activeHref={`#${section}`}
          onItemClick={(item) => setSection((item.href || '#pulse').slice(1) as StudioSection)}
          theme="dark"
          surface="glass"
          size="sm"
          highlightColor="#E5C178"
          highlightTextColor="#050608"
        />
      </div>

      {/* Default PIN Security Alert */}
      {isAdmin && overview.defaultAdminPinWarning && (
        <div className="rounded-2xl bg-rose-950/40 border border-rose-500/40 px-5 py-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 text-xs text-rose-200">
            <ShieldAlert className="w-5 h-5 text-rose-400 shrink-0" />
            <span>
              <strong>Security Action Required:</strong> Default setup PIN is still active. Run Client Handover Reset or update your Admin PIN before handing to restaurant staff.
            </span>
          </div>
          <button
            type="button"
            onClick={() => {
              setSection('setup');
              setHandoverModal(true);
            }}
            className="px-4 py-2 rounded-xl bg-rose-500 text-white text-xs font-extrabold"
          >
            Launch Handover Wizard
          </button>
        </div>
      )}

      {/* SECTION: PULSE */}
      {section === 'pulse' && (
        <div className="space-y-6">
          <MagicBento
            items={bentoItems}
            columns={bentoCols}
            rowHeight={148}
            gap={14}
            radius={22}
            theme="dark"
            glowColor="229, 193, 120"
            spotlightRadius={260}
            enableBorderGlow
            enableSpotlight
            enableStars={false}
          />

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            {/* Top 5 Bestsellers (Menu Engineering Insight) */}
            <div className="lg:col-span-6 atelier-glass rounded-3xl p-6 border border-[#E5C178]/20 space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="font-architect text-lg font-extrabold flex items-center gap-2">
                  <Award className="w-5 h-5 text-[#E5C178]" />
                  <span>Top Selling Dishes</span>
                </h2>
                <span className="text-[11px] uppercase tracking-wider text-[#9CA3AF] font-bold">
                  Profit Winners
                </span>
              </div>
              {(overview.topDishes || []).length === 0 ? (
                <p className="text-xs text-[#9CA3AF]">Sales rankings appear automatically as orders close.</p>
              ) : (
                <div className="space-y-2.5">
                  {(overview.topDishes || []).map((dish, idx) => (
                    <div
                      key={dish.item_name}
                      className="flex items-center justify-between gap-3 rounded-2xl bg-[#050608]/75 border border-white/10 px-4 py-3"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <span className="font-mono text-xs font-extrabold text-[#E5C178] w-5">
                          #{idx + 1}
                        </span>
                        <DietaryMark type={dish.dietary_type} />
                        <span className="font-bold text-sm truncate text-[#FBF9F4]">{dish.item_name}</span>
                      </div>
                      <div className="text-right shrink-0">
                        <p className="font-mono text-sm font-extrabold text-[#F6E2B3]">
                          {money(dish.revenue, sym)}
                        </p>
                        <p className="text-[11px] font-mono text-[#9CA3AF]">{dish.qty_sold} sold</p>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Live Audit Stream */}
            <div className="lg:col-span-6 atelier-glass rounded-3xl p-6 border border-white/10 space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="font-architect text-lg font-extrabold flex items-center gap-2">
                  <Sparkles className="w-5 h-5 text-[#E5C178]" />
                  <span>Live Automation &amp; Payment Ledger</span>
                </h2>
              </div>
              <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
                {overview.automationRuns.slice(0, 12).map((run) => (
                  <div
                    key={run.id}
                    className="rounded-xl bg-[#050608]/75 border border-white/10 px-3.5 py-2.5 text-xs flex items-start justify-between gap-3"
                  >
                    <div>
                      <span className="font-mono font-bold text-[#E5C178]">{run.event_name}</span>
                      <p className="text-[#9CA3AF] mt-0.5">{run.summary}</p>
                    </div>
                    <span className="text-[10px] font-mono text-[#9CA3AF] shrink-0">
                      {new Date(run.created_at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* SECTION: FLOOR & QRs */}
      {section === 'tables' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Interactive QR Standee */}
          <div className="lg:col-span-5 atelier-glass rounded-3xl p-6 border border-[#E5C178]/25 space-y-5">
            <div className="flex items-center justify-between">
              <h2 className="font-architect text-xl font-extrabold flex items-center gap-2">
                <QrCode className="w-5 h-5 text-[#E5C178]" />
                <span>Acrylic Table QR Standee</span>
              </h2>
              <select
                value={qrTableCode}
                onChange={(e) => setQrTableCode(e.target.value)}
                aria-label="Select Table for QR"
                className="rounded-xl bg-[#050608] border border-white/15 px-3 py-1.5 text-xs font-mono font-bold"
              >
                {overview.tables.map((t) => (
                  <option key={t.id} value={t.table_code}>
                    {t.table_code} — {t.table_name}
                  </option>
                ))}
              </select>
            </div>

            {qrData && (
              <TiltedCard containerHeight={330} containerWidth="100%" rotateAmplitude={9} scaleOnHover={1.02} glare={0.2}>
                <div className="w-full h-full atelier-card rounded-3xl p-6 border border-[#E5C178]/35 flex flex-col items-center justify-between text-center">
                  <div>
                    <p className="text-[10px] uppercase tracking-[0.28em] text-[#E5C178] font-bold">
                      {overview.restaurant.name}
                    </p>
                    <p className="font-architect text-xl font-extrabold text-[#FBF9F4] mt-0.5">
                      {qrTableCode}
                    </p>
                  </div>
                  <div
                    className="w-40 h-40 rounded-2xl bg-white p-2 flex items-center justify-center shadow-lg"
                    dangerouslySetInnerHTML={{ __html: qrData.svg }}
                  />
                  <p className="text-[11px] font-mono text-[#9CA3AF] break-all px-2">{qrData.url}</p>
                </div>
              </TiltedCard>
            )}

            <div className="flex flex-wrap gap-2.5">
              {qrData && (
                <button
                  type="button"
                  onClick={() => {
                    const tbl = overview.tables.find((t) => t.table_code === qrTableCode);
                    onPrint({
                      kind: 'qr',
                      tableCode: qrTableCode,
                      tableName: tbl?.table_name || `Table ${qrTableCode}`,
                      zone: tbl?.zone || 'Dining',
                      url: qrData.url,
                      svg: qrData.svg,
                    });
                  }}
                  className="flex-1 py-3 px-4 rounded-xl bg-gradient-to-r from-[#E5C178] to-[#F6E2B3] text-[#050608] font-extrabold text-xs flex items-center justify-center gap-2"
                >
                  <Printer className="w-4 h-4" /> Print Table Standee
                </button>
              )}
              {qrData && (
                <a
                  href={`/?view=customer&table=${encodeURIComponent(qrTableCode)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="py-3 px-4 rounded-xl border border-[#E5C178]/35 text-[#F6E2B3] font-bold text-xs"
                >
                  Test Link
                </a>
              )}
            </div>

            {isAdmin && (
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  try {
                    await apiFetch('/api/staff/tables', {
                      method: 'POST',
                      body: JSON.stringify({
                        tableCode: newTableCode,
                        zone: newTableZone,
                        capacity: newTableSeats,
                      }),
                    });
                    setNewTableCode('');
                    onToast('Table added', 'QR generated automatically.', 'ok');
                    await onReload();
                  } catch (err: any) {
                    onToast('Failed', err.message, 'err');
                  }
                }}
                className="pt-4 border-t border-white/10 grid grid-cols-4 gap-2"
              >
                <input
                  type="text"
                  required
                  value={newTableCode}
                  onChange={(e) => setNewTableCode(e.target.value.toUpperCase())}
                  placeholder="T7"
                  className="rounded-xl bg-[#050608] border border-white/15 px-3 py-2 text-xs font-mono uppercase"
                />
                <input
                  type="text"
                  value={newTableZone}
                  onChange={(e) => setNewTableZone(e.target.value)}
                  placeholder="Zone"
                  className="col-span-2 rounded-xl bg-[#050608] border border-white/15 px-3 py-2 text-xs"
                />
                <button
                  type="submit"
                  className="rounded-xl bg-[#E5C178]/20 border border-[#E5C178]/40 text-[#F6E2B3] text-xs font-extrabold"
                >
                  + Add
                </button>
              </form>
            )}
          </div>

          {/* Reservation Slots & Bookings */}
          <div className="lg:col-span-7 atelier-glass rounded-3xl p-6 border border-white/10 space-y-5">
            <h2 className="font-architect text-xl font-extrabold flex items-center gap-2">
              <CalendarPlus className="w-5 h-5 text-[#E5C178]" />
              <span>Dining Slots &amp; Reservations</span>
            </h2>

            {isAdmin && (
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  try {
                    await apiFetch('/api/staff/booking-slots', {
                      method: 'POST',
                      body: JSON.stringify({ slotDate, slotLabel, maxSlots: slotCap }),
                    });
                    onToast('Booking slot created', slotLabel, 'ok');
                    await onReload();
                  } catch (err: any) {
                    onToast('Slot error', err.message, 'err');
                  }
                }}
                className="grid grid-cols-1 sm:grid-cols-4 gap-2.5"
              >
                <input
                  type="date"
                  value={slotDate}
                  onChange={(e) => setSlotDate(e.target.value)}
                  className="rounded-xl bg-[#050608] border border-white/15 px-3 py-2 text-xs font-mono"
                />
                <input
                  type="text"
                  value={slotLabel}
                  onChange={(e) => setSlotLabel(e.target.value)}
                  placeholder="Dinner 8:00 PM"
                  className="sm:col-span-2 rounded-xl bg-[#050608] border border-white/15 px-3 py-2 text-xs"
                />
                <button
                  type="submit"
                  className="rounded-xl bg-[#E5C178] text-[#050608] text-xs font-extrabold py-2"
                >
                  + Add Slot ({slotCap})
                </button>
              </form>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {overview.slots.map((s) => (
                <div key={s.id} className="rounded-2xl bg-[#050608]/80 border border-white/10 p-3.5 flex items-center justify-between text-xs">
                  <div>
                    <p className="font-bold text-[#FBF9F4]">{s.slot_label}</p>
                    <p className="font-mono text-[#9CA3AF]">{s.slot_date}</p>
                  </div>
                  <span className="font-mono font-extrabold text-[#E5C178]">
                    {s.booked_count} / {s.max_slots} booked
                  </span>
                </div>
              ))}
            </div>

            <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
              {overview.bookings.map((bk) => (
                <div key={bk.id} className="rounded-xl bg-white/[0.03] border border-white/10 p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div>
                    <span className="font-mono font-extrabold text-[#F6E2B3] mr-2">{bk.booking_code}</span>
                    <span className="font-bold">{bk.customer_name}</span>
                    <span className="text-[#9CA3AF] ml-2">({bk.guest_count} guests • {bk.slot_label})</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="px-2 py-0.5 rounded-md bg-white/10 font-bold">{bk.status}</span>
                    {bk.status !== 'Cancelled' && bk.status !== 'Seated' && (
                      <button
                        type="button"
                        onClick={async () => {
                          await apiFetch(`/api/staff/bookings/${bk.id}`, {
                            method: 'PATCH',
                            body: JSON.stringify({ status: 'Seated' }),
                          });
                          await onReload();
                        }}
                        className="px-2.5 py-1 rounded-lg bg-emerald-500/20 text-emerald-300 font-bold"
                      >
                        Seat
                      </button>
                    )}
                    {bk.status !== 'Cancelled' && (
                      <button
                        type="button"
                        onClick={async () => {
                          await apiFetch(`/api/staff/bookings/${bk.id}`, {
                            method: 'PATCH',
                            body: JSON.stringify({ status: 'Cancelled' }),
                          });
                          await onReload();
                        }}
                        className="px-2.5 py-1 rounded-lg bg-rose-500/20 text-rose-300 font-bold"
                      >
                        Cancel
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* SECTION: BILLS & SHIFTS */}
      {section === 'bills' && (
        <div className="space-y-6">
          {/* Active Cash Shift Drawer Controls */}
          <div className="atelier-glass rounded-3xl p-6 border border-[#E5C178]/25 flex flex-wrap items-center justify-between gap-4">
            <div className="space-y-1">
              <p className="text-[11px] uppercase tracking-widest text-[#E5C178] font-bold">
                Cash Drawer &amp; Z-Report Control
              </p>
              {overview.activeShift ? (
                <div className="flex flex-wrap items-center gap-4 text-sm">
                  <span className="font-bold text-emerald-300">
                    Open Shift ({overview.activeShift.staff_name})
                  </span>
                  <span className="font-mono">
                    Expected Drawer: <strong className="text-[#F6E2B3]">{money(overview.activeShift.expected_cash, sym)}</strong>
                  </span>
                  <span className="font-mono text-[#9CA3AF]">
                    Online: {money(overview.activeShift.total_online_sales, sym)}
                  </span>
                </div>
              ) : (
                <p className="text-sm text-[#9CA3AF]">No active shift open. Open drawer at shift start to track cash variance.</p>
              )}
            </div>

            <div className="flex flex-wrap gap-2.5">
              {!overview.activeShift ? (
                <button
                  type="button"
                  onClick={() => setOpenShiftModal(true)}
                  className="px-4 py-2.5 rounded-xl bg-gradient-to-r from-[#E5C178] to-[#F6E2B3] text-[#050608] text-xs font-extrabold"
                >
                  Open Cash Shift
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => setCashMoveModal(true)}
                    className="px-4 py-2.5 rounded-xl border border-white/15 text-xs font-bold hover:border-[#E5C178]/40"
                  >
                    + Petty Expense / Float
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setActualCash(String(overview.activeShift?.expected_cash ?? '0'));
                      setCloseShiftModal(true);
                    }}
                    className="px-4 py-2.5 rounded-xl bg-amber-500/20 border border-amber-400/40 text-amber-200 text-xs font-extrabold"
                  >
                    Close Shift &amp; Z-Report
                  </button>
                </>
              )}
              <a
                href="/api/staff/reports/gst-csv"
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 text-xs font-extrabold"
              >
                <Download className="w-4 h-4" /> Export GST CSV
              </a>
            </div>
          </div>

          {/* Invoice Ledger */}
          <div className="atelier-glass rounded-3xl p-6 border border-white/10 overflow-x-auto">
            <h2 className="font-architect text-lg font-extrabold mb-4">Invoices &amp; Order Ledger</h2>
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-white/10 text-[#9CA3AF] uppercase">
                  <th className="py-2.5 pr-4">Invoice / Order</th>
                  <th className="py-2.5 pr-4">Table / Guest</th>
                  <th className="py-2.5 pr-4">Total (GST)</th>
                  <th className="py-2.5 pr-4">Payment</th>
                  <th className="py-2.5 pr-4">Kitchen</th>
                  <th className="py-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06]">
                {overview.orders.slice(0, 40).map((ord) => (
                  <tr key={ord.id} className="hover:bg-white/[0.02]">
                    <td className="py-3 pr-4">
                      <p className="font-mono font-bold text-[#F6E2B3]">{ord.invoice_number || ord.order_code}</p>
                      <p className="text-[11px] font-mono text-[#9CA3AF]">{ord.order_code}</p>
                    </td>
                    <td className="py-3 pr-4">
                      <p className="font-bold">{ord.table_code || ord.order_type}</p>
                      <p className="text-[#9CA3AF]">{ord.customer_name || 'Walk-in Guest'}</p>
                    </td>
                    <td className="py-3 pr-4 font-mono font-bold">
                      {money(ord.total_amount, sym)}
                      <p className="text-[10px] text-[#9CA3AF]">Tax {money(ord.tax_amount, sym)}</p>
                    </td>
                    <td className="py-3 pr-4">
                      <span
                        className={`px-2 py-0.5 rounded-full font-bold uppercase text-[10px] ${
                          ord.payment_status === 'paid'
                            ? 'bg-emerald-500/20 text-emerald-300'
                            : ord.payment_status === 'refunded'
                            ? 'bg-rose-500/20 text-rose-300'
                            : 'bg-amber-500/20 text-amber-300'
                        }`}
                      >
                        {ord.payment_status}
                      </span>
                    </td>
                    <td className="py-3 pr-4 font-bold">{ord.status}</td>
                    <td className="py-3 text-right space-x-2">
                      <button
                        type="button"
                        onClick={() => onPrint({ kind: 'invoice', order: ord })}
                        className="px-2.5 py-1.5 rounded-lg border border-white/15 hover:border-[#E5C178]/40 font-bold"
                      >
                        Print
                      </button>
                      {ord.status !== 'Cancelled' && (
                        <button
                          type="button"
                          onClick={() => {
                            setVoidTarget(ord);
                            setVoidReason('');
                          }}
                          className="px-2.5 py-1.5 rounded-lg border border-rose-500/30 text-rose-300 font-bold"
                        >
                          Void
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* SECTION: MENU & OFFERS (Admin) */}
      {section === 'menu' && isAdmin && (
        <div className="space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="font-architect text-xl font-extrabold">Culinary Catalog &amp; Coupons</h2>
            <div className="flex gap-2.5">
              <button
                type="button"
                onClick={() => setCouponModalOpen(true)}
                className="px-4 py-2.5 rounded-xl border border-[#E5C178]/35 text-xs font-extrabold text-[#F6E2B3]"
              >
                + New Promo Coupon
              </button>
              <button
                type="button"
                onClick={openNewDishModal}
                className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-gradient-to-r from-[#E5C178] to-[#F6E2B3] text-[#050608] text-xs font-extrabold"
              >
                <Plus className="w-4 h-4" /> Add Dish
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {overview.menuItems.map((item) => (
              <div key={item.id} className="atelier-card rounded-2xl p-4 flex flex-col justify-between gap-3">
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <DietaryMark type={item.dietary_type} />
                    <span className="font-mono text-xs text-[#9CA3AF]">GST {item.tax_rate}% • {item.prep_minutes}m</span>
                  </div>
                  <h3 className="font-architect text-base font-extrabold text-[#FBF9F4] mt-2">{item.name}</h3>
                  <p className="text-xs text-[#9CA3AF] mt-1 line-clamp-2">{item.description}</p>
                </div>
                <div className="flex items-center justify-between pt-3 border-t border-white/10">
                  <span className="font-mono font-extrabold text-[#F6E2B3]">{money(item.price, sym)}</span>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={async () => {
                        await apiFetch(`/api/staff/menu/items/${item.id}`, {
                          method: 'PATCH',
                          body: JSON.stringify({ isAvailable: !item.is_available }),
                        });
                        await onReload();
                      }}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border ${
                        item.is_available
                          ? 'border-emerald-500/35 text-emerald-300'
                          : 'border-rose-500/35 text-rose-300'
                      }`}
                    >
                      {item.is_available ? 'In Stock' : 'Sold Out'}
                    </button>
                    <button
                      type="button"
                      onClick={() => openEditDishModal(item)}
                      className="px-2.5 py-1 rounded-lg border border-white/15 text-[11px] font-bold"
                    >
                      Edit
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* SECTION: SETUP, STAFF, BACKUPS & CLIENT HANDOVER (Admin) */}
      {section === 'setup' && isAdmin && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Restaurant & Payment Settings */}
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              try {
                await apiFetch('/api/staff/settings', {
                  method: 'PATCH',
                  body: JSON.stringify({
                    ...restForm,
                    default_cgst_rate: Number(restForm.default_cgst_rate),
                    default_sgst_rate: Number(restForm.default_sgst_rate),
                    default_service_charge_rate: Number(restForm.default_service_charge_rate),
                  }),
                });
                onToast('Settings saved', 'Encrypted secrets & profile updated.', 'ok');
                await onReload();
              } catch (err: any) {
                onToast('Settings error', err.message, 'err');
              }
            }}
            className="lg:col-span-7 atelier-glass rounded-3xl p-6 border border-white/10 space-y-4 text-xs"
          >
            <h2 className="font-architect text-lg font-extrabold flex items-center gap-2">
              <ShieldCheck className="w-5 h-5 text-[#E5C178]" />
              <span>Restaurant Legal Profile &amp; Payment Gateway</span>
            </h2>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <input
                type="text"
                value={restForm.name}
                onChange={(e) => setRestForm({ ...restForm, name: e.target.value })}
                placeholder="Brand Name"
                className="rounded-xl bg-[#050608] border border-white/15 px-3.5 py-2.5 font-bold"
              />
              <input
                type="text"
                value={restForm.gstin}
                onChange={(e) => setRestForm({ ...restForm, gstin: e.target.value.toUpperCase() })}
                placeholder="GSTIN"
                className="rounded-xl bg-[#050608] border border-white/15 px-3.5 py-2.5 font-mono uppercase"
              />
              <input
                type="text"
                value={restForm.fssai_number}
                onChange={(e) => setRestForm({ ...restForm, fssai_number: e.target.value })}
                placeholder="FSSAI License #"
                className="rounded-xl bg-[#050608] border border-white/15 px-3.5 py-2.5 font-mono"
              />
              <input
                type="url"
                value={restForm.public_base_url}
                onChange={(e) => setRestForm({ ...restForm, public_base_url: e.target.value })}
                placeholder="Public QR URL (https://...netlify.app)"
                className="rounded-xl bg-[#050608] border border-white/15 px-3.5 py-2.5 font-mono"
              />
            </div>

            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="text-[10px] text-[#9CA3AF]">CGST %</label>
                <input
                  type="number"
                  step="0.5"
                  value={restForm.default_cgst_rate}
                  onChange={(e) => setRestForm({ ...restForm, default_cgst_rate: e.target.value })}
                  className="w-full rounded-xl bg-[#050608] border border-white/15 px-3 py-2 font-mono"
                />
              </div>
              <div>
                <label className="text-[10px] text-[#9CA3AF]">SGST %</label>
                <input
                  type="number"
                  step="0.5"
                  value={restForm.default_sgst_rate}
                  onChange={(e) => setRestForm({ ...restForm, default_sgst_rate: e.target.value })}
                  className="w-full rounded-xl bg-[#050608] border border-white/15 px-3 py-2 font-mono"
                />
              </div>
              <div>
                <label className="text-[10px] text-[#9CA3AF]">Service %</label>
                <input
                  type="number"
                  step="0.5"
                  value={restForm.default_service_charge_rate}
                  onChange={(e) => setRestForm({ ...restForm, default_service_charge_rate: e.target.value })}
                  className="w-full rounded-xl bg-[#050608] border border-white/15 px-3 py-2 font-mono"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-white/10">
              <select
                value={restForm.payment_gateway}
                onChange={(e) => setRestForm({ ...restForm, payment_gateway: e.target.value as any })}
                aria-label="Active payment gateway"
                className="rounded-xl bg-[#050608] border border-white/15 px-3.5 py-2.5 font-bold"
              >
                <option value="razorpay">Razorpay (UPI / Cards India)</option>
                <option value="stripe">Stripe (Global Cards)</option>
              </select>
              <input
                type="text"
                value={restForm.razorpay_key_id}
                onChange={(e) => setRestForm({ ...restForm, razorpay_key_id: e.target.value })}
                placeholder="Razorpay Key ID (rzp_live_...)"
                className="rounded-xl bg-[#050608] border border-white/15 px-3.5 py-2.5 font-mono"
              />
              <input
                type="password"
                value={restForm.razorpay_key_secret}
                onChange={(e) => setRestForm({ ...restForm, razorpay_key_secret: e.target.value })}
                placeholder="Razorpay Secret (encrypted at rest)"
                className="rounded-xl bg-[#050608] border border-white/15 px-3.5 py-2.5 font-mono"
              />
              <input
                type="password"
                value={restForm.razorpay_webhook_secret}
                onChange={(e) => setRestForm({ ...restForm, razorpay_webhook_secret: e.target.value })}
                placeholder="Webhook Secret (encrypted at rest)"
                className="rounded-xl bg-[#050608] border border-white/15 px-3.5 py-2.5 font-mono"
              />
            </div>

            <button
              type="submit"
              className="px-5 py-3 rounded-xl bg-gradient-to-r from-[#E5C178] to-[#F6E2B3] text-[#050608] font-extrabold"
            >
              Save Encrypted Settings
            </button>
          </form>

          {/* Right Column: Staff Roster + Backups + Client Handover */}
          <div className="lg:col-span-5 space-y-5">
            <div className="atelier-glass rounded-3xl p-6 border border-white/10 space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="font-architect text-lg font-extrabold flex items-center gap-2">
                  <KeyRound className="w-5 h-5 text-[#E5C178]" />
                  <span>Staff &amp; PIN Access</span>
                </h2>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setChangePinModal(true)}
                    className="px-3 py-1.5 rounded-xl border border-white/15 text-xs font-bold"
                  >
                    My PIN
                  </button>
                  <button
                    type="button"
                    onClick={() => setAddStaffModal(true)}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-[#E5C178]/20 text-[#F6E2B3] text-xs font-extrabold"
                  >
                    <UserPlus className="w-3.5 h-3.5" /> Add
                  </button>
                </div>
              </div>
              <div className="space-y-2 max-h-48 overflow-y-auto">
                {overview.staffMembers.map((st) => (
                  <div key={st.id} className="rounded-xl bg-[#050608]/80 border border-white/10 px-3.5 py-2.5 flex items-center justify-between text-xs">
                    <div>
                      <p className="font-bold text-[#FBF9F4]">{st.full_name}</p>
                      <p className="font-mono text-[#9CA3AF] text-[11px]">{st.email} • {st.role_name}</p>
                    </div>
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          await apiFetch(`/api/staff/members/${st.id}`, {
                            method: 'PATCH',
                            body: JSON.stringify({ isActive: !st.is_active }),
                          });
                          await onReload();
                        } catch (err: any) {
                          onToast('Blocked', err.message, 'err');
                        }
                      }}
                      className={`px-2.5 py-1 rounded-lg font-bold ${
                        st.is_active ? 'bg-emerald-500/15 text-emerald-300' : 'bg-rose-500/15 text-rose-300'
                      }`}
                    >
                      {st.is_active ? 'Active' : 'Suspended'}
                    </button>
                  </div>
                ))}
              </div>
            </div>

            <div className="atelier-glass rounded-3xl p-6 border border-[#E5C178]/25 space-y-4">
              <h2 className="font-architect text-lg font-extrabold flex items-center gap-2">
                <Database className="w-5 h-5 text-[#E5C178]" />
                <span>Backups &amp; Client Handover</span>
              </h2>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={createSnapshot}
                  className="flex-1 py-2.5 px-3 rounded-xl border border-[#E5C178]/35 text-xs font-extrabold text-[#F6E2B3]"
                >
                  Run Snapshot Check
                </button>
                <a
                  href="/api/staff/backups/export"
                  className="flex-1 py-2.5 px-3 rounded-xl border border-emerald-500/35 bg-emerald-500/10 text-emerald-300 text-xs font-extrabold text-center"
                >
                  Download JSON Archive
                </a>
              </div>
              <button
                type="button"
                onClick={() => {
                  setHoStep(1);
                  setHandoverModal(true);
                }}
                className="w-full py-3 rounded-xl bg-gradient-to-r from-[#E5C178] to-[#F6E2B3] text-[#050608] text-xs font-extrabold flex items-center justify-center gap-2"
              >
                <Lock className="w-4 h-4" /> Commercial Client Handover Reset Wizard
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Open Shift Modal */}
      <LuxuryModal open={openShiftModal} onClose={() => setOpenShiftModal(false)} title="Open Cash Drawer Shift" maxWidth="max-w-md">
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              await apiFetch('/api/staff/shifts/open', {
                method: 'POST',
                body: JSON.stringify({ openingFloat: Number(openingFloat || 0) }),
              });
              setOpenShiftModal(false);
              onToast('Shift Opened', `Starting float ${money(openingFloat, sym)}`, 'ok');
              await onReload();
            } catch (err: any) {
              onToast('Error', err.message, 'err');
            }
          }}
          className="space-y-4"
        >
          <input
            type="number"
            min={0}
            required
            value={openingFloat}
            onChange={(e) => setOpeningFloat(e.target.value)}
            placeholder="Opening Cash Float"
            className="w-full rounded-xl bg-[#050608] border border-white/15 px-4 py-3 font-mono text-lg font-bold"
          />
          <button type="submit" className="w-full py-3 rounded-xl bg-[#E5C178] text-[#050608] font-extrabold text-sm">
            Confirm Opening Float
          </button>
        </form>
      </LuxuryModal>

      {/* Cash Movement Modal */}
      <LuxuryModal open={cashMoveModal} onClose={() => setCashMoveModal(false)} title="Record Drawer Cash Movement" maxWidth="max-w-md">
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              await apiFetch('/api/staff/shifts/cash-movement', {
                method: 'POST',
                body: JSON.stringify({ movementType: moveType, amount: Number(moveAmt), reason: moveReason }),
              });
              setCashMoveModal(false);
              setMoveAmt('');
              setMoveReason('');
              onToast('Recorded', 'Drawer expectation updated.', 'ok');
              await onReload();
            } catch (err: any) {
              onToast('Error', err.message, 'err');
            }
          }}
          className="space-y-3.5"
        >
          <select
            value={moveType}
            onChange={(e) => setMoveType(e.target.value as any)}
            className="w-full rounded-xl bg-[#050608] border border-white/15 px-3.5 py-2.5 text-sm"
          >
            <option value="expense">Petty Cash Expense (Pay Out)</option>
            <option value="cash_out">Safe Drop / Owner Withdrawal</option>
            <option value="cash_in">Additional Float Deposit</option>
          </select>
          <input
            type="number"
            min={1}
            required
            value={moveAmt}
            onChange={(e) => setMoveAmt(e.target.value)}
            placeholder="Amount"
            className="w-full rounded-xl bg-[#050608] border border-white/15 px-3.5 py-2.5 font-mono"
          />
          <input
            type="text"
            required
            value={moveReason}
            onChange={(e) => setMoveReason(e.target.value)}
            placeholder="Reason (e.g. Ice delivery)"
            className="w-full rounded-xl bg-[#050608] border border-white/15 px-3.5 py-2.5 text-sm"
          />
          <button type="submit" className="w-full py-3 rounded-xl bg-[#E5C178] text-[#050608] font-extrabold text-sm">
            Post Drawer Entry
          </button>
        </form>
      </LuxuryModal>

      {/* Close Shift Modal with SlideCommit */}
      <LuxuryModal open={closeShiftModal} onClose={() => setCloseShiftModal(false)} title="Close Shift & Z-Report" maxWidth="max-w-md">
        <div className="space-y-4">
          <div className="rounded-xl bg-[#050608] border border-white/10 p-3.5 text-xs space-y-1">
            <div className="flex justify-between">
              <span className="text-[#9CA3AF]">System Expected Cash:</span>
              <span className="font-mono font-bold text-[#F6E2B3]">{money(overview.activeShift?.expected_cash, sym)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-[#9CA3AF]">Projected Variance:</span>
              <span className="font-mono font-bold">
                {money(Number(actualCash || 0) - Number(overview.activeShift?.expected_cash || 0), sym)}
              </span>
            </div>
          </div>
          <input
            type="number"
            min={0}
            value={actualCash}
            onChange={(e) => setActualCash(e.target.value)}
            placeholder="Counted Physical Cash in Drawer"
            className="w-full rounded-xl bg-[#050608] border border-white/15 px-4 py-3 font-mono font-bold"
          />
          <input
            type="text"
            value={closeNotes}
            onChange={(e) => setCloseNotes(e.target.value)}
            placeholder="Shift closing remarks"
            className="w-full rounded-xl bg-[#050608] border border-white/15 px-4 py-2.5 text-sm"
          />
          <div className="flex justify-center pt-1">
            <SlideCommit
              label="Slide to Close Register"
              doneLabel="Shift Closed"
              trackColor="rgba(229,193,120,0.16)"
              handleColor="#E5C178"
              successColor="#10B981"
              width={300}
              height={54}
              onConfirm={async () => {
                await apiFetch('/api/staff/shifts/close', {
                  method: 'POST',
                  body: JSON.stringify({ actualCash: Number(actualCash || 0), notes: closeNotes }),
                });
                setCloseShiftModal(false);
                onToast('Shift Closed', 'Z-Report finalized cleanly.', 'ok');
                await onReload();
              }}
            />
          </div>
        </div>
      </LuxuryModal>

      {/* Void Invoice Modal */}
      <LuxuryModal open={Boolean(voidTarget)} onClose={() => setVoidTarget(null)} title="Void & Refund Invoice" maxWidth="max-w-md">
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (!voidTarget) return;
            try {
              await apiFetch(`/api/staff/orders/${voidTarget.id}/void`, {
                method: 'POST',
                body: JSON.stringify({ reason: voidReason }),
              });
              setVoidTarget(null);
              onToast('Voided', 'Recorded in audit ledger.', 'ok');
              await onReload();
            } catch (err: any) {
              onToast('Error', err.message, 'err');
            }
          }}
          className="space-y-4"
        >
          <input
            type="text"
            required
            minLength={3}
            value={voidReason}
            onChange={(e) => setVoidReason(e.target.value)}
            placeholder="Mandatory void reason"
            className="w-full rounded-xl bg-[#050608] border border-white/15 px-4 py-3 text-sm"
          />
          <button type="submit" className="w-full py-3 rounded-xl bg-rose-500 text-white font-extrabold text-sm">
            Confirm Void ({voidTarget?.order_code})
          </button>
        </form>
      </LuxuryModal>

      {/* Dish Modal */}
      <LuxuryModal open={dishModalOpen} onClose={() => setDishModalOpen(false)} title={editingDish ? 'Edit Dish' : 'Add Culinary Item'}>
        <form onSubmit={saveDish} className="space-y-3.5 text-xs">
          <input type="text" required value={dishName} onChange={(e) => setDishName(e.target.value)} placeholder="Dish Title *" className="w-full rounded-xl bg-[#050608] border border-white/15 px-3.5 py-2.5 text-sm font-bold" />
          <input type="text" value={dishDesc} onChange={(e) => setDishDesc(e.target.value)} placeholder="Tasting description" className="w-full rounded-xl bg-[#050608] border border-white/15 px-3.5 py-2.5" />
          <div className="grid grid-cols-3 gap-2.5">
            <input type="number" step="0.01" required value={dishPrice} onChange={(e) => setDishPrice(e.target.value)} placeholder="Price" className="rounded-xl bg-[#050608] border border-white/15 px-3 py-2.5 font-mono" />
            <input type="number" step="0.5" value={dishTax} onChange={(e) => setDishTax(e.target.value)} placeholder="GST %" className="rounded-xl bg-[#050608] border border-white/15 px-3 py-2.5 font-mono" />
            <input type="number" value={dishPrep} onChange={(e) => setDishPrep(e.target.value)} placeholder="Prep m" className="rounded-xl bg-[#050608] border border-white/15 px-3 py-2.5 font-mono" />
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            <select value={dishCat} onChange={(e) => setDishCat(e.target.value)} className="rounded-xl bg-[#050608] border border-white/15 px-3 py-2.5">
              {overview.categories.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
            <select value={dishDiet} onChange={(e) => setDishDiet(e.target.value as any)} className="rounded-xl bg-[#050608] border border-white/15 px-3 py-2.5">
              <option value="veg">Veg</option>
              <option value="non_veg">Non-Veg</option>
              <option value="egg">Egg</option>
              <option value="vegan">Vegan</option>
            </select>
          </div>
          <button type="submit" className="w-full py-3 rounded-xl bg-[#E5C178] text-[#050608] font-extrabold text-sm">
            {editingDish ? 'Save Changes' : 'Create Menu Dish'}
          </button>
        </form>
      </LuxuryModal>

      {/* Coupon Modal */}
      <LuxuryModal open={couponModalOpen} onClose={() => setCouponModalOpen(false)} title="Create Promo Coupon" maxWidth="max-w-md">
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              await apiFetch('/api/staff/coupons', {
                method: 'POST',
                body: JSON.stringify({ code: cpCode, discountType: cpType, discountValue: Number(cpVal), minOrderAmount: Number(cpMin) }),
              });
              setCouponModalOpen(false);
              onToast('Coupon active', cpCode.toUpperCase(), 'ok');
              await onReload();
            } catch (err: any) {
              onToast('Coupon error', err.message, 'err');
            }
          }}
          className="space-y-3.5 text-xs"
        >
          <input type="text" required value={cpCode} onChange={(e) => setCpCode(e.target.value.toUpperCase())} placeholder="Code (e.g. FEST15)" className="w-full rounded-xl bg-[#050608] border border-white/15 px-3.5 py-2.5 font-mono uppercase font-bold" />
          <div className="grid grid-cols-3 gap-2">
            <select value={cpType} onChange={(e) => setCpType(e.target.value as any)} className="rounded-xl bg-[#050608] border border-white/15 px-2.5 py-2.5">
              <option value="percent">% Off</option>
              <option value="flat">Flat Off</option>
            </select>
            <input type="number" value={cpVal} onChange={(e) => setCpVal(e.target.value)} placeholder="Value" className="rounded-xl bg-[#050608] border border-white/15 px-3 py-2.5 font-mono" />
            <input type="number" value={cpMin} onChange={(e) => setCpMin(e.target.value)} placeholder="Min Order" className="rounded-xl bg-[#050608] border border-white/15 px-3 py-2.5 font-mono" />
          </div>
          <button type="submit" className="w-full py-3 rounded-xl bg-[#E5C178] text-[#050608] font-extrabold text-sm">Publish Coupon</button>
        </form>
      </LuxuryModal>

      {/* Add Staff & Change Own PIN Modals */}
      <LuxuryModal open={addStaffModal} onClose={() => setAddStaffModal(false)} title="Create Staff Member" maxWidth="max-w-md">
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              await apiFetch('/api/staff/members', {
                method: 'POST',
                body: JSON.stringify({ fullName: stName, email: stEmail, roleKey: stRole, pin: stPin }),
              });
              setAddStaffModal(false);
              setStName('');
              setStEmail('');
              setStPin('');
              onToast('Staff created', 'Account hashed with bcrypt.', 'ok');
              await onReload();
            } catch (err: any) {
              onToast('Error', err.message, 'err');
            }
          }}
          className="space-y-3 text-xs"
        >
          <input type="text" required value={stName} onChange={(e) => setStName(e.target.value)} placeholder="Full Name" className="w-full rounded-xl bg-[#050608] border border-white/15 px-3.5 py-2.5" />
          <input type="email" required value={stEmail} onChange={(e) => setStEmail(e.target.value)} placeholder="Staff Email" className="w-full rounded-xl bg-[#050608] border border-white/15 px-3.5 py-2.5" />
          <div className="grid grid-cols-2 gap-2">
            <select value={stRole} onChange={(e) => setStRole(e.target.value)} className="rounded-xl bg-[#050608] border border-white/15 px-3 py-2.5">
              <option value="cashier">Cashier</option>
              <option value="kitchen">Kitchen Chef</option>
              <option value="waiter">Waiter</option>
              <option value="admin">Admin</option>
            </select>
            <input type="password" required minLength={4} value={stPin} onChange={(e) => setStPin(e.target.value)} placeholder="Initial PIN (4+)" className="rounded-xl bg-[#050608] border border-white/15 px-3 py-2.5 font-mono" />
          </div>
          <button type="submit" className="w-full py-3 rounded-xl bg-[#E5C178] text-[#050608] font-extrabold text-sm">Add Staff Account</button>
        </form>
      </LuxuryModal>

      <LuxuryModal open={changePinModal} onClose={() => setChangePinModal(false)} title="Update Your Admin PIN" maxWidth="max-w-md">
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              await apiFetch('/api/auth/change-pin', {
                method: 'POST',
                body: JSON.stringify({ currentPin: curPin, newPin }),
              });
              setChangePinModal(false);
              setCurPin('');
              setNewPin('');
              onToast('PIN Updated', 'Session rotated securely.', 'ok');
              await onReload();
            } catch (err: any) {
              onToast('Error', err.message, 'err');
            }
          }}
          className="space-y-3"
        >
          <input type="password" required value={curPin} onChange={(e) => setCurPin(e.target.value)} placeholder="Current PIN" className="w-full rounded-xl bg-[#050608] border border-white/15 px-4 py-2.5 font-mono" />
          <input type="password" required minLength={4} value={newPin} onChange={(e) => setNewPin(e.target.value)} placeholder="New Strong PIN" className="w-full rounded-xl bg-[#050608] border border-white/15 px-4 py-2.5 font-mono" />
          <button type="submit" className="w-full py-3 rounded-xl bg-[#E5C178] text-[#050608] font-extrabold text-sm">Update PIN</button>
        </form>
      </LuxuryModal>

      {/* Commercial Client Handover Reset Wizard */}
      <LuxuryModal open={handoverModal} onClose={() => setHandoverModal(false)} title="Client Handover Reset Wizard" subtitle="Prepare a clean commercial installation with pre-handover backup">
        <Stepper step={hoStep} onStepChange={setHoStep} showFooter theme="dark" accentColor="#E5C178" frame={false}>
          <Step title="Brand & Live URL">
            <div className="space-y-3 py-2 text-xs">
              <input type="text" value={hoRestName} onChange={(e) => setHoRestName(e.target.value)} placeholder="Client Restaurant Name" className="w-full rounded-xl bg-[#050608] border border-white/15 px-3.5 py-2.5 font-bold" />
              <input type="url" value={hoPubUrl} onChange={(e) => setHoPubUrl(e.target.value)} placeholder="Live Domain / Netlify URL (https://...)" className="w-full rounded-xl bg-[#050608] border border-white/15 px-3.5 py-2.5 font-mono" />
            </div>
          </Step>
          <Step title="Owner Credentials">
            <div className="space-y-3 py-2 text-xs">
              <input type="email" value={hoEmail} onChange={(e) => setHoEmail(e.target.value)} placeholder="Client Owner Email (blank = keep current)" className="w-full rounded-xl bg-[#050608] border border-white/15 px-3.5 py-2.5" />
              <input type="password" value={hoNewPin} onChange={(e) => setHoNewPin(e.target.value)} placeholder="New Client Admin PIN (4+ chars)" className="w-full rounded-xl bg-[#050608] border border-white/15 px-3.5 py-2.5 font-mono" />
              <label className="flex items-center gap-2 text-[#9CA3AF]">
                <input type="checkbox" checked={hoWipeDemo} onChange={(e) => setHoWipeDemo(e.target.checked)} className="accent-[#E5C178]" />
                <span>Reset demo orders/invoices (keeps dishes &amp; tables intact)</span>
              </label>
            </div>
          </Step>
          <Step title="Authorize Reset">
            <div className="space-y-4 py-2">
              <input type="password" value={hoCurPin} onChange={(e) => setHoCurPin(e.target.value)} placeholder="Confirm Current Admin PIN" className="w-full rounded-xl bg-[#050608] border border-white/15 px-4 py-2.5 font-mono text-sm" />
              <div className="flex justify-center">
                <HoldButton
                  size="lg"
                  holdTime={1100}
                  backgroundColor="#1A1510"
                  fillColor="#E5C178"
                  textColor="#F6E2B3"
                  fillTextColor="#050608"
                  radius={14}
                  onHold={async () => {
                    try {
                      await apiFetch('/api/staff/handover-reset', {
                        method: 'POST',
                        body: JSON.stringify({
                          currentPin: hoCurPin,
                          restaurantName: hoRestName,
                          ownerEmail: hoEmail || undefined,
                          newPin: hoNewPin || undefined,
                          publicBaseUrl: hoPubUrl,
                          clearDemoOrders: hoWipeDemo,
                        }),
                      });
                      setHandoverModal(false);
                      onToast('Handover Complete', 'Pre-handover backup saved & workspace finalized.', 'ok');
                      await onReload();
                    } catch (err: any) {
                      onToast('Handover Blocked', err.message, 'err');
                    }
                  }}
                >
                  Hold 1.1s to Finalize Client Handover
                </HoldButton>
              </div>
            </div>
          </Step>
        </Stepper>
      </LuxuryModal>
    </div>
  );
}
