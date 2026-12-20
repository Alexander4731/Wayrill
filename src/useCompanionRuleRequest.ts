import { effectLifetime } from './effectLifetime';
import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { desktopServiceAvailable } from './serviceClient';
import { listen } from '@tauri-apps/api/event';
import type { CompanionRuleRequest } from './companionRules';

export default function useCompanionRuleRequest(ready: boolean) {
  const [request, setRequest] = useState<CompanionRuleRequest | null>(null);
  const [error, setError] = useState('');
  const current = useRef<CompanionRuleRequest | null>(null);
  const dismissing = useRef(false);
  const enabled = useRef(ready);
  enabled.current = ready;
  const wake = useRef(() => {});
  useEffect(() => {
    if (!desktopServiceAvailable()) return;
    const lifetime = effectLifetime();
    const canOpen = () => enabled.current && !current.current;
    let busy = false,
      again = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let unsubscribe: (() => void) | undefined;
    const read = async () => {
      again = true;
      if (!lifetime.active() || busy || !canOpen()) return;
      clearTimeout(timer);
      // Preserve any open editor and its unsaved draft. Only an incoming intent
      // waits here; an idle desktop does not poll the native command.
      if (document.querySelector('dialog[open]')) {
        timer = setTimeout(() => void read(), 500);
        return;
      }
      busy = true;
      again = false;
      try {
        // Peek until the dialog is dismissed: remounting the renderer must not
        // consume a request whose asynchronous response it can no longer show.
        const next = await invoke<CompanionRuleRequest | null>('companion_rule_request');
        if (lifetime.active() && next) {
          // A different editor or activation can begin while the native call waits.
          if (!canOpen() || document.querySelector('dialog[open]')) again = true;
          else {
            current.current = next;
            setRequest(next);
          }
        }
      } catch (failure) {
        if (lifetime.active())
          setError(failure instanceof Error ? failure.message : String(failure));
      } finally {
        busy = false;
        if (lifetime.active() && again) void read();
      }
    };
    wake.current = () => void read();
    void listen('wayrill-companion-request', () => void read())
      .then((remove) => {
        if (!lifetime.active()) {
          remove();
          return;
        }
        unsubscribe = remove;
        void read();
      })
      .catch((failure: unknown) => {
        if (lifetime.active()) setError(String(failure));
      });
    return () => {
      lifetime.dispose();
      clearTimeout(timer);
      unsubscribe?.();
      wake.current = () => {};
    };
  }, []);
  useEffect(() => {
    if (ready) wake.current();
  }, [ready]);
  const finish = useCallback((id: number) => {
    if (current.current?.id !== id) return;
    current.current = null;
    setRequest(null);
    wake.current();
  }, []);
  const close = useCallback(() => {
    const completed = current.current;
    if (!completed || dismissing.current) return;
    dismissing.current = true;
    void invoke('companion_rule_request', { completed: completed.id })
      .then(() => {
        dismissing.current = false;
        finish(completed.id);
      })
      .catch((failure: unknown) => {
        dismissing.current = false;
        setError(String(failure));
      });
  }, [finish]);
  return { request, close, finish, error };
}
