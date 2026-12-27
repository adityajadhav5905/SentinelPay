/**
 * Builds the reference data (customers + merchants) from the supervised dataset.
 *
 *   node scripts/build-reference.js [path/to/FraudX_SimS.csv]
 *
 * Reads the large CSV once and writes two small files that ARE committed:
 *   prisma/reference/customers.json
 *   prisma/reference/merchants.json
 * so the seed (and teammates) never need the 148 MB CSV.
 *
 * Customer profiles use GENUINE transactions only (is_fraud = 0), so fraud
 * does not leak into what "normal" looks like for a customer.
 */
const fs = require('fs');
const path = require('path');
const readline = require('readline');

const csvPath = path.resolve(process.argv[2] || path.join(__dirname, '../../../../dataset/FraudX_SimS.csv'));
const outDir = path.join(__dirname, '../prisma/reference');
const USUAL_MERCHANTS = 8;

const MERCHANT_NAMES = {
    'Money Transfer': 'QuickRemit',
    'Department Stores': 'CityMart',
    'Grocery Stores': 'FreshBasket',
    'Gas Stations': 'FuelPoint',
    'Clothing Stores': 'StyleHub',
    'Electronics': 'TechZone',
    'Fast Food': 'BiteBox',
    'Jewelry': 'GoldCraft',
    'Digital Wallets': 'PayWallet',
    'Gambling': 'LuckyBet',
};

async function main() {
    if (!fs.existsSync(csvPath)) {
        console.error(`Dataset not found: ${csvPath}`);
        process.exit(1);
    }

    const rl = readline.createInterface({ input: fs.createReadStream(csvPath), crlfDelay: Infinity });
    let header = null;
    const customers = new Map();
    const merchants = new Map();
    let rows = 0;
    let minTs = Infinity;
    let maxTs = -Infinity;

    for await (const line of rl) {
        if (!header) {
            header = line.split(',');
            continue;
        }
        if (!line) continue;
        const v = line.split(',');
        const r = Object.fromEntries(header.map((h, i) => [h, v[i]]));
        rows++;

        const merchantId = parseInt(r.MERCHANT_ID, 10);
        if (!merchants.has(merchantId)) {
            merchants.set(merchantId, {
                id: merchantId,
                mcc: parseInt(r.MCC, 10),
                category: r.Category,
                highRiskMcc: r.HighRiskMCC === 'True',
                x: round(parseFloat(r.x_merchant)),
                y: round(parseFloat(r.y_merchant)),
            });
        }

        const ts = Date.parse(r.TX_DATETIME.replace(' ', 'T') + 'Z');
        minTs = Math.min(minTs, ts);
        maxTs = Math.max(maxTs, ts);

        if (r.is_fraud !== '0') continue; // profiles from genuine behaviour only

        const cid = Math.round(parseFloat(r.CLIENT_ID));
        let c = customers.get(cid);
        if (!c) {
            c = {
                cid,
                homeX: round(parseFloat(r.x_client)),
                homeY: round(parseFloat(r.y_client)),
                devices: new Map(),
                merchants: new Map(),
                channels: new Map(),
                n: 0, sum: 0, sumSq: 0,
            };
            customers.set(cid, c);
        }
        const amount = parseFloat(r.AMOUNT);
        c.n++;
        c.sum += amount;
        c.sumSq += amount * amount;
        inc(c.devices, r.device_id);
        inc(c.merchants, merchantId);
        inc(c.channels, r.channel);
    }

    const days = Math.max(1, (maxTs - minTs) / 86_400_000);

    const customerList = [...customers.values()]
        .sort((a, b) => a.cid - b.cid)
        .map(c => {
            const avg = c.sum / c.n;
            const std = Math.sqrt(Math.max(0, c.sumSq / c.n - avg * avg));
            return {
                id: `C${String(c.cid).padStart(4, '0')}`,
                name: `Customer ${String(c.cid).padStart(4, '0')}`,
                homeX: c.homeX,
                homeY: c.homeY,
                knownDevices: [...c.devices.keys()],
                usualMerchants: topKeys(c.merchants, USUAL_MERCHANTS),
                avgAmount: round(avg),
                stdAmount: round(std),
                txPerDay: round(c.n / days),
            };
        });

    const merchantList = [...merchants.values()]
        .sort((a, b) => a.id - b.id)
        .map(m => ({
            ...m,
            name: `${MERCHANT_NAMES[m.category] || 'Store'} #${String(m.id).padStart(3, '0')}`,
        }));

    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, 'customers.json'), JSON.stringify(customerList));
    fs.writeFileSync(path.join(outDir, 'merchants.json'), JSON.stringify(merchantList, null, 1));

    console.log(`Read ${rows} rows over ${days.toFixed(1)} days`);
    console.log(`Wrote ${customerList.length} customers and ${merchantList.length} merchants to ${outDir}`);
}

function inc(map, key) {
    map.set(key, (map.get(key) || 0) + 1);
}

function topKeys(map, n) {
    return [...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k]) => k);
}

function round(x) {
    return Math.round(x * 100) / 100;
}

main().catch(err => {
    console.error(err);
    process.exit(1);
});
