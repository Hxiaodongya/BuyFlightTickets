import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import { createCollector } from "../src/background/collector.js";
import { airlineAdapters, buildQuoteSearchUrl } from "../src/collectors/airline-config.js";
import { AIRLINE_NAMES, normalizeObservations, normalizePlan } from "../src/shared/domain.js";

const travelDate = "2026-12-15";
const plan = {
  id: "tianjin-plan",
  originCityId: "city-tsn",
  destinationCityId: "city-sha",
  airlineCodes: ["GS"],
  travelDates: [travelDate],
};
const tsnShaUrl = "https://www.tianjin-air.com/flights/results/TSN-SHA-261215-100-0";
const tsnPvgUrl = "https://www.tianjin-air.com/flights/results/TSN-PVG-261215-100-0";
const readProjectFile = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");
const parserSource = await readProjectFile("src/collectors/price-parser.js");
const resultPageSource = await readProjectFile("src/collectors/result-page.js");
const parser = vm.runInNewContext(`${parserSource}\nglobalThis.FlightPriceParser`);
const manifest = JSON.parse(await readProjectFile("manifest.json"));

function element(text = "", selectors = {}, properties = {}) {
  const classes = new Set(properties.classes ?? []);
  return {
    innerText: text,
    textContent: text,
    classList: { contains: (name) => classes.has(name) },
    getClientRects: () => properties.hidden ? [] : [{}],
    querySelector: (selector) => selectors[selector]?.[0] ?? null,
    querySelectorAll: (selector) => selectors[selector] ?? [],
    ...properties,
  };
}

function cabinCard({ title, price, soldOut = false }) {
  return element(`${title} ${soldOut ? "售罄" : price}`, {
    ".card-title": [element(title)],
    ".card-price": [element(price)],
    ".card-out": soldOut ? [element("售罄")] : [],
  }, { classes: soldOut ? ["flight-card", "flight-card__out"] : ["flight-card"] });
}

function tianjinCard({
  flightNumbers,
  departure = "08:00",
  arrival = "10:05",
  duration = "2h5m",
  transfer = "",
  cabins = [
    cabinCard({ title: "经济舱", price: "¥460起" }),
    cabinCard({ title: "优选经济舱", price: "¥683起" }),
    cabinCard({ title: "公务舱", price: "¥Infinity起", soldOut: true }),
  ],
  hidden = false,
}) {
  return element(`${flightNumbers.join(" ")} ${departure} ${arrival}`, {
    ".flight-info .flight-logo .flight-num": flightNumbers.map((number) => element(number)),
    "ul.flight-cards > li.flight-card": cabins,
    ".flight-time__top .flight-start": [element(departure)],
    ".flight-time__top .flight-end": [element(arrival)],
    ".flight-time__top .flight-to p": [element(duration)],
    ".flight-time__bottom .flight-trans": transfer ? [element(transfer)] : [],
    ".flight-time__bottom": [element(transfer || "天津滨海国际机场T2 上海虹桥国际机场T2")],
  }, { hidden });
}

function collectResultPage({ href = tsnShaUrl, document, requestTravelDate = travelDate }) {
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
    requestId: "gs-run:0",
    airlineCode: "GS",
    searchUrl: href,
    travelDate: requestTravelDate,
    plan: { originCityName: "天津", destinationCityName: "上海" },
  }, {}, resolve));
}

test("builds airport-level Tianjin Airlines URLs and preserves source airport route on quote jumps", () => {
  const normalizedPlan = normalizePlan(plan);
  assert.equal(AIRLINE_NAMES.GS, "天津航空");
  assert.deepEqual(airlineAdapters.GS.buildSearchRoutes({ plan: normalizedPlan }), ["TSN-SHA", "TSN-PVG"]);
  assert.equal(
    airlineAdapters.GS.buildSearchUrl({ plan: normalizedPlan, travelDate, airportRoute: "TSN-SHA" }),
    tsnShaUrl,
  );
  assert.equal(
    airlineAdapters.GS.buildSearchUrl({ plan: normalizedPlan, travelDate, airportRoute: "TSN-PVG" }),
    tsnPvgUrl,
  );
  assert.equal(
    buildQuoteSearchUrl({ ...plan, airlineCode: "GS", travelDate, sourceUrl: tsnPvgUrl }),
    tsnPvgUrl,
  );
  assert.equal(buildQuoteSearchUrl({ ...plan, airlineCode: "GS", travelDate: "2026-02-30" }), null);
});

test("registers Tianjin Airlines in the extension manifest", () => {
  const entry = manifest.content_scripts.find(({ matches }) =>
    matches.includes("https://www.tianjin-air.com/flights/results/*"),
  );
  assert.ok(entry?.js.includes("src/collectors/price-parser.js"));
  assert.ok(entry?.js.includes("src/collectors/result-page.js"));
  assert.match(manifest.description, /天津航空/);
});

