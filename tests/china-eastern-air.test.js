import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import { airlineAdapters, buildQuoteSearchUrl } from "../src/collectors/airline-config.js";
import { AIRLINE_NAMES, normalizePlan } from "../src/shared/domain.js";

const travelDate = "2027-02-04";
const plan = {
  id: "china-eastern-plan",
  originCityId: "city-sha",
  destinationCityId: "city-tsn",
  airlineCodes: ["MU"],
  travelDates: [travelDate],
};
const searchUrl = `https://www.ceair.com/zh/cny/shopping/oneway/SHA,PVG-TSN/${travelDate}`;
const parserSource = await readFile(new URL("../src/collectors/price-parser.js", import.meta.url), "utf8");
const resultPageSource = await readFile(new URL("../src/collectors/result-page.js", import.meta.url), "utf8");
const parser = vm.runInNewContext(`${parserSource}\nglobalThis.FlightPriceParser`);
const manifest = JSON.parse(await readFile(new URL("../manifest.json", import.meta.url), "utf8"));

function element(text, children = []) {
  return {
    innerText: text,
    textContent: text,
    getClientRects: () => [{}],
    querySelectorAll: (selector) => selector === "*" ? children : [],
  };
}

test("builds East China's official multi-airport one-way results URL", () => {
  const normalizedPlan = normalizePlan(plan);
  assert.equal(airlineAdapters.MU.buildSearchUrl({ plan: normalizedPlan, travelDate }), searchUrl);
  assert.equal(buildQuoteSearchUrl({ ...plan, airlineCode: "MU", travelDate }), searchUrl);
});

test("registers East China as a selectable airline and injects its result collector", async () => {
  assert.equal(AIRLINE_NAMES.MU, "中国东方航空");
  const scripts = manifest.content_scripts.find(({ matches }) =>
    matches.includes("https://www.ceair.com/zh/cny/shopping/oneway/*"),
  );
  assert.ok(scripts?.js.includes("src/collectors/price-parser.js"));
  assert.ok(scripts?.js.includes("src/collectors/result-page.js"));
  assert.match(manifest.description, /东方航空/);
});

test("parses East China economy fares, direct and transfer schedules, and ignores FM flights", () => {
  const directFare = element("¥ 690");
  const unavailableFare = element("— —");
  const businessFare = element("¥ 1,449");
  const direct = element(
    "MU124 08:20 虹桥 T2 直达 总时长：2小时5分 10:25 滨海 T2 航班详情 ¥ 690 — — ¥ 1,449",
    [directFare, unavailableFare, businessFare],
  );
  const transferFare = element("¥ 500");
  const transfer = element(
    "MU2504 MU2483 06:55 浦东 T1 中转武汉：9小时5分 总时长：13小时 19:55 滨海 T2 航班详情 ¥ 500 — — ¥ 3,110",
    [transferFare, unavailableFare, element("¥ 3,110")],
  );
  const shanghaiAirlines = element(
    "FM9113 08:20 虹桥 T2 直达 总时长：2小时5分 10:25 滨海 T2 ¥ 690 — — ¥ 1,449",
    [element("¥ 690"), element("— —"), element("¥ 1,449")],
  );
  const unavailableEconomy = element(
    "MU9999 12:00 虹桥 T2 直达 总时长：2小时5分 14:05 滨海 T2 — — — — ¥ 1,449",
    [element("— —"), element("— —"), element("¥ 1,449")],
  );
  const document = {
    querySelectorAll: (selector) => selector === "*"
      ? [direct, transfer, shanghaiAirlines, unavailableEconomy]
      : [],
  };

  assert.deepEqual(JSON.parse(JSON.stringify(
    parser.collectVisibleRowsWithDiagnostics(document, "MU", travelDate),
  )), {
    rows: [
      {
        flightNo: "MU124",
        listedFareCny: 690,
        stopCount: 0,
        transferCount: 0,
        hasStopover: false,
        stopoverName: null,
        cabin: "economy",
        fareProduct: null,
        departureTime: "08:20",
        arrivalTime: "10:25",
        arrivalDate: null,
        arrivalDayOffset: null,
        durationMinutes: 125,
      },
      {
        flightNo: "MU2504+MU2483",
        listedFareCny: 500,
        stopCount: 1,
        transferCount: 1,
        hasStopover: null,
        stopoverName: null,
        cabin: "economy",
        fareProduct: null,
        departureTime: "06:55",
        arrivalTime: "19:55",
        arrivalDate: null,
        arrivalDayOffset: null,
        durationMinutes: 780,
      },
    ],
    diagnostics: {
      candidateCount: 3,
      visibleCardCount: 3,
      flightNumberCardCount: 3,
      economyFareCardCount: 2,
      parsedRowCount: 2,
    },
  });
});

