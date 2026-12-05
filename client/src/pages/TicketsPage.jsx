import { useState, useEffect } from "react";
import { listBookings, cancelBooking } from "../services/api.js";
import { useAuth } from "../context/AuthContext.jsx";
import { formatCurrency } from "../utils/formatCurrency.js";
import Loading from "../components/Loading.jsx";
import ErrorMessage from "../components/ErrorMessage.jsx";


const HOLD_MINUTES = 10;
const HOLD_MS = HOLD_MINUTES * 60 * 1000;

export default function TicketsPage({ navigate }) {
  const { isAuthenticated } = useAuth();
  const [bookings, setBookings] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    loadBookings();
  }, []);

  // Re-render every second so pending-booking countdowns stay live.
  useEffect(() => {
    const timer = setInterval(() => setTick((t) => t + 1), 1000);
    return () => clearInterval(timer);
  }, []);

  async function loadBookings() {
    setLoading(true);
    setError(null);
    try {
      const response = await listBookings();
      setBookings(response.bookings || []);
    } catch (err) {
      setError(err.message || "Unable to load your bookings. Try again.");
    } finally {
      setLoading(false);
    }
  }

  async function handleCancel(reference) {
    if (!window.confirm("Cancel this booking?")) return;
    try {
      await cancelBooking(reference);
      setBookings(bookings.filter((b) => b.reference !== reference));
    } catch (err) {
      setError(err.message || "Unable to cancel booking. Try again.");
    }
  }

  function timeLeft(createdAt, expiresAt) {
    const holdUntil = expiresAt ? new Date(expiresAt).getTime() : new Date(createdAt).getTime() + HOLD_MS;
    const remaining = Math.max(0, Math.ceil((holdUntil - Date.now()) / 1000));
    const m = Math.floor(remaining / 60);
    const s = remaining % 60;
    return { remaining, m, s };
  }

  if (!isAuthenticated) {
    return (
      <div className="state error">
        Please <a href="#" onClick={(e) => { e.preventDefault(); navigate("/login"); }}>log in</a> to view your tickets.
      </div>
    );
  }

  if (loading) return <Loading message="Loading your tickets…" />;
  if (error) return <ErrorMessage message={error} />;

  if (bookings.length === 0) {
    return (
      <div className="state">
        <h2>No bookings yet</h2>
        <p>You haven't booked any tickets. Browse events and book your first ticket.</p>
        <button className="primary" onClick={() => navigate("/")}>
          Browse Events
        </button>
      </div>
    );
  }

  return (
    <div className="tickets-page">
      <h2>My Tickets</h2>

      <table className="tickets-table">
        <thead>
          <tr>
            <th>Event</th>
            <th>Date &amp; Venue</th>
            <th>Ticket</th>
            <th>Qty</th>
            <th>Total</th>
            <th>Status</th>
            <th>Action</th>
          </tr>
        </thead>
        <tbody>
          {bookings.map((booking) => {
            const isPending = booking.status === "pending";
            const { remaining, m, s } = isPending ? timeLeft(booking.createdAt, booking.expiresAt) : { remaining: 0, m: 0, s: 0 };
            const expired = isPending && remaining === 0;
            return (
              <tr key={booking.reference}>
                <td>{booking.eventTitle}</td>
                <td>
                  {new Date(booking.eventStartsAt).toLocaleDateString(undefined, {
                    day: "numeric",
                    month: "short",
                    year: "numeric",
                  })}
                  <br />
                  {booking.eventVenue}
                </td>
                <td>{booking.customerName}</td>
                <td>{booking.quantity}</td>
                <td>{formatCurrency(booking.totalCents)}</td>
                <td>
                  {expired && <span className="status-badge status-expired">Expired</span>}
                  {!expired && (
                    <span className={`status-badge status-${booking.status}`}>
                      {booking.status.charAt(0).toUpperCase() + booking.status.slice(1)}
                    </span>
                  )}
                </td>
                <td>
                  {expired && <span className="timer-expired">Seat released</span>}
                  {!expired && isPending && (
                    <>
                      <div className="timer-held">
                        Seat held: {m}:{String(s).padStart(2, "0")}
                      </div>
                      <button
                        type="button"
                        className="primary"
                        style={{ padding: "0.25rem 0.6rem", fontSize: "0.85rem" }}
                        onClick={() => navigate(`/event?id=${booking.eventId}`)}
                      >
                        Complete Booking
                      </button>
                      <button
                        type="button"
                        className="danger"
                        style={{ padding: "0.25rem 0.6rem", fontSize: "0.85rem", marginLeft: "0.25rem" }}
                        onClick={() => handleCancel(booking.reference)}
                      >
                        Cancel
                      </button>
                    </>
                  )}
                  {!isPending && (
                    <button
                      type="button"
                      className="danger"
                      style={{ padding: "0.25rem 0.6rem", fontSize: "0.85rem" }}
                      disabled
                    >
                      {booking.status}
                    </button>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
