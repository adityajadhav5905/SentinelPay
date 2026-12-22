import {
  customerAmount,
  distance,
  homeDistance,
  pick,
  pickBiased,
  randBetween,
  recentNightTimestamp,
  round2,
} from './bank.js';
import { buildPayment } from './traffic.js';

/**
 * Fraud scenarios. S1-S7 reproduce the fraud types found in dataset/FraudX_SimS.csv;
 * the others come from the CLAUDE.md test list.
 *
 * Each scenario returns the payments to send, in order. Multi-step scenarios get
 * timestamps spread backwards from "now" so the whole sequence lands at once
 * but the Context Engine still sees the real gaps between payments.
 */

function backdated(count, gapMs) {
  const now = Date.now();
  return Array.from({ length: count }, (_, i) => new Date(now - (count - 1 - i) * gapMs).toISOString());
}

/**
 * Two merchants at opposite ends of the map (at least 125 units apart; the map is 0-100,
 * so the corners are about 141 apart). Of those pairs, the one starting closest to the
 * customer's home; the first payment is at that end. Falls back to the farthest pair.
 */
const OPPOSITE_ENDS_MIN = 125;

function oppositeEnds(bank, customer) {
  const ms = bank.merchants;
  let best = null;
  let farthest = null;
  for (let i = 0; i < ms.length; i++) {
    for (let j = i + 1; j < ms.length; j++) {
      const d = distance(ms[i].x, ms[i].y, ms[j].x, ms[j].y);
      const [a, b] = homeDistance(customer, ms[i]) <= homeDistance(customer, ms[j]) ? [ms[i], ms[j]] : [ms[j], ms[i]];
      if (!farthest || d > farthest.d) farthest = { d, pair: [a, b] };
      if (d >= OPPOSITE_ENDS_MIN && (!best || homeDistance(customer, a) < homeDistance(customer, best[0]))) best = [a, b];
    }
  }
  return best ?? farthest.pair;
}

function botDevice() {
  return `dev_bot_${Math.random().toString(36).slice(2, 8)}`;
}

