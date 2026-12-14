import { useState } from 'react';
import { ArrowRight, LoaderCircle, LockKeyhole } from 'lucide-react';
import { ApiError, signIn, type SignInResponse } from '../api/client';
import { BrandSymbol, Field, formData, value } from '../components/ui';

export default function Login({ onSuccess }: { onSuccess: (session: SignInResponse) => void }) {
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  return <main className="grid min-h-dvh place-items-center bg-[#edf3ee] px-5 py-10">
    <div className="w-full max-w-md overflow-hidden rounded-2xl border border-emerald-950/10 bg-white shadow-xl shadow-emerald-950/10">
      <div className="flex items-center gap-4 bg-[#152e25] px-7 py-7 text-white">
        <BrandSymbol />
        <div><strong className="text-xl tracking-tight">SIA Platform</strong>
          <p className="text-sm text-emerald-100">Procurement, Receiving &amp; Inventory</p></div>
      </div>
      <form className="grid gap-5 p-7" noValidate onSubmit={async event => {
        const data = formData(event);
        if (busy) return;
        const email = value(data, 'email').trim();
        const password = value(data, 'password');
        const next: Record<string, string> = {};
        if (!/^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/.test(email)) next.email = 'Enter a valid email address.';
        if (!password.trim() || password.length < 8) next.password = 'Enter at least 8 characters.';
        setErrors(next);
        if (Object.keys(next).length) return;
        setBusy(true);
        try {
          onSuccess(await signIn(email, password));
        } catch (cause) {
          setErrors({ form: cause instanceof ApiError && cause.status === 401
            ? 'Invalid email or password. Please check your credentials and try again.'
            : 'Unable to sign in. Check your connection and try again.' });
        } finally {
          setBusy(false);
        }
      }}>
        <h1 className="text-2xl font-bold tracking-tight">Sign in to your workspace</h1>
        {errors.form && <div className="notice danger" role="alert">{errors.form}</div>}
        <Field label="Email" error={errors.email}><input required type="email" name="email" autoComplete="username"
          maxLength={254} disabled={busy} placeholder="you@company.com" /></Field>
        <Field label="Password" error={errors.password}><input required type="password" name="password"
          minLength={8} maxLength={256} autoComplete="current-password" disabled={busy} /></Field>
        <button type="submit" disabled={busy} className="btn primary min-h-11!" aria-busy={busy}>
          {busy ? <><LoaderCircle className="animate-spin" size={17} /> Signing in...</> : <>Sign In <ArrowRight size={16} /></>}
        </button>
        <p className="flex items-center justify-center gap-2 text-xs text-slate-500">
          <LockKeyhole size={13} /> Access is limited to authorized accounts.
        </p>
      </form>
    </div>
  </main>;
}
