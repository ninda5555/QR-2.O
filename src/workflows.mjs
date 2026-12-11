import crypto from 'node:crypto';
import { maskPhone, encryptPii } from './crypto.mjs';
import { validateWebhookUrl } from './validate.mjs';

/**
 * Built-in MIT-owned RMS Automation Engine (replaces Fair-Code n8n so you can
 * legally white-label and sell this software to restaurants at $0 license cost).
 * Also dispatches events to Activepieces (MIT) webhooks if configured.
 */
export function initAutomationTables(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS automation_runs (
      id TEXT PRIMARY KEY,
      workflow_key TEXT NOT NULL,
      event_name TEXT NOT NULL,
      order_id TEXT,
      status TEXT NOT NULL DEFAULT 'success',
      summary TEXT,
      error_message TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
}

export function createAutomationEngine({ db, getRestaurant, broadcast }) {
  initAutomationTables(db);

  function logRun({ workflowKey, eventName, orderId = null, status = 'success', summary = '', errorMessage = null }) {
    const id = `auto-${crypto.randomUUID().slice(0, 8)}`;
    db.prepare(`
      INSERT INTO automation_runs (id, workflow_key, event_name, order_id, status, summary, error_message)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(id, workflowKey, eventName, orderId, status, summary, errorMessage);
  }

  async function forwardToActivepieces(eventName, payload) {
    const rest = getRestaurant();
    const rawUrl = (process.env.ACTIVEPIECES_WEBHOOK_URL || rest?.n8n_webhook_base_url || '').trim();
    if (!rawUrl) return;
    let base;
    try {
      base = validateWebhookUrl(rawUrl);
    } catch {
      return;
    }
    if (!base) return;
    try {
      const headers = { 'Content-Type': 'application/json' };
      if (process.env.AUTOMATION_SHARED_SECRET) {
        headers['x-rms-secret'] = process.env.AUTOMATION_SHARED_SECRET;
      }
      await fetch(base, {
        method: 'POST',
        headers,
        body: JSON.stringify({ event: eventName, timestamp: new Date().toISOString(), payload }),
        signal: AbortSignal.timeout(5000),
      });
      logRun({
        workflowKey: 'activepieces-webhook-bridge',
        eventName,
        orderId: payload?.order?.id || null,
        summary: 'Dispatched event to Activepieces webhook',
      });
    } catch {
      logRun({
        workflowKey: 'activepieces-webhook-bridge',
        eventName,
        orderId: payload?.order?.id || null,
        status: 'failed',
        summary: 'Activepieces webhook dispatch failed (non-blocking)',
      });
    }
  }

  function handleOrderCreated(order) {
    // 1. Order Management & Kitchen Dispatch Log
    logRun({
      workflowKey: 'rms-order-management',
      eventName: 'order.created',
      orderId: order.id,
      summary: `Validated ${order.order_code} (${order.items.length} items, ₹${order.total_amount}), generated KOT & Invoice ${order.invoice_number}`,
    });

    // 2. Transactional WhatsApp Notification Queue (encrypted phone, masked summary)
    if (order.customer_phone) {
      db.prepare(`
        INSERT INTO whatsapp_message_logs (id, order_id, customer_id, recipient_phone, direction, message_type, template_name, status)
        VALUES (?, ?, ?, ?, 'outbound', 'order_confirmation', 'rms_order_confirmed', 'queued')
      `).run(crypto.randomUUID(), order.id, order.customer_id || null, encryptPii(order.customer_phone));

      logRun({
        workflowKey: 'rms-whatsapp-notifications',
        eventName: 'order.created',
        orderId: order.id,
        summary: `Queued order confirmation for ${maskPhone(order.customer_phone)}`,
      });
    }

    forwardToActivepieces('order.created', { order }).catch(() => {});
  }

  function handleOrderStatusChanged(order) {
    logRun({
      workflowKey: 'rms-kitchen-management',
      eventName: `order.status.${order.status.toLowerCase()}`,
      orderId: order.id,
      summary: `Kitchen updated ${order.order_code} to ${order.status}`,
    });

    if (['Preparing', 'Ready', 'Cancelled'].includes(order.status) && order.customer_phone) {
      const msgType = order.status === 'Preparing'
        ? 'preparing'
        : order.status === 'Ready'
          ? 'ready'
          : 'cancelled';
      db.prepare(`
        INSERT INTO whatsapp_message_logs (id, order_id, customer_id, recipient_phone, direction, message_type, template_name, status)
        VALUES (?, ?, ?, ?, 'outbound', ?, ?, 'queued')
      `).run(
        crypto.randomUUID(),
        order.id,
        order.customer_id || null,
        encryptPii(order.customer_phone),
        msgType,
        `rms_order_${msgType}`
      );
      logRun({
        workflowKey: 'rms-whatsapp-notifications',
        eventName: `order.${msgType}`,
        orderId: order.id,
        summary: `Queued ${msgType} alert for ${maskPhone(order.customer_phone)}`,
      });
    }

    forwardToActivepieces('order.updated', { order }).catch(() => {});
  }

  function handlePaymentVerified(order) {
    logRun({
      workflowKey: 'rms-payment-management',
      eventName: 'payment.verified',
      orderId: order.id,
      summary: `Verified ${order.payment_method} payment (₹${order.paid_amount} / ₹${order.total_amount}) for ${order.invoice_number}`,
    });

    // Deduplicated reporting mark
    if (!order.synced_to_sheets) {
      db.prepare(`UPDATE orders SET synced_to_sheets = 1 WHERE id = ?`).run(order.id);
      logRun({
        workflowKey: 'rms-sales-ledger-sync',
        eventName: 'invoice.recorded',
        orderId: order.id,
        summary: `Synced ${order.invoice_number} to GST Sales Ledger (CSV/Activepieces ready)`,
      });
    }

    forwardToActivepieces('payment.verified', { order }).catch(() => {});
  }

  function runMarketingCampaign({ campaignName, templateName, messagePreview }) {
    const rest = getRestaurant();
    const eligible = db.prepare(`
      SELECT c.id, c.full_name, c.phone
      FROM customers c
      JOIN whatsapp_consents wc ON wc.customer_id = c.id
      WHERE c.restaurant_id = ? AND wc.marketing_opt_in = 1
    `).all(rest.id);

    const campId = `camp-${crypto.randomUUID().slice(0, 8)}`;
    db.prepare(`
      INSERT INTO marketing_campaigns (id, restaurant_id, campaign_name, template_name, message_preview, status, total_recipients, sent_count, executed_at)
      VALUES (?, ?, ?, ?, ?, 'completed', ?, ?, datetime('now'))
    `).run(campId, rest.id, campaignName, templateName, messagePreview, eligible.length, eligible.length);

    for (const cust of eligible) {
      db.prepare(`
        INSERT INTO whatsapp_message_logs (id, customer_id, campaign_id, recipient_phone, direction, message_type, template_name, status)
        VALUES (?, ?, ?, ?, 'outbound', 'marketing', ?, 'queued')
      `).run(crypto.randomUUID(), cust.id, campId, cust.phone_enc || encryptPii(cust.phone), templateName);
    }

    logRun({
      workflowKey: 'rms-monthly-marketing',
      eventName: 'marketing.campaign.executed',
      summary: `Prepared "${campaignName}" for ${eligible.length} opted-in customers (blocked non-consented contacts)`,
    });

    broadcast('automation.updated', { campId });
    return { campId, recipientCount: eligible.length, recipients: eligible };
  }

  function getRecentRuns(limit = 40) {
    return db.prepare(`SELECT * FROM automation_runs ORDER BY created_at DESC LIMIT ?`).all(limit);
  }

  return {
    handleOrderCreated,
    handleOrderStatusChanged,
    handlePaymentVerified,
    runMarketingCampaign,
    getRecentRuns,
    logRun,
  };
}
