import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { paginate, parsePageParams, DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE } from "../src/domain/pagination.js";
import { ErrorCode } from "../src/domain/errors.js";
import { startTestServer, seedPublishedEvent } from "./apiHelpers.js";

const DAY = 24 * 60 * 60 * 1000;
const list = (n) => Array.from({ length: n }, (_, i) => i + 1);

describe("pagination (pure function)", () => {
  test("cuts the requested page and reports totals", () => {
    const p = paginate(list(25), { page: 2, pageSize: 10 });
    assert.deepEqual(p.items, [11, 12, 13, 14, 15, 16, 17, 18, 19, 20]);
    assert.deepEqual(
      { page: p.page, pageSize: p.pageSize, total: p.total, totalPages: p.totalPages },
      { page: 2, pageSize: 10, total: 25, totalPages: 3 },
    );
  });

  test("the last page is shorter, and an exact multiple adds no empty page", () => {
    assert.deepEqual(paginate(list(25), { page: 3, pageSize: 10 }).items, [21, 22, 23, 24, 25]);
    assert.equal(paginate(list(20), { page: 1, pageSize: 10 }).totalPages, 2);
  });

  test("a page past the end is empty, and an empty list still has 1 page", () => {
    assert.deepEqual(paginate(list(5), { page: 9, pageSize: 10 }).items, []);
    const empty = paginate([], { page: 1, pageSize: 10 });
    assert.deepEqual([empty.items, empty.total, empty.totalPages], [[], 0, 1]);
  });

  test("uses defaults, and never changes the input list", () => {
    const input = list(30);
    const p = paginate(input, {});
    assert.equal(p.page, 1);
    assert.equal(p.pageSize, DEFAULT_PAGE_SIZE);
    assert.equal(input.length, 30);
  });

  test("rejects bad page numbers, page sizes and non-lists with VALIDATION", () => {
    for (const bad of [{ page: 0 }, { page: -1 }, { page: 1.5 }, { page: NaN }, { pageSize: 0 }, { pageSize: MAX_PAGE_SIZE + 1 }, { pageSize: 2.5 }]) {
      assert.throws(() => parsePageParams(bad), (e) => e.code === ErrorCode.VALIDATION, JSON.stringify(bad));
    }
    assert.throws(() => paginate("nope", {}), (e) => e.code === ErrorCode.VALIDATION);
  });
});

describe("GET /api/events pagination", () => {
  let server;
  before(async () => {
    server = await startTestServer();
    // 13 events on different days (dates relative to now, so they are always in the future),
    // in 2 cities. Titles sort in the same order as the dates.
    for (let i = 1; i <= 13; i += 1) {
      await seedPublishedEvent(server.json, "owner", {
        title: `Paged Event ${String(i).padStart(2, "0")}`,
        city: i % 2 === 0 ? "Abuja" : "Lagos",
        startsAt: new Date(Date.now() + (10 + i) * DAY).toISOString(),
      });
    }
  });
  after(() => server.stop());

  test("without page params the full list is returned, exactly as before", async () => {
    const res = await server.json("/api/events");
    assert.equal(res.status, 200);
    assert.equal(res.body.events.length, 13);
    assert.deepEqual(Object.keys(res.body), ["events"]);
  });

  test("returns pages in the chosen sort order with no overlaps or gaps", async () => {
    const seen = [];
    for (const page of [1, 2, 3]) {
      const res = await server.json(`/api/events?page=${page}&pageSize=5&sortBy=date`);
      assert.equal(res.status, 200);
      assert.deepEqual(res.body.pagination, { page, pageSize: 5, total: 13, totalPages: 3 });
      seen.push(...res.body.events.map((e) => e.title));
    }
    assert.equal(new Set(seen).size, 13);
    assert.deepEqual(seen, [...seen].sort());
  });

  test("filters apply before paging, and the city list ignores the chosen city", async () => {
    const res = await server.json("/api/events?page=1&pageSize=5&city=Abuja");
    assert.equal(res.body.pagination.total, 6);
    assert.ok(res.body.events.every((e) => e.city === "Abuja"));
    assert.deepEqual(res.body.cities, ["Abuja", "Lagos"]);
  });

  test("bad paging values are a 400 VALIDATION error", async () => {
    for (const qs of ["page=0", "page=abc", "page=", "pageSize=0", "pageSize=101"]) {
      const res = await server.json(`/api/events?${qs}`);
      assert.equal(res.status, 400, qs);
      assert.equal(res.body.error.code, "VALIDATION", qs);
    }
  });
});
