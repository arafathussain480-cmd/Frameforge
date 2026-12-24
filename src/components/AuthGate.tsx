import { useState, type FormEvent } from 'react';
import { Eye, EyeOff, Lock, ShieldCheck } from 'lucide-react';
import { api, type AuthUser } from '../lib/api';

interface AuthGateProps {
  setupRequired: boolean;
  onAuthenticated: (user: AuthUser) => void;
}

export function AuthGate({ setupRequired, onAuthenticated }: AuthGateProps) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);

    if (setupRequired) {
      if (password.length < 10) {
        setError('Administrator password must be at least 10 characters.');
        return;
      }
      if (password !== confirmPassword) {
        setError('Passwords do not match.');
        return;
      }
    }

    setSubmitting(true);
    try {
      const result = setupRequired
        ? await api.setupAdmin(email, password)
        : await api.login(email, password);
      setPassword('');
      setConfirmPassword('');
      onAuthenticated(result.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to complete authentication.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#0B0D10] text-[#F1F5F9] flex items-center justify-center px-4 py-10">
      <div className="w-full max-w-md bg-[#0F1318] border border-[#202630] rounded-2xl p-6 sm:p-8 shadow-2xl">
        <div className="flex items-center gap-3 mb-6">
          <div className="w-10 h-10 rounded-xl bg-[#1A212B] border border-[#262E3A] flex items-center justify-center shrink-0">
            {setupRequired ? (
              <ShieldCheck className="w-5 h-5 text-[#60A5FA]" aria-hidden="true" />
            ) : (
              <Lock className="w-5 h-5 text-[#60A5FA]" aria-hidden="true" />
            )}
          </div>
          <div>
            <h1 className="text-lg font-semibold tracking-tight text-[#F1F5F9]">Frameforge</h1>
            <p className="text-xs text-[#94A3B8]">
              {setupRequired ? 'First-run administrator setup' : 'Sign in to access the dashboard'}
            </p>
          </div>
        </div>

        {setupRequired && (
          <div className="mb-5 px-3.5 py-2.5 rounded-lg bg-[#131C28] border border-[#25354A] text-xs text-[#BFDBFE] leading-relaxed">
            No administrator password is configured yet. Create your administrator account below.
            You can also override it anytime via server environment variables.
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="mb-5 px-3.5 py-2.5 rounded-lg bg-[#231416] border border-[#5C2328] text-xs text-[#FCA5A5]"
          >
            {error}
          </div>
        )}

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
          <div>
            <label htmlFor="ff-email" className="block text-xs font-medium text-[#CBD5E1] mb-1.5">
              Email address
            </label>
            <input
              id="ff-email"
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="admin@example.com"
              className="w-full min-h-[44px] px-3.5 py-2.5 text-sm bg-[#0B0D10] border border-[#262E3A] rounded-lg text-[#F1F5F9] placeholder-[#475569] focus:outline-none focus:ring-2 focus:ring-[#3B82F6]/50 focus:border-[#3B82F6]"
            />
          </div>

          <div>
            <label htmlFor="ff-password" className="block text-xs font-medium text-[#CBD5E1] mb-1.5">
              Password
            </label>
            <div className="relative">
              <input
                id="ff-password"
                type={showPassword ? 'text' : 'password'}
                required
                minLength={setupRequired ? 10 : 1}
                autoComplete={setupRequired ? 'new-password' : 'current-password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={setupRequired ? 'Minimum 10 characters' : 'Enter your password'}
                className="w-full min-h-[44px] pl-3.5 pr-11 py-2.5 text-sm bg-[#0B0D10] border border-[#262E3A] rounded-lg text-[#F1F5F9] placeholder-[#475569] focus:outline-none focus:ring-2 focus:ring-[#3B82F6]/50 focus:border-[#3B82F6]"
              />
              <button
                type="button"
                onClick={() => setShowPassword((prev) => !prev)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                className="absolute right-0 top-0 h-full w-11 flex items-center justify-center text-[#94A3B8] hover:text-[#F1F5F9] cursor-pointer"
              >
                {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          {setupRequired && (
            <div>
              <label htmlFor="ff-password-confirm" className="block text-xs font-medium text-[#CBD5E1] mb-1.5">
                Confirm password
              </label>
              <input
                id="ff-password-confirm"
                type={showPassword ? 'text' : 'password'}
                required
                minLength={10}
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Re-enter password"
                className="w-full min-h-[44px] px-3.5 py-2.5 text-sm bg-[#0B0D10] border border-[#262E3A] rounded-lg text-[#F1F5F9] placeholder-[#475569] focus:outline-none focus:ring-2 focus:ring-[#3B82F6]/50 focus:border-[#3B82F6]"
              />
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full min-h-[44px] mt-2 px-4 py-2.5 text-sm font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-lg transition-colors disabled:opacity-60 cursor-pointer"
          >
            {submitting
              ? setupRequired
                ? 'Creating account...'
                : 'Signing in...'
              : setupRequired
                ? 'Create administrator account'
                : 'Sign in'}
          </button>
        </form>

        <p className="mt-6 text-[11px] text-[#64748B] text-center">
          Protected by server-side sessions and CSRF verification. API keys never leave the server.
        </p>
      </div>
    </div>
  );
}
