export function round2(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

export function computeOrderBreakdown({
  restaurant,
  resolvedItems,
  coupon = null,
  manualDiscountType = null,
  manualDiscountValue = 0,
  serviceChargeRate = null,
  packagingCharge = 0,
}) {
  let subtotal = 0;
  for (const line of resolvedItems) {
    line.line_subtotal = round2(Number(line.unit_price) * Number(line.quantity));
    subtotal = round2(subtotal + line.line_subtotal);
  }

  let discountCode = null;
  let discountType = null;
  let discountValue = 0;
  let discountAmount = 0;

  if (coupon && subtotal >= Number(coupon.min_order_amount || 0)) {
    discountCode = coupon.code;
    discountType = coupon.discount_type;
    discountValue = Number(coupon.discount_value);
    if (discountType === 'percent') {
      discountAmount = round2((subtotal * discountValue) / 100);
      if (coupon.max_discount_amount && discountAmount > coupon.max_discount_amount) {
        discountAmount = round2(coupon.max_discount_amount);
      }
    } else {
      discountAmount = round2(discountValue);
    }
  } else if (manualDiscountType && Number(manualDiscountValue) > 0) {
    discountType = manualDiscountType === 'percent' ? 'percent' : 'flat';
    discountValue = round2(manualDiscountValue);
    discountAmount = discountType === 'percent'
      ? round2((subtotal * Math.min(100, discountValue)) / 100)
      : round2(discountValue);
  }

  if (discountAmount > subtotal) discountAmount = subtotal;

  const discountRatio = subtotal > 0 ? (subtotal - discountAmount) / subtotal : 1;
  let totalTax = 0;

  for (const line of resolvedItems) {
    const taxableLine = round2(line.line_subtotal * discountRatio);
    const lineTax = restaurant.tax_inclusive
      ? round2(taxableLine - taxableLine / (1 + line.tax_rate / 100))
      : round2((taxableLine * line.tax_rate) / 100);
    line.line_tax = lineTax;
    line.line_total = restaurant.tax_inclusive ? taxableLine : round2(taxableLine + lineTax);
    totalTax = round2(totalTax + lineTax);
  }

  const cgstAmount = round2(totalTax / 2);
  const sgstAmount = round2(totalTax - cgstAmount);

  const effectiveSvcRate = serviceChargeRate !== null && serviceChargeRate !== undefined
    ? Number(serviceChargeRate)
    : Number(restaurant.default_service_charge_rate || 0);
  const svcAmount = round2(((subtotal - discountAmount) * Math.max(0, effectiveSvcRate)) / 100);
  const pkgAmount = round2(Math.max(0, Number(packagingCharge || 0)));

  const rawTotal = restaurant.tax_inclusive
    ? round2((subtotal - discountAmount) + svcAmount + pkgAmount)
    : round2((subtotal - discountAmount) + totalTax + svcAmount + pkgAmount);

  const roundedTotal = Math.round(rawTotal);
  const roundOff = round2(roundedTotal - rawTotal);

  return {
    items: resolvedItems,
    subtotal,
    discountCode,
    discountType,
    discountValue,
    discountAmount,
    cgstAmount,
    sgstAmount,
    taxAmount: totalTax,
    serviceChargeAmount: svcAmount,
    packagingCharge: pkgAmount,
    roundOff,
    totalAmount: roundedTotal,
  };
}

export function calculateOrderTotals({
  db,
  restaurant,
  items,
  couponCode = null,
  manualDiscountType = null,
  manualDiscountValue = 0,
  serviceChargeRate = null,
  packagingCharge = 0,
}) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error('At least one menu item is required.');
  }

  const getItem = db.prepare(`
    SELECT id, name, price, tax_rate, dietary_type, is_available
    FROM menu_items
    WHERE id = ? AND restaurant_id = ?
  `);

  let subtotal = 0;
  const resolvedItems = [];

  for (const entry of items) {
    const qty = Number(entry.quantity || 0);
    if (!Number.isInteger(qty) || qty <= 0 || qty > 100) {
      throw new Error(`Invalid quantity for item ${entry.menuItemId || 'unknown'}.`);
    }
    const dbItem = getItem.get(entry.menuItemId, restaurant.id);
    if (!dbItem) {
      throw new Error(`Menu item not found: ${entry.menuItemId}`);
    }
    if (!dbItem.is_available) {
      throw new Error(`"${dbItem.name}" is currently out of stock.`);
    }

    const unitPrice = round2(dbItem.price);
    const lineSub = round2(unitPrice * qty);
    subtotal = round2(subtotal + lineSub);

    resolvedItems.push({
      menu_item_id: dbItem.id,
      item_name: dbItem.name,
      dietary_type: dbItem.dietary_type,
      unit_price: unitPrice,
      tax_rate: Number(dbItem.tax_rate ?? (restaurant.default_cgst_rate + restaurant.default_sgst_rate)),
      quantity: qty,
      line_subtotal: lineSub,
      special_instructions: String(entry.specialInstructions || '').trim().slice(0, 200),
    });
  }

  let coupon = null;
  if (couponCode) {
    const code = String(couponCode).trim().toUpperCase();
    coupon = db.prepare(`
      SELECT * FROM discount_coupons
      WHERE code = ? AND restaurant_id = ? AND is_active = 1
    `).get(code, restaurant.id);
    if (!coupon) {
      throw new Error(`Invalid or inactive coupon code: ${code}`);
    }
    if (subtotal < coupon.min_order_amount) {
      throw new Error(`Coupon ${code} requires a minimum subtotal of ${restaurant.currency_symbol}${coupon.min_order_amount}.`);
    }
  }

  return computeOrderBreakdown({
    restaurant,
    resolvedItems,
    coupon,
    manualDiscountType,
    manualDiscountValue,
    serviceChargeRate,
    packagingCharge,
  });
}

export function nextSequence(db, counterKey) {
  const row = db.prepare('SELECT seq_value FROM counters WHERE counter_key = ?').get(counterKey);
  const next = (row ? row.seq_value : 0) + 1;
  if (row) {
    db.prepare('UPDATE counters SET seq_value = ? WHERE counter_key = ?').run(next, counterKey);
  } else {
    db.prepare('INSERT INTO counters (counter_key, seq_value) VALUES (?, ?)').run(counterKey, next);
  }
  return next;
}

export function formatOrderCode(seq) {
  const d = new Date();
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  return `ORD-${ymd}-${String(seq).padStart(4, '0')}`;
}

export function formatInvoiceNumber(prefix, seq) {
  const y = new Date().getFullYear();
  return `${prefix || 'INV'}-${y}-${String(seq).padStart(5, '0')}`;
}

export function formatKotNumber(prefix, seq) {
  const d = new Date();
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  return `${prefix || 'KOT'}-${ymd}-${String(seq).padStart(4, '0')}`;
}
