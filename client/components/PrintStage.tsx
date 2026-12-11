import React from 'react';
import type { KotTicket, PrintPayload, RestaurantInfo } from '../lib/types';

function parseKotSnapshot(raw: KotTicket['items_snapshot']) {
  if (Array.isArray(raw)) return raw;
  try {
    return JSON.parse(String(raw || '[]'));
  } catch {
    return [];
  }
}

export function PrintStage({
  payload,
  restaurant,
}: {
  payload: PrintPayload;
  restaurant: RestaurantInfo | null;
}) {
  if (!payload) return <div className="print-stage" aria-hidden="true" />;

  const sym = restaurant?.currency_symbol || '₹';

  if (payload.kind === 'qr') {
    return (
      <div className="print-stage">
        <div className="max-w-sm mx-auto border-2 border-black p-6 text-center font-sans bg-white text-black">
          <p className="text-xs uppercase tracking-[0.25em] font-bold mb-1">
            {restaurant?.name || 'Laurel & Ember'}
          </p>
          <h1 className="text-2xl font-extrabold tracking-tight mb-1">{payload.tableName}</h1>
          <p className="text-xs uppercase tracking-widest text-neutral-600 mb-4">
            {payload.tableCode} • {payload.zone}
          </p>
          <div
            className="mx-auto w-56 h-56 flex items-center justify-center border border-neutral-300 p-2 bg-white"
            dangerouslySetInnerHTML={{ __html: payload.svg }}
          />
          <p className="mt-4 text-sm font-bold">Scan Camera to Order &amp; Pay</p>
          <p className="mt-1 text-[10px] font-mono break-all text-neutral-700">{payload.url}</p>
        </div>
      </div>
    );
  }

  if (payload.kind === 'kot') {
    const { order, kotIndex } = payload;
    const kotList = order.kots || [];
    const targetKot =
      typeof kotIndex === 'number' ? kotList[kotIndex] : kotList[kotList.length - 1];
    const kotItems = targetKot ? parseKotSnapshot(targetKot.items_snapshot) : [];

    return (
      <div className="print-stage">
        <div className="w-[76mm] mx-auto p-3 text-black bg-white font-mono text-xs leading-snug">
          <div className="text-center border-b border-dashed border-black pb-2 mb-2">
            <p className="font-bold text-sm uppercase">{restaurant?.name || 'Kitchen Ticket'}</p>
            <p className="font-bold text-base mt-1">
              {targetKot?.kot_number || 'KOT'} • {order.table_code || order.order_type.toUpperCase()}
            </p>
            <p className="text-[11px]">
              Order {order.order_code} • {new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}
            </p>
          </div>
          <div className="space-y-2 border-b border-dashed border-black pb-2 mb-2">
            {(kotItems.length > 0 ? kotItems : order.items.map((i) => ({ name: i.item_name, qty: i.quantity, notes: i.special_instructions }))).map(
              (line: any, idx: number) => (
                <div key={idx}>
                  <div className="flex justify-between font-bold text-sm">
                    <span>{line.qty}x {line.name}</span>
                  </div>
                  {line.notes && <p className="text-[11px] pl-3">Note: {line.notes}</p>}
                </div>
              )
            )}
          </div>
          {order.notes && (
            <p className="font-bold border border-black p-1.5 text-[11px]">
              TABLE NOTE: {order.notes}
            </p>
          )}
        </div>
      </div>
    );
  }

  // Invoice (80mm Thermal)
  const { order } = payload;
  const split = Math.max(1, Number(order.split_count || 1));
  return (
    <div className="print-stage">
      <div className="w-[76mm] mx-auto p-3 text-black bg-white font-mono text-xs leading-snug">
        <div className="text-center border-b border-dashed border-black pb-2 mb-2">
          <p className="font-bold text-base uppercase">{restaurant?.name || 'Restaurant'}</p>
          {restaurant?.legal_name && <p className="text-[10px]">{restaurant.legal_name}</p>}
          {restaurant?.address && <p className="text-[10px]">{restaurant.address}</p>}
          {restaurant?.phone && <p className="text-[10px]">Tel: {restaurant.phone}</p>}
          {restaurant?.gstin && <p className="text-[10px] font-bold">GSTIN: {restaurant.gstin}</p>}
          {restaurant?.fssai_number && <p className="text-[10px]">FSSAI: {restaurant.fssai_number}</p>}
        </div>

        <div className="text-[11px] border-b border-dashed border-black pb-2 mb-2 space-y-0.5">
          <div className="flex justify-between">
            <span>Bill: {order.invoice_number || order.order_code}</span>
            <span>{order.table_code || order.order_type.toUpperCase()}</span>
          </div>
          <div className="flex justify-between">
            <span>Date: {new Date(order.created_at).toLocaleDateString('en-IN')}</span>
            <span>Status: {order.payment_status.toUpperCase()}</span>
          </div>
          {order.customer_name && <p>Guest: {order.customer_name}</p>}
          {order.customer_gstin && <p className="font-bold">Buyer GSTIN: {order.customer_gstin}</p>}
        </div>

        <table className="w-full text-[11px] border-b border-dashed border-black pb-2 mb-2">
          <thead>
            <tr className="border-b border-black">
              <th className="text-left py-1">Item</th>
              <th className="text-right py-1">Qty</th>
              <th className="text-right py-1">Amt</th>
            </tr>
          </thead>
          <tbody>
            {order.items.map((it) => (
              <tr key={it.id}>
                <td className="py-0.5 pr-1">{it.item_name}</td>
                <td className="text-right py-0.5">{it.quantity}</td>
                <td className="text-right py-0.5">{Number(it.line_subtotal).toFixed(2)}</td>
              </tr>
            ))}
          </tbody>
        </table>

        <div className="text-[11px] space-y-0.5 border-b border-dashed border-black pb-2 mb-2">
          <div className="flex justify-between">
            <span>Subtotal</span>
            <span>{sym}{Number(order.subtotal).toFixed(2)}</span>
          </div>
          {Number(order.discount_amount) > 0 && (
            <div className="flex justify-between">
              <span>Discount ({order.discount_code || 'Manual'})</span>
              <span>-{sym}{Number(order.discount_amount).toFixed(2)}</span>
            </div>
          )}
          <div className="flex justify-between">
            <span>CGST</span>
            <span>{sym}{Number(order.cgst_amount).toFixed(2)}</span>
          </div>
          <div className="flex justify-between">
            <span>SGST</span>
            <span>{sym}{Number(order.sgst_amount).toFixed(2)}</span>
          </div>
          {Number(order.service_charge_amount) > 0 && (
            <div className="flex justify-between">
              <span>Service Charge</span>
              <span>{sym}{Number(order.service_charge_amount).toFixed(2)}</span>
            </div>
          )}
          {Number(order.packaging_charge) > 0 && (
            <div className="flex justify-between">
              <span>Packaging</span>
              <span>{sym}{Number(order.packaging_charge).toFixed(2)}</span>
            </div>
          )}
          {Number(order.round_off) !== 0 && (
            <div className="flex justify-between">
              <span>Round Off</span>
              <span>{Number(order.round_off).toFixed(2)}</span>
            </div>
          )}
          <div className="flex justify-between font-bold text-sm pt-1 border-t border-black">
            <span>GRAND TOTAL</span>
            <span>{sym}{Number(order.total_amount).toFixed(2)}</span>
          </div>
          <div className="flex justify-between font-bold pt-0.5">
            <span>Paid ({order.payment_method})</span>
            <span>{sym}{Number(order.paid_amount).toFixed(2)}</span>
          </div>
          {split > 1 && (
            <div className="flex justify-between pt-0.5">
              <span>Split ({split} guests)</span>
              <span>{sym}{(Number(order.total_amount) / split).toFixed(2)} each</span>
            </div>
          )}
        </div>

        <p className="text-center text-[10px] pt-1">
          {restaurant?.receipt_footer || 'Thank you for dining with us.'}
        </p>
      </div>
    </div>
  );
}
