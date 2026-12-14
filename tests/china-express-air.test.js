import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import { createCollector } from "../src/background/collector.js";
import { airlineAdapters, buildQuoteSearchUrl } from "../src/collectors/airline-config.js";
import { AIRLINE_NAMES, normalizeObservations, normalizePlan } from "../src/shared/domain.js";

const travelDate = "2026-12-16";
const ckgKwePlan = {
  id: "china-express-kwe-plan",
  originCityId: "city-ckg",
  destinationCityId: "city-kwe",
  airlineCodes: ["G5"],
  travelDates: [travelDate],
};
const ckgBjsPlan = {
  id: "china-express-bjs-plan",
  originCityId: "city-ckg",
  destinationCityId: "city-bjs",
  airlineCodes: ["G5"],
  travelDates: [travelDate],
};
const ckgKweUrl = "https://www.chinaexpressair.com/b2cweb/flightQuery?from=home&singleOrNot=1&cityBeginName=%E9%87%8D%E5%BA%86&trainBegin=undefined&cityBegin=CKG&cityEndName=%E8%B4%B5%E9%98%B3&trainEnd=undefined&cityEnd=KWE&leaveDate=2026-12-16&adultCount=1&childCount=0&babyCount=0&gmCount=0&jcCount=0&gpCount=0";
const ckgPekUrl = "https://www.chinaexpressair.com/b2cweb/flightQuery?from=home&singleOrNot=1&cityBeginName=%E9%87%8D%E5%BA%86&trainBegin=undefined&cityBegin=CKG&cityEndName=%E5%8C%97%E4%BA%AC&trainEnd=undefined&cityEnd=PEK&leaveDate=2026-12-16&adultCount=1&childCount=0&babyCount=0&gmCount=0&jcCount=0&gpCount=0";
const ckgPkxUrl = "https://www.chinaexpressair.com/b2cweb/flightQuery?from=home&singleOrNot=1&cityBeginName=%E9%87%8D%E5%BA%86&trainBegin=undefined&cityBegin=CKG&cityEndName=%E5%8C%97%E4%BA%AC&trainEnd=undefined&cityEnd=PKX&leaveDate=2026-12-16&adultCount=1&childCount=0&babyCount=0&gmCount=0&jcCount=0&gpCount=0";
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
    className: [...classes].join(" "),
    classList: { contains: (name) => classes.has(name) },
    getClientRects: () => properties.hidden ? [] : [{}],
    querySelector: (selector) => selectors[selector]?.[0] ?? null,
    querySelectorAll: (selector) => selectors[selector] ?? [],
    ...properties,
  };
}

function chinaExpressCard({
  flightNo,
  departure = "16:35",
  arrival = "18:30",
  btcText = "直飞",
  btcClasses = ["btc"],
  tlongText = "飞行 1小时55分钟",
  flightBlockText = "",
  economyPrice = "¥200",
  hidden = false,
}) {
  const economyButton = economyPrice
    ? element(`${economyPrice} 订票`, {
        ".bottomPrice": [element(economyPrice)],
      }, { classes: ["booking_button", "l-256"] })
    : null;
  const flightBlock = flightBlockText
    ? element(flightBlockText, { ".tc-text": [element(flightBlockText)] }, { classes: ["flight-block"] })
    : null;
  return element(`${flightNo} ${departure} ${arrival} ${btcText} ${economyPrice}`, {
    ".avas-tl .fs-16 > span.m-l-6": [element(flightNo)],
    ".booking_button_content .booking_button.l-256": economyButton ? [economyButton] : [],
    ".avas-ttim .w-206 .fs-32": [element(departure)],
    ".avas-ttim .w-197 .fs-32": [element(arrival)],
    ".avas-ttim .w-200 .tlong": [element(tlongText)],
    ".avas-ttim .w-200 .btc": [element(btcText, {}, { classes: btcClasses })],
    ".flight-block": flightBlock ? [flightBlock] : [],
    ".flight-block .tc-text": flightBlockText ? [element(flightBlockText)] : [],
  }, { classes: ["aviationlis-box"], hidden });
}

function collectResultPage({ href = ckgKweUrl, searchUrl = ckgKweUrl, document, requestTravelDate = travelDate }) {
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
    requestId: "g5-run:0",
    airlineCode: "G5",
    searchUrl,
    travelDate: requestTravelDate,
    plan: { originCityName: "重庆", destinationCityName: "贵阳" },
  }, {}, resolve));
}

