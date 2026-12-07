import { test, describe } from "node:test";
import assert from "node:assert/strict";
import qrcode from "../client/src/vendor/qrcode-generator.js";
import jsQR from "../client/src/vendor/jsqr.js";
import { signTicketToken, verifyTicketToken } from "../src/lib/ticketToken.js";

const SECRET = "round-trip-ticket-secret-0123456789";

// Draw a QR code as pixels, the way a camera would see it, then decode it.
function render(text, scale = 6, quiet = 4) {
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  const size = (n + quiet * 2) * scale;
  const rgba = new Uint8ClampedArray(size * size * 4).fill(255);
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
    if (!qr.isDark(r, c)) continue;
    for (let y = 0; y < scale; y++) for (let x = 0; x < scale; x++) {
      const i = (((r + quiet) * scale + y) * size + (c + quiet) * scale + x) * 4;
      rgba[i] = rgba[i + 1] = rgba[i + 2] = 0;
    }
  }
  return { rgba, size };
}

describe("ticket QR round trip", () => {
  test("a ticket token decodes back to the same token, and verifies", () => {
    const token = signTicketToken({ reference: "C88R-PGG2", issuedAt: "2026-12-06T19:21:10.000Z" }, SECRET);
    const { rgba, size } = render(token);
    const decoded = jsQR(rgba, size, size);
    assert.equal(decoded?.data, token);
    assert.deepEqual(verifyTicketToken(decoded.data, SECRET), { reference: "C88R-PGG2", issuedAt: "2026-12-06T19:21:10.000Z" });
  });

  test("a blank image decodes to nothing", () => {
    const size = 120;
    assert.equal(jsQR(new Uint8ClampedArray(size * size * 4).fill(255), size, size), null);
  });
});
