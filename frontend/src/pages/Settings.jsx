import { Header } from '../components/layout/Header';
import { useQuery, useMutation } from '@tanstack/react-query';
import { notificationsApi } from '../api-integration/notifications';
import { toast } from 'sonner';
import { useState } from 'react';

function CheckRow({ id, checked, onChange, title, description }) {
  return (
    <label htmlFor={id} className="flex cursor-pointer items-start gap-3 py-3">
      <input
        id={id}
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="mt-0.5 h-4 w-4 rounded border-input accent-[var(--primary)]"
      />
      <span>
        <span className="block text-sm font-medium">{title}</span>
        <span className="block text-sm text-muted-foreground">{description}</span>
      </span>
    </label>
  );
}

export default function Settings() {
  const { data: saved, isLoading } = useQuery({
    queryKey: ['notification-settings'],
    queryFn: notificationsApi.getSettings,
  });

  if (isLoading) {
    return <div className="p-12 text-center text-sm text-muted-foreground">Loading settings</div>;
  }

  return <SettingsForm saved={saved} />;
}

function SettingsForm({ saved }) {
  const [form, setForm] = useState(() => ({
    emailEnabled: saved?.emailEnabled ?? true,
    phoneEnabled: saved?.phoneEnabled ?? false,
    phoneNumber: saved?.phoneNumber || '',
    minSeverityForCall: saved?.minSeverityForCall || 'CRITICAL',
  }));

  const save = useMutation({
    mutationFn: notificationsApi.updateSettings,
    onSuccess: () => toast.success('Alert settings saved'),
    onError: (err) => toast.error(err.response?.data?.error || 'Could not save alert settings'),
  });

  return (
    <div>
      <Header title="Settings" description="Choose how you are told when the fraud model flags a transaction." />

      <form
        className="card max-w-2xl"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate(form);
        }}
      >
        <div className="border-b border-border px-5 py-4">
          <h2 className="text-sm font-semibold">Fraud alerts</h2>
        </div>

        <div className="divide-y divide-border px-5">
          <CheckRow
            id="email-alerts"
            checked={form.emailEnabled}
            onChange={(v) => setForm({ ...form, emailEnabled: v })}
            title="Email"
            description="Send an email to your account address when a transaction is flagged."
          />
          <CheckRow
            id="sms-alerts"
            checked={form.phoneEnabled}
            onChange={(v) => setForm({ ...form, phoneEnabled: v })}
            title="SMS"
            description="Send a text message to the phone number below when a transaction is flagged."
          />
          <div className="py-4">
            <label htmlFor="phone" className="field-label">Phone number</label>
            <input
              id="phone"
              type="tel"
              placeholder="+919876543210"
              className="input max-w-xs font-mono"
              value={form.phoneNumber}
              onChange={(e) => setForm({ ...form, phoneNumber: e.target.value })}
            />
            <p className="mt-1.5 text-xs text-muted-foreground">
              Include the country code. Voice calls are placed to this number for high and critical flags that match the
              call rules.
            </p>
          </div>
        </div>

        <div className="flex justify-end border-t border-border px-5 py-3">
          <button type="submit" disabled={save.isPending} className="btn btn-primary">
            {save.isPending ? 'Saving' : 'Save'}
          </button>
        </div>
      </form>
    </div>
  );
}
