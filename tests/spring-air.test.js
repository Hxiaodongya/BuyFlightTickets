import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import { createCollector } from "../src/background/collector.js";
import { airlineAdapters, buildQuoteSearchUrl } from "../src/collectors/airline-config.js";
import { AIRLINE_NAMES, normalizeObservations, normalizePlan } from "../src/shared/domain.js";

const travelDate = "2026-12-20";
const plan = {
  id: "spring-plan",
  originCityId: "city-sha",
  destinationCityId: "city-szx",
  airlineCodes: ["9C"],
  travelDates: [travelDate],
};
const searchUrl = "https://flights.ch.com/SHA-SZX.html?Departure=%E4%B8%8A%E6%B5%B7&Arrival=%E6%B7%B1%E5%9C%B3&FDate=2026-12-20&DepartCityCode=&ArriveCityCode=&IsSearchDepAirport=false&IsSearchArrAirport=false&isOnlyZf=false&ANum=1&CNum=0&INum=0&IfRet=false&SType=01&MType=0&IsNew=1";
const readProjectFile = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");
const parserSource = await readProjectFile("src/collectors/price-parser.js");
const resultPageSource = await readProjectFile("src/collectors/result-page.js");
const parser = vm.runInNewContext(`${parserSource}\nglobalThis.FlightPriceParser`);
const manifest = JSON.parse(await readProjectFile("manifest.json"));

function element(text = "", selectors = {}, properties = {}) {
  return {
    innerText: text,
    textContent: text,
    getAttribute: (name) => properties.attributes?.[name] ?? null,
    getClientRects: () => properties.hidden ? [] : [{}],
    querySelector: (selector) => selectors[selector]?.[0] ?? null,
    querySelectorAll: (selector) => selectors[selector] ?? [],
    ...properties,
  };
}

function springCard({
  flightNames,
  departure = "21:30",
  arrival = "00:20 +1天",
  duration = "2小时 50分",
  arrow = "",
  price = "¥ 450起",
  hidden = false,
}) {
  return element(`${flightNames.join(" ")} ${departure} ${arrival} ${price}`, {
    ".f-base-info .f-c-name": flightNames.map((name) => element(name)),
    ".f-ori .f-time": [element(departure)],
    ".f-des .f-time": [element(arrival)],
    ".f-during .f-time": [element(duration)],
    ".f-during .f-arrow": [element(arrow)],
    ".p-info .price": [element(price)],
  }, { hidden });
}

function collectResultPage({ href = searchUrl, document, requestTravelDate = travelDate }) {
  let listener;
  let clock = 0;
  const context = vm.createContext({
    chrome: {
      runtime: {
        onMessage: { addListener(callback) { listener = callback; } },
        async sendMessage() { return null; },
      },
    },
    document,
    location: new URL(href),
    URL,
    Date: { now: () => clock },
    setTimeout(callback, delay) {
      clock += delay;
      queueMicrotask(callback);
      return 1;
    },
    clearTimeout() {},
    setInterval: () => 1,
    clearInterval() {},
  });
  vm.runInContext(`${parserSource}\n${resultPageSource}`, context);

  return new Promise((resolve) => listener({
    type: "GET_COLLECTION_REQUEST",
    requestId: "9c-run:0",
    airlineCode: "9C",
    searchUrl: href,
    travelDate: requestTravelDate,
    plan: { originCityName: "上海", destinationCityName: "深圳" },
  }, {}, resolve));
}

test("builds Spring Airlines city-level one-way search URLs for plans and quote jumps", () => {
  const normalizedPlan = normalizePlan(plan);
  assert.equal(AIRLINE_NAMES["9C"], "春秋航空");
  assert.equal(airlineAdapters["9C"].buildSearchUrl({ plan: normalizedPlan, travelDate }), searchUrl);
  assert.equal(buildQuoteSearchUrl({ ...plan, airlineCode: "9C", travelDate }), searchUrl);
  assert.equal(buildQuoteSearchUrl({ ...plan, airlineCode: "9C", travelDate: "2026-02-30" }), null);
});

test("registers Spring Airlines in the extension manifest", () => {
  const entry = manifest.content_scripts.find(({ matches }) =>
    matches.includes("https://flights.ch.com/*"),
  );
  assert.ok(entry?.js.includes("src/collectors/price-parser.js"));
  assert.ok(entry?.js.includes("src/collectors/result-page.js"));
  assert.match(manifest.description, /春秋航空/);
});

