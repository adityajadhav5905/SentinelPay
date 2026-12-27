import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pause, Play } from 'lucide-react';
import { Bank, formatINR, homeDistance } from './engine/bank.js';
import { normalPayment } from './engine/traffic.js';
import { FRAUD_SCENARIOS, SCENARIOS } from './engine/scenarios.js';
import { loadReference, sendPayment } from './engine/api.js';

const MAX_LOG = 150;
const MAX_IN_FLIGHT = 25;
const DEFAULT_URL = import.meta.env.VITE_INGESTION_URL || 'http://localhost:3000';
const DEFAULT_KEY = import.meta.env.VITE_BANK_CHANNEL_API_KEY || '';
const CONSOLE_URL = (import.meta.env.VITE_CONSOLE_URL || 'http://localhost:5173').replace(/\/$/, '');

const emptyStats = () => ({ sent: 0, accepted: 0, failed: 0, fraud: 0, byScenario: {} });

export default function App() {
  const [url, setUrl] = useState(() => localStorage.getItem('sim.url') || DEFAULT_URL);
  const [apiKey, setApiKey] = useState(() => localStorage.getItem('sim.key') || DEFAULT_KEY);
  const [bank, setBank] = useState(null);
  const [connecting, setConnecting] = useState(false);
  const [connError, setConnError] = useState('');

  const [running, setRunning] = useState(false);
  const [rate, setRate] = useState(2);
  const [fraudMix, setFraudMix] = useState(2);
  const [targetId, setTargetId] = useState('');

  const [log, setLog] = useState([]);
  const [stats, setStats] = useState(emptyStats);

  const inFlight = useRef(0);
  const settings = useRef({ rate, fraudMix });
  settings.current = { rate, fraudMix };

  const target = bank && targetId ? bank.customerById.get(targetId) : null;

  // ---- connection ----------------------------------------------------------
  const connect = useCallback(async () => {
    setConnecting(true);
    setConnError('');
    try {
      const ref = await loadReference(url.replace(/\/$/, ''), apiKey.trim());
      setBank(new Bank(ref));
      localStorage.setItem('sim.url', url);
      localStorage.setItem('sim.key', apiKey.trim());
    } catch (err) {
      setBank(null);
      setConnError(err.message);
    } finally {
      setConnecting(false);
    }
  }, [url, apiKey]);

  useEffect(() => {
    if (apiKey) connect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---- sending -------------------------------------------------------------
  const sendSequence = useCallback(
    async payments => {
      inFlight.current += 1;
      try {
        for (const p of payments) {
          const result = await sendPayment(url.replace(/\/$/, ''), apiKey.trim(), p);
          const entry = {
            id: p.txId,
            at: new Date(),
            txTime: p.timestamp ? new Date(p.timestamp) : null,
            customerId: p.customerId,
            merchant: p._merchant?.name ?? `#${p.merchantId}`,
            category: p._merchant?.category ?? '',
            amount: p.amount,
            channel: p.channel,
            deviceId: p.deviceId,
            scenario: p.sim.scenario,
            isFraud: p.sim.isFraud,
            ...result,
          };
          setLog(prev => [entry, ...prev].slice(0, MAX_LOG));
          setStats(prev => ({
            sent: prev.sent + 1,
            accepted: prev.accepted + (result.ok ? 1 : 0),
            failed: prev.failed + (result.ok ? 0 : 1),
            fraud: prev.fraud + (p.sim.isFraud ? 1 : 0),
            byScenario: { ...prev.byScenario, [p.sim.scenario]: (prev.byScenario[p.sim.scenario] || 0) + 1 },
          }));
        }
      } finally {
        inFlight.current -= 1;
      }
    },
    [url, apiKey]
  );

  const runScenario = useCallback(
    scenario => {
      if (!bank) return;
      const customer = target ?? bank.randomCustomer();
      sendSequence(scenario.build(bank, customer));
    },
    [bank, target, sendSequence]
  );

  // ---- live traffic loop ---------------------------------------------------
  useEffect(() => {
    if (!running || !bank) return undefined;
    let timer;
    const tick = () => {
      const { rate: r, fraudMix: mix } = settings.current;
      if (inFlight.current < MAX_IN_FLIGHT) {
        if (Math.random() * 100 < mix) {
          const scenario = FRAUD_SCENARIOS[Math.floor(Math.random() * FRAUD_SCENARIOS.length)];
          sendSequence(scenario.build(bank, bank.randomCustomer()));
        } else {
          sendSequence([normalPayment(bank)]);
        }
      }
      timer = setTimeout(tick, 1000 / r);
    };
    tick();
    return () => clearTimeout(timer);
  }, [running, bank, sendSequence]);

  const acceptRate = stats.sent ? Math.round((stats.accepted / stats.sent) * 100) : 0;
  const customerOptions = useMemo(() => (bank ? bank.customers.map(c => c.id) : []), [bank]);

  return (
    <div className="app">
      <header className="header">
        <div className="brand">
          <img src="/sentinelpay-logo.svg" alt="" />
          <div>
            <h1>SentinelPay payment channel simulator</h1>
            <p>Sends card payments for the dataset's customers and merchants to the ingestion service.</p>
          </div>
        </div>
        <span className={`status ${bank ? 'ok' : ''}`}>
          {bank ? `Connected: ${bank.customers.length} customers, ${bank.merchants.length} merchants` : 'Not connected'}
        </span>
      </header>

      <main className="layout">
        <aside className="side">
          <section className="card">
            <h2>Connection</h2>
            <label className="field">
              <span className="field-label">Ingestion service URL</span>
              <input value={url} onChange={e => setUrl(e.target.value)} spellCheck={false} />
            </label>
            <label className="field">
              <span className="field-label">Bank channel key</span>
              <input type="password" value={apiKey} onChange={e => setApiKey(e.target.value)} spellCheck={false} />
              <span className="hint">The BANK_CHANNEL_API_KEY value from backend/.env.</span>
            </label>
            <button type="button" className="btn primary block" onClick={connect} disabled={connecting || !apiKey}>
              {connecting ? 'Connecting' : bank ? 'Reconnect' : 'Connect'}
            </button>
            {connError && <p className="error">{connError}</p>}
          </section>

          <section className="card">
            <h2>Continuous traffic</h2>
            <label className="field">
              <span className="field-label">Rate: <b>{rate}</b> payments per second</span>
              <input type="range" min="0.5" max="20" step="0.5" value={rate} onChange={e => setRate(Number(e.target.value))} />
            </label>
            <label className="field">
              <span className="field-label">Fraud share: <b>{fraudMix}%</b> of sends start a random fraud scenario</span>
              <input type="range" min="0" max="20" step="1" value={fraudMix} onChange={e => setFraudMix(Number(e.target.value))} />
            </label>
            <button type="button" className={`btn block ${running ? 'danger' : 'primary'}`} disabled={!bank} onClick={() => setRunning(r => !r)}>
              {running ? <><Pause size={14} /> Stop</> : <><Play size={14} /> Start</>}
            </button>
          </section>

          <section className="card">
            <h2>Scenario customer</h2>
            <label className="field">
              <span className="field-label">Customer ID. Leave empty to pick a random customer each time.</span>
              <input
                list="customers"
                value={targetId}
                placeholder="C0042"
                onChange={e => setTargetId(e.target.value.toUpperCase().trim())}
              />
              <datalist id="customers">
                {customerOptions.map(id => <option key={id} value={id} />)}
              </datalist>
            </label>
            {target && <CustomerCard bank={bank} customer={target} />}
            {targetId && !target && bank && <p className="error">No customer with this ID.</p>}
          </section>
        </aside>

        <section className="content">
          <section className="card">
            <h2>Scenarios <span className="muted">Each button sends the scenario's payments, labelled with the expected result.</span></h2>
            <div className="scenarios">
              {SCENARIOS.map(s => (
                <button type="button" key={s.code} className="scenario" disabled={!bank} onClick={() => runScenario(s)}>
                  <span className="scenario-top">
                    <b>{s.name}</b>
                    <span className="tag">{s.source}</span>
                  </span>
                  <span className="scenario-desc">{s.description}</span>
                </button>
              ))}
            </div>
          </section>

          <section className="stats">
            <Stat label="Sent" value={stats.sent} />
            <Stat label="Accepted" value={`${stats.accepted} (${acceptRate}%)`} />
            <Stat label="Failed" value={stats.failed} tone={stats.failed ? 'bad' : ''} />
            <Stat label="Fraud payments sent" value={stats.fraud} />
            <button type="button" className="btn secondary" onClick={() => { setLog([]); setStats(emptyStats()); }}>
              Clear
            </button>
          </section>

          <section className="card log-card">
            <h2>Sent payments <span className="muted">Newest first. Amounts are in the dataset's units, shown as rupees.</span></h2>
            <div className="log">
              <table>
                <thead>
                  <tr>
                    <th>Sent</th><th>Scenario</th><th>Customer</th><th>Merchant</th><th className="num">Amount</th>
                    <th>Channel</th><th>Device</th><th>Features from ingestion</th><th>Response</th>
                  </tr>
                </thead>
                <tbody>
                  {log.length === 0 && (
                    <tr><td colSpan="9" className="empty">Connect, then start traffic or send a scenario.</td></tr>
                  )}
                  {log.map(e => (
                    <tr key={e.id} className={e.isFraud ? 'fraud' : ''}>
                      <td className="mono">
                        {e.at.toLocaleTimeString()}
                        {e.txTime && <div className="sub">dated {e.txTime.toLocaleTimeString()}</div>}
                      </td>
                      <td><span className={`badge ${e.scenario === 'NORMAL' ? '' : e.isFraud ? 'bad' : 'warn'}`}>{e.scenario}</span></td>
                      <td className="mono">{e.customerId}</td>
                      <td>{e.merchant}<div className="sub">{e.category}</div></td>
                      <td className="num mono">{formatINR(e.amount)}</td>
                      <td>{e.channel}</td>
                      <td className="mono sub">{e.deviceId}</td>
                      <td><FeatureChips f={e.features} /></td>
                      <td>{e.ok ? <span className="ok-text">{e.status}, {e.latencyMs} ms</span> : <span className="error">{e.error}</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </section>
      </main>

      <footer className="footer">
        <span>SentinelPay</span>
        <a href={`${CONSOLE_URL}/privacy`}>Privacy policy</a>
        <a href={`${CONSOLE_URL}/terms`}>Terms and conditions</a>
      </footer>
    </div>
  );
}

function Stat({ label, value, tone = '' }) {
  return (
    <div className={`stat ${tone}`}>
      <span>{label}</span>
      <b>{value}</b>
    </div>
  );
}

function CustomerCard({ bank, customer }) {
  const usual = bank.usualMerchants(customer).slice(0, 4);
  return (
    <div className="customer">
      <div><span>Home</span><b>({customer.homeX}, {customer.homeY})</b></div>
      <div><span>Average spend</span><b>{formatINR(customer.avgAmount)}</b></div>
      <div><span>Activity</span><b>{customer.txPerDay} a day</b></div>
      <div><span>Known devices</span><b>{customer.knownDevices.length}</b></div>
      <div className="usual">
        <span>Usual merchants</span>
        {usual.map(m => (
          <div key={m.id}>{m.name}, {Math.round(homeDistance(customer, m))} from home</div>
        ))}
      </div>
    </div>
  );
}

function FeatureChips({ f }) {
  if (!f) return <span className="muted">-</span>;
  const chips = [];
  if (f.isNewDevice) chips.push(['New device', 'bad']);
  if (f.amountToAvgRatio >= 3) chips.push([`${f.amountToAvgRatio}x average`, 'bad']);
  if (f.txCount1h >= 5) chips.push([`${f.txCount1h} in last hour`, 'bad']);
  if (f.geoDistance >= 90) chips.push([`${Math.round(f.geoDistance)} from home`, 'bad']);
  if (f.hour < 6) chips.push([`${String(f.hour).padStart(2, '0')}:00`, 'warn']);
  if (!f.isLocal && f.geoDistance < 90) chips.push(['Away from home', '']);
  if (!chips.length) chips.push(['Usual pattern', 'ok']);
  return (
    <span className="chips">
      {chips.map(([t, tone]) => <span key={t} className={`badge ${tone}`}>{t}</span>)}
    </span>
  );
}
