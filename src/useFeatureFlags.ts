'use client';

import { useEffect, useState } from 'react';
import { useSetAtom } from 'jotai';
import { featureFlagsAtom, getApiKey, setApiKey, type FeatureFlag } from './store';
import { getSupabase, DEFAULT_SUPABASE_URL } from './supabaseClient';

const EDGE_FN_URL = `${DEFAULT_SUPABASE_URL}/functions/v1/get-feature-flags`;

type FlagState = { flags: FeatureFlag[]; loading: boolean };
type Listener = (state: FlagState) => void;
const initialState = (): FlagState => ({ flags: [], loading: true });

// These registries are used only inside effects in the browser. Each environment
// and key has its own subscription, and the last subscriber releases it.
type Entry = {
  state: FlagState;
  listeners: Set<Listener>;
  stop: () => void;
};
const entries = new Map<string, Entry>();
const keyListeners = new Set<() => void>();

function subscribe(apiKey: string, environment: string, listener: Listener) {
  const id = JSON.stringify([apiKey, environment]);
  let entry = entries.get(id);
  if (!entry) {
    let active = true;
    let request = 0;
    let channel: ReturnType<ReturnType<typeof getSupabase>['channel']> | undefined;
    let channelEnv: number | undefined;
    let debounce: ReturnType<typeof setTimeout> | undefined;
    const listeners = new Set<Listener>();
    const created: Entry = {
      state: initialState(),
      listeners,
      stop: () => {
        active = false;
        if (debounce !== undefined) clearTimeout(debounce);
        if (channel) void getSupabase().removeChannel(channel);
      },
    };
    const publish = (state: FlagState) => {
      if (!active) return;
      created.state = state;
      listeners.forEach((fn) => fn(state));
    };
    const fetchFlags = async () => {
      const current = ++request;
      try {
        const response = await fetch(EDGE_FN_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'api-key': apiKey },
          body: JSON.stringify({ environment }),
        });
        if (!response.ok) throw new Error('Flag request failed');
        const data: { flags?: FeatureFlag[] } = await response.json();
        if (!active || current !== request) return;
        const flags = Array.isArray(data.flags) ? data.flags : [];
        publish({ flags, loading: false });
        const envId = (flags[0] as (FeatureFlag & { environment_id?: number }) | undefined)?.environment_id;
        if (envId !== undefined && envId !== channelEnv) {
          if (channel) void getSupabase().removeChannel(channel);
          channelEnv = envId;
          channel = getSupabase()
            .channel(`flags-${environment}-${envId}`)
            .on('postgres_changes', {
              event: '*', schema: 'public', table: 'feature_flags',
              filter: `environment_id=eq.${envId}`,
            }, () => {
              if (debounce !== undefined) clearTimeout(debounce);
              debounce = setTimeout(() => { void fetchFlags(); }, 300);
            })
            .subscribe();
        }
      } catch {
        if (active && current === request) publish({ flags: [], loading: false });
      }
    };
    entries.set(id, created);
    entry = created;
    // Defer until the listener has been added.
    void fetchFlags();
  }
  entry.listeners.add(listener);
  listener(entry.state);
  const current = entry;
  return () => {
    current.listeners.delete(listener);
    if (current.listeners.size === 0) {
      current.stop();
      if (entries.get(id) === current) entries.delete(id);
    }
  };
}

/** React hook. Browser I/O starts after mount, including in Next.js. */
export function useFeatureFlags(passedKey?: string, environment?: string) {
  const [state, setState] = useState<FlagState>(initialState);
  const setLegacyState = useSetAtom(featureFlagsAtom);

  useEffect(() => {
    if (passedKey && getApiKey() !== passedKey) {
      setApiKey(passedKey);
      keyListeners.forEach((notify) => notify());
    }
    let unsubscribe: (() => void) | undefined;
    const connect = () => {
      unsubscribe?.();
      unsubscribe = undefined;
      const key = passedKey || getApiKey();
      if (!key) {
        const empty = { flags: [], loading: true };
        setState(empty);
        setLegacyState(empty);
        return;
      }
      const host = environment || window.location.hostname || 'localhost';
      const normalized = host.replace(/:[0-9]+$/, '');
      setState(initialState());
      unsubscribe = subscribe(key, normalized, (next) => {
        setState(next);
        // Preserve the exported atom for existing consumers.
        setLegacyState(next);
      });
    };
    keyListeners.add(connect);
    connect();
    return () => {
      keyListeners.delete(connect);
      unsubscribe?.();
    };
  }, [passedKey, environment, setLegacyState]);

  return {
    isActive: (key: string) => state.flags.some((flag) => flag.key === key && flag.enabled === true),
    flags: state.flags,
    loading: state.loading,
  };
}
