// Jest setup provided by Grafana scaffolding
import './.config/jest-setup';

// jsdom does not provide crypto.randomUUID, which utils/default.tsx calls at import time
if (typeof globalThis.crypto === 'undefined' || typeof globalThis.crypto.randomUUID !== 'function') {
  const { randomUUID } = require('crypto');
  Object.defineProperty(globalThis, 'crypto', {
    value: { ...(globalThis.crypto ?? {}), getRandomValues: globalThis.crypto?.getRandomValues?.bind(globalThis.crypto), randomUUID },
    configurable: true,
  });
}
