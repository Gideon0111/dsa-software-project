import { useState, useEffect } from "react";

import { listEvents } from "../services/api.js";
import EventList from "../components/EventList.jsx";
import Loading from "../components/Loading.jsx";
import ErrorMessage from "../components/ErrorMessage.jsx";
import { useAuth } from "../context/AuthContext.jsx";


export default function HomePage({ navigate }) {
  const { user } = useAuth();
  const canBook = user?.role === "attendee";
  const [events, setEvents] = useState([]);
  const [cities, setCities] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const [criteria, setCriteria] = useState({
    q: "",
    city: "",
    maxPriceCents: null,
    sortBy: "date",
    onlyAvailable: false,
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
      });
      const fetched = response.events || [];
      setEvents(fetched);

      // Build the city dropdown from the fetched events.
      const citySet = new Set(fetched.map((e) => e.city));
      setCities(["", ...Array.from(citySet).sort()]);
    } catch (err) {
      setError(err.message || "Unable to load events. Try again later.");
    } finally {
      setLoading(false);
    }
  }

  function handleChange(field, value) {
    setCriteria((prev) => ({ ...prev, [field]: value }));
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
    </div>
  );
}