test("does not merge flight numbers from separate cards in the visible result-list container", () => {
  const direct = element(
    "MU124 08:20 虹桥 T2 直达 总时长：2小时5分 10:25 滨海 T2 航班详情 ¥ 690",
    [element("¥ 690")],
  );
  const transfer = element(
    "MU2504 MU2483 06:55 浦东 T1 中转武汉 总时长：13小时 19:55 滨海 T2 航班详情 ¥ 500",
    [element("¥ 500")],
  );
  const resultList = element(`${direct.innerText}\n${transfer.innerText}`, [
    direct,
    ...direct.querySelectorAll("*"),
    transfer,
    ...transfer.querySelectorAll("*"),
  ]);
  const document = {
    querySelectorAll: (selector) => selector === "*"
      ? [resultList, direct, ...direct.querySelectorAll("*"), transfer, ...transfer.querySelectorAll("*")]
      : [],
  };

  const rows = JSON.parse(JSON.stringify(parser.collectVisibleRows(document, "MU")));
  assert.deepEqual(rows.map(({ flightNo, listedFareCny }) => [flightNo, listedFareCny]), [
    ["MU124", 690],
    ["MU2504+MU2483", 500],
  ]);
});

test("retains every visible flight segment in a structured East China transfer card", () => {
  const flightNumbers = [element("MU2504"), element("MU2483")];
  const fields = {
    ".cabin-level-item .cabin-amt": element("¥ 920"),
    ".flight-info-dep-time": element("06:55"),
    ".flight-info-arr-time": element("19:55 +1天"),
    ".flight-info-arr": element("滨海 T2"),
    ".flight-info-time .time": element("总时长：13小时"),
    ".shopping-flight-info": element("中转武汉"),
  };
  const card = {
    getClientRects: () => [{}],
    querySelector: (selector) => fields[selector] ?? null,
    querySelectorAll: (selector) => selector === ".title-flight-no" ? flightNumbers : [],
  };
  const document = {
    querySelectorAll: (selector) => selector === ".shopping-parent-item-container" ? [card] : [],
  };

  const [row] = parser.collectVisibleRows(document, "MU");
  assert.equal(row.flightNo, "MU2504+MU2483");
  assert.equal(row.listedFareCny, 920);
  assert.equal(row.stopCount, 1);
  assert.equal(row.arrivalDayOffset, 1);
});

async function collectEasternResultPage({ originName = "上海", destinationName = "天津", visibleDate }) {
  let listener;
  let clock = 0;
  const fareCells = [element("¥ 690"), element("— —"), element("¥ 1,449")];
  const card = element(
    "MU124 08:20 虹桥 T2 直达 总时长：2小时5分 10:25 滨海 T2 航班详情 ¥ 690 — — ¥ 1,449",
    fareCells,
  );
  const summaryFields = {
    ".flight-line-dept": element(originName),
    ".flight-line-arr": element(destinationName),
    ".date-dept": element(visibleDate),
  };
  const document = {
    body: { innerText: `${originName}\n${destinationName}\n${visibleDate}` },
    querySelector: (selector) => selector === ".one-and-round-info-box"
      ? { querySelector: (field) => summaryFields[field] ?? null }
      : null,
    querySelectorAll: (selector) => selector === "*" ? [card] : [],
  };
  const context = vm.createContext({
    chrome: {
      runtime: {
        onMessage: { addListener(callback) { listener = callback; } },
        sendMessage: () => Promise.resolve({}),
      },
    },
    document,
    location: new URL(searchUrl),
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
  vm.runInContext(parserSource, context);
  vm.runInContext(resultPageSource, context);

  return new Promise((resolve) => listener({
    type: "GET_COLLECTION_REQUEST",
    requestId: "mu-run:0",
    airlineCode: "MU",
    searchUrl,
    resultUrl: searchUrl,
    travelDate,
    plan: { originCityName: "上海", destinationCityName: "天津" },
  }, {}, resolve));
}

test("returns parsed East China rows only when the visible route summary matches the requested date", async () => {
  const response = await collectEasternResultPage({ visibleDate: "2027年2月4日" });
  assert.equal(response.type, "COLLECTION_RESULT");
  assert.equal(response.airlineCode, "MU");
  assert.equal(response.rows.length, 1);
  assert.equal(response.rows[0].flightNo, "MU124");
  assert.equal(response.rows[0].listedFareCny, 690);
  assert.equal(response.rows[0].sourceUrl, searchUrl);
});

test("rejects East China results when the page date differs from the URL date", async () => {
  const response = await collectEasternResultPage({ visibleDate: "2027年2月5日" });
  assert.equal(response.rows.length, 0);
  assert.match(response.error, /航线或日期不匹配/);
});
