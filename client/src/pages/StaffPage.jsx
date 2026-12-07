import CheckInPanel from "../components/CheckInPanel.jsx";
import { useState, useEffect } from "react";
import { listAllBookings } from "../services/api.js";
import { formatCurrency } from "../utils/formatCurrency.js";
import { summarizeLedger } from "../utils/ledger.js";
import { useAuth } from "../context/AuthContext.jsx";
import Loading from "../components/Loading.jsx";
import ErrorMessage from "../components/ErrorMessage.jsx";

const HOLD_MINUTES = 10;
const HOLD_MS = HOLD_MINUTES * 60 * 1000;

export default function StaffPage({ navigate }) {
  const { isAuthenticated, user } = useAuth();
  const [bookings, setBookings] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [tick, setTick] = useState(0);
  const [tab, setTab] = useState("dashboard");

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
      const response = await listAllBookings();
      setBookings(response.bookings || []);
    } catch (err) {
      setError(err.message || "Unable to load ticket sales. Try again.");
    } finally {
      setLoading(false);
    }
  }

  function timeLeft(createdAt, expiresAt) {
    const holdUntil = expiresAt ? new Date(expiresAt).getTime() : new Date(createdAt).getTime() + HOLD_MS;
    const remaining = Math.max(0, Math.ceil((holdUntil - Date.now()) / 1000));
    const m = Math.floor(remaining / 60);
    const s = remaining % 60;
    return { remaining, m, s };
  }

  function displayStatus(booking) {
    if (booking.status === "pending") {
      const { remaining } = timeLeft(booking.createdAt, booking.expiresAt);
      return remaining === 0 ? "expired" : "pending";
    }
    return booking.status;
  }

  if (!isAuthenticated || user?.role !== "staff") {
    return (
      <div className="state error">
        Staff access required. Please
        <a href="#" onClick={(e) => { e.preventDefault(); navigate("/login"); }}>log in</a>
        as a staff member.
      </div>
    );
  }

  if (loading) return <Loading message="Loading staff dashboard…" />;
  if (error) return <ErrorMessage message={error} />;

  // Aggregate statistics (use real-time display status)
  const totalBookings = bookings.length;
  // Net of refunds, and counts a seat as sold only if it was charged and not fully refunded.
  const { revenueCents: totalRevenue, ticketsSold: totalTicketsSold } = summarizeLedger(bookings);
  const pendingBookings = bookings.filter((b) => displayStatus(b) === "pending").length;
  const expiredBookings = bookings.filter((b) => displayStatus(b) === "expired").length;

  if (!isAuthenticated || user?.role !== "staff") {
    return (
      <div className="state error">
        Staff access required. Please log in as a staff member.
      </div>
    );
  }

  if (loading) return <Loading message="Loading staff dashboard…" />;
  if (error) return <ErrorMessage message={error} />;

  return (
    <div className="staff-page">
      <header className="staff-header">
        <h2>Staff Dashboard</h2>
        <p>Welcome, {user?.name || user?.email} ({user?.role})</p>
      </header>

      <nav role="tablist" style={{ display: "flex", gap: "0.5rem", margin: "0.75rem 0" }}>
        {[["dashboard", "Dashboard"], ["checkin", "Check-in"]].map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={tab === key}
            className={tab === key ? "primary" : "secondary"}
            onClick={() => setTab(key)}
          >
            {label}
          </button>
        ))}
      </nav>
      {tab === "checkin" ? (
        <CheckInPanel />
      ) : (
      <>

      {/* Statistics cards */}
      <section className="staff-stats">
        <div className="stat-card">
          <h3>{totalBookings}</h3>
          <p>Total Bookings</p>
        </div>
        <div className="stat-card">
          <h3>{totalTicketsSold}</h3>
          <p>Tickets Sold</p>
        </div>
        <div className="stat-card">
          <h3>{formatCurrency(totalRevenue)}</h3>
          <p>Net Revenue (after refunds)</p>
        </div>
        <div className="stat-card">
          <h3>{pendingBookings}</h3>
          <p>Pending Bookings</p>
        </div>
        <div className="stat-card">
          <h3>{expiredBookings}</h3>
          <p>Expired Bookings</p>
        </div>
      </section>

      {/* Bookings table */}
      <section className="card">
        <h3>All Ticket Sales</h3>
        {bookings.length === 0 && (
          <div className="state">
            <p>No ticket sales yet.</p>
          </div>
        )}
        <table className="tickets-table">
          <thead>
            <tr>
              <th>Reference</th>
              <th>Event</th>
              <th>Attendee</th>
              <th>Attendee Role</th>
              <th>Qty</th>
              <th>Total</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {bookings.map((booking) => {
              const isPending = booking.status === "pending";
              const { remaining, m, s } = isPending ? timeLeft(booking.createdAt, booking.expiresAt) : { remaining: 0, m: 0, s: 0 };
              const expired = isPending && remaining === 0;
              const displayStat = expired ? "expired" : booking.status;
              return (
                <tr key={booking.reference}>
                  <td>{booking.reference}</td>
                  <td>{booking.eventTitle}</td>
                  <td>{booking.customerName}</td>
                  <td>{booking.userRole}</td>
                  <td>{booking.quantity}</td>
                  <td>{formatCurrency(booking.totalCents)}</td>
                  <td>
                    {expired && (
                      <span className="status-badge status-expired">
                        Expired
                        <span className="timer-expired"> (seat released)</span>
                      </span>
                    )}
                    {!expired && (
                      <>
                        <span
                          className={`status-badge status-${displayStat}`}
                        >
                          {displayStat.charAt(0).toUpperCase() + displayStat.slice(1)}
                        </span>
                        {isPending && !expired && (
                          <div className="timer-held" style={{ fontSize: "0.75rem", marginTop: "0.25rem" }}>
                            {m}:{String(s).padStart(2, "0")} left
                          </div>
                        )}
                      </>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>
        </>
        )}
    </div>
  );
}
