/**
 * WeatherGPT — Supabase Client & Realtime Connection Manager.
 *
 * Provides:
 * - Supabase Auth (Email, OTP, Magic Link, Google/Apple OAuth)
 * - Realtime channel management with exponential backoff
 * - Connection states: LIVE, UPDATING, RECONNECTING, OFFLINE, STALE
 * - Event deduplication & versioning
 */
import { createClient, SupabaseClient, Session, User } from '@supabase/supabase-js';

const SUPABASE_URL = (import.meta as unknown as { env?: Record<string, string> }).env?.VITE_SUPABASE_URL || '';
const SUPABASE_ANON_KEY = (import.meta as unknown as { env?: Record<string, string> }).env?.VITE_SUPABASE_ANON_KEY || '';

export type ConnectionStatus = 'LIVE' | 'UPDATING' | 'RECONNECTING' | 'OFFLINE' | 'STALE';

export interface RealtimeMessage<T = unknown> {
  type: string;
  payload: T;
  timestamp: string;
  source: string;
  version: string;
}

export type RealtimeEventHandler<T = unknown> = (data: RealtimeMessage<T>) => void;

class RealtimeConnectionManager {
  private client: SupabaseClient | null = null;
  private status: ConnectionStatus = 'OFFLINE';
  private listeners: Set<(status: ConnectionStatus) => void> = new Set();
  private eventHandlers: Map<string, Set<RealtimeEventHandler>> = new Map();
  private activeChannels: Map<string, ReturnType<SupabaseClient['channel']>> = new Map();
  private seenEvents: Set<string> = new Set();
  private reconnectAttempts = 0;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private isConfigured = false;

  constructor() {
    if (SUPABASE_URL && SUPABASE_ANON_KEY) {
      try {
        this.client = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
          auth: {
            persistSession: true,
            autoRefreshToken: true,
          },
          realtime: {
            params: {
              eventsPerSecond: 10,
            },
          },
        });
        this.isConfigured = true;
        this.setStatus('LIVE');
      } catch (err) {
        console.warn('[Supabase] Failed to initialize client:', err);
        this.setStatus('OFFLINE');
      }
    } else {
      this.setStatus('OFFLINE');
    }

    // Monitor browser online/offline events
    if (typeof window !== 'undefined') {
      window.addEventListener('online', () => {
        console.info('[Network] Online detected');
        this.reconnect();
      });
      window.addEventListener('offline', () => {
        console.warn('[Network] Offline detected');
        this.setStatus('OFFLINE');
      });
    }
  }

  getClient(): SupabaseClient | null {
    return this.client;
  }

  getStatus(): ConnectionStatus {
    return this.status;
  }

  isSupabaseConfigured(): boolean {
    return this.isConfigured;
  }

  onStatusChange(fn: (status: ConnectionStatus) => void): () => void {
    this.listeners.add(fn);
    fn(this.status);
    return () => this.listeners.delete(fn);
  }

  private setStatus(newStatus: ConnectionStatus) {
    if (this.status === newStatus) return;
    this.status = newStatus;
    for (const fn of this.listeners) {
      try {
        fn(newStatus);
      } catch (err) {
        console.error('[Realtime] Status listener error:', err);
      }
    }
  }

  /**
   * Subscribe to a typed realtime channel (e.g. "location:pune", "system", "user:xyz").
   */
  subscribeChannel(channelName: string): () => void {
    if (!this.client || this.activeChannels.has(channelName)) {
      return () => this.unsubscribeChannel(channelName);
    }

    const channel = this.client.channel(channelName);

    channel
      .on('broadcast', { event: '*' }, (payload) => {
        const msg = payload.payload as RealtimeMessage;
        if (!msg || !msg.type) return;

        // Deduplication using timestamp + type + JSON stringified payload
        const dedupeKey = `${msg.type}-${msg.timestamp}-${JSON.stringify(msg.payload).slice(0, 64)}`;
        if (this.seenEvents.has(dedupeKey)) return;
        this.seenEvents.add(dedupeKey);
        if (this.seenEvents.size > 500) {
          const first = this.seenEvents.values().next().value;
          if (first) this.seenEvents.delete(first);
        }

        this.setStatus('UPDATING');
        setTimeout(() => {
          if (this.status === 'UPDATING') this.setStatus('LIVE');
        }, 800);

        this.dispatch(msg.type, msg);
        this.dispatch('*', msg);
      })
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') {
          this.setStatus('LIVE');
          this.reconnectAttempts = 0;
        } else if (status === 'CLOSED' || status === 'CHANNEL_ERROR') {
          this.setStatus('RECONNECTING');
          this.scheduleReconnect();
        }
      });

    this.activeChannels.set(channelName, channel);
    return () => this.unsubscribeChannel(channelName);
  }

  private unsubscribeChannel(channelName: string) {
    const channel = this.activeChannels.get(channelName);
    if (channel && this.client) {
      this.client.removeChannel(channel);
      this.activeChannels.delete(channelName);
    }
  }

  /**
   * Subscribe to specific typed event names (e.g. 'weather.updated', 'alert.created')
   */
  onEvent<T>(eventType: string, handler: RealtimeEventHandler<T>): () => void {
    if (!this.eventHandlers.has(eventType)) {
      this.eventHandlers.set(eventType, new Set());
    }
    this.eventHandlers.get(eventType)!.add(handler as RealtimeEventHandler);
    return () => {
      this.eventHandlers.get(eventType)?.delete(handler as RealtimeEventHandler);
    };
  }

  private dispatch(eventType: string, msg: RealtimeMessage) {
    const handlers = this.eventHandlers.get(eventType);
    if (!handlers) return;
    for (const h of handlers) {
      try {
        h(msg);
      } catch (err) {
        console.error(`[Realtime] Handler error for ${eventType}:`, err);
      }
    }
  }

  private scheduleReconnect() {
    if (this.reconnectTimer) return;
    const backoffMs = Math.min(30000, 1000 * Math.pow(2, this.reconnectAttempts));
    this.reconnectAttempts++;
    console.info(`[Realtime] Scheduling reconnect in ${backoffMs}ms (attempt ${this.reconnectAttempts})`);

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.reconnect();
    }, backoffMs);
  }

  reconnect() {
    if (!this.client) return;
    this.setStatus('RECONNECTING');
    const channels = Array.from(this.activeChannels.keys());
    for (const name of channels) {
      this.unsubscribeChannel(name);
      this.subscribeChannel(name);
    }
  }
}

