export type RoleKey = 'admin' | 'cashier' | 'waiter' | 'kitchen';

export interface UserSession {
  staffId: string;
  roleKey: RoleKey | string;
  roleName?: string;
  fullName: string;
}

export interface RestaurantInfo {
  id: string;
  name: string;
  legal_name: string;
  gstin: string;
  fssai_number: string;
  phone: string;
  email: string;
  address: string;
  currency_code: string;
  currency_symbol: string;
  default_cgst_rate: number;
  default_sgst_rate: number;
  default_service_charge_rate: number;
  tax_inclusive: boolean;
  invoice_prefix: string;
  kot_prefix: string;
  receipt_footer: string;
  payment_gateway: 'razorpay' | 'stripe';
  razorpay_configured: boolean;
  razorpay_key_id: string;
  stripe_configured: boolean;
  stripe_publishable_key: string;
  n8n_webhook_base_url: string;
  public_base_url: string;
}

export interface Category {
  id: string;
  name: string;
  description: string;
  sort_order: number;
}

export interface MenuItem {
  id: string;
  category_id: string;
  sku?: string;
  name: string;
  description: string;
  price: number;
  tax_rate: number;
  dietary_type: 'veg' | 'non_veg' | 'egg' | 'vegan';
  prep_minutes: number;
  is_available: boolean | number;
  is_featured: boolean | number;
}

export interface TableItem {
  id: string;
  table_code: string;
  table_name: string;
  zone: string;
  capacity: number;
  status: 'available' | 'occupied' | 'billing' | 'reserved';
}

export interface CouponItem {
  id?: string;
  code: string;
  description: string;
  discount_type: 'percent' | 'flat';
  discount_value: number;
  min_order_amount: number;
  max_discount_amount?: number | null;
}

export interface BookingSlot {
  id: string;
  slot_date: string;
  slot_label: string;
  max_slots: number;
  booked_count: number;
  remaining?: number;
  deposit_amount: number;
}

export interface OrderItem {
  id: string;
  order_id: string;
  menu_item_id: string;
  item_name: string;
  dietary_type: 'veg' | 'non_veg' | 'egg' | 'vegan';
  unit_price: number;
  tax_rate: number;
  quantity: number;
  line_subtotal: number;
  line_tax: number;
  line_total: number;
  special_instructions: string;
  kitchen_status: string;
}

export interface PaymentRecord {
  id: string;
  provider: string;
  amount: number;
  currency: string;
  status: string;
  provider_order_id?: string | null;
  provider_payment_id?: string | null;
  failure_reason?: string | null;
  paid_at?: string | null;
  created_at: string;
}

export interface KotTicket {
  id: string;
  order_id: string;
  kot_number: string;
  items_snapshot: Array<{ name: string; qty: number; notes?: string; dietary?: string }> | string;
  status: string;
  created_at: string;
}

export interface Order {
  id: string;
  order_code: string;
  table_id?: string | null;
  table_code?: string | null;
  table_name?: string | null;
  zone?: string | null;
  customer_id?: string | null;
  customer_name?: string | null;
  customer_phone?: string | null;
  customer_gstin?: string | null;
  order_type: 'dine_in' | 'takeaway' | 'delivery' | 'quick_bill';
  source: string;
  status: 'Pending' | 'Confirmed' | 'Preparing' | 'Ready' | 'Served' | 'Cancelled';
  payment_status: 'unpaid' | 'partial' | 'paid' | 'refunded';
  payment_method: string;
  subtotal: number;
  discount_code?: string | null;
  discount_type?: string | null;
  discount_value: number;
  discount_amount: number;
  cgst_amount: number;
  sgst_amount: number;
  tax_amount: number;
  service_charge_rate: number;
  service_charge_amount: number;
  packaging_charge: number;
  round_off: number;
  total_amount: number;
  paid_amount: number;
  split_count: number;
  notes?: string;
  cancel_reason?: string;
  invoice_number?: string;
  invoice_issued_at?: string;
  invoice_status?: string;
  created_at: string;
  items: OrderItem[];
  payments: PaymentRecord[];
  kots: KotTicket[];
}

export interface BillingShift {
  id: string;
  staff_id: string;
  staff_name: string;
  status: 'open' | 'closed';
  opening_float: number;
  total_cash_sales: number;
  total_online_sales: number;
  total_expenses: number;
  expected_cash: number;
  actual_cash?: number | null;
  cash_variance: number;
  notes?: string;
  opened_at: string;
  closed_at?: string | null;
}

export interface CashMovement {
  id: string;
  shift_id: string;
  movement_type: 'cash_in' | 'cash_out' | 'expense';
  amount: number;
  reason: string;
  created_at: string;
}

export interface CustomerRecord {
  id: string;
  full_name: string;
  phone: string;
  total_orders: number;
  total_spent: number;
  last_visit_at?: string | null;
  marketing_opt_in: boolean | number;
}

export interface BookingRecord {
  id: string;
  booking_code: string;
  slot_id: string;
  slot_date: string;
  slot_label: string;
  customer_name?: string;
  customer_phone?: string;
  guest_count: number;
  status: 'Pending' | 'Confirmed' | 'Seated' | 'Completed' | 'Cancelled';
  payment_status: string;
  deposit_amount: number;
  notes?: string;
  created_at: string;
}

export interface TopDish {
  item_name: string;
  dietary_type: string;
  qty_sold: number;
  revenue: number;
}

export interface StaffMember {
  id: string;
  full_name: string;
  email: string;
  phone: string;
  is_active: boolean | number;
  last_login_at?: string | null;
  created_at: string;
  role_key: RoleKey | string;
  role_name: string;
}

export interface AutomationRun {
  id: string;
  workflow_key: string;
  event_name: string;
  status: string;
  summary: string;
  created_at: string;
}

export interface SnapshotInfo {
  id?: string;
  label?: string;
  sha256?: string;
  created_at?: string;
}

export interface StaffOverview {
  restaurant: RestaurantInfo;
  lanUrl: string;
  tables: TableItem[];
  categories: Category[];
  menuItems: MenuItem[];
  coupons: CouponItem[];
  orders: Order[];
  activeShift: BillingShift | null;
  recentShifts: BillingShift[];
  cashMovements: CashMovement[];
  customers: CustomerRecord[];
  automationRuns: AutomationRun[];
  whatsappLogs: Array<{ id: string; message_type: string; template_name: string; status: string; recipient_phone: string; created_at: string }>;
  slots: BookingSlot[];
  bookings: BookingRecord[];
  backups: Array<SnapshotInfo | string>;
  topDishes?: TopDish[];
  voidAudit?: { count: number; amount: number };
  staffMembers: StaffMember[];
  defaultAdminPinWarning: boolean;
}

export interface PublicMenuPayload {
  restaurant: RestaurantInfo;
  table: TableItem | null;
  categories: Category[];
  items: MenuItem[];
  coupons: CouponItem[];
  slots: BookingSlot[];
}

export interface CartEntry {
  menuItemId: string;
  name: string;
  price: number;
  dietary_type: 'veg' | 'non_veg' | 'egg' | 'vegan';
  tax_rate: number;
  quantity: number;
  specialInstructions: string;
}

export type PrintPayload =
  | { kind: 'invoice'; order: Order }
  | { kind: 'kot'; order: Order; kotIndex?: number }
  | { kind: 'qr'; tableCode: string; tableName: string; zone: string; url: string; svg: string }
  | null;
