/**
 * Stops the same code being submitted again and again while it stays in front of
 * the camera. A code is accepted once; it is accepted again only after the
 * cooldown has passed, or when a different code is shown.
 */
export function createScanGate({ cooldownMs = 3000 } = {}) {
  let lastCode = null;
  let lastAt = -Infinity;
  return Object.freeze({
    accept(code, now = Date.now()) {
      if (!code) return false;
      if (code === lastCode && now - lastAt < cooldownMs) return false;
      lastCode = code;
      lastAt = now;
      return true;
    },
  });
}
