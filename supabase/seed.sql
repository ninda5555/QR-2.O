-- Fake Demo Seed Data (non-production; staff PINs randomized cleanly -- set via Owner API / setup CLI)
DO $$
DECLARE
  v_rest_id UUID;
  v_role_admin UUID;
  v_role_cashier UUID;
  v_role_kitchen UUID;
  v_role_waiter UUID;
  v_admin_id UUID;
  v_cashier_id UUID;
  v_kitchen_id UUID;
  v_waiter_id UUID;
  v_shift_id UUID;
  v_t1 UUID;
  v_t2 UUID;
  v_t3 UUID;
  v_cust_id UUID;
  v_ord_id UUID;
  v_inv_id UUID;
BEGIN
  IF EXISTS (SELECT 1 FROM public.restaurants LIMIT 1) THEN
    RETURN;
  END IF;

  INSERT INTO public.restaurants (
    name, legal_name, gstin, fssai_number, phone, email, address,
    currency_code, currency_symbol, default_cgst_rate, default_sgst_rate,
    default_service_charge_rate, tax_inclusive, invoice_prefix, kot_prefix,
    receipt_footer, payment_gateway, public_base_url
  ) VALUES (
    'Laurel & Ember',
    'Laurel & Ember Hospitality Demo',
    '19AAAAA0000A1Z5',
    '10000000000000',
    '+91 00000 00000',
    'concierge@demo-restaurant.example',
    '24 Park Mansions, Demo District',
    'INR', '₹', 2.50, 2.50, 0.00, FALSE, 'INV', 'KOT',
    'Thank you for dining with us. We look forward to welcoming you again.',
    'razorpay',
    'https://emberpos-atelier.netlify.app'
  ) RETURNING id INTO v_rest_id;

  INSERT INTO public.user_roles (role_key, display_name, permissions) VALUES
    ('admin', 'Owner / Director', '["*"]'::jsonb) RETURNING id INTO v_role_admin;
  INSERT INTO public.user_roles (role_key, display_name, permissions) VALUES
    ('cashier', 'Senior Cashier / POS', '["pos","billing","payment","shift","orders"]'::jsonb) RETURNING id INTO v_role_cashier;
  INSERT INTO public.user_roles (role_key, display_name, permissions) VALUES
    ('kitchen', 'Executive Chef / KDS', '["kitchen","orders","availability"]'::jsonb) RETURNING id INTO v_role_kitchen;
  INSERT INTO public.user_roles (role_key, display_name, permissions) VALUES
    ('waiter', 'Floor Sommelier / Captain', '["pos","orders","tables"]'::jsonb) RETURNING id INTO v_role_waiter;

  -- Demo staff seeded with unusable random secrets; provision real PINs via Owner UI or setup script.
  INSERT INTO public.staff (restaurant_id, role_id, full_name, email, phone, pin_hash)
  VALUES (v_rest_id, v_role_admin, 'Demo Owner', 'owner@demo-restaurant.example', '******0001', extensions.crypt(encode(extensions.gen_random_bytes(18), 'hex'), extensions.gen_salt('bf', 12)))
  RETURNING id INTO v_admin_id;

  INSERT INTO public.staff (restaurant_id, role_id, full_name, email, phone, pin_hash)
  VALUES (v_rest_id, v_role_cashier, 'Demo Cashier', 'cashier@demo-restaurant.example', '******0002', extensions.crypt(encode(extensions.gen_random_bytes(18), 'hex'), extensions.gen_salt('bf', 12)))
  RETURNING id INTO v_cashier_id;

  INSERT INTO public.staff (restaurant_id, role_id, full_name, email, phone, pin_hash)
  VALUES (v_rest_id, v_role_kitchen, 'Demo Chef', 'kitchen@demo-restaurant.example', '******0003', extensions.crypt(encode(extensions.gen_random_bytes(18), 'hex'), extensions.gen_salt('bf', 12)))
  RETURNING id INTO v_kitchen_id;

  INSERT INTO public.staff (restaurant_id, role_id, full_name, email, phone, pin_hash)
  VALUES (v_rest_id, v_role_waiter, 'Demo Waiter', 'waiter@demo-restaurant.example', '******0004', extensions.crypt(encode(extensions.gen_random_bytes(18), 'hex'), extensions.gen_salt('bf', 12)))
  RETURNING id INTO v_waiter_id;

  INSERT INTO public.tables (restaurant_id, table_code, table_name, zone, capacity, qr_token, status)
  VALUES (v_rest_id, 'T1', 'Table 01', 'Atrium', 2, encode(extensions.gen_random_bytes(12), 'hex'), 'available') RETURNING id INTO v_t1;
  INSERT INTO public.tables (restaurant_id, table_code, table_name, zone, capacity, qr_token, status)
  VALUES (v_rest_id, 'T2', 'Table 02', 'Atrium', 4, encode(extensions.gen_random_bytes(12), 'hex'), 'available') RETURNING id INTO v_t2;
  INSERT INTO public.tables (restaurant_id, table_code, table_name, zone, capacity, qr_token, status)
  VALUES (v_rest_id, 'T3', 'Table 03', 'Salon', 4, encode(extensions.gen_random_bytes(12), 'hex'), 'occupied') RETURNING id INTO v_t3;
  INSERT INTO public.tables (restaurant_id, table_code, table_name, zone, capacity, qr_token, status)
  VALUES
    (v_rest_id, 'T4', 'Table 04', 'Salon', 6, encode(extensions.gen_random_bytes(12), 'hex'), 'available'),
    (v_rest_id, 'T5', 'Chef''s Booth', 'Private', 2, encode(extensions.gen_random_bytes(12), 'hex'), 'available'),
    (v_rest_id, 'P1', 'Courtyard 01', 'Terrace', 4, encode(extensions.gen_random_bytes(12), 'hex'), 'available');

  INSERT INTO public.menu_categories (id, restaurant_id, name, description, sort_order) VALUES
    ('cat-starters', v_rest_id, 'Small Plates & Robata', 'Charcoal grills, artisanal skewers & crisp beginnings', 1),
    ('cat-mains', v_rest_id, 'Signature Mains', 'Slow-braised regional classics finished over live embers', 2),
    ('cat-biryani', v_rest_id, 'Dum Rice & Grain', 'Fragrant aged basmati sealed in clay handis', 3),
    ('cat-breads', v_rest_id, 'Artisan Breads', 'Hand-stretched fermented flatbreads from the tandoor', 4),
    ('cat-drinks', v_rest_id, 'Botanicals & Desserts', 'Zero-proof infusions, estate teas & plated sweets', 5);

  INSERT INTO public.menu_items (id, restaurant_id, category_id, sku, name, description, price, tax_rate, dietary_type, prep_minutes, is_featured, sort_order) VALUES
    ('item-1', v_rest_id, 'cat-starters', 'STR-01', 'Charred Paneer Tikka Angara', 'Malai paneer glazed with smoked Kashmiri chilli & Tellicherry pepper', 340, 5, 'veg', 12, TRUE, 1),
    ('item-2', v_rest_id, 'cat-starters', 'STR-02', 'Truffle & Crispy Lotus Stem', 'Wok-tossed honey glaze, toasted sesame & white truffle dust', 310, 5, 'veg', 10, FALSE, 2),
    ('item-3', v_rest_id, 'cat-starters', 'STR-03', 'Old Delhi Murgh Malai', 'Charcoal-seared chicken supreme brushed with saffron ghee', 420, 5, 'non_veg', 14, TRUE, 3),
    ('item-4', v_rest_id, 'cat-mains', 'MNS-01', '24-Hour Dal Bukhara', 'Whole black urad simmered overnight with vine-ripened tomato & cultured butter', 360, 5, 'veg', 10, TRUE, 1),
    ('item-5', v_rest_id, 'cat-mains', 'MNS-02', 'Paneer Lababdar Veloute', 'Cottage cheese medallions in velvety cashew-fenugreek reduction', 390, 5, 'veg', 12, FALSE, 2),
    ('item-6', v_rest_id, 'cat-mains', 'MNS-03', 'Smoked Butter Chicken', 'Pulled tandoori morsels folded into silky heirloom tomato makhani', 460, 5, 'non_veg', 15, TRUE, 3),
    ('item-7', v_rest_id, 'cat-biryani', 'BIR-01', 'Awadhi Gosht Dum Biryani', 'Slow-cooked prime mutton sealed with saffron basmati & burani raita', 540, 5, 'non_veg', 22, TRUE, 1),
    ('item-8', v_rest_id, 'cat-biryani', 'BIR-02', 'Subz Zafrani Handi', 'Seasonal market vegetables, caramelized shallots & aged basmati', 380, 5, 'veg', 18, FALSE, 2),
    ('item-9', v_rest_id, 'cat-breads', 'BRD-01', 'Wild Garlic & Chive Naan', 'Blistered clay-oven sourdough brushed with clarified butter', 110, 5, 'veg', 6, FALSE, 1),
    ('item-10', v_rest_id, 'cat-breads', 'BRD-02', 'Flaky Lachha Paratha', 'Multi-layered whole-wheat crisp tandoori bread', 95, 5, 'veg', 6, FALSE, 2),
    ('item-11', v_rest_id, 'cat-drinks', 'DRK-01', 'Darjeeling Peach Spritz', 'First-flush cold brew tea, white peach & sparkling botanical tonic', 190, 5, 'vegan', 4, TRUE, 1),
    ('item-12', v_rest_id, 'cat-drinks', 'DRK-02', 'Warm Pistachio Gulab Jamun', 'Reduced khoya dumplings in cardamom-saffron reduction', 210, 5, 'veg', 6, FALSE, 2);

  INSERT INTO public.discount_coupons (restaurant_id, code, description, discount_type, discount_value, min_order_amount, max_discount_amount)
  VALUES
    (v_rest_id, 'WELCOME15', '15% courtesy privilege on orders above ₹500', 'percent', 15, 500, 350),
    (v_rest_id, 'SUPPER150', 'Flat ₹150 privilege above ₹999', 'flat', 150, 999, NULL);

  INSERT INTO public.booking_slots (restaurant_id, slot_date, slot_label, max_slots, booked_count, deposit_amount)
  VALUES
    (v_rest_id, CURRENT_DATE, '19:00 - 20:30 First Seating', 2, 0, 100),
    (v_rest_id, CURRENT_DATE, '20:45 - 22:15 Prime Evening', 4, 0, 100),
    (v_rest_id, CURRENT_DATE + 1, '19:00 - 20:30 First Seating', 4, 0, 0),
    (v_rest_id, CURRENT_DATE + 1, '20:45 - 22:15 Prime Evening', 6, 0, 0);

  INSERT INTO public.billing_shifts (restaurant_id, staff_id, status, opening_float, total_online_sales, expected_cash)
  VALUES (v_rest_id, v_cashier_id, 'open', 2500.00, 1407.00, 2500.00)
  RETURNING id INTO v_shift_id;

  INSERT INTO public.orders (
    restaurant_id, order_code, idempotency_key, access_token_hash, table_id, staff_id, shift_id,
    order_type, source, status, payment_status, payment_method,
    subtotal, cgst_amount, sgst_amount, tax_amount, total_amount, paid_amount,
    confirmed_at, preparing_at
  ) VALUES (
    v_rest_id, 'ORD-2026-1001', 'seed-ord-1001', encode(extensions.gen_random_bytes(24), 'hex'),
    v_t3, v_waiter_id, v_shift_id,
    'dine_in', 'qr_menu', 'Preparing', 'paid', 'razorpay',
    1340.00, 33.50, 33.50, 67.00, 1407.00, 1407.00,
    NOW() - INTERVAL '10 minutes', NOW() - INTERVAL '6 minutes'
  ) RETURNING id INTO v_ord_id;

  INSERT INTO public.order_items (order_id, menu_item_id, item_name, dietary_type, unit_price, tax_rate, quantity, line_subtotal, line_tax, line_total, kitchen_status)
  VALUES
    (v_ord_id, 'item-1', 'Charred Paneer Tikka Angara', 'veg', 340, 5, 1, 340, 17, 357, 'Preparing'),
    (v_ord_id, 'item-6', 'Smoked Butter Chicken', 'non_veg', 460, 5, 1, 460, 23, 483, 'Preparing'),
    (v_ord_id, 'item-7', 'Awadhi Gosht Dum Biryani', 'non_veg', 540, 5, 1, 540, 27, 567, 'Preparing');

  INSERT INTO public.kot_tickets (order_id, kot_number, items_snapshot, status)
  VALUES (v_ord_id, 'KOT-2026-0001', '[{"name":"Charred Paneer Tikka Angara","qty":1},{"name":"Smoked Butter Chicken","qty":1},{"name":"Awadhi Gosht Dum Biryani","qty":1}]'::jsonb, 'Preparing');

  INSERT INTO public.invoices (restaurant_id, order_id, invoice_number, customer_name, subtotal, cgst_amount, sgst_amount, grand_total)
  VALUES (v_rest_id, v_ord_id, 'INV-2026-00001', 'Table 03 Dining Guest', 1340.00, 33.50, 33.50, 1407.00)
  RETURNING id INTO v_inv_id;

  INSERT INTO public.payments (order_id, invoice_id, shift_id, provider, amount, status, provider_order_id, provider_payment_id, paid_at)
  VALUES (v_ord_id, v_inv_id, v_shift_id, 'razorpay', 1407.00, 'verified', 'order_seed_1001', 'pay_seed_1001', NOW() - INTERVAL '9 minutes');

  INSERT INTO public.counters (counter_key, seq_value) VALUES
    ('order', 1001), ('invoice', 1), ('kot', 1);

  INSERT INTO public.automation_runs (id, workflow_key, event_name, order_id, status, summary)
  VALUES ('auto-seed-1', 'rms-order-management', 'order.created', v_ord_id, 'success', 'Validated ORD-2026-1001 (3 items, ₹1407.00), issued KOT-2026-0001 & INV-2026-00001');
END $$;
