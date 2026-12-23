/**
 * WeatherGPT — Supabase Auth Modal.
 *
 * Provides:
 * - Email/Password Sign in & Sign up
 * - Magic Link passwordless sign in
 * - Google and Apple OAuth triggers
 * - Password reset flow
 */
import React, { useState } from 'react';
import { X, Mail, Lock, User, ArrowRight, ShieldCheck, CheckCircle2, AlertCircle } from 'lucide-react';
import { signInWithEmail, signUpWithEmail, signInWithOAuth, resetPassword } from '../lib/supabaseClient';

interface AuthModalProps {
  isOpen: boolean;
  onClose: () => void;
  onAuthSuccess?: () => void;
}

export const AuthModal: React.FC<AuthModalProps> = ({ isOpen, onClose, onAuthSuccess }) => {
  const [mode, setMode] = useState<'signin' | 'signup' | 'reset'>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [message, setMessage] = useState<{ text: string; type: 'success' | 'error' } | null>(null);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email) return;

    setIsLoading(true);
    setMessage(null);

    try {
      if (mode === 'signin') {
        const { error } = await signInWithEmail(email, password || undefined);
        if (error) throw error;
        setMessage({ text: 'Signed in successfully!', type: 'success' });
        setTimeout(() => {
          onClose();
          onAuthSuccess?.();
        }, 800);
      } else if (mode === 'signup') {
        const { error } = await signUpWithEmail(email, password, name);
        if (error) throw error;
        setMessage({ text: 'Verification link sent to your email!', type: 'success' });
      } else if (mode === 'reset') {
        const { error } = await resetPassword(email);
        if (error) throw error;
        setMessage({ text: 'Password reset link sent to your email!', type: 'success' });
      }
    } catch (err: unknown) {
      setMessage({ text: (err as Error).message || 'Authentication failed. Please verify credentials.', type: 'error' });
    } finally {
      setIsLoading(false);
    }
  };

  const handleOAuth = async (provider: 'google' | 'apple') => {
    try {
      await signInWithOAuth(provider);
    } catch (err) {
      setMessage({ text: `OAuth via ${provider} failed or requires Supabase credentials.`, type: 'error' });
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm animate-fadeIn">
      <div className="bg-[#141B2E] border border-[#1F2A44] rounded-2xl w-full max-w-md p-6 shadow-2xl relative">
        <button
          onClick={onClose}
          className="absolute top-4 right-4 w-8 h-8 rounded-lg bg-[#0B1120] hover:bg-[#1F2A44] text-[#8B95A8] hover:text-white flex items-center justify-center transition-colors"
        >
          <X className="w-4 h-4" />
        </button>

        {/* Title */}
        <div className="text-center mb-6">
          <div className="w-12 h-12 rounded-2xl bg-[#2E7BFA]/15 border border-[#2E7BFA]/30 flex items-center justify-center text-[#2E7BFA] mx-auto mb-3 shadow-lg shadow-[#2E7BFA]/10">
            <ShieldCheck className="w-6 h-6" />
          </div>
          <h2 className="text-xl font-black text-white font-['Manrope']">
            {mode === 'signin' ? 'Sign in to WeatherGPT' : mode === 'signup' ? 'Create Your Account' : 'Reset Password'}
          </h2>
          <p className="text-xs text-[#8B95A8] mt-1">
            Access saved locations, custom alert rules, and team intelligence.
          </p>
        </div>

        {/* Alert Feedback */}
        {message && (
          <div className={`p-3 rounded-xl mb-4 text-xs flex items-center gap-2 border ${
            message.type === 'success' ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300' : 'bg-rose-500/15 border-rose-500/30 text-rose-300'
          }`}>
            {message.type === 'success' ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <AlertCircle className="w-4 h-4 shrink-0" />}
            <span>{message.text}</span>
          </div>
        )}

        {/* OAuth Buttons */}
        {mode !== 'reset' && (
          <div className="grid grid-cols-2 gap-3 mb-5">
            <button
              type="button"
              onClick={() => handleOAuth('google')}
              className="flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl bg-[#0B1120] hover:bg-[#1F2A44] border border-[#1F2A44] text-xs font-semibold text-white transition-all"
            >
              <span>Google</span>
            </button>
            <button
              type="button"
              onClick={() => handleOAuth('apple')}
              className="flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl bg-[#0B1120] hover:bg-[#1F2A44] border border-[#1F2A44] text-xs font-semibold text-white transition-all"
            >
              <span>Apple</span>
            </button>
          </div>
        )}

        {mode !== 'reset' && (
          <div className="flex items-center gap-3 my-4">
            <div className="flex-1 h-px bg-[#1F2A44]" />
            <span className="text-[11px] uppercase tracking-wider text-[#8B95A8]">or with email</span>
            <div className="flex-1 h-px bg-[#1F2A44]" />
          </div>
        )}

        {/* Email Form */}
        <form onSubmit={handleSubmit} className="space-y-3.5">
          {mode === 'signup' && (
            <div>
              <label className="text-xs font-semibold text-[#8B95A8] block mb-1">Full Name</label>
              <div className="relative">
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Your Name"
                  className="w-full bg-[#0B1120] border border-[#1F2A44] rounded-xl pl-9 pr-4 py-2.5 text-sm text-white focus:outline-none focus:border-[#2E7BFA]"
                />
                <User className="w-4 h-4 text-[#8B95A8] absolute left-3 top-3" />
              </div>
            </div>
          )}

          <div>
            <label className="text-xs font-semibold text-[#8B95A8] block mb-1">Email Address</label>
            <div className="relative">
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="name@example.com"
                className="w-full bg-[#0B1120] border border-[#1F2A44] rounded-xl pl-9 pr-4 py-2.5 text-sm text-white focus:outline-none focus:border-[#2E7BFA]"
              />
              <Mail className="w-4 h-4 text-[#8B95A8] absolute left-3 top-3" />
            </div>
          </div>

          {mode !== 'reset' && (
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-xs font-semibold text-[#8B95A8]">Password</label>
                {mode === 'signin' && (
                  <button
                    type="button"
                    onClick={() => setMode('reset')}
                    className="text-[11px] text-[#2E7BFA] hover:underline"
                  >
                    Forgot password?
                  </button>
                )}
              </div>
              <div className="relative">
                <input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full bg-[#0B1120] border border-[#1F2A44] rounded-xl pl-9 pr-4 py-2.5 text-sm text-white focus:outline-none focus:border-[#2E7BFA]"
                />
                <Lock className="w-4 h-4 text-[#8B95A8] absolute left-3 top-3" />
              </div>
            </div>
          )}

          <button
            type="submit"
            disabled={isLoading}
            className="w-full bg-[#2E7BFA] hover:bg-[#2563EB] disabled:opacity-50 text-white font-bold py-3 rounded-xl shadow-lg shadow-[#2E7BFA]/25 transition-all text-sm flex items-center justify-center gap-2 mt-4"
          >
            {isLoading ? 'Processing...' : mode === 'signin' ? 'Sign In' : mode === 'signup' ? 'Create Account' : 'Send Reset Link'}
            <ArrowRight className="w-4 h-4" />
          </button>
        </form>

        {/* Mode Switchers */}
        <div className="text-center mt-5 text-xs text-[#8B95A8]">
          {mode === 'signin' ? (
            <span>
              Don't have an account?{' '}
              <button onClick={() => setMode('signup')} className="text-[#2E7BFA] font-bold hover:underline">
                Sign up
              </button>
            </span>
          ) : (
            <span>
              Already have an account?{' '}
              <button onClick={() => setMode('signin')} className="text-[#2E7BFA] font-bold hover:underline">
                Sign in
              </button>
            </span>
          )}
        </div>
      </div>
    </div>
  );
};
