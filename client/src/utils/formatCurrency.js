export function formatCurrency(cents) {
  if (!Number.isSafeInteger(cents)) {
    throw new Error("formatCurrency: cents must be a whole number");
  }
  const sign = cents < 0 ? "−" : "";
  const abs = Math.abs(cents);
  const naira = Math.floor(abs / 100);
  const kobo = abs % 100;
  const nairaStr = String(naira).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  if (kobo === 0) return `${sign}₦${nairaStr}`;
  return `${sign}₦${nairaStr}.${String(kobo).padStart(2, "0")}`;
}