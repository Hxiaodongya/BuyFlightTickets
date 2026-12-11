import assert from "node:assert/strict";
import test from "node:test";
import { findNextCollection, getQuoteSummary, getQuoteTableView } from "../src/dashboard/dashboard-model.js";
import { formatQuoteCsv } from "../src/dashboard/data-download.js";

const origin = {
  planId: "hgh-cgq",
  travelDate: "2027-02-04",
  captureDate: "2026-11-19",
  capturedAt: "2026-11-19T01:00:00Z",
  airlineCode: "GJ",
  flightNo: "GJ8567",
};

test("separates the historical minimum, latest day's range, and distinct monitored flights", () => {
  const rows = [
    { ...origin, id: "old", listedFareCny: 1650 },
    { ...origin, id: "latest", captureDate: "2026-11-20", listedFareCny: 1900 },
    { ...origin, id: "other", captureDate: "2026-11-20", flightNo: "GJ8087", listedFareCny: 5300 },
    { ...origin, id: "tie", travelDate: "2027-02-05", listedFareCny: 1650 },
  ];
  const summary = getQuoteSummary(rows, { now: new Date(2026, 10, 20, 12) });
  assert.equal(summary.lowest.id, "old");
  assert.deepEqual(summary.lowestIds, ["old", "tie"]);
  assert.equal(summary.todayLowest.id, "latest");
  assert.deepEqual(summary.latestRange, { date: "2026-11-20", min: 1900, max: 5300, count: 2 });
  assert.equal(summary.flightCount, 3);
  assert.equal(summary.quoteCount, 4);
});

test("summarizes every quote for the active route, independent of dashboard filters", () => {
  const rows = [
    { ...origin, id: "old-route-quote", listedFareCny: 1200 },
    { ...origin, id: "today-route-quote", captureDate: "2026-12-11", capturedAt: "2026-12-11T01:00:00Z", listedFareCny: 1700 },
    { ...origin, id: "today-route-quote-2", captureDate: "2026-12-11", capturedAt: "2026-12-11T02:00:00Z", flightNo: "GJ8087", listedFareCny: 2300 },
    { ...origin, id: "other-route-quote", planId: "pek-pvg", captureDate: "2026-12-11", listedFareCny: 800 },
  ];

  const summary = getQuoteSummary(rows, { planId: "hgh-cgq", now: new Date(2026, 11, 11, 12) });

  assert.equal(summary.lowest.id, "old-route-quote");
  assert.equal(summary.todayLowest.id, "today-route-quote");
  assert.deepEqual(summary.latestRange, { date: "2026-12-11", min: 1700, max: 2300, count: 2 });
  assert.equal(summary.flightCount, 2);
  assert.equal(summary.quoteCount, 3);
});

test("leaves the historical price and latest range absent when no quotes match", () => {
  assert.deepEqual(getQuoteSummary([]), {
    lowest: null, lowestIds: [], todayLowest: null,
    latestRange: null, flightCount: 0, quoteCount: 0,
  });
});

test("shows today's collection date by default and exports earlier quotes in the selected sort order", () => {
  const older = { ...origin, id: "older", listedFareCny: 1400 };
  const today = { ...origin, id: "today", captureDate: "2026-11-20", listedFareCny: 1900 };
  const now = new Date(2026, 10, 20, 0, 15);
  const view = getQuoteTableView([today, older], { now });

  assert.equal(view.captureDate, "2026-11-20");
  assert.deepEqual(view.captureDates, ["2026-11-20", "2026-11-19"]);
  assert.deepEqual(view.visibleRows, [today]);
  assert.deepEqual(view.exportRows, [older, today]);
});

test("keeps earlier quotes selectable and downloadable before today's first collection", () => {
  const older = { ...origin, id: "older", listedFareCny: 1400 };
  const now = new Date(2026, 10, 20);
  const view = getQuoteTableView([older], { now });

  assert.deepEqual(view.visibleRows, []);
  assert.deepEqual(view.exportRows, [older]);
  assert.match(formatQuoteCsv(view.exportRows), /2026-11-19,1400/);
  assert.deepEqual(getQuoteTableView([older], { now, captureDate: "2026-11-19" }).visibleRows, [older]);
  assert.deepEqual(getQuoteTableView([older], { now, captureDate: "all" }).visibleRows, [older]);
});

test("shows the next registered alarm only for eligible plans in the selected route", () => {
  const plans = [
    { id: "hgh-cgq", enabled: true },
    { id: "pek-pvg", enabled: true },
    { id: "disabled", enabled: false },
    { id: "missing", enabled: true },
  ];
  const alarms = [
    { name: "daily-collection:hgh-cgq", scheduledTime: 3000 },
    { name: "daily-collection:pek-pvg", scheduledTime: 2000 },
    { name: "daily-collection:disabled", scheduledTime: 1100 },
    { name: "daily-collection:deleted", scheduledTime: 1150 },
    { name: "unrelated:pek-pvg", scheduledTime: 1200 },
  ];
  assert.deepEqual(findNextCollection(plans, alarms, "", 1000), { planId: "pek-pvg", scheduledTime: 2000 });
  assert.deepEqual(findNextCollection(plans, alarms, "hgh-cgq", 1000), { planId: "hgh-cgq", scheduledTime: 3000 });
  assert.equal(findNextCollection(plans, alarms, "missing", 1000), null);
  assert.equal(findNextCollection(plans, alarms, "disabled", 1000), null);
  assert.equal(findNextCollection(plans, alarms, "pek-pvg", 2500), null);
});
