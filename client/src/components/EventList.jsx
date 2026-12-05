import EventCard from "./EventCard.jsx";

export default function EventList({ events, onSelect, canBook = true }) {
  if (!events || events.length === 0) return null;

  return (
    <section className="events-grid" aria-label="Event listings">
      {events.map((event) => (
        <EventCard key={event.id} event={event} onClick={onSelect} canBook={canBook} />
      ))}
    </section>
  );
}