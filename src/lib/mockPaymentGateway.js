const chargeOperations = new Map();
const refundOperations = new Map();

export async function charge(amountCents, { shouldDecline = false, idempotencyKey } = {}) {
  if (idempotencyKey && chargeOperations.has(idempotencyKey)) {
    const existing = chargeOperations.get(idempotencyKey);
    if (existing.amountCents !== amountCents) throw new Error("Idempotency key reused with a different charge amount");
    return existing.promise;
  }
  const operation = (async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (shouldDecline) return { ok: false, declineCode: "PAYMENT_DECLINED" };
    return { ok: true, amountCents };
  })();
  // Do not cache declines: a user may retry a declined payment.
  if (idempotencyKey && !shouldDecline) chargeOperations.set(idempotencyKey, { amountCents, promise: operation });
  return operation;
}

/**
 * Mock refund with provider-style idempotency. A real gateway adapter must
 * forward this key to the payment provider's durable idempotency mechanism.
 */
export async function refund(amountCents, { idempotencyKey } = {}) {
  if (idempotencyKey && refundOperations.has(idempotencyKey)) {
    const existing = refundOperations.get(idempotencyKey);
    if (existing.amountCents !== amountCents) throw new Error("Idempotency key reused with a different refund amount");
    return existing.promise;
  }
  const operation = (async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    return { ok: true, amountCents };
  })();
  if (idempotencyKey) refundOperations.set(idempotencyKey, { amountCents, promise: operation });
  return operation;
}
