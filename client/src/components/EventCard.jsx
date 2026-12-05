import { formatCurrency } from "../utils/formatCurrency.js";

export default function EventCard({ event, onClick, canBook = true }) {
  const minPrice =
    event.minPriceCents === null ? null : formatCurrency(event.minPriceCents);
  const seats = event.seatsAvailable;

  return (
    <article
      className="card"
      onClick={() => onClick && onClick(event.id)}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === "Enter" && onClick) onClick(event.id);
      }}
    >
      <h2>{event.title}</h2>
      <div className="meta">
        <span>{event.city}</span>
        <span className="divider" aria-hidden="true">·</span>
        <span>{new Date(event.startsAt).toLocaleDateString(undefined, {
          day: "numeric",
          month: "short",
          year: "numeric",
        })}</span>
      </div>
      {minPrice ? <div className="price">From {minPrice}</div> : null}
      <div className="seats">
        {seats} seat{seats === 1 ? "" : "s"} left
      </div>
      {canBook && (
        <div className="actions">
          <span className="cta">Book ticket</span>
        </div>
      )}
    </article>
  );
}