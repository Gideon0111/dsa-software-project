import { useState } from "react";
import qrcode from "../vendor/qrcode-generator.js";
import { getTicketToken } from "../services/api.js";

// Shows a paid booking's QR code. The code holds only a signed token
// (booking reference and issue time), never the attendee's name or email.
export default function TicketQr({ reference }) {
  const [src, setSrc] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [token, setToken] = useState(null);
  const [copied, setCopied] = useState(false);

  async function show() {
    setLoading(true);
    setError(null);
    try {
      const { token: issued } = await getTicketToken(reference);
      setToken(issued);
      const qr = qrcode(0, "M");
      qr.addData(issued);
      qr.make();
      setSrc(qr.createDataURL(4, 8));
    } catch (err) {
      setError(err.message || "Unable to load the QR code.");
    } finally {
      setLoading(false);
    }
  }

  async function copyCode() {
    try {
      await navigator.clipboard.writeText(token);
      setCopied(true);
    } catch {
      setError("Copy failed. Select the code and copy it by hand.");
    }
  }

  if (src) {
    return (
      <div>
        <img src={src} alt={`QR code for booking ${reference}`} width={160} height={160} />
        <label htmlFor={`code-${reference}`} style={{ display: "block", fontSize: "0.8rem", marginTop: "0.5rem" }}>
          Ticket code (if the scanner cannot read the QR, staff can paste this):
        </label>
        <textarea
          id={`code-${reference}`}
          readOnly
          rows={3}
          value={token}
          onFocus={(e) => e.target.select()}
          style={{ width: "100%", maxWidth: "20rem", fontSize: "0.7rem" }}
        />
        <div>
          <button type="button" className="secondary" style={{ fontSize: "0.85rem" }} onClick={copyCode}>
            {copied ? "Copied" : "Copy code"}
          </button>
        </div>
        {error && <div className="message error">{error}</div>}
      </div>
    );
  }
  return (
    <div>
      <button
        type="button"
        className="secondary"
        disabled={loading}
        style={{ padding: "0.25rem 0.6rem", fontSize: "0.85rem" }}
        onClick={show}
      >
        {loading ? "Loading…" : "Show QR"}
      </button>
      {error && <div className="message error">{error}</div>}
    </div>
  );
}
