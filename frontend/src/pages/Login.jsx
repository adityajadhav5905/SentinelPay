import React, { useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { Link, useNavigate, useLocation } from 'react-router-dom';
import { AlertCircle, ArrowLeft } from 'lucide-react';
import { authApi } from '../api-integration/auth';

const Login = () => {
    const [view, setView] = useState('login'); // 'login', 'forgot-password', 'reset-password'
    const [formData, setFormData] = useState({ email: '', password: '', otp: '', newPassword: '' });
    const [error, setError] = useState('');
    const [successMsg, setSuccessMsg] = useState('');
    const [loading, setLoading] = useState(false);

    const { login } = useAuth();
    const navigate = useNavigate();
    const location = useLocation();

    // Check for errors from URL (e.g. from Google Auth redirect failure)
    React.useEffect(() => {
        const params = new URLSearchParams(location.search);
        const urlError = params.get('error');
        if (urlError) {
            const messages = {
                GoogleAuthFailed: 'Google sign-in failed. Try again or use your email and password.',
                NoStaffAccount: 'No staff account exists for this Google email. Ask your bank admin to create one.',
                AccountSuspended: 'Your account is suspended. Contact your bank admin.',
            };
            setError(messages[urlError] || urlError);
        }
    }, [location]);

    const handleChange = (e) => {
        setFormData({ ...formData, [e.target.name]: e.target.value });
    };

    // Development only: one-click sign-in with the seeded admin account.
    const signInAsSeededAdmin = async () => {
        const email = 'admin@sentinelpay.io';
        const password = 'Admin@123456';
        setFormData(prev => ({ ...prev, email, password }));
        setError('');
        setSuccessMsg('');
        setLoading(true);
        try {
            await login(email, password);
            navigate('/dashboard');
        } catch (err) {
            setError(err.response?.data?.error || 'Sign-in failed. Check the email and password.');
        } finally {
            setLoading(false);
        }
    };

    const handleSubmit = async (e) => {
        e.preventDefault();
        setError('');
        setSuccessMsg('');
        setLoading(true);

        try {
            if (view === 'login') {
                await login(formData.email, formData.password);
                navigate('/dashboard');
            } else if (view === 'forgot-password') {
                const res = await authApi.forgotPassword(formData.email);
                setSuccessMsg(res.message || 'Reset code sent to your email.');
                setView('reset-password');
            } else if (view === 'reset-password') {
                const res = await authApi.resetPassword(formData.email, formData.otp, formData.newPassword);
                setSuccessMsg(res.message || 'Password changed. Sign in with your new password.');
                setView('login');
                setFormData({ ...formData, password: '', newPassword: '', otp: '' });
            }
        } catch (err) {
            setError(err.response?.data?.error || 'Something went wrong. Try again.');
            if (err.response?.data?.forceReset) {
                setSuccessMsg('An admin has asked you to set a new password. Enter the code sent to your email.');
                setView('reset-password');
                setFormData(prev => ({ ...prev, password: '' }));
            }
        } finally {
            setLoading(false);
        }
    };

    const handleGoogleLogin = () => {
        window.location.href = `${import.meta.env.VITE_API_URL_AUTH || 'http://localhost:3005'}/auth/google`;
    };

    const goTo = (next) => {
        setView(next);
        setError('');
        setSuccessMsg('');
    };

    const titles = {
        'login': ['Sign in', 'Use your bank staff account.'],
        'forgot-password': ['Reset your password', 'We will email you a 6-digit code.'],
        'reset-password': ['Set a new password', 'Enter the code from your email and choose a new password.'],
    };

    return (
        <div className="flex min-h-screen flex-col bg-background text-foreground">
            <div className="flex flex-1 items-center justify-center px-4 py-12">
                <div className="w-full max-w-sm">
                    <div className="mb-6 flex items-center gap-2.5">
                        <img src="/sentinelpay-logo.svg" alt="" className="h-8 w-8" />
                        <span className="text-lg font-semibold tracking-tight">SentinelPay</span>
                    </div>

                    <div className="card p-6">
                        <h1 className="text-lg font-semibold">{titles[view][0]}</h1>
                        <p className="mt-1 text-sm text-muted-foreground">{titles[view][1]}</p>

                        {error && (
                            <div role="alert" className="mt-4 flex items-start gap-2 rounded-md border border-red-600/25 bg-red-600/10 px-3 py-2 text-sm text-red-700 dark:text-red-400">
                                <AlertCircle className="mt-0.5 h-4 w-4 flex-shrink-0" />
                                <span>{error}</span>
                            </div>
                        )}
                        {successMsg && (
                            <div role="status" className="mt-4 rounded-md border border-emerald-600/25 bg-emerald-600/10 px-3 py-2 text-sm text-emerald-700 dark:text-emerald-400">
                                {successMsg}
                            </div>
                        )}

                        <form className="mt-5 space-y-4" onSubmit={handleSubmit}>
                            {(view === 'login' || view === 'forgot-password') && (
                                <div>
                                    <label htmlFor="email" className="field-label">Email</label>
                                    <input id="email" name="email" type="email" autoComplete="email" required className="input" value={formData.email} onChange={handleChange} />
                                </div>
                            )}

                            {view === 'login' && (
                                <div>
                                    <div className="mb-1 flex items-center justify-between">
                                        <label htmlFor="password" className="field-label mb-0">Password</label>
                                        <button type="button" onClick={() => goTo('forgot-password')} className="text-xs text-primary hover:underline">
                                            Forgot password?
                                        </button>
                                    </div>
                                    <input id="password" name="password" type="password" autoComplete="current-password" required className="input" value={formData.password} onChange={handleChange} />
                                </div>
                            )}

                            {view === 'reset-password' && (
                                <>
                                    <div>
                                        <label htmlFor="otp" className="field-label">6-digit code</label>
                                        <input id="otp" name="otp" type="text" inputMode="numeric" autoComplete="one-time-code" required maxLength={6} className="input font-mono tracking-widest" value={formData.otp} onChange={handleChange} />
                                    </div>
                                    <div>
                                        <label htmlFor="newPassword" className="field-label">New password</label>
                                        <input id="newPassword" name="newPassword" type="password" autoComplete="new-password" required className="input" value={formData.newPassword} onChange={handleChange} />
                                    </div>
                                </>
                            )}

                            <button type="submit" disabled={loading} className="btn btn-primary w-full">
                                {loading ? 'Please wait' : view === 'login' ? 'Sign in' : view === 'forgot-password' ? 'Send code' : 'Change password'}
                            </button>

                            {view === 'login' ? (
                                <button type="button" onClick={handleGoogleLogin} className="btn btn-secondary w-full">
                                    <svg className="h-4 w-4" aria-hidden="true" viewBox="0 0 24 24">
                                        <path fill="#4285F4" d="M23.5 12.3c0-.8-.1-1.6-.2-2.3H12v4.4h6.5a5.6 5.6 0 0 1-2.4 3.6v3h3.9c2.2-2.1 3.5-5.1 3.5-8.7Z" />
                                        <path fill="#34A853" d="M12 24c3.2 0 6-1.1 8-2.9l-3.9-3c-1.1.7-2.5 1.2-4.1 1.2-3.1 0-5.8-2.1-6.7-5H1.3v3.1A12 12 0 0 0 12 24Z" />
                                        <path fill="#FBBC05" d="M5.3 14.3a7.2 7.2 0 0 1 0-4.6V6.6h-4a12 12 0 0 0 0 10.8l4-3.1Z" />
                                        <path fill="#EA4335" d="M12 4.8c1.8 0 3.3.6 4.6 1.8l3.4-3.4A12 12 0 0 0 1.3 6.6l4 3.1c.9-2.8 3.6-4.9 6.7-4.9Z" />
                                    </svg>
                                    Sign in with Google
                                </button>
                            ) : (
                                <button type="button" onClick={() => goTo('login')} className="btn btn-ghost w-full">
                                    <ArrowLeft className="h-4 w-4" /> Back to sign in
                                </button>
                            )}
                        </form>
                    </div>

                    <p className="mt-4 text-xs text-muted-foreground">
                        Accounts are created by your bank's SentinelPay admin. There is no public sign-up.
                    </p>

                    {import.meta.env.DEV && view === 'login' && (
                        <div className="mt-4 rounded-md border border-dashed border-border p-3 text-xs text-muted-foreground">
                            <div className="mb-2">Development build: sign in with the seeded admin account (admin@sentinelpay.io).</div>
                            <button type="button" onClick={signInAsSeededAdmin} disabled={loading} className="btn btn-secondary btn-sm">
                                Sign in as seeded admin
                            </button>
                        </div>
                    )}
                </div>
            </div>

            <footer className="flex justify-center gap-4 px-4 py-4 text-xs text-muted-foreground">
                <Link to="/privacy" className="hover:text-foreground">Privacy policy</Link>
                <Link to="/terms" className="hover:text-foreground">Terms and conditions</Link>
            </footer>
        </div>
    );
};

export default Login;
