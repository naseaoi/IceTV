export function installCloseWatcherMock(userAgent = 'Mozilla/5.0 Android') {
  const originalUA = Object.getOwnPropertyDescriptor(navigator, 'userAgent');
  const originalWatcher = Object.getOwnPropertyDescriptor(
    window,
    'CloseWatcher',
  );
  const instances: FakeCloseWatcher[] = [];

  class FakeCloseWatcher {
    onclose: (() => void) | null = null;
    destroyed = false;
    destroy = jest.fn(() => {
      this.destroyed = true;
    });

    constructor() {
      instances.push(this);
    }

    close() {
      if (this.destroyed) return;
      this.destroyed = true;
      this.onclose?.();
    }
  }

  Object.defineProperty(navigator, 'userAgent', {
    configurable: true,
    value: userAgent,
  });
  Object.defineProperty(window, 'CloseWatcher', {
    configurable: true,
    value: FakeCloseWatcher,
  });

  return {
    instances,
    back() {
      const top = instances.findLast((watcher) => !watcher.destroyed);
      if (!top) throw new Error('没有可响应返回的 CloseWatcher');
      top.close();
    },
    restore() {
      restoreProperty(navigator, 'userAgent', originalUA);
      restoreProperty(window, 'CloseWatcher', originalWatcher);
    },
  };
}

function restoreProperty(
  target: object,
  key: string,
  descriptor: PropertyDescriptor | undefined,
) {
  if (descriptor) Object.defineProperty(target, key, descriptor);
  else Reflect.deleteProperty(target, key);
}