export const realtimeManager = new RealtimeConnectionManager();
export const supabase = realtimeManager.getClient();

// ─── Supabase Auth Helpers ───────────────────────────────────────────────────

export async function getCurrentUser(): Promise<User | null> {
  if (!supabase) return null;
  const { data: { user } } = await supabase.auth.getUser();
  return user;
}

export async function getCurrentSession(): Promise<Session | null> {
  if (!supabase) return null;
  const { data: { session } } = await supabase.auth.getSession();
  return session;
}

export async function signInWithEmail(email: string, password?: string) {
  if (!supabase) throw new Error('Supabase client not configured.');
  if (password) {
    return await supabase.auth.signInWithPassword({ email, password });
  } else {
    return await supabase.auth.signInWithOtp({ email });
  }
}

export async function signUpWithEmail(email: string, password: string, name?: string) {
  if (!supabase) throw new Error('Supabase client not configured.');
  return await supabase.auth.signUp({
    email,
    password,
    options: {
      data: { name: name || email.split('@')[0] },
    },
  });
}

export async function signInWithOAuth(provider: 'google' | 'apple') {
  if (!supabase) throw new Error('Supabase client not configured.');
  return await supabase.auth.signInWithOAuth({
    provider,
    options: {
      redirectTo: `${window.location.origin}`,
    },
  });
}

export async function signOut() {
  if (!supabase) return;
  return await supabase.auth.signOut();
}

export async function resetPassword(email: string) {
  if (!supabase) throw new Error('Supabase client not configured.');
  return await supabase.auth.resetPasswordForEmail(email, {
    redirectTo: `${window.location.origin}/reset-password`,
  });
}
