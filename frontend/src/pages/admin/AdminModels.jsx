import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import { adminApi } from '../../api-integration/admin';
import { Header } from '../../components/layout/Header';
import { Badge } from '../../components/common/Badges';
import { dateTime } from '../../lib/format';

const MODEL_NAMES = { isolation_forest: 'Isolation Forest' };

function Row({ label, children }) {
    return (
        <div className="flex items-center justify-between gap-4 py-2.5 text-sm">
            <span className="text-muted-foreground">{label}</span>
            <span>{children}</span>
        </div>
    );
}

const notRecorded = <span className="text-muted-foreground">Not recorded</span>;

export default function AdminModels() {
    const [modelData, setModelData] = useState(null);
    const [loading, setLoading] = useState(true);
    const [training, setTraining] = useState(false);

    const loadModels = async () => {
        setLoading(true);
        try {
            setModelData(await adminApi.getModels());
        } catch {
            toast.error('Could not load model information');
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        loadModels();
    }, []);

    const handleRetrain = async () => {
        setTraining(true);
        try {
            const result = await adminApi.retrainModel('isolation_forest');
            toast.success(result.message || 'Retraining started');
            setTimeout(loadModels, 2000);
        } catch {
            toast.error('Could not start retraining');
        } finally {
            setTraining(false);
        }
    };

    const active = modelData?.activeModel;
    const history = modelData?.history || [];
    const mlOnline = modelData?.mlServiceStatus === 'healthy';

    return (
        <div className="space-y-4">
            <Header
                title="Models"
                description="The model that scores live transactions, and its training history."
                actions={
                    <button type="button" onClick={loadModels} className="btn btn-secondary">
                        <RefreshCw className="h-4 w-4" /> Refresh
                    </button>
                }
            />

            {loading ? (
                <div className="flex h-64 items-center justify-center text-sm text-muted-foreground">Loading models</div>
            ) : (
                <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                    <div className="card p-5">
                        <div className="mb-2 flex items-center justify-between">
                            <h2 className="text-sm font-semibold">{MODEL_NAMES[active?.type] ?? active?.type ?? 'Model'}</h2>
                            <Badge tone={mlOnline ? 'green' : 'amber'}>{mlOnline ? 'ML service online' : 'ML service unreachable'}</Badge>
                        </div>
                        <div className="divide-y divide-border">
                            <Row label="Status">{active?.status === 'ACTIVE' ? 'Active' : active?.status === 'INACTIVE' ? 'Inactive' : 'Unknown'}</Row>
                            <Row label="Version">{active?.version ? <span className="font-mono">{active.version}</span> : notRecorded}</Row>
                            <Row label="Loaded in ML service">{active?.isLoaded === undefined ? notRecorded : active.isLoaded ? 'Yes' : 'No'}</Row>
                            <Row label="Last trained">{active?.lastTrained ? dateTime(active.lastTrained) : notRecorded}</Row>
                            <Row label="Recorded score">{active?.accuracy != null ? `${(active.accuracy * 100).toFixed(1)}%` : notRecorded}</Row>
                        </div>
                        <div className="mt-4 flex items-center justify-between gap-3 border-t border-border pt-4">
                            <p className="text-xs text-muted-foreground">Retraining runs in the ML service and replaces the active model when it finishes.</p>
                            <button type="button" onClick={handleRetrain} disabled={training} className="btn btn-primary shrink-0">
                                {training ? 'Starting' : 'Retrain'}
                            </button>
                        </div>
                    </div>

                    <div className="card overflow-hidden">
                        <div className="px-5 pb-3 pt-5">
                            <h2 className="text-sm font-semibold">Training history</h2>
                        </div>
                        {history.length === 0 ? (
                            <p className="px-5 pb-5 text-sm text-muted-foreground">No saved training runs yet.</p>
                        ) : (
                            <table className="data-table">
                                <thead>
                                    <tr>
                                        <th>Model</th>
                                        <th>Version</th>
                                        <th>Trained</th>
                                        <th className="text-right">Score</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {history.map((m) => (
                                        <tr key={m.id}>
                                            <td>
                                                {MODEL_NAMES[m.type] ?? m.type}
                                                {m.isActive && <Badge tone="green" className="ml-2">Active</Badge>}
                                            </td>
                                            <td className="font-mono text-xs">{m.version}</td>
                                            <td className="text-xs text-muted-foreground">{dateTime(m.trainedAt)}</td>
                                            <td className="text-right font-mono">{m.accuracy != null ? `${(m.accuracy * 100).toFixed(1)}%` : '-'}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        )}
                    </div>
                </div>
            )}
        </div>
    );
}
