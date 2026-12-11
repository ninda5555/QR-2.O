import crypto from 'node:crypto';
import Razorpay from 'razorpay';
import { validatePaymentVerification, validateWebhookSignature } from 'razorpay/dist/utils/razorpay-utils.js';
import Stripe from 'stripe';
import { decryptPii } from './crypto.mjs';

// Ephemeral per-process secret for local sandbox mode when live gateway keys are unset (never hardcoded)
const EPHEMERAL_SIM_SECRET = crypto.randomBytes(32).toString('hex');

export function getPaymentConfig(restaurant) {
  const activeGateway = (process.env.PAYMENT_GATEWAY || restaurant?.payment_gateway || 'razorpay').toLowerCase();
  const razorpay = {
    keyId: process.env.RAZORPAY_KEY_ID || restaurant?.razorpay_key_id || '',
    keySecret: process.env.RAZORPAY_KEY_SECRET || decryptPii(restaurant?.razorpay_key_secret) || '',
    webhookSecret: process.env.RAZORPAY_WEBHOOK_SECRET || decryptPii(restaurant?.razorpay_webhook_secret) || '',
  };
  razorpay.configured = Boolean(razorpay.keyId && razorpay.keySecret);

  const stripe = {
    secretKey: process.env.STRIPE_SECRET_KEY || '',
    publishableKey: process.env.STRIPE_PUBLISHABLE_KEY || '',
    webhookSecret: process.env.STRIPE_WEBHOOK_SECRET || '',
  };
  stripe.configured = Boolean(stripe.secretKey);

  return { activeGateway, razorpay, stripe };
}

export async function createGatewayOrder({
  gateway,
  amount,
  currency = 'INR',
  receipt,
  idempotencyKey,
  notes = {},
  config,
  checkoutMode = 'intent',
  successUrl = null,
  cancelUrl = null,
}) {
  const amountMinor = Math.round(Number(amount) * 100);
  if (!Number.isFinite(amountMinor) || amountMinor <= 0) {
    throw new Error('Payment amount must be greater than zero.');
  }

  const chosen = (gateway || config.activeGateway || 'razorpay').toLowerCase();

  if (chosen === 'stripe') {
    if (!config.stripe.configured) {
      const simIntentId = `pi_sim_${crypto.randomBytes(8).toString('hex')}`;
      return {
        gateway: 'stripe',
        testMode: true,
        id: simIntentId,
        amount: amountMinor,
        currency: currency.toLowerCase(),
        receipt,
        publishableKey: 'pk_test_local_simulator',
      };
    }

    const stripeClient = new Stripe(config.stripe.secretKey);
    if (checkoutMode === 'hosted' && successUrl && cancelUrl) {
      const session = await stripeClient.checkout.sessions.create(
        {
          mode: 'payment',
          line_items: [
            {
              price_data: {
                currency: currency.toLowerCase(),
                product_data: { name: `Order ${receipt}` },
                unit_amount: amountMinor,
              },
              quantity: 1,
            },
          ],
          metadata: { receipt, ...notes },
          payment_intent_data: { metadata: { receipt, ...notes } },
          success_url: successUrl,
          cancel_url: cancelUrl,
        },
        idempotencyKey ? { idempotencyKey } : undefined
      );
      return {
        gateway: 'stripe',
        testMode: false,
        id: session.id,
        checkoutUrl: session.url,
        amount: amountMinor,
        currency: currency.toLowerCase(),
        receipt,
        publishableKey: config.stripe.publishableKey,
      };
    }

    const intent = await stripeClient.paymentIntents.create(
      {
        amount: amountMinor,
        currency: currency.toLowerCase(),
        metadata: { receipt, ...notes },
        automatic_payment_methods: { enabled: true },
      },
      idempotencyKey ? { idempotencyKey } : undefined
    );

    return {
      gateway: 'stripe',
      testMode: false,
      id: intent.id,
      clientSecret: intent.client_secret,
      amount: intent.amount,
      currency: intent.currency,
      receipt,
      publishableKey: config.stripe.publishableKey,
    };
  }

  // Default: Razorpay Official SDK
  if (!config.razorpay.configured) {
    const simOrderId = `order_sim_${crypto.randomBytes(8).toString('hex')}`;
    return {
      gateway: 'razorpay',
      testMode: true,
      id: simOrderId,
      amount: amountMinor,
      currency,
      receipt,
      keyId: 'rzp_test_local_simulator',
    };
  }

  const rzpClient = new Razorpay({
    key_id: config.razorpay.keyId,
    key_secret: config.razorpay.keySecret,
  });

  const order = await rzpClient.orders.create({
    amount: amountMinor,
    currency,
    receipt,
    notes,
  });

  return {
    gateway: 'razorpay',
    testMode: false,
    id: order.id,
    amount: order.amount,
    currency: order.currency,
    receipt: order.receipt,
    keyId: config.razorpay.keyId,
  };
}

