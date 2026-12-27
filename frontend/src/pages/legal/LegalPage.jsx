import { Link } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';

export const LEGAL_UPDATED = '19 December 2026';

/** Shared shell for the privacy policy and terms pages. Readable without signing in. */
export function LegalPage({ title, children }) {
  return (
    <div className="min-h-screen bg-background text-foreground">
      <div className="mx-auto max-w-3xl px-5 py-10">
        <Link to="/login" className="mb-8 inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeft className="h-4 w-4" /> Back to SentinelPay
        </Link>
        <div className="mb-8 flex items-center gap-2.5">
          <img src="/sentinelpay-logo.svg" alt="" className="h-7 w-7" />
          <span className="font-semibold">SentinelPay</span>
        </div>
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        <p className="mt-1 text-sm text-muted-foreground">Last updated {LEGAL_UPDATED}</p>
        <div className="legal mt-8 space-y-6 text-sm leading-6">{children}</div>
        <div className="mt-12 flex gap-4 border-t border-border pt-4 text-xs text-muted-foreground">
          <Link to="/privacy" className="hover:text-foreground">Privacy policy</Link>
          <Link to="/terms" className="hover:text-foreground">Terms and conditions</Link>
        </div>
      </div>
    </div>
  );
}

export function Section({ heading, children }) {
  return (
    <section>
      <h2 className="mb-2 text-base font-semibold">{heading}</h2>
      <div className="space-y-2 text-muted-foreground [&_li]:ml-5 [&_li]:list-disc [&_strong]:font-medium [&_strong]:text-foreground">
        {children}
      </div>
    </section>
  );
}