test("builds airport-level China Express URLs and preserves source airport route on quote jumps", () => {
  const normalizedKwe = normalizePlan(ckgKwePlan);
  const normalizedBjs = normalizePlan(ckgBjsPlan);
  assert.equal(AIRLINE_NAMES.G5, "华夏航空");
  assert.deepEqual(airlineAdapters.G5.buildSearchRoutes({ plan: normalizedKwe }), ["CKG-KWE"]);
  assert.deepEqual(airlineAdapters.G5.buildSearchRoutes({ plan: normalizedBjs }), ["CKG-PEK", "CKG-PKX"]);
  assert.equal(
    airlineAdapters.G5.buildSearchUrl({ plan: normalizedKwe, travelDate, airportRoute: "CKG-KWE" }),
    ckgKweUrl,
  );
  assert.equal(
    airlineAdapters.G5.buildSearchUrl({ plan: normalizedBjs, travelDate, airportRoute: "CKG-PKX" }),
    ckgPkxUrl,
  );
  assert.equal(
    buildQuoteSearchUrl({ ...ckgBjsPlan, airlineCode: "G5", travelDate, sourceUrl: `${ckgPkxUrl}&reselect=true` }),
    ckgPkxUrl,
  );
  assert.equal(buildQuoteSearchUrl({ ...ckgKwePlan, airlineCode: "G5", travelDate: "2026-02-30" }), null);
});

test("registers China Express Airlines in the extension manifest at document_end", () => {
  const entry = manifest.content_scripts.find(({ matches }) =>
    matches.includes("https://www.chinaexpressair.com/b2cweb/*"),
  );
  assert.ok(entry?.js.includes("src/collectors/price-parser.js"));
  assert.ok(entry?.js.includes("src/collectors/result-page.js"));
  assert.equal(entry?.run_at, "document_end");
  assert.match(manifest.description, /华夏航空/);
});

test("parses China Express direct, stopover, and connecting overnight economy fares while skipping non-economy cards", () => {
  const cards = [
    chinaExpressCard({
      flightNo: "G54915",
      departure: "16:35",
      arrival: "18:30 ",
      btcText: "直飞",
      tlongText: "飞行 1小时55分钟",
      economyPrice: "¥200 ",
    }),
    chinaExpressCard({
      flightNo: "G52636",
      departure: "08:15",
      arrival: "12:20 ",
      btcText: "经停 · 天水 ",
      btcClasses: ["btc", "btc1"],
      tlongText: "天水停40分",
      economyPrice: "¥250 ",
    }),
    chinaExpressCard({
      flightNo: "G53863L",
      departure: "14:05",
      arrival: "12:05 +1天",
      btcText: "华夏联程 · 大连",
      tlongText: "大连停16小时40分",
      flightBlockText: "华夏航空华夏联程产品12月16日G53863L重庆-大连-天津，第一程由华夏航空承运，航班G54301；第二程由华夏航空承运，航班G54613",
      economyPrice: "¥320 ",
    }),
    chinaExpressCard({
      flightNo: "G59999",
      economyPrice: "",
    }),
    chinaExpressCard({
      flightNo: "NS8068",
      economyPrice: "¥500",
    }),
    chinaExpressCard({
      flightNo: "G54000",
      economyPrice: "¥190",
      hidden: true,
    }),
  ];

  const document = {
    querySelectorAll: (selector) => selector === ".aviationlis-box" ? cards : [],
  };
  const collection = JSON.parse(JSON.stringify(
    parser.collectVisibleRowsWithDiagnostics(document, "G5", travelDate),
  ));

  assert.deepEqual(
    collection.rows.map(({
      flightNo, listedFareCny, stopCount, transferCount, hasStopover, stopoverName,
      departureTime, arrivalTime, arrivalDayOffset, durationMinutes,
    }) => [
      flightNo, listedFareCny, stopCount, transferCount, hasStopover, stopoverName,
      departureTime, arrivalTime, arrivalDayOffset, durationMinutes,
    ]),
    [
      ["G54915", 200, 0, 0, false, null, "16:35", "18:30", null, 115],
      ["G52636", 250, 1, 0, true, "天水", "08:15", "12:20", null, null],
      ["G53863L", 320, 1, 1, null, null, "14:05", "12:05", 1, null],
    ],
  );
  assert.deepEqual(collection.diagnostics, {
    candidateCount: 6,
    visibleCardCount: 5,
    flightNumberCardCount: 4,
    economyFareCardCount: 3,
    parsedRowCount: 3,
  });

  const observations = normalizeObservations(ckgKwePlan, "G5", collection.rows, "2026-12-14T09:15:00Z");
  assert.equal(observations[0].airlineName, "华夏航空");
  assert.equal(observations[1].stopoverName, "天水");
  assert.equal(observations[1].durationMinutes, 245);
  assert.equal(observations[2].arrivalDate, "2026-12-17");
  assert.equal(observations[2].durationMinutes, 1320);
});

test("waits for China Express loading mask to finish before returning stable fares", async () => {
  const card = chinaExpressCard({ flightNo: "G54915", economyPrice: "¥200" });
  let checks = 0;
  let loaded = false;
  const mask = {
    getClientRects() {
      checks += 1;
      if (checks >= 3) loaded = true;
      return loaded ? [] : [{}];
    },
  };
  const document = {
    body: { get innerText() { return loaded ? "重庆 贵阳 G54915 ¥200" : "加载中"; } },
    querySelector(selector) {
      if (selector === ".el-loading-mask") return mask;
      if (selector === ".form-time") return element(travelDate);
      return null;
    },
    querySelectorAll: (selector) => selector === ".aviationlis-box" && loaded ? [card] : [],
  };

  const response = await collectResultPage({ href: `${ckgKweUrl}&reselect=true`, document });
  assert.equal(response.type, "COLLECTION_RESULT");
  assert.equal(response.error, undefined);
  assert.equal(response.rows.length, 1);
  assert.equal(response.rows[0].flightNo, "G54915");
  assert.equal(response.rows[0].listedFareCny, 200);
});

