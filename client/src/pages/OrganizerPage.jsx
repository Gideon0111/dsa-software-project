import { useState, useEffect } from "react";

import { listEvents, createEvent, addTier, publishEvent, unpublishEvent } from "../services/api.js";
import { useAuth } from "../context/AuthContext.jsx";
import { formatCurrency } from "../utils/formatCurrency.js";
import Loading from "../components/Loading.jsx";
import ErrorMessage from "../components/ErrorMessage.jsx";

export default function OrganizerPage({ navigate }) {
  const { isAuthenticated, user } = useAuth();
  const [events, setEvents] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const [creating, setCreating] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newCity, setNewCity] = useState("");
  const [newVenue, setNewVenue] = useState("");
  const [newStartsAt, setNewStartsAt] = useState("");
  const [createError, setCreateError] = useState(null);

  const [addingTier, setAddingTier] = useState(null);
  const [tierName, setTierName] = useState("");
  const [tierPriceRaw, setTierPriceRaw] = useState("");
  const [tierPriceFormatted, setTierPriceFormatted] = useState("");
  const [tierCapacity, setTierCapacity] = useState("");
  const [tierError, setTierError] = useState(null);

  useEffect(() => {
    loadEvents();
  }, []);

  async function loadEvents() {
    setLoading(true);
    setError(null);
    try {
      const response = await listEvents({ mine: true });
      setEvents(response.events || []);
    } catch (err) {
      setError(err.message || "Unable to load your events. Try again.");
    } finally {
      setLoading(false);
    }
  }

  async function handleCreateEvent(evt) {
    evt.preventDefault();
    setCreateError(null);
    try {
      await createEvent({
        title: newTitle.trim(),
        city: newCity.trim(),
        venue: newVenue.trim(),
        startsAt: newStartsAt,
      });
      setCreating(false);
      setNewTitle("");
      setNewCity("");
      setNewVenue("");
      setNewStartsAt("");
      await loadEvents();
    } catch (err) {
      setCreateError(err.message || "Unable to create event. Try again.");
    }
  }

  async function handlePublish(eventId) {
    try {
      await publishEvent(eventId);
      await loadEvents();
    } catch (err) {
      setError(err.message || "Unable to publish event. Try again.");
    }
  }

  async function handleUnpublish(eventId) {
    try {
      await unpublishEvent(eventId);
      await loadEvents();
    } catch (err) {
      setError(err.message || "Unable to unpublish event. Try again.");
    }
  }

  async function handleAddTier(evt, eventId) {
    evt.preventDefault();
    setTierError(null);
    try {
      // Convert raw input (e.g. "1,500.00") to cents integer
      const digitsOnly = tierPriceRaw.replace(/[^0-9]/g, "");
      const priceCents = digitsOnly ? parseInt(digitsOnly, 10) : 0;

      await addTier(eventId, {
        name: tierName.trim(),
        priceCents,
        capacity: Number(tierCapacity),
      });
      setAddingTier(null);
      setTierName("");
      setTierPriceRaw("");
      setTierCapacity("");
      await loadEvents();
    } catch (err) {
      setTierError(err.message || "Unable to add tier. Try again.");
    }
  }

  if (!isAuthenticated || user?.role !== "organizer") {
    return (
      <div className="state error">
        Organizer access required. Please
        <a href="#" onClick={(e) => { e.preventDefault(); navigate("/login"); }}>log in</a>
        as an organizer.
      </div>
    );
  }

  if (loading) return <Loading message="Loading your events…" />;
  if (error) return <ErrorMessage message={error} />;

  return (
    <div className="organizer-page">
      <header className="organizer-header">
        <h2>Organizer Dashboard</h2>
        <p>Welcome, {user?.name || user?.email}</p>
      </header>

      {error && <ErrorMessage message={error} />}

      {/* Create event form */}
      <section className="card">
        <h3>{creating ? "Cancel" : "Create a New Event"}</h3>
        {!creating && (
          <button
            type="button"
            className="primary"
            onClick={() => setCreating(true)}
          >
            + Create Event
          </button>
        )}
        {creating && (
          <form onSubmit={handleCreateEvent} className="form">
            {createError && <ErrorMessage message={createError} />}
            <div className="field">
              <label htmlFor="org-title">Event Title</label>
              <input
                id="org-title"
                type="text"
                required
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="org-city">City</label>
              <input
                id="org-city"
                type="text"
                required
                value={newCity}
                onChange={(e) => setNewCity(e.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="org-venue">Venue</label>
              <input
                id="org-venue"
                type="text"
                required
                value={newVenue}
                onChange={(e) => setNewVenue(e.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="org-starts-at">Starts At</label>
              <input
                id="org-starts-at"
                type="datetime-local"
                required
                value={newStartsAt}
                onChange={(e) => setNewStartsAt(e.target.value)}
              />
            </div>
            <div className="form-actions">
              <button
                type="submit"
                className="primary"
                disabled={!newTitle || !newCity || !newVenue || !newStartsAt}
              >
                Create Event
              </button>
              <button
                type="button"
                className="danger"
                onClick={() => setCreating(false)}
              >
                Cancel
              </button>
            </div>
          </form>
        )}
      </section>

      {/* Events list */}
      <section className="events-section">
        <h3>Your Events</h3>

        {events.length === 0 && (
          <div className="state">
            <p>No events yet. Create your first event above.</p>
          </div>
        )}

        {events.map((event) => (
          <article key={event.id} className="event-card organizer-event-card">
            <div className="event-info">
              <h4>{event.title}</h4>
              <p>
                {event.city} · {event.venue}<br />
                {new Date(event.startsAt).toLocaleString(undefined, {
                  day: "numeric",
                  month: "short",
                  year: "numeric",
                  hour: "2-digit",
                  minute: "2-digit",
                })}
              </p>
              <span
                className={`status-badge status-${event.status.toLowerCase()}`}
              >
                {event.status}
              </span>
              <p>
                {event.tierCount} tier(s) · {event.seatsAvailable} seat(s) available
              </p>
            </div>

            <div className="event-actions">
              {event.status === "DRAFT" && (
                <>
                  <button
                    type="button"
                    className="primary"
                    onClick={() => handlePublish(event.id)}
                  >
                    Publish
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => setAddingTier(event.id)}
                  >
                    + Add Tier
                  </button>
                </>
              )}
              {event.status === "PUBLISHED" && (
                <>
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => handleUnpublish(event.id)}
                  >
                    Unpublish
                  </button>
                  <button
                    type="button"
                    className="danger"
                    onClick={() => setAddingTier(event.id)}
                  >
                    + Add Tier
                  </button>
                </>
              )}
            </div>

            {addingTier === event.id && (
              <form onSubmit={(e) => handleAddTier(e, event.id)} className="form">
                {tierError && <ErrorMessage message={tierError} />}
                <div className="field">
                  <label htmlFor="tier-name">Tier Name</label>
                  <input
                    id="tier-name"
                    type="text"
                    required
                    placeholder="e.g. General Admission"
                    value={tierName}
                    onChange={(e) => setTierName(e.target.value)}
                  />
                </div>
                <div className="field">
                  <label htmlFor="tier-price">Price (₦)</label>
                  <input
                    id="tier-price"
                    type="text"
                    required
                    placeholder="e.g. 1500.00"
                    value={tierPriceFormatted}
                    onChange={(e) => {
                      const raw = e.target.value.replace(/[^0-9.]/g, "");
                      const parts = raw.split(".");
                      let integerPart = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ",");
                      let formatted = integerPart;
                      if (parts[1] !== undefined) {
                        formatted += "." + parts[1].slice(0, 2);
                      }
                      setTierPriceFormatted(formatted);
                      setTierPriceRaw(raw);
                    }}
                  />
                </div>
                <div className="field">
                  <label htmlFor="tier-capacity">Capacity</label>
                  <input
                    id="tier-capacity"
                    type="number"
                    required
                    min="1"
                    value={tierCapacity}
                    onChange={(e) => setTierCapacity(e.target.value)}
                  />
                </div>
                <div className="form-actions">
                  <button type="submit" className="primary">Add Tier</button>
                  <button
                    type="button"
                    className="danger"
                    onClick={() => setAddingTier(null)}
                  >
                    Cancel
                  </button>
                </div>
              </form>
            )}
          </article>
        ))}
      </section>
    </div>
  );
}