export function verifyRazorpaySignatureOfficial({ razorpayOrderId, razorpayPaymentId, razorpaySignature, config }) {
  if (!razorpayOrderId || !razorpayPaymentId || !razorpaySignature) {
    return { valid: false, reason: 'Missing Razorpay verification fields.' };
  }
  const secret = config.razorpay.configured ? config.razorpay.keySecret : EPHEMERAL_SIM_SECRET;
  const valid = validatePaymentVerification(
    { order_id: razorpayOrderId, payment_id: razorpayPaymentId },
    String(razorpaySignature),
    secret
  );
  return { valid: Boolean(valid), reason: valid ? null : 'Razorpay signature verification failed.' };
}

export function verifyRazorpayWebhookOfficial(rawBody, signature, webhookSecret) {
  if (!webhookSecret || !signature) return false;
  return Boolean(validateWebhookSignature(rawBody, String(signature), webhookSecret));
}

export async function verifyStripePaymentOfficial({ paymentIntentId, sessionId = null, expectedAmountMinor, signature, config }) {
  if (!paymentIntentId && !sessionId) return { valid: false, reason: 'Missing Stripe paymentIntentId or sessionId.' };
  if (!config.stripe.configured) {
    const expected = crypto.createHmac('sha256', EPHEMERAL_SIM_SECRET).update(String(paymentIntentId)).digest('hex');
    const sigBuf = Buffer.from(String(signature || ''));
    const expBuf = Buffer.from(expected);
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      return { valid: false, reason: 'Invalid Stripe simulator signature.' };
    }
    return { valid: true, amountMinor: expectedAmountMinor };
  }

  const stripeClient = new Stripe(config.stripe.secretKey);
  if (sessionId) {
    const session = await stripeClient.checkout.sessions.retrieve(sessionId);
    if (session.payment_status !== 'paid') {
      return { valid: false, reason: `Stripe Checkout session status is ${session.payment_status}.` };
    }
    return {
      valid: true,
      amountMinor: session.amount_total,
      paymentIntentId: typeof session.payment_intent === 'string' ? session.payment_intent : session.id,
    };
  }
  const pi = await stripeClient.paymentIntents.retrieve(paymentIntentId);
  if (pi.status !== 'succeeded') {
    return { valid: false, reason: `Stripe PaymentIntent status is ${pi.status}.` };
  }
  if (expectedAmountMinor && pi.amount_received < expectedAmountMinor) {
    return { valid: false, reason: 'Stripe amount mismatch.' };
  }
  return { valid: true, amountMinor: pi.amount_received, paymentIntentId: pi.id };
}

export function verifyStripeWebhookOfficial(rawBody, sigHeader, webhookSecret, secretKey) {
  if (!webhookSecret || !sigHeader || !secretKey) return null;
  const stripeClient = new Stripe(secretKey);
  return stripeClient.webhooks.constructEvent(rawBody, sigHeader, webhookSecret);
}

export async function attemptGatewayRefund({ gateway, paymentId, amountMinor, config, reason = 'Booking confirmation failed' }) {
  try {
    if (gateway === 'stripe' && config.stripe.configured && paymentId) {
      const stripeClient = new Stripe(config.stripe.secretKey);
      const refund = await stripeClient.refunds.create({
        payment_intent: paymentId,
        amount: amountMinor,
        reason: 'requested_by_customer',
      });
      return { refunded: true, refundId: refund.id };
    }
    if (gateway === 'razorpay' && config.razorpay.configured && paymentId) {
      const rzpClient = new Razorpay({ key_id: config.razorpay.keyId, key_secret: config.razorpay.keySecret });
      const refund = await rzpClient.payments.refund(paymentId, { amount: amountMinor, notes: { reason } });
      return { refunded: true, refundId: refund.id };
    }
    return { refunded: false, manualReviewRequired: true };
  } catch (err) {
    return { refunded: false, manualReviewRequired: true, error: err.message };
  }
}

export function signSimulatedRazorpay(razorpayOrderId, razorpayPaymentId) {
  return crypto
    .createHmac('sha256', EPHEMERAL_SIM_SECRET)
    .update(`${razorpayOrderId}|${razorpayPaymentId}`)
    .digest('hex');
}

export function signSimulatedStripe(paymentIntentId) {
  return crypto
    .createHmac('sha256', EPHEMERAL_SIM_SECRET)
    .update(String(paymentIntentId))
    .digest('hex');
}
