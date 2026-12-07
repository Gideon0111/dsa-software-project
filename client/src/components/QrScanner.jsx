import { useEffect, useRef, useState } from "react";
import jsQR from "../vendor/jsqr.js";
import { createScanGate } from "../utils/scanGate.js";

// Reads QR codes from the device camera and passes each new code to onCode.
// Uses the browser's built-in detector when it exists, and the vendored jsQR decoder otherwise.
// Cameras only work on a secure connection (https or localhost).
export default function QrScanner({ onCode }) {
  const videoRef = useRef(null);
  const canvasRef = useRef(null);
  const onCodeRef = useRef(onCode);
  onCodeRef.current = onCode;
  const [status, setStatus] = useState("starting");
  const [message, setMessage] = useState(null);

  useEffect(() => {
    let stream = null;
    let timer = null;
    let cancelled = false;
    const gate = createScanGate({ cooldownMs: 3000 });
    const detector = "BarcodeDetector" in window ? new window.BarcodeDetector({ formats: ["qr_code"] }) : null;

    function fail(text) {
      setStatus("error");
      setMessage(text);
    }

    async function readFrame() {
      const video = videoRef.current;
      if (!video || video.readyState < 2 || !video.videoWidth) return null;
      if (detector) {
        const found = await detector.detect(video);
        return found[0]?.rawValue ?? null;
      }
      const canvas = canvasRef.current;
      const w = video.videoWidth;
      const h = video.videoHeight;
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      ctx.drawImage(video, 0, 0, w, h);
      const pixels = ctx.getImageData(0, 0, w, h);
      return jsQR(pixels.data, w, h)?.data ?? null;
    }

    async function tick() {
      if (cancelled) return;
      try {
        const code = await readFrame();
        if (code && gate.accept(code)) onCodeRef.current(code);
      } catch {
        // A bad frame is not an error for the user; the next frame is tried.
      }
      if (!cancelled) timer = setTimeout(tick, 200);
    }

    async function start() {
      if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
        return fail("The camera needs a secure connection (https or localhost). Paste the code instead.");
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        const video = videoRef.current;
        video.srcObject = stream;
        await video.play();
        setStatus("scanning");
        tick();
      } catch (err) {
        fail(
          err?.name === "NotAllowedError"
            ? "Camera permission was refused. Allow the camera in the browser settings."
            : "Could not open the camera. Paste the code instead.",
        );
      }
    }

    start();
    return () => {
      cancelled = true;
      clearTimeout(timer);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  return (
    <div style={{ display: "grid", gap: "0.5rem", maxWidth: "24rem" }}>
      <video ref={videoRef} playsInline muted style={{ width: "100%", borderRadius: "0.5rem", background: "#000" }} />
      <canvas ref={canvasRef} style={{ display: "none" }} />
      {status === "starting" && <small>Starting camera…</small>}
      {status === "scanning" && <small>Point the camera at the attendee's QR code.</small>}
      {message && <div className="message error">{message}</div>}
    </div>
  );
}
