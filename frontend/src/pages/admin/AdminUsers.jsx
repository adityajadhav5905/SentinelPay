import { useEffect, useState } from 'react';
import { adminApi } from '../../api-integration/admin';
import { authApi } from '../../api-integration/auth';
import { Search, UserPlus, X } from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { toast } from 'sonner';
import { Header } from '../../components/layout/Header';
import { Badge } from '../../components/common/Badges';

export default function AdminUsers() {
    const [users, setUsers] = useState([]);
    const [loading, setLoading] = useState(true);
    const [search, setSearch] = useState('');
    const [page, setPage] = useState(1);
    const [totalPages, setTotalPages] = useState(1);
    const { user: currentUser } = useAuth(); // To prevent banning self
    const [showCreate, setShowCreate] = useState(false);
    const [creating, setCreating] = useState(false);
    const [newStaff, setNewStaff] = useState({ name: '', email: '', password: '', role: 'ANALYST' });

    const handleCreateStaff = async (e) => {
        e.preventDefault();
        setCreating(true);
        try {
            await adminApi.createUser(newStaff);
            toast.success(`Staff account created for ${newStaff.email}`);
            setNewStaff({ name: '', email: '', password: '', role: 'ANALYST' });
            setShowCreate(false);
            loadUsers();
        } catch (error) {
            toast.error(error.response?.data?.error || 'Could not create the account');
        } finally {
            setCreating(false);
        }
    };

    useEffect(() => {
        loadUsers();
    }, [search, page]); // Debounce omitted for brevity, but ideal

    const loadUsers = async () => {
        try {
            setLoading(true);
            const result = await adminApi.getUsers({ search, limit: 15, page });
            setUsers(result.data);
            setTotalPages(result.meta?.totalPages || 1);
        } catch {
            toast.error('Could not load staff accounts');
        } finally {
            setLoading(false);
        }
    };

    const handleRoleChange = async (userId, newRole) => {
        try {
            await adminApi.updateUserRole(userId, newRole);
            setUsers(users.map(u => u.id === userId ? { ...u, role: newRole } : u));
            toast.success(newRole === 'ADMIN' ? 'Account is now an admin' : 'Account is now an analyst');
        } catch (error) {
            const errorMsg = error.response?.data?.error || 'Could not change the role';
            toast.error(errorMsg);
        }
    };

    const handleStatusChange = async (userId, currentStatus) => {
        const newStatus = currentStatus === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE';
        if (currentStatus === 'ACTIVE' && !window.confirm('Suspend this account? The person will not be able to sign in.')) return;

        try {
            await adminApi.updateUserStatus(userId, newStatus);
            setUsers(users.map(u => u.id === userId ? { ...u, accountStatus: newStatus } : u));
            toast.success(newStatus === 'ACTIVE' ? 'Account reactivated' : 'Account suspended');
        } catch (error) {
            const errorMsg = error.response?.data?.error || 'Could not change the account status';
            toast.error(errorMsg);
        }
    };

    const handleForceReset = async (userId, userEmail) => {
        if (!window.confirm(`Require ${userEmail} to set a new password at their next sign-in?`)) return;
        try {
            await adminApi.forcePasswordReset(userId, true);
            toast.success('Password reset required at next sign-in');
        } catch (error) {
            const errorMsg = error.response?.data?.error || 'Could not require a password reset';
            toast.error(errorMsg);
        }
    };

    const handleImpersonate = async (userId, userEmail) => {
        if (!window.confirm(`Sign in as ${userEmail}? You will see the console exactly as they do, and you will need to sign in again as yourself afterwards.`)) return;
        try {
            const result = await authApi.impersonateUser(userId);
            toast.success(`Signed in as ${userEmail}`);
            // Set the new token and redirect home to assume their identity
            localStorage.setItem('sentinelpay_token', result.token);
            window.location.href = '/dashboard';
        } catch (error) {
            const errorMsg = error.response?.data?.error || 'Could not sign in as this account';
            toast.error(errorMsg);
        }
    };

    const isActive = (u) => u.accountStatus === 'ACTIVE' || !u.accountStatus;

    return (
        <div className="space-y-4">
            <Header
                title="Staff"
                description="Bank staff who can sign in to the console. Only admins can see this page."
                actions={
                    <button type="button" onClick={() => setShowCreate((v) => !v)} className={showCreate ? 'btn btn-secondary' : 'btn btn-primary'}>
                        {showCreate ? <X className="h-4 w-4" /> : <UserPlus className="h-4 w-4" />}
                        {showCreate ? 'Cancel' : 'Add staff'}
                    </button>
                }
            />

            {showCreate && (
                <form onSubmit={handleCreateStaff} className="card p-5">
                    <h2 className="mb-1 text-sm font-semibold">New staff account</h2>
                    <p className="mb-4 text-xs text-muted-foreground">Share the temporary password with the person directly. They can change it with "Forgot password" on the sign-in page.</p>
                    <div className="grid grid-cols-1 items-end gap-3 md:grid-cols-5">
                        <div>
                            <label htmlFor="staff-name" className="field-label">Full name</label>
                            <input id="staff-name" required className="input" value={newStaff.name} onChange={(e) => setNewStaff({ ...newStaff, name: e.target.value })} />
                        </div>
                        <div>
                            <label htmlFor="staff-email" className="field-label">Email</label>
                            <input id="staff-email" required type="email" className="input" value={newStaff.email} onChange={(e) => setNewStaff({ ...newStaff, email: e.target.value })} />
                        </div>
                        <div>
                            <label htmlFor="staff-password" className="field-label">Temporary password, 8+ characters</label>
                            <input id="staff-password" required type="password" minLength={8} autoComplete="new-password" className="input" value={newStaff.password} onChange={(e) => setNewStaff({ ...newStaff, password: e.target.value })} />
                        </div>
                        <div>
                            <label htmlFor="staff-role" className="field-label">Role</label>
                            <select id="staff-role" className="input" value={newStaff.role} onChange={(e) => setNewStaff({ ...newStaff, role: e.target.value })}>
                                <option value="ANALYST">Analyst</option>
                                <option value="ADMIN">Admin</option>
                            </select>
                        </div>
                        <button type="submit" disabled={creating} className="btn btn-primary">
                            {creating ? 'Creating' : 'Create account'}
                        </button>
                    </div>
                </form>
            )}

            <div className="relative max-w-sm">
                <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <input
                    type="text"
                    placeholder="Search by name or email"
                    aria-label="Search staff"
                    className="input pl-9"
                    value={search}
                    onChange={(e) => {
                        setSearch(e.target.value);
                        setPage(1);
                    }}
                />
            </div>

            <div className="card overflow-hidden">
                <div className="overflow-x-auto">
                    <table className="data-table">
                        <thead>
                            <tr>
                                <th>Name</th>
                                <th>Status</th>
                                <th>Role</th>
                                <th className="text-right">Actions</th>
                            </tr>
                        </thead>
                        <tbody>
                            {loading ? (
                                <tr><td colSpan={4} className="p-8 text-center text-muted-foreground">Loading</td></tr>
                            ) : users.length === 0 ? (
                                <tr><td colSpan={4} className="p-8 text-center text-muted-foreground">No staff accounts match.</td></tr>
                            ) : users.map((u) => {
                                const self = u.id === currentUser?.id;
                                return (
                                    <tr key={u.id}>
                                        <td>
                                            <div className="font-medium">{u.name || 'No name'}{self && <span className="ml-2 text-xs font-normal text-muted-foreground">(you)</span>}</div>
                                            <div className="text-xs text-muted-foreground">{u.email}</div>
                                        </td>
                                        <td>
                                            <Badge tone={isActive(u) ? 'green' : u.accountStatus === 'SUSPENDED' ? 'amber' : 'red'}>
                                                {isActive(u) ? 'Active' : u.accountStatus === 'SUSPENDED' ? 'Suspended' : u.accountStatus}
                                            </Badge>
                                        </td>
                                        <td>{u.role === 'ADMIN' ? 'Admin' : 'Analyst'}</td>
                                        <td>
                                            <div className="flex flex-wrap justify-end gap-1.5">
                                                {!self && (
                                                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => handleStatusChange(u.id, u.accountStatus || 'ACTIVE')}>
                                                        {isActive(u) ? 'Suspend' : 'Reactivate'}
                                                    </button>
                                                )}
                                                <button type="button" className="btn btn-secondary btn-sm" onClick={() => handleForceReset(u.id, u.email)}>
                                                    Require password reset
                                                </button>
                                                {u.role !== 'ADMIN' && (
                                                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => handleImpersonate(u.id, u.email)}>
                                                        Sign in as
                                                    </button>
                                                )}
                                                {u.role !== 'ADMIN' && (
                                                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => handleRoleChange(u.id, 'ADMIN')}>
                                                        Make admin
                                                    </button>
                                                )}
                                                {u.role === 'ADMIN' && !self && (
                                                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => handleRoleChange(u.id, 'ANALYST')}>
                                                        Make analyst
                                                    </button>
                                                )}
                                            </div>
                                        </td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>

                {totalPages > 1 && (
                    <div className="flex items-center justify-between border-t border-border px-4 py-3 text-sm text-muted-foreground">
                        <span>Page {page} of {totalPages}</span>
                        <div className="flex gap-2">
                            <button type="button" onClick={() => setPage((p) => Math.max(1, p - 1))} disabled={page === 1} className="btn btn-secondary btn-sm">Previous</button>
                            <button type="button" onClick={() => setPage((p) => Math.min(totalPages, p + 1))} disabled={page === totalPages} className="btn btn-secondary btn-sm">Next</button>
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
}
