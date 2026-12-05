export default function Loading({ message = "Loading…" }) {
  return (
    <div className="state">
      <div className="spinner" aria-hidden="true"></div>
      <p>{message}</p>
    </div>
  );
}