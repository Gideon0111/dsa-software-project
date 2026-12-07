import { useEffect, useRef, useState } from "react";
import { listEvents, checkInTicket, getCheckinSummary } from "../services/api.js";
import QrScanner from "./QrScanner.jsx";

// Door check-in, a tab on the staff dashboard. Staff pick the event, then either scan
// the attendee's QR with the camera or paste the ticket code. Shows counts and this
// session's admissions only, never a list of bookings.
export default function CheckInPanel() {
  const [events, setEvents] = useState([]);
  const [eventId, setEventId] = useState("");
  const [summary, setSummary] = useState(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [result, setResult] = useState(null);
  const [admitted, setAdmitted] = useState([]);
  const busyRef = useRef(false);

  useEffect(() => {
    listEvents()
      .then((response) => {
        const list = Array.isArray(response) ? response : response.events ?? [];
        setEvents(list);
        if (list.length > 0) setEventId(list[0].id);
      })
      .catch((err) => setResult({ ok: false, text: err.message || "Could not load events." }));
  }, []);

  useEffect(() => {
    if (!eventId) return;
    setSummary(null);
    refreshSummary(eventId);
  }, [eventId]);

  async function refreshSummary(id) {
    try {
      setSummary(await getCheckinSummary(id));
    } catch (err) {
      setSummary(null);
      setResult({ ok: false, text: err.message || "Could not load the check-in counts." });
    }
  }

  // Shared by the pasted-code form and the camera, so both follow the same rules.
  async function submitCode(ticketCode) {
    if (busyRef.current || !eventId) return;
    busyRef.current = true;
    setBusy(true);
    setResult(null);
    try {
      const res = await checkInTicket(ticketCode, eventId);
      const b = res.booking;
      setResult({ ok: true, text: `Admitted: ${b.customerName}, ${b.quantity} ticket${b.quantity === 1 ? "" : "s"}.` });
      setAdmitted((prev) => [{ name: b.customerName, quantity: b.quantity, at: new Date(b.checkedInAt) }, ...prev].slice(0, 10));
      refreshSummary(eventId);
    } catch (err) {
      setResult({ ok: false, text: err.message || "Check-in failed. Try again." });
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  function handleFormSubmit(e) {
    e.preventDefault();
    const typed = code.trim();
    setCode("");
    submitCode(typed);
  }

  const selected = events.find((ev) => ev.id === eventId);

  return (
    <section style={{ marginTop: "1rem" }}>
      <h3>Check in at the door</h3>

      {events.length === 0 ? (
        <p>No published events yet.</p>
      ) : (
        <>
          <label htmlFor="checkin-event">Event</label>
          <select id="checkin-event" value={eventId} onChange={(e) => setEventId(e.target.value)} style={{ display: "block", marginBottom: "0.75rem" }}>
            {events.map((ev) => (
              <option key={ev.id} value={ev.id}>
                {ev.title} · {new Date(ev.startsAt).toLocaleString()}
              </option>
            ))}
          </select>

          {summary && (
            <p role="status">
              <strong>{summary.checkedInTickets}</strong> checked in of <strong>{summary.paidTickets}</strong> paid tickets
              {selected ? ` for ${selected.title}` : ""}.
            </p>
          )}

          <div style={{ display: "grid", gap: "0.75rem", maxWidth: "32rem" }}>
            <button type="button" className={scanning ? "secondary" : "primary"} onClick={() => setScanning((s) => !s)}>
              {scanning ? "Stop camera" : "Scan QR with camera"}
            </button>

            {scanning && <QrScanner onCode={(scanned) => submitCode(scanned)} />}

            <form onSubmit={handleFormSubmit} style={{ display: "grid", gap: "0.5rem" }}>
              <label htmlFor="checkin-code">Or paste the ticket code</label>
              <textarea id="checkin-code" rows={3} value={code} onChange={(e) => setCode(e.target.value)} />
              <button type="submit" className="secondary" disabled={busy || !eventId || !code.trim()}>
                {busy ? "Checking…" : "Check in"}
              </button>
            </form>
          </div>

          {result && (
            <div className={result.ok ? "message" : "message error"} role="status" style={{ marginTop: "0.75rem" }}>
              {result.text}
            </div>
          )}

          {admitted.length > 0 && (
            <div style={{ marginTop: "1rem" }}>
              <h4>Admitted this session</h4>
              <ul>
                {admitted.map((a, i) => (
                  <li key={i}>
                    {a.name} · {a.quantity} ticket{a.quantity === 1 ? "" : "s"} · {a.at.toLocaleTimeString()}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </section>
  );
}
