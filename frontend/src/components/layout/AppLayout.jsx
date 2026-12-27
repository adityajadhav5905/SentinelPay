import { Sidebar } from './Sidebar';
import { Outlet } from 'react-router-dom';
import { Toaster } from 'sonner';
import { useTheme } from '../../contexts/ThemeContext';
import { LegalFooter } from './LegalFooter';

export function AppLayout() {
  const { theme } = useTheme();
  return (
    <div className="min-h-screen bg-background text-foreground">
      <Sidebar />
      <div className="flex min-h-screen flex-col md:pl-60">
        <main className="mx-auto w-full max-w-[1400px] flex-1 px-4 pb-8 pt-4 md:px-8 md:pt-6">
          <Outlet />
        </main>
        <LegalFooter />
      </div>
      <Toaster position="top-right" theme={theme} />
    </div>
  );
}
