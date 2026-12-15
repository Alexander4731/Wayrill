// @vitest-environment jsdom
import { invoke } from '@tauri-apps/api/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import StartupSettings from './StartupSettings';
import type { RuntimeController } from '../useRuntime';
import type { ServiceSnapshot } from '../serviceClient';
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
const startup = vi.mocked(invoke);
let root: Root, host: HTMLDivElement, runtime: RuntimeController;
const close = vi.fn();
const apply = () =>
  [...host.querySelectorAll('button')].find((b) => b.textContent?.startsWith('Apply'))!;
const checkbox = (index = 0) =>
  host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')[index];
const render = () => act(() => root.render(<StartupSettings runtime={runtime} onClose={close} />));
beforeEach(() => {
  (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  close.mockClear();
  startup
    .mockReset()
    .mockImplementation(async (_, args) => (args as { mode: string | null }).mode ?? 'off');
  runtime = {
    desktop: true,
    connected: true,
    busy: false,
    capabilities: ['service.startup'],
    run: vi.fn().mockResolvedValue({}),
    snapshot: {
      config: { present: true, revision: 7, sha256: null },
      startup: {
        enabled: false,
        runtimeAccount: 'LocalService',
        lastAttemptMs: null,
        lastError: null,
      },
    } as ServiceSnapshot,
  } as unknown as RuntimeController;
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});
it('requires a deliberate change and sends the current applied revision', async () => {
  await render();
  expect(apply().disabled).toBe(true);
  await act(async () => checkbox().click());
  expect(apply().disabled).toBe(false);
  await act(async () => apply().click());
  expect(runtime.run).toHaveBeenCalledExactlyOnceWith('startup.set', {
    enabled: true,
    expectedRevision: 7,
  });
});
it('can dismiss the dialog while settings are locked by a service operation', async () => {
  runtime.busy = true;
  await render();
  expect(checkbox().disabled).toBe(true);
  expect(apply().disabled).toBe(true);
  const dismiss = host.querySelector<HTMLButtonElement>('[aria-label="Close dialog"]')!;
  await act(() => dismiss.click());
  expect(close).toHaveBeenCalledOnce();
  expect(runtime.run).not.toHaveBeenCalled();
});
it('can start in the tray, open normally or disable sign-in without a service connection', async () => {
  runtime.connected = false;
  runtime.snapshot = null;
  await render();
  const login = checkbox(1),
    tray = checkbox(2);
  expect(tray.disabled).toBe(true);
  await act(() => login.click());
  await act(() => tray.click());
  await act(async () => apply().click());
  expect(apply().disabled).toBe(true);
  await act(() => tray.click());
  await act(async () => apply().click());
  await act(() => login.click());
  await act(async () => apply().click());
  expect(startup.mock.calls).toEqual(
    [null, 'tray', 'window', 'off'].map((mode) => ['desktop_startup', { mode }]),
  );
  expect(runtime.run).not.toHaveBeenCalled();
});
it('keeps the sign-in change if saving boot routing fails and retries only boot routing', async () => {
  startup.mockResolvedValueOnce('tray');
  vi.mocked(runtime.run).mockRejectedValueOnce(new Error('Revision changed'));
  await render();
  expect(checkbox(1).checked && checkbox(2).checked).toBe(true);
  await act(() => checkbox(1).click());
  await act(() => checkbox().click());
  await act(async () => apply().click());
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('Revision changed');
  expect(startup).toHaveBeenLastCalledWith('desktop_startup', { mode: 'off' });
  await act(async () => apply().click());
  expect(runtime.run).toHaveBeenCalledTimes(2);
  expect(startup).toHaveBeenCalledTimes(2);
});
it('keeps boot routing available if Windows sign-in settings cannot be read', async () => {
  startup.mockRejectedValueOnce(new Error('Access denied'));
  await render();
  expect(checkbox(1).disabled).toBe(true);
  await act(() => checkbox().click());
  await act(async () => apply().click());
  expect(runtime.run).toHaveBeenCalledOnce();
  expect(startup).toHaveBeenCalledTimes(1);
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('Access denied');
});
