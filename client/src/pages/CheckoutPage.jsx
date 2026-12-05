import { useState, useEffect } from "react";

import { pay, cancelBooking, getBooking, ApiError } from "../services/api.js";
import { formatCurrency } from "../utils/formatCurrency.js";
import Loading from "../components/Loading.jsx";
import ErrorMessage from "../components/ErrorMessage.jsx";


//Derives state from the pending booking in sessionStorage and, when present,
//reconciles with the actual booking status from the backend.
export default function CheckoutPage({ navigate }) {
  const [checkout, setCheckout] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [result, setResult] = useState(null);

  const [cardName, setCardName] = useState("");
  const [cardNumber, setCardNumber] = useState("");
  const [cardExpiry, setCardExpiry] = useState("");
  const [cardCvc, setCardCvc] = useState("");
  const [simulateDecline, setSimulateDecline] = useState(false);

  let countdownTimer = null;

  useEffect(() => {
    init();
    return () => {
      if (countdownTimer) clearInterval(countdownTimer);
    };
  }, []);

  async function init() {
    const raw = sessionStorage.getItem("pendingCheckout");
    if (!raw) {
      setLoading(false);
      setCheckout(null);
      return;
    }
    try {
      const parsed = JSON.parse(raw);
      if (!parsed || !parsed.reference) {
        sessionStorage.removeItem("pendingCheckout");
        setLoading(false);
        setCheckout(null);
        return;
      }

      let backendBooking;
      try {
        const response = await getBooking(parsed.reference);
        backendBooking = response.booking;
      } catch (err) {
        if (err instanceof ApiError && err.code === "NOT_FOUND") {
          sessionStorage.removeItem("pendingCheckout");
          setLoading(false);
          setCheckout(null);
          setError("Your booking session has expired. The booking is no longer valid.");
          return;
        }
        backendBooking = null;
      }

      const deadline = parsed.expiresAt ?? Date.now() + 600 * 1000;
      if (deadline <= Date.now()) {
        try { await cancelBooking(parsed.reference); } catch { /* ignore */ }
        sessionStorage.removeItem("pendingCheckout");
        setLoading(false);
        setCheckout(null);
        setError("Your checkout session has expired. Seats are no longer held.");
        return;
      }

      const checkoutData = backendBooking
        ? {
            ...parsed,
            status: backendBooking.status,
            totalCents: backendBooking.totalCents,
          }
        : parsed;

      setCheckout(checkoutData);
      setLoading(false);
      startCountdown(deadline);
    } catch {
      sessionStorage.removeItem("pendingCheckout");
      setLoading(false);
      setCheckout(null);
      setError("Unable to load your booking. It may have expired.");
    }
  }

  function startCountdown(deadlineMs) {
    function tick() {
      const remaining = Math.max(0, Math.ceil((deadlineMs - Date.now()) / 1000));
      if (remaining <= 0) {
        stopCountdown();
        setError("Your checkout session has expired. Seats are no longer held.");
        if (checkout) {
          cancelBooking(checkout.reference).catch(() => {});
        }
        sessionStorage.removeItem("pendingCheckout");
        setCheckout(null);
      }
    }
    tick();
    countdownTimer = setInterval(tick, 1000);
  }

  function stopCountdown() {
    if (countdownTimer) {
      clearInterval(countdownTimer);
      countdownTimer = null;
    }
  }

  function validateCard() {
    if (cardName.trim().length < 2) {
      return { field: "name", message: "Enter the name on the card." };
    }
    const digits = cardNumber.replace(/\D/g, "");
    if (digits.length < 13 || digits.length > 19) {
      return { field: "number", message: "Enter a valid card number (13 to 19 digits)." };
    }
    const match = /^(\d{2})\/(\d{2})$/.exec(cardExpiry.trim());
    if (!match) {
      return { field: "expiry", message: "Enter the expiry date as MM/YY." };
    }
    const month = Number(match[1]);
    const year = 2000 + Number(match[2]);
    const now = new Date();
    const expired =
      year < now.getFullYear() ||
      (year === now.getFullYear() && month < now.getMonth() + 1);
    if (month < 1 || month > 12 || expired) {
      return { field: "expiry", message: "That expiry date is invalid or has passed." };
    }
    if (!/^\d{3,4}$/.test(cardCvc.trim())) {
      return { field: "cvc", message: "Enter the 3 or 4 digit CVC." };
    }
    return null;
  }

  async function handlePay(evt) {
    evt.preventDefault();
    setError(null);
    setResult(null);

    const problem = validateCard();
    if (problem) {
      setError(problem.message);
      return;
    }

    if (!checkout) return;

    try {
      const response = await pay({
        reference: checkout.reference,
        shouldDecline: simulateDecline,
      });

      stopCountdown();
      setResult({
        message: `Payment confirmed. Booking ${response.booking.reference} is now paid.`,
        kind: "success",
      });
      sessionStorage.removeItem("pendingCheckout");
    } catch (err) {
      if (err instanceof ApiError && err.code === "PAYMENT_DECLINED") {
        setResult({
          message:
            "Card declined. Your booking is still pending — correct the card and try again.",
          kind: "error",
        });
      } else {
        setError(err.message || "Payment failed. Try again.");
      }
    }
  }

  if (loading) return <Loading message="Loading checkout…" />;

  if (!checkout) {
    return (
      <div className="checkout-page checkout-empty">
        <a href="#" className="back-link" onClick={(e) => { e.preventDefault(); navigate("/"); }}>
          ← Back to events
        </a>

        <h2>Checkout</h2>

        {error && <ErrorMessage message={error} />}

        <div className="state">
          <h3>No active booking</h3>
          <p>
            You don't have a pending checkout. Browse events, select tickets,
            and proceed to payment here.
          </p>
          <button className="primary" onClick={() => navigate("/")}>
            Explore Events
          </button>
        </div>
      </div>
    );
  }

  const remaining = Math.max(
    0,
    Math.ceil((checkout.expiresAt - Date.now()) / 1000)
  );
  const m = Math.floor(remaining / 60);
  const s = remaining % 60;

  return (
    <div className="checkout-page">
      <a href="#" className="back-link" onClick={(e) => { e.preventDefault(); navigate("/"); }}>
        ← Back to events
      </a>

      <h2>Checkout</h2>

      {error && <ErrorMessage message={error} />}

      {result && (
        <div className={`message ${result.kind}`}>{result.message}</div>
      )}

      {!result && (
        <section className="checkout">
          <div className="summary">
            <p>Event: {checkout.eventTitle}</p>
            <p>Ticket: {checkout.tierName}</p>
            <p>Quantity: {checkout.quantity}</p>
            <p>Unit price: {formatCurrency(checkout.tierPriceCents)}</p>
            <p className="total">Total: {formatCurrency(checkout.totalCents)}</p>
          </div>

          <div className="countdown">
            Seats held: {m}:{String(s).padStart(2, "0")}
          </div>

          <form onSubmit={handlePay}>
            <div className="card-fields">
              <div className="field">
                <label htmlFor="card-name">Name on card</label>
                <input
                  id="card-name"
                  type="text"
                  required
                  placeholder="e.g. Alice Johnson"
                  value={cardName}
                  onChange={(e) => setCardName(e.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="card-number">Card number</label>
                <input
                  id="card-number"
                  type="text"
                  required
                  placeholder="•••• •••• •••• ••••"
                  maxLength="23"
                  inputMode="numeric"
                  autoComplete="cc-number"
                  value={cardNumber}
                  onChange={(e) => {
                    const digits = e.target.value.replace(/\D/g, "").slice(0, 19);
                    setCardNumber(digits.match(/.{1,4}/g)?.join(" ") ?? "");
                  }}
                />
              </div>
              <div className="field">
                <label htmlFor="card-expiry">Expiry (MM/YY)</label>
                <input
                  id="card-expiry"
                  type="text"
                  required
                  placeholder="MM/YY"
                  maxLength="5"
                  value={cardExpiry}
                  onChange={(e) => {
                    const digits = e.target.value.replace(/\D/g, "").slice(0, 4);
                    setCardExpiry(
                      digits.length > 2
                        ? `${digits.slice(0, 2)}/${digits.slice(2)}`
                        : digits
                    );
                  }}
                />
              </div>
              <div className="field">
                <label htmlFor="card-cvc">CVV</label>
                <input
                  id="card-cvc"
                  type="text"
                  required
                  placeholder="•••"
                  maxLength="4"
                  inputMode="numeric"
                  autoComplete="cc-csc"
                  value={cardCvc}
                  onChange={(e) => setCardCvc(e.target.value.replace(/\D/g, "").slice(0, 4))}
                />
              </div>
            </div>

            <div className="field" style={{ marginTop: "0.5rem" }}>
              <label>
                <input
                  type="checkbox"
                  checked={simulateDecline}
                  onChange={(e) => setSimulateDecline(e.target.checked)}
                />
                Simulate a declined card (test retry)
              </label>
            </div>

            <div className="form-actions">
              <button type="submit" className="primary">
                Pay {formatCurrency(checkout.totalCents).replace("₦", "")}
              </button>
              <button
                type="button"
                onClick={async () => {
                  try {
                    await cancelBooking(checkout.reference);
                  } catch (err) {
                    if (!(err instanceof ApiError && err.code === "NOT_FOUND")) {
                      setError(err.message || "Could not cancel the booking.");
                      return;
                    }
                  }
                  stopCountdown();
                  sessionStorage.removeItem("pendingCheckout");
                  navigate("/");
                }}
              >
                Cancel
              </button>
            </div>
          </form>
        </section>
      )}
    </div>
  );
}