test("pauses collection when China Express redirects to the login page", async () => {
  const document = {
    body: { innerText: "用户登录 会员密码登录 手机快速登录" },
    querySelector: () => null,
    querySelectorAll: () => [],
  };

  const response = await collectResultPage({
    href: "https://www.chinaexpressair.com/b2cweb/login",
    searchUrl: ckgKweUrl,
    document,
  });
  assert.equal(response.type, "COLLECTION_PAUSED");
  assert.equal(response.reason, "login-required");
});

test("reports no China Express flights when the empty state is displayed", async () => {
  const emptyState = element("暂无航班，请换个城市搜索");
  const document = {
    body: { innerText: "暂无航班，请换个城市搜索" },
    querySelector: (selector) => selector === ".noFlight" ? emptyState : null,
    querySelectorAll: () => [],
  };

  const response = await collectResultPage({ document });
  assert.equal(response.type, "COLLECTION_RESULT");
  assert.equal(response.rows.length, 0);
  assert.match(response.error, /该日期没有可展示的航班/);
});

test("pauses for China Express login, preserves the tab, and auto-resumes after post-login redirect", async () => {
  const runs = [];
  const savedObservations = [];
  const sessionData = {};
  const removedTabs = [];
  const storage = {
    async listPlans() { return [ckgKwePlan]; },
    async listRuns() { return runs; },
    async saveRun(run) {
      const index = runs.findIndex(({ id }) => id === run.id);
      if (index < 0) runs.unshift(structuredClone(run));
      else runs[index] = structuredClone(run);
    },
    async saveObservations(observations) { savedObservations.push(...observations); },
  };
  const sessionArea = {
    async get(key) { return { [key]: sessionData[key] }; },
    async set(values) { Object.assign(sessionData, structuredClone(values)); },
    async remove(key) { delete sessionData[key]; },
  };
  const tabsApi = {
    async create({ url }) { return { id: 42, url, status: "complete" }; },
    async update(id, props) { return { id, ...props }; },
    async remove(id) { removedTabs.push(id); },
    async sendMessage(tabId, message) {
      if (message.type === "GET_COLLECTION_REQUEST") {
        return {
          type: "COLLECTION_PAUSED",
          requestId: message.requestId,
          airlineCode: "G5",
          reason: "login-required",
        };
      }
      return { watching: true };
    },
  };

  const collector = createCollector({
    tabsApi,
    storage,
    sessionArea,
    adapters: { G5: airlineAdapters.G5 },
  });

  const pausedRun = await collector.startRun();
  assert.equal(pausedRun.status, "paused");
  assert.equal(pausedRun.manualVerification.message, "请在原华夏航空标签页完成登录。");
  assert.deepEqual(removedTabs, []);

  const watch = sessionData.pausedCollection.watch;
  const resumeResult = await collector.resumeFromVerifiedResults({
    type: "VERIFICATION_RESULTS_READY",
    requestId: watch.requestId,
    airlineCode: "G5",
    rows: [{ flightNo: "G54915", listedFareCny: 200, cabin: "economy" }],
  }, { frameId: 0, tab: { id: 42 }, url: `${ckgKweUrl}&reselect=true` });

  assert.deepEqual(resumeResult, { accepted: true });
  assert.equal(savedObservations.length, 1);
  assert.equal(savedObservations[0].flightNo, "G54915");
  assert.equal(savedObservations[0].airlineName, "华夏航空");
  assert.deepEqual(removedTabs, [42]);
});

test("splits multi-airport China Express plans into separate tasks and collects each airport route", async () => {
  const runs = [];
  const savedObservations = [];
  const openedUrls = [];
  const storage = {
    async listPlans() { return [ckgBjsPlan]; },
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
        airlineCode: "G5",
        rows: [{
          flightNo: request.searchUrl === ckgPekUrl ? "G54101" : "G54103",
          listedFareCny: request.searchUrl === ckgPekUrl ? 560 : 490,
          cabin: "economy",
          sourceUrl: request.searchUrl,
        }],
      };
    },
  };

  const collector = createCollector({
    tabsApi,
    storage,
    adapters: { G5: airlineAdapters.G5 },
  });

  const run = await collector.startRun();
  assert.equal(run.status, "complete");
  assert.deepEqual(openedUrls, [ckgPekUrl, ckgPkxUrl]);
  assert.deepEqual(run.tasks.map(({ airportRoute }) => airportRoute), ["CKG-PEK", "CKG-PKX"]);
  assert.equal(savedObservations.length, 2);
});