export const SCENARIOS = [
  {
    code: 'S1',
    name: 'Night spree away from home',
    source: 'Dataset S1',
    description: 'Around 4 AM, at a merchant far from home, about 1.7x the usual amount.',
    build: (bank, c) => [
      buildPayment(bank, c, {
        merchant: pick(bank.nonLocalMerchants(c)),
        amount: customerAmount(c, 1.7),
        timestamp: recentNightTimestamp(),
        scenario: 'S1',
        isFraud: true,
      }),
    ],
  },
  {
    code: 'S2',
    name: 'Far-away merchant',
    source: 'Dataset S2',
    description: 'A merchant at the far edge of the map, about 90 or more from home.',
    build: (bank, c) => {
      const far = bank.byHomeDistance(c).slice(-8);
      return [buildPayment(bank, c, { merchant: pick(far), amount: customerAmount(c, 1.2), scenario: 'S2', isFraud: true })];
    },
  },
  {
    code: 'S3',
    name: 'Repeat hits',
    source: 'Dataset S3',
    description: 'The same non-local merchant hit 4 times within a few minutes.',
    build: (bank, c) => {
      const merchant = pick(bank.nonLocalMerchants(c));
      return backdated(4, 90_000).map(ts =>
        buildPayment(bank, c, { merchant, timestamp: ts, scenario: 'S3', isFraud: true })
      );
    },
  },
  {
    code: 'S4',
    name: 'Night-time payment',
    source: 'Dataset S4',
    description: 'An otherwise ordinary payment between 1 AM and 5 AM.',
    build: (bank, c) => [buildPayment(bank, c, { timestamp: recentNightTimestamp(), scenario: 'S4', isFraud: true })],
  },
  {
    code: 'S5',
    name: 'High-risk splurge',
    source: 'Dataset S5',
    description: 'About 1.8x the usual amount at a jewellery, digital wallet or gambling merchant.',
    build: (bank, c) => [
      buildPayment(bank, c, {
        merchant: pick(bank.highRiskMerchants(c)),
        amount: round2(Math.max(customerAmount(c, 1.8), randBetween(250, 450))),
        scenario: 'S5',
        isFraud: true,
      }),
    ],
  },
  {
    code: 'S6',
    name: 'Bot card testing',
    source: 'Dataset S6',
    description: 'A new device fires 15 small payments about a minute apart.',
    build: (bank, c) => {
      const deviceId = botDevice();
      const channel = pick(['Web', 'Mobile']);
      return backdated(15, 60_000).map(ts =>
        buildPayment(bank, c, {
          merchant: pick(bank.merchants),
          amount: round2(randBetween(1, Math.max(5, c.avgAmount * 0.47))),
          deviceId,
          channel,
          timestamp: ts,
          scenario: 'S6',
          isFraud: true,
        })
      );
    },
  },
  {
    code: 'S7',
    name: 'Compromised card',
    source: 'Dataset S7',
    description: 'Normal-looking amounts, but at merchants away from home (3 payments).',
    build: (bank, c) =>
      backdated(3, 17 * 60_000).map(ts =>
        buildPayment(bank, c, {
          merchant: pick(bank.nonLocalMerchants(c)),
          timestamp: ts,
          scenario: 'S7',
          isFraud: true,
        })
      ),
  },
  {
    code: 'AMOUNT_SPIKE',
    name: 'Amount spike (10x)',
    source: 'Project scenario 2',
    description: '10x the customer\'s average amount at one of their usual merchants.',
    build: (bank, c) => [
      buildPayment(bank, c, {
        merchant: pickBiased(bank.usualMerchants(c)),
        amount: round2(c.avgAmount * randBetween(9, 11)),
        scenario: 'AMOUNT_SPIKE',
        isFraud: true,
      }),
    ],
  },
  {
    code: 'IMPOSSIBLE_TRAVEL',
    name: 'Impossible travel',
    source: 'Project scenario 3',
    description: 'Two in-store payments at opposite ends of the map, 5 minutes apart.',
    build: (bank, c) => {
      // Genuine customers in the dataset often move 100+ map units within minutes, so only
      // a jump between opposite ends of the map is unusual enough to count as impossible.
      const [near, far] = oppositeEnds(bank, c);
      const [t1, t2] = backdated(2, 5 * 60_000);
      return [
        buildPayment(bank, c, { merchant: near, timestamp: t1, channel: 'POS', scenario: 'IMPOSSIBLE_TRAVEL', isFraud: false }),
        buildPayment(bank, c, { merchant: far, timestamp: t2, channel: 'POS', scenario: 'IMPOSSIBLE_TRAVEL', isFraud: true }),
      ];
    },
  },
  {
    code: 'SLICING',
    name: 'Slicing',
    source: 'Project scenario 5',
    description: '20 mid-sized payments to wallet and money transfer merchants within an hour.',
    build: (bank, c) => {
      const targets = bank.merchantsInCategories(['Money Transfer', 'Digital Wallets']);
      return backdated(20, 3 * 60_000).map(ts =>
        buildPayment(bank, c, {
          merchant: pick(targets),
          amount: round2(c.avgAmount * randBetween(0.9, 1.3)),
          timestamp: ts,
          scenario: 'SLICING',
          isFraud: true,
        })
      );
    },
  },
  {
    code: 'GENUINE_UNUSUAL',
    name: 'Genuine but unusual',
    source: 'Project scenario 9',
    description: 'A 4x purchase on a known device at a usual merchant. Expected result: not fraud.',
    genuine: true,
    build: (bank, c) => [
      buildPayment(bank, c, {
        merchant: bank.usualMerchants(c)[0],
        deviceId: c.knownDevices[0],
        channel: 'POS',
        amount: round2(c.avgAmount * randBetween(3.5, 4.5)),
        scenario: 'GENUINE_UNUSUAL',
        isFraud: false,
      }),
    ],
  },
];

export const FRAUD_SCENARIOS = SCENARIOS.filter(s => !s.genuine);

export function scenarioByCode(code) {
  return SCENARIOS.find(s => s.code === code);
}

export { homeDistance };