test("parses Spring Airlines nonstop, stopover, and connecting untaxed economy fares", () => {
  const cards = [
    springCard({
      flightNames: ["春秋航空 9C8955"],
      departure: "21:30",
      arrival: "00:20 +1天",
      duration: "2小时 50分",
      price: "¥ 450起",
    }),
    springCard({
      flightNames: ["春秋航空 9C8671"],
      departure: "06:55",
      arrival: "12:40",
      duration: "5小时 45分",
      arrow: "经停",
      price: "¥ 1,060起",
    }),
    springCard({
      flightNames: ["春秋航空 9C6165", "春秋航空 9C6185"],
      departure: "06:40",
      arrival: "16:55",
      duration: "停留 4小时 55分",
      arrow: "兰州中转",
      price: "¥ 930起",
    }),
    springCard({
      flightNames: ["春秋航空 9C8511"],
      price: "含税价 ¥ 880起",
    }),
    springCard({
      flightNames: ["其他航空 MU5101"],
      price: "¥ 520起",
    }),
    springCard({
      flightNames: ["春秋航空 9C8000"],
      price: "¥ 390起",
      hidden: true,
    }),
  ];

  const document = {
    querySelectorAll: (selector) => selector === ".flight-row .flight-block" ? cards : [],
  };
  const collection = JSON.parse(JSON.stringify(
    parser.collectVisibleRowsWithDiagnostics(document, "9C", travelDate),
  ));

  assert.deepEqual(
    collection.rows.map(({
      flightNo, listedFareCny, stopCount, transferCount, hasStopover,
      departureTime, arrivalTime, arrivalDayOffset, durationMinutes,
    }) => [
      flightNo, listedFareCny, stopCount, transferCount, hasStopover,
      departureTime, arrivalTime, arrivalDayOffset, durationMinutes,
    ]),
    [
      ["9C8955", 450, 0, 0, false, "21:30", "00:20", 1, 170],
      ["9C8671", 1060, 1, 0, true, "06:55", "12:40", null, 345],
      ["9C6165+9C6185", 930, 1, 1, null, "06:40", "16:55", null, null],
    ],
  );
  assert.deepEqual(collection.diagnostics, {
    candidateCount: 6,
    visibleCardCount: 5,
    flightNumberCardCount: 4,
    economyFareCardCount: 3,
    parsedRowCount: 3,
  });

  const observations = normalizeObservations(plan, "9C", collection.rows, "2026-12-14T08:00:00Z");
  assert.equal(observations[0].airlineName, "春秋航空");
  assert.equal(observations[0].arrivalDate, "2026-12-21");
});

test("collects Spring Airlines fares without pausing on anti-fraud code notices", async () => {
  const card = springCard({ flightNames: ["春秋航空 9C8917"], departure: "07:30", arrival: "10:10", duration: "2小时 40分", price: "¥ 410起" });
  const currentTab = element("12月20日 周日 ¥ 410", {}, { attributes: { "data-date": travelDate } });
  const document = {
    body: {
      innerText: "防电信诈骗温馨提示：请勿向陌生人透露验证码。\n上海 - 深圳\n春秋航空 9C8917 ¥ 410起",
    },
    querySelector(selector) {
      if (selector === ".flight-date .J-date-picker li.current") return currentTab;
      if (selector === ".flight-row .flight-block") return card;
      return null;
    },
    querySelectorAll: (selector) => selector === ".flight-row .flight-block" ? [card] : [],
  };

  const response = await collectResultPage({ document });
  assert.equal(response.type, "COLLECTION_RESULT");
  assert.equal(response.error, undefined);
  assert.equal(response.rows.length, 1);
  assert.equal(response.rows[0].flightNo, "9C8917");
  assert.equal(response.rows[0].listedFareCny, 410);
  assert.equal(response.rows[0].sourceUrl, searchUrl);
});

test("reports no Spring Airlines flights when the empty state is shown", async () => {
  const emptyState = element("抱歉！您选择的日期无航班，请重新选择其它的日期");
  const document = {
    body: {
      innerText: "请选择航班 北京 - 深圳\n抱歉！您选择的日期无航班，请重新选择其它的日期",
    },
    querySelector: (selector) => selector === ".no-flights-result" ? emptyState : null,
    querySelectorAll: () => [],
  };

  const response = await collectResultPage({
    href: "https://flights.ch.com/BJS-SZX.html?FDate=2026-12-20&ANum=1&CNum=0&INum=0&IfRet=false&SType=01&MType=0&IsNew=1",
    document,
  });
  assert.equal(response.type, "COLLECTION_RESULT");
  assert.equal(response.rows.length, 0);
  assert.match(response.error, /该日期没有可展示的航班/);
});

test("collects Spring Airlines observations in a single city-level task", async () => {
  const runs = [];
  const savedObservations = [];
  const openedUrls = [];
  const storage = {
    async listPlans() { return [plan]; },
    async listRuns() { return runs; },
    async saveRun(run) {
      const index = runs.findIndex(({ id }) => id === run.id);
      if (index < 0) runs.unshift(structuredClone(run));
      else runs[index] = structuredClone(run);
    },
    async saveObservations(observations) { savedObservations.push(...observations); },
  };
  const tabsApi = {
    async create({ url }) {
      openedUrls.push(url);
      return { id: 1, url, status: "complete" };
    },
    async remove() {},
    async sendMessage(tabId, request) {
      return {
        type: "COLLECTION_RESULT",
        requestId: request.requestId,
        airlineCode: "9C",
        rows: [{
          flightNo: "9C8917",
          listedFareCny: 410,
          cabin: "economy",
          sourceUrl: request.searchUrl,
        }],
      };
    },
  };

  const collector = createCollector({
    tabsApi,
    storage,
    adapters: { "9C": airlineAdapters["9C"] },
  });

  const run = await collector.startRun();
  assert.equal(run.status, "complete");
  assert.deepEqual(openedUrls, [searchUrl]);
  assert.equal(savedObservations.length, 1);
  assert.equal(savedObservations[0].flightNo, "9C8917");
  assert.equal(savedObservations[0].airlineName, "春秋航空");
});
