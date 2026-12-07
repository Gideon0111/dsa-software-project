import { useState, useEffect } from "react";

import { listEvents } from "../services/api.js";
import EventList from "../components/EventList.jsx";
import Loading from "../components/Loading.jsx";
import ErrorMessage from "../components/ErrorMessage.jsx";
import { useAuth } from "../context/AuthContext.jsx";


const PAGE_SIZE = 12;

export default function HomePage({ navigate }) {
  const { user } = useAuth();
  const canBook = user?.role === "attendee";
  const [events, setEvents] = useState([]);
  const [cities, setCities] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [pagination, setPagination] = useState({ page: 1, totalPages: 1, total: 0 });

  const [criteria, setCriteria] = useState({
    q: "",
    city: "",
    maxPriceCents: null,
    sortBy: "date",
    onlyAvailable: false,
    page: 1,
  });

  useEffect(() => {
    loadEvents();
  }, [criteria]);

  async function loadEvents() {
    setLoading(true);
    setError(null);
    try {
      const response = await listEvents({
        q: criteria.q || undefined,
        city: criteria.city || undefined,
        maxPriceCents: criteria.maxPriceCents,
        sortBy: criteria.sortBy,
        onlyAvailable: criteria.onlyAvailable,
        page: criteria.page,
        pageSize: PAGE_SIZE,
      });
      setEvents(response.events || []);
      setPagination(response.pagination || { page: 1, totalPages: 1, total: (response.events || []).length });

      // The server lists every city that matches the other filters, so the dropdown covers all pages.
      setCities(["", ...(response.cities || [])]);
    } catch (err) {
      setError(err.message || "Unable to load events. Try again later.");
    } finally {
      setLoading(false);
    }
  }

  // Changing a filter or the sort order goes back to page 1.
  function handleChange(field, value) {
    setCriteria((prev) => ({ ...prev, [field]: value, page: 1 }));
  }

  function goToPage(page) {
    setCriteria((prev) => ({ ...prev, page }));
    window.scrollTo({ top: 0 });
  }

  return (
    <div className="home-page">
      <h1>Find an Event</h1>

      {error && <ErrorMessage message={error} />}

      <div className="filters">
        <div className="field">
          <label htmlFor="search">Search by title or venue</label>
          <input
            id="search"
            type="search"
            placeholder="e.g. jazz, Lagos"
            value={criteria.q}
            onChange={(e) => handleChange("q", e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="city">City</label>
          <select
            id="city"
            value={criteria.city}
            onChange={(e) => handleChange("city", e.target.value)}
          >
            <option value="">All cities</option>
            {cities.map((city) => (
              <option key={city} value={city}>
                {city}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="maxPrice">Max price (₦)</label>
          <input
            id="maxPrice"
            type="number"
            placeholder="e.g. 5000"
            min="0"
            value={criteria.maxPriceCents === null ? "" : criteria.maxPriceCents / 100}
            onChange={(e) => {
              const raw = e.target.value.trim();
              if (raw === "") {
                handleChange("maxPriceCents", null);
              } else {
                const naira = Number(raw);
                if (Number.isFinite(naira) && naira >= 0) {
                  handleChange("maxPriceCents", Math.round(naira * 100));
                }
              }
            }}
          />
        </div>
        <div className="field">
          <label htmlFor="sortBy">Sort by</label>
          <select
            id="sortBy"
            value={criteria.sortBy}
            onChange={(e) => handleChange("sortBy", e.target.value)}
          >
            <option value="date">Date (earliest first)</option>
            <option value="price">Price (cheapest first)</option>
            <option value="availability">Most tickets left</option>
          </select>
        </div>
        <label style={{ display: "flex", alignItems: "center", gap: "0.5rem", fontWeight: 600 }}>
          <input
            type="checkbox"
            checked={criteria.onlyAvailable}
            onChange={(e) => handleChange("onlyAvailable", e.target.checked)}
          />
          Only events with seats left
        </label>
      </div>

      {loading && <Loading message="Loading events…" />}

      {!loading && events.length === 0 && !error && (
        <div className="state">No events match your filters.</div>
      )}

      {!loading && events.length > 0 && (
        <EventList
          events={events}
          onSelect={(id) => navigate(`/event?id=${encodeURIComponent(id)}`)}
          canBook={canBook}
        />
      )}

      {!loading && pagination.total > 0 && (
        <nav className="pagination" aria-label="Event pages">
          <button type="button" disabled={pagination.page <= 1} onClick={() => goToPage(pagination.page - 1)}>
            Previous
          </button>
          <span>
            Page {pagination.page} of {pagination.totalPages} ({pagination.total} events)
          </span>
          <button
            type="button"
            disabled={pagination.page >= pagination.totalPages}
            onClick={() => goToPage(pagination.page + 1)}
          >
            Next
          </button>
        </nav>
      )}
    </div>
  );
}