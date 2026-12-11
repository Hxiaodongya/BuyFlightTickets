import assert from "node:assert/strict";
import test from "node:test";
import { filterObservations } from "../src/shared/chart-model.js";

function scheduledFlight(id, travelDate, departureTime, arrivalDate, arrivalTime) {
  return { id, travelDate, departureTime, arrivalDate, arrivalTime };
}

test("filters departures at an inclusive local datetime boundary", () => {
  const flights = [
    scheduledFlight("before", "2027-02-04", "17:29", "2027-02-04", "20:00"),
    scheduledFlight("at-boundary", "2027-02-04", "17:30", "2027-02-04", "20:30"),
    scheduledFlight("next-day", "2027-02-05", "05:30", "2027-02-05", "08:00"),
    scheduledFlight("unknown", "2027-02-04", null, "2027-02-04", "20:00"),
  ];

  assert.deepEqual(
    filterObservations(flights, { departureFrom: "2027-02-04 17:30" }).map(({ id }) => id),
    ["at-boundary", "next-day"],
  );
});

test("filters arrivals at an inclusive datetime boundary across midnight", () => {
  const flights = [
    scheduledFlight("before", "2027-02-04", "22:00", "2027-02-04", "23:59"),
    scheduledFlight("at-boundary", "2027-02-04", "22:00", "2027-02-05", "23:00"),
    scheduledFlight("after", "2027-02-04", "22:00", "2027-02-05", "23:01"),
    scheduledFlight("next-day", "2027-02-04", "22:00", "2027-02-06", "00:01"),
    scheduledFlight("unknown", "2027-02-04", "22:00", null, "23:00"),
  ];

  assert.deepEqual(
    filterObservations(flights, { arrivalUntil: "2027-02-05 23:00" }).map(({ id }) => id),
    ["before", "at-boundary"],
  );
});

test("applies earliest departure and latest arrival to the same flight", () => {
  const flights = [
    scheduledFlight("too-early", "2027-02-04", "17:29", "2027-02-05", "20:00"),
    scheduledFlight("inside-window", "2027-02-04", "17:30", "2027-02-05", "23:00"),
    scheduledFlight("too-late", "2027-02-04", "20:00", "2027-02-05", "23:01"),
    scheduledFlight("next-date", "2027-02-05", "05:30", "2027-02-05", "08:00"),
  ];

  assert.deepEqual(
    filterObservations(flights, {
      departureFrom: "2027-02-04 17:30",
      arrivalUntil: "2027-02-05 23:00",
    }).map(({ id }) => id),
    ["inside-window", "next-date"],
  );
});
