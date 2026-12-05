import { useState, useEffect } from "react";

import { useAuth } from "./context/AuthContext.jsx";
import HomePage from "./pages/HomePage.jsx";
import EventPage from "./pages/EventPage.jsx";
import CheckoutPage from "./pages/CheckoutPage.jsx";
import LoginPage from "./pages/LoginPage.jsx";
import TicketsPage from "./pages/TicketsPage.jsx";
import OrganizerPage from "./pages/OrganizerPage.jsx";
import StaffPage from "./pages/StaffPage.jsx";

//Navigation uses the browser's history API so the URL stays in sync
//without full page reloads. This avoids adding a routing library dependency.
export default function App() {
  const { isAuthenticated, logout, user } = useAuth();
  const [path, setPath] = useState(window.location.pathname + window.location.search);

  useEffect(() => {
    const onPopState = () => {
      setPath(window.location.pathname + window.location.search);
    };
    const onAuthRequired = () => {
      setPath("/login");
    };
    window.addEventListener("popstate", onPopState);
    window.addEventListener("auth:required", onAuthRequired);
    return () => {
      window.removeEventListener("popstate", onPopState);
      window.removeEventListener("auth:required", onAuthRequired);
    };
  }, []);

  const navigate = (to) => {
    window.history.pushState(null, "", to);
    setPath(window.location.pathname + window.location.search);
  };

  // Parse route
  const isHome = path === "/" || path === "/index.html";
  const isLogin = path === "/login" || path === "/login.html";
  const isEvent = path.startsWith("/event");
  const isCheckout = path === "/checkout" || path === "/checkout.html";
  const isTickets = path === "/tickets" || path === "/tickets.html";
  const isOrganizer = path === "/organizer" || path === "/organizer.html";
const isStaff = path === "/staff" || path === "/staff.html";

  // Extract event id from query string: /event?id=abc-123
  const urlParams = new URLSearchParams(window.location.search);
  const eventId = isEvent ? urlParams.get("id") : null;

  // Redirect unauthenticated users away from root to login.
  // Redirect authenticated users away from login to their role-based dashboard.
  const shouldRedirectToLogin = isHome && !isAuthenticated;
  const shouldRedirectFromLogin = isLogin && isAuthenticated;

  return (
    <div className="app">
      <header className="header">
        <nav className="nav">
          <button type="button" className="logo-button" onClick={() => navigate(isAuthenticated ? "/" : "/login")}>Events</button>
          {isAuthenticated ? (
            <>
              {user?.role === "attendee" && (
                <>
                  <a href="#" className="nav-link" onClick={(e) => { e.preventDefault(); navigate("/checkout"); }}>Checkout</a>
                  <a href="#" className="nav-link" onClick={(e) => { e.preventDefault(); navigate("/tickets"); }}>My Tickets</a>
                </>
              )}
              {user?.role === "organizer" && (
                <a href="#" className="nav-link" onClick={(e) => { e.preventDefault(); navigate("/organizer"); }}>Organizer Dashboard</a>
              )}
              {user?.role === "staff" && (
                <a href="#" className="nav-link" onClick={(e) => { e.preventDefault(); navigate("/staff"); }}>Staff Dashboard</a>
              )}
              <button
                type="button"
                className="nav-link danger"
                onClick={logout}
                style={{
                  background: "var(--color-danger)",
                  color: "#fff",
                  border: "1px solid var(--color-danger)",
                  fontWeight: "600",
                  boxShadow: "0 2px 4px rgba(220, 38, 38, 0.3)",
                }}
              >
                Logout
              </button>
              <span className="nav-user">{user?.name || user?.email}</span>
            </>
          ) : (
            <a href="#" className="nav-link" onClick={(e) => { e.preventDefault(); navigate("/login"); }}>Login</a>
          )}
        </nav>
      </header>

      <main className="main">
        {shouldRedirectToLogin && <LoginPage navigate={navigate} />}
        {shouldRedirectFromLogin && <LoginPage navigate={navigate} />}
        {!shouldRedirectToLogin && !shouldRedirectFromLogin && isHome && <HomePage navigate={navigate} />}
        {!shouldRedirectToLogin && !shouldRedirectFromLogin && isLogin && <LoginPage navigate={navigate} />}
        {!isAuthenticated && isEvent && (
          <div className="state error">
            Please <a href="#" className="link" onClick={(e) => { e.preventDefault(); navigate("/login"); }}>log in</a> to view event details and book tickets.
          </div>
        )}
        {isAuthenticated && isEvent && eventId && <EventPage eventId={eventId} navigate={navigate} />}
        {isCheckout && !isAuthenticated && <div className="state error">Please log in to access checkout.</div>}
        {isCheckout && isAuthenticated && user?.role !== "attendee" && (
          <div className="state error">Checkout is only available to attendees.</div>
        )}
        {isCheckout && isAuthenticated && user?.role === "attendee" && <CheckoutPage navigate={navigate} />}
        {isTickets && !isAuthenticated && <div className="state error">Please log in to view your tickets.</div>}
        {isTickets && isAuthenticated && user?.role !== "attendee" && (
          <div className="state error">My Tickets is only available to attendees.</div>
        )}
        {isTickets && isAuthenticated && user?.role === "attendee" && <TicketsPage navigate={navigate} />}
        {isOrganizer && (!isAuthenticated || user?.role !== "organizer") && (
          <div className="state error">Organizer access required.</div>
        )}
        {isOrganizer && isAuthenticated && user?.role === "organizer" && (
          <OrganizerPage navigate={navigate} />
        )}
        {isStaff && (!isAuthenticated || user?.role !== "staff") && (
          <div className="state error">Staff access required.</div>
        )}
        {isStaff && isAuthenticated && user?.role === "staff" && (
          <StaffPage navigate={navigate} />
        )}
        {(!isHome && !isLogin && !isEvent && !isCheckout && !isTickets && !isOrganizer) && (
          <HomePage navigate={navigate} />
        )}
      </main>
    </div>
  );
}