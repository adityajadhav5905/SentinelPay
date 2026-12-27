import { useCallback, useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import { adminApi } from '../../api-integration/admin';
import { Header } from '../../components/layout/Header';
import { Badge } from '../../components/common/Badges';
import { dateTime, num, pct, probability } from '../../lib/format';

// Fraud types labelled in dataset/FraudX_SimS.csv (names as in the simulator).
const SCENARIO_NAMES = {
    S1: 'Night spree away from home',
    S2: 'Far-away merchant',
    S3: 'Repeat hits',
    S4: 'Night-time payment',
    S5: 'High-risk splurge',
    S6: 'Bot card testing',
    S7: 'Compromised card',
};

const FEATURE_NAMES = {
    log_amount: 'Amount',
    log_amount_to_avg: "Amount compared with the customer's average",
    tx_count_1h: 'Payments in the last hour',
    log_amount_24h: 'Amount spent in the last 24 hours',
    geo_distance: 'Distance from home',
    distance_from_last: 'Distance from the previous payment',
    log_minutes_since_last: 'Time since the previous payment',
    travel_speed: 'Travel speed since the previous payment',
    visit_count_24h: 'Earlier payments at the same merchant in 24 hours',
    is_new_device: 'New device',
    is_night: 'Night-time (00:00 to 05:59)',
    high_risk_mcc: 'High-risk merchant category',
    is_online: 'Online channel (Web or Mobile)',
    is_foreign_currency: 'Foreign currency',
};

function Row({ label, children }) {
    return (
        <div className="flex items-start justify-between gap-4 py-2.5 text-sm">
            <span className="text-muted-foreground">{label}</span>
            <span className="text-right">{children}</span>
        </div>
    );
}

const MODEL_NAME = (m) => (m === 'rules-fallback' ? 'Rule-based fallback' : m);

/** Investigation agent (LangGraph + RAG + Gemini): configuration, usage and knowledge base. */
function AgentSection({ agent }) {
    if (!agent) {
        return (
            <div className="card p-5 text-sm">
                <div className="mb-2 flex items-center justify-between">
                    <h2 className="font-semibold">Investigation agent</h2>
                    <Badge tone="amber">Not reachable</Badge>
                </div>
                <p className="text-muted-foreground">The investigation service did not answer. Start it (npm run dev:investigation) and refresh this page.</p>
            </div>
        );
    }
    const { llm, agent: a, knowledge } = agent;
    return (
        <div className="card p-5">
            <div className="mb-2 flex items-center justify-between">
                <h2 className="text-sm font-semibold">Investigation agent</h2>
                <Badge tone={llm.configured ? 'green' : 'amber'}>{llm.configured ? 'Gemini connected' : 'No Gemini key: rule-based summaries'}</Badge>
            </div>
            <p className="mb-2 text-xs text-muted-foreground">
                Investigates flagged and blocked payments and a 2% audit sample of approved ones, using the knowledge base. It explains and advises; it never detects or releases payments.
            </p>
            <div className="grid grid-cols-1 divide-y divide-border md:grid-cols-2 md:gap-x-8 md:divide-y-0">
                <div className="divide-y divide-border">
                    <Row label="Language model"><span className="font-mono">{llm.model}</span></Row>
                    <Row label="Calls today">{num(llm.callsToday)} of {num(llm.dailyLimit)} (one every {llm.minIntervalSeconds} s at most)</Row>
                    {llm.pausedForSeconds > 0 && <Row label="Rate limited">paused for {llm.pausedForSeconds} s</Row>}
                    {llm.lastError && <Row label="Last model error"><span className="text-xs">{llm.lastError}</span></Row>}
                </div>
                <div className="divide-y divide-border">
                    <Row label="Queue">{num(a.queue)} waiting{a.current ? ', 1 running' : ''}</Row>
                    <Row label="Completed since start">
                        {num(a.completed)}
                        {Object.keys(a.byModel ?? {}).length > 0 && (
                            <span className="text-muted-foreground"> ({Object.entries(a.byModel).map(([m, n]) => `${MODEL_NAME(m)} ${n}`).join(', ')})</span>
                        )}
                    </Row>
                    <Row label="Knowledge base">{num(knowledge.documents)} documents, {num(knowledge.passages)} passages, {num(knowledge.confirmedCases)} confirmed cases</Row>
                    {a.failed > 0 && <Row label="Failed">{num(a.failed)}</Row>}
                </div>
            </div>
        </div>
    );
}

const RUN_STATUS = {
    running: { tone: 'amber', text: 'Training' },
    succeeded: { tone: 'green', text: 'Finished' },
    failed: { tone: 'red', text: 'Failed' },
};

/** Feedback loop: retrain XGBoost with the dataset plus every labelled live payment. */
function RetrainSection({ onModelChanged }) {
    const [state, setState] = useState(null);
    const [starting, setStarting] = useState(false);
    const running = state?.run?.status === 'running';

    const refresh = useCallback(async () => {
        try {
            setState(await adminApi.getRetrainStatus());
        } catch {
            setState(null);
        }
    }, []);

    useEffect(() => {
        refresh();
    }, [refresh]);

    // While a run is going, check every 3 seconds; reload the models when it ends
    useEffect(() => {
        if (!running) return undefined;
        const timer = setInterval(async () => {
            const next = await adminApi.getRetrainStatus().catch(() => null);
            if (!next) return;
            setState(next);
            if (next.run?.status !== 'running') {
                const r = next.run?.result;
                if (next.run?.status === 'failed') toast.error('Retraining failed. See the log below.');
                else if (r?.activated) toast.success(`XGBoost ${r.version} is now live`);
                else toast.message(`XGBoost ${r?.version} was saved but not made live`);
                onModelChanged();
            }
        }, 3000);
        return () => clearInterval(timer);
    }, [running, onModelChanged]);

    const start = async () => {
        setStarting(true);
        try {
            await adminApi.startRetrain();
            await refresh();
        } catch (err) {
            toast.error(err.response?.data?.error || 'Could not start retraining');
        } finally {
            setStarting(false);
        }
    };

    const labels = state?.labels;
    const run = state?.run;
    const result = run?.result;
    const fb = result?.feedback;
    return (
        <div className="card p-5">
            <div className="mb-2 flex items-center justify-between gap-3">
                <h2 className="text-sm font-semibold">Retrain from labels</h2>
                <button type="button" onClick={start} disabled={starting || running || !labels?.total} className="btn btn-primary btn-sm">
                    <RefreshCw className={`h-3.5 w-3.5 ${running ? 'animate-spin' : ''}`} /> {running ? 'Training' : 'Retrain fraud model'}
                </button>
            </div>
            <p className="text-xs text-muted-foreground">
                Trains a new XGBoost version on the dataset plus every labelled payment: analyst labels, and the customer's YES / NO where no analyst labelled it.
                The new version is tested on the same held-out days as the live one and goes live only if its PR-AUC is not lower. Takes about five minutes.
            </p>
            <div className="mt-2 divide-y divide-border">
                <Row label="Labelled payments">
                    {labels ? <>{num(labels.total)} <span className="text-muted-foreground">({num(labels.fraud)} fraud, {num(labels.genuine)} genuine)</span></> : '-'}
                </Row>
                {run && run.status !== 'idle' && (
                    <>
                        <Row label="Last run">
                            <Badge tone={RUN_STATUS[run.status]?.tone}>{RUN_STATUS[run.status]?.text ?? run.status}</Badge>{' '}
                            <span className="text-muted-foreground">started {dateTime(run.startedAt)}{run.requestedBy ? ` by ${run.requestedBy}` : ''}, {num(run.labelledPayments)} labels</span>
                        </Row>
                        {result && (
                            <>
                                <Row label="Result"><span className="font-mono">{result.version}</span>: {result.reason}</Row>
                                {fb?.previous_at_medium && (
                                    <Row label="Labelled fraud flagged">
                                        {num(fb.previous_at_medium.fraud_flagged)} of {num(fb.fraud)} before, {num(fb.new_at_medium.fraud_flagged)} after
                                        <span className="text-muted-foreground"> (the new version trained on them)</span>
                                    </Row>
                                )}
                                {fb?.previous_at_medium && (
                                    <Row label="Labelled genuine flagged">
                                        {num(fb.previous_at_medium.genuine_flagged)} of {num(fb.genuine)} before, {num(fb.new_at_medium.genuine_flagged)} after
                                    </Row>
                                )}
                            </>
                        )}
                        {run.loadError && <Row label="Load error"><span className="text-xs">{run.loadError}</span></Row>}
                    </>
                )}
            </div>
            {(running || run?.status === 'failed') && run?.log?.length > 0 && (
                <pre className="mt-3 max-h-56 overflow-auto rounded-md border border-border bg-muted p-3 font-mono text-xs leading-relaxed">{run.log.join('\n')}</pre>
            )}
        </div>
    );
}

function fixed(x, digits = 3) {
    return x === null || x === undefined ? '-' : Number(x).toFixed(digits);
}

const FEATURE_LABEL = (f) => (f === 'anomaly_score' ? 'Isolation Forest anomaly score' : FEATURE_NAMES[f] ?? f);

function XGBoostSection({ xgb }) {
    const shap = Object.entries(xgb.shapMeanAbs ?? {});
    const maxShap = Math.max(...shap.map(([, v]) => v), 0.0001);
    return (
        <>
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
                <div className="card p-5">
                    <div className="mb-2 flex items-center justify-between">
                        <h2 className="text-sm font-semibold">Fraud model</h2>
                        <Badge tone="green">Scoring live traffic</Badge>
                    </div>
                    <div className="divide-y divide-border">
                        <Row label="Model">XGBoost <span className="font-mono">{xgb.version}</span></Row>
                        <Row label="Uses">Isolation Forest <span className="font-mono">{xgb.dependsOn.isolation_forest}</span> score as an input</Row>
                        <Row label="Trained">{dateTime(xgb.trainedAt)}</Row>
                        <Row label="Training data">
                            {xgb.dataset.file}
                            {xgb.feedback && <> + {num(xgb.feedback.rows)} labelled live payments <span className="text-muted-foreground">({num(xgb.feedback.fraud)} fraud)</span></>}
                        </Row>
                        <Row label="Trees">{xgb.params.n_trees}, depth {xgb.params.max_depth}</Row>
                        <Row label="Class weight">{fixed(xgb.params.scale_pos_weight, 1)} (genuine / fraud)</Row>
                        <Row label="Medium risk from">{probability(xgb.thresholds.medium)} <span className="text-muted-foreground">({pct(xgb.thresholds.medium_fpr)} of genuine)</span></Row>
                        <Row label="High risk from">{probability(xgb.thresholds.high)} <span className="text-muted-foreground">({pct(xgb.thresholds.high_fpr)} of genuine)</span></Row>
                        <Row label="Since the service started">{num(xgb.live.scored)} scored, {num(xgb.live.risky)} medium or high</Row>
                    </div>
                </div>

                <div className="card overflow-hidden lg:col-span-2">
                    <div className="px-5 pb-1 pt-5">
                        <h2 className="text-sm font-semibold">Test days: every model compared</h2>
                        <p className="mt-1 text-xs text-muted-foreground">
                            Each model flags the same share of genuine validation payments ({pct(xgb.thresholds.medium_fpr)}); the rules flag on one high console signal.
                        </p>
                    </div>
                    <div className="overflow-x-auto">
                        <table className="data-table">
                            <thead>
                                <tr>
                                    <th>Model</th>
                                    <th className="text-right">PR-AUC</th>
                                    <th className="text-right">Recall at 5% FPR</th>
                                    <th className="text-right">Precision</th>
                                    <th className="text-right">Recall</th>
                                </tr>
                            </thead>
                            <tbody>
                                {xgb.comparison.map((r) => (
                                    <tr key={r.name} className={r.name.includes('(proposed)') ? 'font-medium' : undefined}>
                                        <td>{r.name}</td>
                                        <td className="text-right font-mono">{fixed(r.pr_auc, 4)}</td>
                                        <td className="text-right font-mono">{fixed(r.recall_at_5pct_fpr)}</td>
                                        <td className="text-right font-mono">{fixed(r.at_medium.precision)}</td>
                                        <td className="text-right font-mono">{fixed(r.at_medium.recall)}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </div>
            </div>

            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                <div className="card overflow-hidden">
                    <div className="px-5 pb-1 pt-5">
                        <h2 className="text-sm font-semibold">Fraud model recall by fraud type (test days)</h2>
                    </div>
                    <table className="data-table">
                        <thead>
                            <tr>
                                <th>Fraud type</th>
                                <th className="text-right">Fraud payments</th>
                                <th className="text-right">Caught at medium risk</th>
                            </tr>
                        </thead>
                        <tbody>
                            {Object.entries(xgb.test.per_scenario_at_medium).map(([code, row]) => (
                                <tr key={code}>
                                    <td><span className="font-mono text-xs text-muted-foreground">{code}</span> {SCENARIO_NAMES[code] ?? code}</td>
                                    <td className="text-right font-mono">{num(row.fraud)}</td>
                                    <td className="text-right font-mono">{row.fraud === 0 ? <span className="text-xs text-muted-foreground">None in the test days</span> : pct(row.recall, 0)}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>

                <div className="card p-5">
                    <h2 className="text-sm font-semibold">What drives the fraud model (SHAP)</h2>
                    <p className="mt-1 text-xs text-muted-foreground">Average size of each feature's contribution on the test days.</p>
                    <ul className="mt-3 space-y-2">
                        {shap.map(([f, v]) => (
                            <li key={f} className="text-sm">
                                <div className="flex justify-between gap-3">
                                    <span>{FEATURE_LABEL(f)}</span>
                                    <span className="font-mono text-xs text-muted-foreground">{v.toFixed(3)}</span>
                                </div>
                                <div className="mt-1 h-1.5 rounded-sm bg-muted">
                                    <div className="h-1.5 rounded-sm bg-primary" style={{ width: `${(v / maxShap) * 100}%` }} />
                                </div>
                            </li>
                        ))}
                    </ul>
                </div>
            </div>
        </>
    );
}

export default function AdminModels() {
    const [data, setData] = useState(null);
    const [loading, setLoading] = useState(true);
    const [activating, setActivating] = useState(null);

    const load = useCallback(async () => {
        setLoading(true);
        try {
            setData(await adminApi.getModels());
        } catch {
            toast.error('Could not load model information');
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        load();
    }, [load]);

    const activate = async (version) => {
        if (!window.confirm(`Make XGBoost ${version} the live fraud model? New payments will be scored with it.`)) return;
        setActivating(version);
        try {
            await adminApi.activateModel(version);
            toast.success(`XGBoost ${version} is now live`);
            await load();
        } catch (err) {
            toast.error(err.response?.data?.error || 'Could not switch the model');
        } finally {
            setActivating(null);
        }
    };

    const model = data?.activeModel;
    const xgb = data?.xgboostModel;
    const versions = [...(data?.xgboostVersions || []), ...(data?.versions || [])];
    const status = data?.mlServiceStatus;
    const test = model?.metrics?.test;
    const rules = model?.metrics?.rules_only_test;
    const split = model?.splitDays;

    return (
        <div className="space-y-4">
            <Header
                title="Models"
                description="The models that score live transactions, how they were trained, and how they did on days they never saw."
                actions={
                    <button type="button" onClick={load} className="btn btn-secondary">
                        <RefreshCw className="h-4 w-4" /> Refresh
                    </button>
                }
            />

            {loading ? (
                <div className="flex h-64 items-center justify-center text-sm text-muted-foreground">Loading models</div>
            ) : !model ? (
                <div className="card p-5 text-sm">
                    <div className="mb-2 flex items-center justify-between">
                        <h2 className="font-semibold">Isolation Forest</h2>
                        <Badge tone="amber">{status === 'unreachable' ? 'ML service unreachable' : 'No model loaded'}</Badge>
                    </div>
                    <p className="text-muted-foreground">
                        {status === 'unreachable'
                            ? 'The ML service did not answer. Start it and refresh this page.'
                            : 'The ML service is running but has no trained model. Train one with scripts/train_isolation_forest.py in the ML service.'}
                    </p>
                </div>
            ) : (
                <>
                    {xgb ? (
                        <XGBoostSection xgb={xgb} />
                    ) : (
                        <div className="card p-5 text-sm text-muted-foreground">
                            No XGBoost model is loaded, so payments get an anomaly score only. Train one with scripts/train_xgboost.py in the ML service.
                        </div>
                    )}

                    <RetrainSection onModelChanged={load} />

                    <AgentSection agent={data?.investigationAgent} />

                    <h2 className="pt-2 text-sm font-semibold">Anomaly model (Isolation Forest)</h2>
                    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                        <div className="card p-5">
                            <div className="mb-2 flex items-center justify-between">
                                <h2 className="text-sm font-semibold">Active anomaly model</h2>
                                <Badge tone={status === 'healthy' ? 'green' : 'amber'}>{status === 'healthy' ? 'Scoring live traffic' : 'Not scoring'}</Badge>
                            </div>
                            <div className="divide-y divide-border">
                                <Row label="Model">Isolation Forest <span className="font-mono">{model.version}</span></Row>
                                <Row label="Trained">{dateTime(model.trainedAt)}</Row>
                                <Row label="Training data">{model.dataset.file}, {num(model.dataset.rows)} payments</Row>
                                <Row label="Fitted on">{num(model.trainRowsGenuine)} genuine payments only</Row>
                                {split && (
                                    <Row label="Split (January 2024)">
                                        Train days {split.train[0]} to {split.train[1]}, validation {split.validation[0]} to {split.validation[1]}, test {split.test[0]} to {split.test[1]}
                                    </Row>
                                )}
                                <Row label="Flagged Medium at">
                                    score {fixed(model.thresholds.medium, 4)} <span className="text-muted-foreground">({pct(model.thresholds.medium_fpr)} of genuine payments)</span>
                                </Row>
                                <Row label="Flagged High at">
                                    score {fixed(model.thresholds.high, 4)} <span className="text-muted-foreground">({pct(model.thresholds.high_fpr)} of genuine payments)</span>
                                </Row>
                                <Row label="Since the service started">
                                    {num(model.live.scored)} scored, {num(model.live.flagged)} flagged
                                </Row>
                            </div>
                        </div>

                        <div className="card overflow-hidden">
                            <div className="px-5 pb-1 pt-5">
                                <h2 className="text-sm font-semibold">Test days</h2>
                                <p className="mt-1 text-xs text-muted-foreground">
                                    {num(test.rows)} payments, {num(test.fraud)} of them fraud ({pct(test.fraud_rate, 2)}). PR-AUC is the main measure because fraud is rare.
                                    Precision and recall are at the flag cut-off.
                                </p>
                            </div>
                            <table className="data-table">
                                <thead>
                                    <tr>
                                        <th>Method</th>
                                        <th className="text-right">PR-AUC</th>
                                        <th className="text-right">Recall at 5% FPR</th>
                                        <th className="text-right">Precision</th>
                                        <th className="text-right">Recall</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {rules && (
                                        <tr>
                                            <td>Rules only (console signals)</td>
                                            <td className="text-right font-mono">{fixed(rules.pr_auc, 4)}</td>
                                            <td className="text-right font-mono">{fixed(rules.recall_at_5pct_fpr)}</td>
                                            <td className="text-right font-mono">{fixed(rules.at_flag.precision)}</td>
                                            <td className="text-right font-mono">{fixed(rules.at_flag.recall)}</td>
                                        </tr>
                                    )}
                                    <tr>
                                        <td>Isolation Forest {model.version}</td>
                                        <td className="text-right font-mono">{fixed(test.pr_auc, 4)}</td>
                                        <td className="text-right font-mono">{fixed(test.recall_at_5pct_fpr)}</td>
                                        <td className="text-right font-mono">{fixed(test.at_medium.precision)}</td>
                                        <td className="text-right font-mono">{fixed(test.at_medium.recall)}</td>
                                    </tr>
                                </tbody>
                            </table>
                        </div>
                    </div>

                    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                        <div className="card overflow-hidden">
                            <div className="px-5 pb-1 pt-5">
                                <h2 className="text-sm font-semibold">Recall by fraud type (test days)</h2>
                            </div>
                            <table className="data-table">
                                <thead>
                                    <tr>
                                        <th>Fraud type</th>
                                        <th className="text-right">Fraud payments</th>
                                        <th className="text-right">Isolation Forest</th>
                                        <th className="text-right">Rules only</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {Object.entries(test.per_scenario_at_medium).map(([code, row]) => (
                                        <tr key={code}>
                                            <td>
                                                <span className="font-mono text-xs text-muted-foreground">{code}</span> {SCENARIO_NAMES[code] ?? code}
                                            </td>
                                            <td className="text-right font-mono">{num(row.fraud)}</td>
                                            {row.fraud === 0 ? (
                                                <td colSpan={2} className="text-right text-xs text-muted-foreground">None in the test days</td>
                                            ) : (
                                                <>
                                                    <td className="text-right font-mono">{pct(row.recall, 0)}</td>
                                                    <td className="text-right font-mono">{pct(rules?.per_scenario_at_flag?.[code]?.recall, 0)}</td>
                                                </>
                                            )}
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>

                        <div className="card p-5">
                            <h2 className="text-sm font-semibold">Features ({model.features.length})</h2>
                            <p className="mt-1 text-xs text-muted-foreground">
                                Computed by ingestion for each payment from the customer's earlier payments. Training replays the dataset the same way.
                            </p>
                            <ul className="mt-3 grid grid-cols-1 gap-x-4 gap-y-1.5 text-sm sm:grid-cols-2">
                                {model.features.map((f) => (
                                    <li key={f}>{FEATURE_NAMES[f] ?? f}</li>
                                ))}
                            </ul>
                        </div>
                    </div>

                    <div className="card overflow-hidden">
                        <div className="px-5 pb-1 pt-5">
                            <h2 className="text-sm font-semibold">Saved versions</h2>
                            <p className="mt-1 text-xs text-muted-foreground">
                                Each training run is saved as a new version with its settings, results and (for retrained versions) the labels it used.
                                XGBoost versions can be made live here, for example to roll back a retrained one. Isolation Forest versions are trained offline with scripts/train_isolation_forest.py.
                            </p>
                        </div>
                        <table className="data-table">
                            <thead>
                                <tr>
                                    <th>Model</th>
                                    <th>Version</th>
                                    <th>Trained</th>
                                    <th className="text-right">Features</th>
                                    <th className="text-right">Test PR-AUC</th>
                                    <th className="text-right">Recall at 5% FPR</th>
                                    <th className="text-right">Labels used</th>
                                    <th><span className="sr-only">Actions</span></th>
                                </tr>
                            </thead>
                            <tbody>
                                {versions.map((v) => (
                                    <tr key={`${v.family}-${v.version}`}>
                                        <td>{v.family === 'xgboost' ? 'XGBoost' : 'Isolation Forest'}</td>
                                        <td>
                                            <span className="font-mono text-xs">{v.version}</span>
                                            {v.isLoaded && <Badge tone="green" className="ml-2">Live</Badge>}
                                            {v.isActive && !v.isLoaded && <Badge tone="amber" className="ml-2">Active after restart</Badge>}
                                        </td>
                                        <td className="text-xs text-muted-foreground">{dateTime(v.trainedAt)}</td>
                                        <td className="text-right font-mono">{v.features}</td>
                                        <td className="text-right font-mono">{fixed(v.testPrAuc, 4)}</td>
                                        <td className="text-right font-mono">{fixed(v.testRecallAt5pctFpr)}</td>
                                        <td className="text-right font-mono">{v.feedbackRows ? num(v.feedbackRows) : '-'}</td>
                                        <td className="text-right">
                                            {v.family === 'xgboost' && !v.isLoaded && (
                                                <button type="button" onClick={() => activate(v.version)} disabled={activating !== null} className="btn btn-ghost btn-sm">
                                                    Make live
                                                </button>
                                            )}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </>
            )}
        </div>
    );
}
