export async function charge(amountCents, { shouldDecline = false } = {}) {
  // Simulate asynchronous network latency.
  await new Promise((resolve) => setTimeout(resolve, 0));
  if (shouldDecline) {
    return { ok: false, declineCode: "PAYMENT_DECLINED" };
  }
  return { ok: true };
}

/**
 * Mock refund: always succeeds. Simulates returning money to the card.
 */
export async function refund(amountCents) {
  // Simulate asynchronous network latency.
  await new Promise((resolve) => setTimeout(resolve, 0));
  return { ok: true, amountCents };
}