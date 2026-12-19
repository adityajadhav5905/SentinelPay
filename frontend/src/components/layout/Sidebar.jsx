import { Link, useLocation } from 'react-router-dom';
import {
  LayoutDashboard, ArrowLeftRight, Users, Settings, LogOut, Menu, X,
  BarChart3, Gauge, UserCog, Cpu,
} from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { cn } from '../../lib/utils';
import { useState, useEffect } from 'react';

const mainNav = [
  { icon: LayoutDashboard, label: 'Dashboard', path: '/dashboard' },
  { icon: ArrowLeftRight, label: 'Transactions', path: '/transactions' },
  { icon: Users, label: 'Customers', path: '/customers' },
  { icon: Settings, label: 'Settings', path: '/settings' },
];

const adminNav = [
  { icon: BarChart3, label: 'Overview', path: '/admin/dashboard' },
  { icon: Gauge, label: 'Model evaluation', path: '/admin/evaluation' },
  { icon: UserCog, label: 'Staff', path: '/admin/users' },
  { icon: Cpu, label: 'Models', path: '/admin/models' },
];

function NavLink({ item, active, onNavigate }) {
  const Icon = item.icon;
  return (
    <Link
      to={item.path}
      onClick={onNavigate}
      className={cn(
        'flex items-center gap-3 rounded-md px-3 py-2 text-sm transition-colors',
        active
          ? 'bg-muted font-medium text-foreground'
          : 'text-muted-foreground hover:bg-muted hover:text-foreground'
      )}
    >
      <Icon className={cn('h-4 w-4', active ? 'text-primary' : '')} />
      {item.label}
    </Link>
  );
}

export function Sidebar() {
  const location = useLocation();
  const { logout, user } = useAuth();
  const isAdmin = user?.role === 'ADMIN';
  const [mobileOpen, setMobileOpen] = useState(false);
  const [confirmLogout, setConfirmLogout] = useState(false);

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') {
        setMobileOpen(false);
        setConfirmLogout(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const isActive = (path) => location.pathname === path || location.pathname.startsWith(path + '/');

  const content = (
    <div className="flex h-full flex-col">
      <Link to="/dashboard" onClick={() => setMobileOpen(false)} className="flex items-center gap-2.5 px-5 py-5">
        <img src="/sentinelpay-logo.svg" alt="" className="h-7 w-7" />
        <span className="text-base font-semibold tracking-tight">SentinelPay</span>
      </Link>

      <nav className="flex-1 space-y-0.5 overflow-y-auto px-3">
        {mainNav.map((item) => (
          <NavLink key={item.path} item={item} active={isActive(item.path)} onNavigate={() => setMobileOpen(false)} />
        ))}

        {isAdmin && (
          <>
            <div className="px-3 pb-1 pt-5 text-xs font-medium text-muted-foreground">Administration</div>
            {adminNav.map((item) => (
              <NavLink key={item.path} item={item} active={isActive(item.path)} onNavigate={() => setMobileOpen(false)} />
            ))}
          </>
        )}
      </nav>

      <div className="border-t border-border p-3">
        <div className="px-3 pb-2">
          <div className="truncate text-sm font-medium">{user?.name || user?.email}</div>
          <div className="truncate text-xs text-muted-foreground">
            {user?.email} · {user?.role === 'ADMIN' ? 'Admin' : 'Analyst'}
          </div>
        </div>
        <button
          type="button"
          onClick={() => setConfirmLogout(true)}
          className="flex w-full items-center gap-3 rounded-md px-3 py-2 text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <LogOut className="h-4 w-4" />
          Sign out
        </button>
      </div>
    </div>
  );

  return (
    <>
      <button
        type="button"
        onClick={() => setMobileOpen(true)}
        className="btn btn-secondary fixed left-4 top-4 z-40 px-2.5 md:hidden"
        aria-label="Open menu"
      >
        <Menu className="h-4 w-4" />
      </button>

      <aside className="fixed left-0 top-0 z-30 hidden h-screen w-60 border-r border-border bg-card md:block">
        {content}
      </aside>

      {mobileOpen && (
        <>
          <div className="fixed inset-0 z-50 bg-black/50 md:hidden" onClick={() => setMobileOpen(false)} />
          <aside className="fixed left-0 top-0 z-50 h-screen w-64 border-r border-border bg-card md:hidden">
            <button
              type="button"
              onClick={() => setMobileOpen(false)}
              className="btn btn-ghost absolute right-2 top-4 px-2"
              aria-label="Close menu"
            >
              <X className="h-4 w-4" />
            </button>
            {content}
          </aside>
        </>
      )}

      {confirmLogout && (
        <div className="fixed inset-0 z-60 flex items-center justify-center bg-black/50 p-4">
          <div className="card w-full max-w-sm p-5 shadow-lg">
            <h3 className="text-base font-semibold">Sign out?</h3>
            <p className="mt-1 text-sm text-muted-foreground">You will need to sign in again to use the console.</p>
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" className="btn btn-secondary" onClick={() => setConfirmLogout(false)}>Cancel</button>
              <button type="button" className="btn btn-primary" onClick={() => { setConfirmLogout(false); logout(); }}>Sign out</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