test("parses Tianjin Airlines nonstop, connecting, and overnight economy fares while skipping sold-out cabins", () => {
  const cards = [
    tianjinCard({
      flightNumbers: ["GS7883"],
      departure: "08:00",
      arrival: "10:05",
      duration: "2h5m",
    }),
    tianjinCard({
      flightNumbers: ["GS7901", "GS7530"],
      departure: "07:50",
      arrival: "00:05 +1",
      duration: "16h15m",
      transfer: "中转：1次",
      cabins: [
        cabinCard({ title: "优选经济舱", price: "¥1,200起" }),
        cabinCard({ title: "经济舱", price: "¥890起" }),
      ],
    }),
    tianjinCard({
      flightNumbers: ["GS7999"],
      cabins: [
        cabinCard({ title: "经济舱", price: "¥Infinity起", soldOut: true }),
        cabinCard({ title: "优选经济舱", price: "¥980起" }),
      ],
    }),
    tianjinCard({
      flightNumbers: ["HU7001"],
    }),
    tianjinCard({
      flightNumbers: ["GS7000"],
      hidden: true,
    }),
  ];

  const document = {
    querySelectorAll: (selector) => selector === ".flight-con .flight-searchItem" ? cards : [],
  };
  const collection = JSON.parse(JSON.stringify(
    parser.collectVisibleRowsWithDiagnostics(document, "GS", travelDate),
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
      ["GS7883", 460, 0, 0, false, "08:00", "10:05", null, 125],
      ["GS7901+GS7530", 890, 1, 1, null, "07:50", "00:05", 1, 975],
    ],
  );
  assert.deepEqual(collection.diagnostics, {
    candidateCount: 5,
    visibleCardCount: 4,
    flightNumberCardCount: 3,
    economyFareCardCount: 2,
    parsedRowCount: 2,
  });

  const observations = normalizeObservations(plan, "GS", collection.rows, "2026-12-14T08:00:00Z");
  assert.equal(observations[0].airlineName, "天津航空");
  assert.equal(observations[1].arrivalDate, "2026-12-16");
});

test("waits for Tianjin Airlines spinner to finish before returning stable fares", async () => {
  const card = tianjinCard({ flightNumbers: ["GS7883"] });
  let checks = 0;
  let loaded = false;
  const spinner = {
    getClientRects() {
      checks += 1;
      if (checks >= 3) loaded = true;
      return loaded ? [] : [{}];
    },
  };
  const searchTime = element(`${travelDate} 星期二`);
  const document = {
    body: { get innerText() { return loaded ? "请选择去程航班 GS7883" : "努力加载中..."; } },
    querySelector(selector) {
      if (selector === ".mh-spin-nested-loading .mh-spin-spin") return spinner;
      if (selector === ".search-info .search-time") return loaded ? searchTime : null;
      return null;
    },
    querySelectorAll: (selector) => selector === ".flight-con .flight-searchItem" && loaded ? [card] : [],
  };

  const response = await collectResultPage({ document });
  assert.equal(response.type, "COLLECTION_RESULT");
  assert.equal(response.error, undefined);
  assert.equal(response.rows.length, 1);
  assert.equal(response.rows[0].flightNo, "GS7883");
  assert.equal(response.rows[0].listedFareCny, 460);
  assert.equal(response.rows[0].sourceUrl, tsnShaUrl);
});

test("reports no Tianjin Airlines flights when the empty low-price calendar is shown", async () => {
  const emptyCalendar = element("抱歉，根据您的搜索条件，当日无该航班！尊敬的乘客您好，您所查询的日期无可销售航班");
  const document = {
    body: {
      innerText: "抱歉，根据您的搜索条件，当日无该航班！已为您推荐本月有航班的日期。\n尊敬的乘客您好，您所查询的日期无可销售航班，您可以选择临近日期的航班重新查询。",
    },
    querySelector: (selector) => selector === ".low-price-calendar" ? emptyCalendar : null,
    querySelectorAll: () => [],
  };

  const response = await collectResultPage({
    href: "https://www.tianjin-air.com/flights/results/SZX-DNH-261231-100-0",
    requestTravelDate: "2026-12-31",
    document,
  });
  assert.equal(response.type, "COLLECTION_RESULT");
  assert.equal(response.rows.length, 0);
  assert.match(response.error, /该日期没有可展示的航班/);
});

test("splits multi-airport Tianjin Airlines plans into separate tasks and collects each airport route", async () => {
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
  let nextTabId = 1;
  const tabsApi = {
    async create({ url }) {
      openedUrls.push(url);
      return { id: nextTabId++, url, status: "complete" };
    },
    async remove() {},
    async sendMessage(tabId, request) {
      return {
        type: "COLLECTION_RESULT",
        requestId: request.requestId,
        airlineCode: "GS",
        rows: [{
          flightNo: request.searchUrl === tsnShaUrl ? "GS7883" : "GS7885",
          listedFareCny: request.searchUrl === tsnShaUrl ? 460 : 520,
          cabin: "economy",
          sourceUrl: request.searchUrl,
        }],
      };
    },
  };

  const collector = createCollector({
    tabsApi,
    storage,
    adapters: { GS: airlineAdapters.GS },
  });

  const run = await collector.startRun();
  assert.equal(run.status, "complete");
  assert.deepEqual(openedUrls, [tsnShaUrl, tsnPvgUrl]);
  assert.deepEqual(run.tasks.map(({ airportRoute }) => airportRoute), ["TSN-SHA", "TSN-PVG"]);
  assert.equal(savedObservations.length, 2);
});
