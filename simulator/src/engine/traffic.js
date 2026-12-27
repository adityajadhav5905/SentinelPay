import { customerAmount, pick, pickBiased } from './bank.js';

/**
 * Normal (genuine) traffic, shaped like the dataset's genuine transactions:
 * the customer's own usual merchants and devices, amounts around their own average,
 * channel mix POS 97% / Mobile / Web, USD on POS and USD/EUR/GBP online.
 */

export function newTxId() {
  return `tx_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
}

export function randomChannel() {
  const r = Math.random();
  if (r < 0.968) return 'POS';
  return r < 0.984 ? 'Mobile' : 'Web';
}

export function currencyFor(channel) {
  return channel === 'POS' ? 'USD' : pick(['USD', 'EUR', 'GBP']);
}

/** Builds one payment. Fields left out get the customer's normal behaviour. */
export function buildPayment(bank, customer, overrides = {}) {
  const usual = bank.usualMerchants(customer);
  const merchant =
    overrides.merchant ??
    (Math.random() < 0.92 && usual.length ? pickBiased(usual) : pick(bank.merchants));
  const channel = overrides.channel ?? randomChannel();

  return {
    txId: newTxId(),
    customerId: customer.id,
    merchantId: merchant.id,
    amount: overrides.amount ?? customerAmount(customer),
    currency: overrides.currency ?? currencyFor(channel),
    channel,
    deviceId: overrides.deviceId ?? pickBiased(customer.knownDevices),
    ...(overrides.timestamp ? { timestamp: overrides.timestamp } : {}),
    sim: {
      scenario: overrides.scenario ?? 'NORMAL',
      isFraud: overrides.isFraud ?? false,
    },
    _merchant: merchant, // for the activity log only (stripped before sending)
  };
}

export function normalPayment(bank) {
  return buildPayment(bank, bank.randomCustomer());
}
