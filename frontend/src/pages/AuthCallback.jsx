import { useEffect, useState } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { authApi } from '../api-integration/auth';

const AuthCallback = () => {
    const { loginWithToken, user, loading } = useAuth();
    const navigate = useNavigate();
    const location = useLocation();
    const [needsPhone, setNeedsPhone] = useState(false);
    const [phone, setPhone] = useState('');
    const [error, setError] = useState('');
    const [submitLoading, setSubmitLoading] = useState(false);
    const [tokenProcessed, setTokenProcessed] = useState(false);

    // Step 1: Process the token from URL
    useEffect(() => {
        if (tokenProcessed) return;

        const params = new URLSearchParams(location.search);
        const token = params.get('token');
        const err = params.get('error');

        if (token) {
            loginWithToken(token);
            setTokenProcessed(true);
        } else if (err) {
            navigate(`/login?error=${err}`, { replace: true });
        } else {
            navigate('/login', { replace: true });
        }
    }, [location, loginWithToken, navigate, tokenProcessed]);

    // Step 2: Once user is loaded, check if phone exists
    useEffect(() => {
        if (!tokenProcessed || loading) return;

        if (user && !user.phone) {
            setNeedsPhone(true);
        } else if (user && user.phone) {
            navigate('/dashboard', { replace: true });
        }
    }, [user, loading, tokenProcessed, navigate]);

    const handlePhoneSubmit = async (e) => {
        e.preventDefault();
        if (!phone) {
            setError('Enter a phone number, or skip this step.');
            return;
        }
        setSubmitLoading(true);
        setError('');
        try {
            await authApi.updatePhone(phone);
            navigate('/dashboard', { replace: true });
        } catch (err) {
            console.error('Failed to update phone:', err);
            setError('Could not save the phone number. Try again.');
            setSubmitLoading(false);
        }
    };

    // Optional: ask for a phone number for SMS and call alerts
    if (needsPhone) {
        return (
            <div className="flex min-h-screen items-center justify-center bg-background px-4 text-foreground">
                <div className="card w-full max-w-sm p-6">
                    <h1 className="text-lg font-semibold">Add a phone number</h1>
                    <p className="mt-1 text-sm text-muted-foreground">
                        Used only for SMS and call alerts about flagged transactions. You can add it later in Settings.
                    </p>
                    <form onSubmit={handlePhoneSubmit} className="mt-5 space-y-4">
                        <div>
                            <label htmlFor="phone" className="field-label">Phone number with country code</label>
                            <input
                                type="tel"
                                id="phone"
                                value={phone}
                                onChange={(e) => setPhone(e.target.value)}
                                placeholder="+919876543210"
                                className="input font-mono"
                                autoFocus
                            />
                        </div>
                        {error && <p role="alert" className="text-sm text-red-700 dark:text-red-400">{error}</p>}
                        <div className="flex gap-2">
                            <button type="submit" disabled={submitLoading} className="btn btn-primary flex-1">
                                {submitLoading ? 'Saving' : 'Save and continue'}
                            </button>
                            <button type="button" onClick={() => navigate('/dashboard', { replace: true })} className="btn btn-secondary">
                                Skip
                            </button>
                        </div>
                    </form>
                </div>
            </div>
        );
    }

    return (
        <div className="flex min-h-screen items-center justify-center bg-background text-sm text-muted-foreground">
            Signing you in
        </div>
    );
};

export default AuthCallback;
