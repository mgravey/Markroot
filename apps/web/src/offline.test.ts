// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import {
  applyUpdate,
  formatMegabytes,
  offlineState,
  registerServiceWorker,
  resetOfflineStateForTests,
  trackRegistration,
} from './offline.js';

afterEach(() => {
  resetOfflineStateForTests();
  vi.restoreAllMocks();
});

class FakeWorker extends EventTarget {
  state: ServiceWorkerState = 'installing';
  postMessage = vi.fn();
  become(state: ServiceWorkerState) {
    this.state = state;
    this.dispatchEvent(new Event('statechange'));
  }
}

function registration(init: { installing?: FakeWorker; waiting?: FakeWorker; active?: FakeWorker }) {
  const target = new EventTarget() as EventTarget & Record<string, unknown>;
  Object.assign(target, { installing: null, waiting: null, active: null, update: vi.fn(async () => undefined) }, init);
  return target as unknown as Omit<ServiceWorkerRegistration, 'installing' | 'waiting'> & {
    installing: FakeWorker | null;
    waiting: FakeWorker | null;
  };
}

function container(controller: unknown, reg?: ServiceWorkerRegistration) {
  const target = new EventTarget() as EventTarget & Record<string, unknown>;
  Object.assign(target, { controller, register: vi.fn(async () => reg) });
  return target as unknown as ServiceWorkerContainer & { register: ReturnType<typeof vi.fn> };
}

it('reports ready once the first install activates', () => {
  const worker = new FakeWorker();
  const reg = registration({ installing: worker });
  trackRegistration(reg as unknown as ServiceWorkerRegistration, container(null));
  expect(offlineState().phase).toBe('unavailable');
  Object.assign(reg, { installing: null, active: worker });
  worker.become('activated');
  expect(offlineState().phase).toBe('ready');
});

it('announces a waiting update only when a previous version controls the page, then applies it', () => {
  const active = new FakeWorker();
  active.state = 'activated';
  const reg = registration({ active });
  const sw = container({});
  trackRegistration(reg as unknown as ServiceWorkerRegistration, sw);
  expect(offlineState().phase).toBe('ready');

  const next = new FakeWorker();
  reg.installing = next;
  reg.dispatchEvent(new Event('updatefound'));
  reg.waiting = next;
  next.become('installed');
  expect(offlineState().phase).toBe('update-ready');

  const reload = vi.fn();
  applyUpdate(sw, reload);
  expect(next.postMessage).toHaveBeenCalledWith({ type: 'skip-waiting' });
  expect(reload).not.toHaveBeenCalled();
  sw.dispatchEvent(new Event('controllerchange'));
  expect(reload).toHaveBeenCalledOnce();
});

it('registers a module service worker scoped to the app and reports failures', async () => {
  vi.spyOn(window, 'setInterval').mockReturnValue(0 as never);
  const active = new FakeWorker();
  active.state = 'activated';
  const sw = container(null, registration({ active }) as unknown as ServiceWorkerRegistration);
  await registerServiceWorker(sw);
  expect(sw.register).toHaveBeenCalledWith('sw.js', { scope: './', type: 'module' });
  expect(offlineState().phase).toBe('ready');

  sw.register.mockRejectedValueOnce(new Error('denied'));
  await registerServiceWorker(sw);
  expect(offlineState()).toEqual({ phase: 'error', message: 'denied' });

  await registerServiceWorker(undefined);
  expect(offlineState().phase).toBe('error');
});

it('formats sizes in megabytes', () => {
  expect(formatMegabytes(58_580_800)).toBe('59 MB');
  expect(formatMegabytes(1_265_410)).toBe('1.3 MB');
});
