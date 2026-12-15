import { invoke } from '@tauri-apps/api/core';
import { useEffect, useState } from 'react';
import { errorText } from '../serviceClient';
import type { RuntimeController } from '../useRuntime';
import Dialog from './Dialog';

type LoginMode = 'off' | 'window' | 'tray';
const desktopStartup = (mode: LoginMode | null) => invoke<LoginMode>('desktop_startup', { mode });

export default function StartupSettings({
  runtime,
  onClose,
}: {
  runtime: RuntimeController;
  onClose: () => void;
}) {
  const saved = runtime.snapshot?.startup;
  const [bootDraft, setBootDraft] = useState<boolean>();
  const [savedLogin, setSavedLogin] = useState<LoginMode>();
  const [loginDraft, setLoginDraft] = useState<LoginMode>();
  const [loginError, setLoginError] = useState('');
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!runtime.desktop) return;
    let active = true;
    void desktopStartup(null).then(
      (mode) => {
        if (active) setSavedLogin(mode);
      },
      (err) => {
        if (active) setLoginError(errorText(err));
      },
    );
    return () => {
      active = false;
    };
  }, [runtime.desktop]);

  const supported =
    runtime.desktop &&
    runtime.connected &&
    !!saved &&
    runtime.capabilities.includes('service.startup');
  const enabled = bootDraft ?? saved?.enabled ?? false;
  const needsConfig = enabled && !runtime.snapshot?.config.present;
  const bootChanged = bootDraft !== undefined && bootDraft !== saved?.enabled;
  const login = loginDraft ?? savedLogin ?? 'off';
  const loginChanged = savedLogin !== undefined && login !== savedLogin;
  const canApply =
    !applying &&
    (loginChanged || bootChanged) &&
    (!bootChanged || (supported && !runtime.busy && !needsConfig));

  const apply = async () => {
    setApplying(true);
    setError('');
    let loginSaved = false;
    try {
      if (loginChanged) {
        setSavedLogin(await desktopStartup(login));
        loginSaved = true;
      }
      if (bootChanged && runtime.snapshot) {
        await runtime.run('startup.set', {
          enabled,
          expectedRevision: runtime.snapshot.config.revision,
        });
        setBootDraft(undefined);
      }
    } catch (err) {
      setError((loginSaved ? 'Sign-in settings saved. ' : '') + errorText(err));
    } finally {
      setApplying(false);
    }
  };

  return (
    <Dialog
      title="Startup"
      onClose={onClose}
      busy={applying}
      footer={
        <>
          <button className="secondary-button" disabled={applying} onClick={onClose}>
            Close
          </button>
          <button className="primary-button" disabled={!canApply} onClick={() => void apply()}>
            {applying ? 'Applying…' : 'Apply'}
          </button>
        </>
      }
    >
      <label className="check-control">
        <input
          type="checkbox"
          checked={enabled}
          disabled={!supported || runtime.busy || applying}
          onChange={(event) => {
            setBootDraft(event.target.checked);
            setError('');
          }}
        />
        Start routing at boot before sign-in
      </label>
      <p className="field-help">
        Windows starts the applied configuration at boot. If you stop routing, it stays off until
        you start it again or restart Windows.
      </p>
      {needsConfig && <p role="status">Apply a working configuration first.</p>}
      {!supported && (
        <p role="status">
          {runtime.desktop
            ? 'Connect to the Wayrill service to change boot routing.'
            : 'Startup is available in the installed Windows app.'}
        </p>
      )}
      {saved?.waitingForNetwork && (
        <p role="status">Waiting for Windows networking. Retrying automatically…</p>
      )}
      {saved?.lastError && (
        <p className="notice notice--error" role="status">
          Last automatic start: {saved.lastError.message}
        </p>
      )}
      <label className="check-control">
        <input
          type="checkbox"
          checked={login !== 'off'}
          disabled={savedLogin === undefined || applying}
          onChange={(event) => {
            setLoginDraft(event.target.checked ? 'window' : 'off');
            setError('');
          }}
        />
        Start Wayrill when I sign in
      </label>
      <label className="check-control startup-tray">
        <input
          type="checkbox"
          checked={login === 'tray'}
          disabled={login === 'off' || applying}
          onChange={(event) => {
            setLoginDraft(event.target.checked ? 'tray' : 'window');
            setError('');
          }}
        />
        Start minimized to the system tray
      </label>
      {loginError && (
        <p className="notice notice--error" role="alert">
          {loginError}
        </p>
      )}
      {error && (
        <p className="notice notice--error" role="alert">
          {error}
        </p>
      )}
    </Dialog>
  );
}
