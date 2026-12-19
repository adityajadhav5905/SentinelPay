import { Link } from 'react-router-dom';

export function LegalFooter() {
  return (
    <footer className="border-t border-border px-4 py-3 text-xs text-muted-foreground md:px-8">
      <div className="mx-auto flex max-w-[1400px] flex-wrap gap-x-4 gap-y-1">
        <span>SentinelPay</span>
        <Link to="/privacy" className="hover:text-foreground">Privacy policy</Link>
        <Link to="/terms" className="hover:text-foreground">Terms and conditions</Link>
      </div>
    </footer>
  );
}
