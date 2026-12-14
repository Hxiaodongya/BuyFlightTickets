import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import { createCollector, openDonghaiAirQuoteSearch } from "../src/background/collector.js";
import { airlineAdapters, buildQuoteSearchUrl } from "../src/collectors/airline-config.js";
import { AIRLINE_NAMES, normalizePlan } from "../src/shared/domain.js";

const travelDate = "2027-02-04";
const plan = {
  id: "donghai-plan",
  originCityId: "city-szx",
  destinationCityId: "city-she",
  airlineCodes: ["DZ"],
  travelDates: [travelDate],
};
const homeUrl = "https://www.donghaiair.cn/html/index/index.html";
const searchUrl = "https://www.donghaiair.cn/html/booking-manage/choose-flight-two.html?flightType=1&orgCode=SZX&destCode=SHE&starCity=%E6%B7%B1%E5%9C%B3&arrviceCity=%E6%B2%88%E9%98%B3&departureDateStr=2027-02-04&adult=1&child=0&infant=0&airCode=DZ&direct=true&noneStop=true";
const readProjectFile = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");
const parserSource = await readProjectFile("src/collectors/price-parser.js");
const searchSource = await readProjectFile("src/collectors/donghai-air-search.js");
const resultPageSource = await readProjectFile("src/collectors/result-page.js");
const manifest = JSON.parse(await readProjectFile("manifest.json"));

function element(text, children = []) {
  return {
    innerText: text,
    textContent: text,
    getClientRects: () => [{}],
    querySelectorAll: (selector) => selector === "*" ? children : [],
  };
}

test("builds East Pacific Air's official one-way search URL for plans and quote jumps", () => {
  const normalizedPlan = normalizePlan(plan);
  assert.equal(airlineAdapters.DZ.buildSearchUrl({ plan: normalizedPlan, travelDate }), searchUrl);
  assert.equal(buildQuoteSearchUrl({ ...plan, airlineCode: "DZ", travelDate }), searchUrl);
  assert.equal(buildQuoteSearchUrl({
    airlineCode: "DZ",
    originCode: "XYZ",
    destinationCode: "ABC",
    travelDate,
  }), null);
});

test("registers East Pacific Air as a selectable airline and injects its homepage and result collectors", () => {
  assert.equal(AIRLINE_NAMES.DZ, "东海航空");
  const homeEntry = manifest.content_scripts.find(({ matches }) =>
    matches.includes("https://www.donghaiair.cn/html/index/*"),
  );
  assert.ok(homeEntry?.js.includes("src/collectors/price-parser.js"));
  assert.ok(homeEntry?.js.includes("src/collectors/donghai-air-search.js"));
  const resultEntry = manifest.content_scripts.find(({ matches }) =>
    matches.includes("https://www.donghaiair.cn/html/booking-manage/choose-flight-two.html*"),
  );
  assert.ok(resultEntry?.js.includes("src/collectors/price-parser.js"));
  assert.ok(resultEntry?.js.includes("src/collectors/result-page.js"));
  assert.match(manifest.description, /东海航空/);
});

test("navigates from Donghai Air's homepage to the flight results URL via same-origin assign", async () => {
  let listener;
  const assigned = [];
  const location = {
    href: homeUrl,
    assign(target) { assigned.push(target); },
  };
  const context = vm.createContext({
    chrome: { runtime: { onMessage: { addListener(callback) { listener = callback; } } } },
    document: { body: { innerText: "东海航空有限公司 首页 国内机票" } },
    location,
    URL,
    setTimeout(callback) { queueMicrotask(callback); return 1; },
  });
  vm.runInContext(`${parserSource}\n${searchSource}`, context);

  const response = await new Promise((resolve) => listener({
    type: "SUBMIT_DONGHAI_AIR_SEARCH",
    resultUrl: searchUrl,
  }, {}, resolve));
  await Promise.resolve();

  assert.deepEqual(JSON.parse(JSON.stringify(response)), { submitted: true });
  const expectedTarget = new URL(searchUrl);
  assert.deepEqual(assigned, [`${expectedTarget.pathname}${expectedTarget.search}`]);
});

test("auto-resumes Donghai collection when login redirects back to a logged-in homepage", async () => {
  let now = 0;
  let loggedIn = false;
  const intervals = new Map();
  const sent = [];
  const stored = new Map();
  const loginButton = element("登录");
  const context = vm.createContext({
    chrome: {
      runtime: {
        onMessage: { addListener() {} },
        async sendMessage(message) {
          sent.push(structuredClone(message));
          if (message.type === "GET_VERIFICATION_WATCH") {
            return { requestId: "donghai-run:0", airlineCode: "DZ", searchUrl };
          }
          return { accepted: true };
        },
      },
    },
    document: {
      body: { innerText: "旅客服务投诉热线 4000888666 东海航空 国内机票" },
      querySelectorAll: () => loggedIn ? [] : [loginButton],
    },
    sessionStorage: {
      getItem: (key) => stored.get(key) ?? null,
      setItem: (key, value) => stored.set(key, value),
      removeItem: (key) => stored.delete(key),
    },
    location: new URL(homeUrl),
    URL,
    Date: { now: () => now },
    setInterval(callback, delay) {
      const id = Symbol();
      intervals.set(id, { callback, delay });
      return id;
    },
    clearInterval(id) { intervals.delete(id); },
  });
  vm.runInContext(`${parserSource}\n${searchSource}`, context);
  await new Promise((resolve) => setTimeout(resolve, 0));

  for (let i = 0; i < 4; i += 1) {
    now += 300;
    for (const { callback } of [...intervals.values()]) callback();
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  assert.equal(sent.some(({ type }) => type === "DONGHAI_LOGIN_READY"), false);

  loggedIn = true;
  for (let i = 0; i < 4; i += 1) {
    now += 300;
    for (const { callback } of [...intervals.values()]) callback();
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  assert.deepEqual(sent.filter(({ type }) => type === "DONGHAI_LOGIN_READY"), [{
    type: "DONGHAI_LOGIN_READY",
    requestId: "donghai-run:0",
    airlineCode: "DZ",
  }]);
  assert.equal(intervals.size, 0);
});

test("collector resumes a paused Donghai run from the logged-in homepage and saves fares", async () => {
  const runs = [];
  const savedObservations = [];
  const savedSession = new Map();
  const savedTabs = new Map();
  let loggedIn = false;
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
  const sessionArea = {
    async get(key) { return { [key]: savedSession.get(key) }; },
    async set(values) { for (const [key, value] of Object.entries(values)) savedSession.set(key, value); },
    async remove(key) { savedSession.delete(key); },
  };
  const tabsApi = {
    async create({ url }) {
      const tab = { id: 7, url, status: "complete" };
      savedTabs.set(tab.id, tab);
      return tab;
    },
    async get(tabId) { return savedTabs.get(tabId); },
    async update(tabId, changes) {
      const tab = { ...savedTabs.get(tabId), ...changes };
      savedTabs.set(tabId, tab);
      return tab;
    },
    async remove(tabId) { savedTabs.delete(tabId); },
    async sendMessage(tabId, message) {
      if (message.type === "SUBMIT_DONGHAI_AIR_SEARCH") {
        savedTabs.set(tabId, { id: tabId, url: message.resultUrl, status: "complete" });
        return { submitted: true };
      }
      if (message.type === "GET_COLLECTION_REQUEST") {
        if (!loggedIn) {
          return {
            type: "COLLECTION_PAUSED",
            requestId: message.requestId,
            airlineCode: "DZ",
            reason: "login-required",
          };
        }
        return {
          type: "COLLECTION_RESULT",
          requestId: message.requestId,
          airlineCode: "DZ",
          rows: [{ flightNo: "DZ6234", listedFareCny: 1080, cabin: "economy" }],
        };
      }
      return { watching: true };
    },
  };
  const collector = createCollector({
    tabsApi,
    storage,
    sessionArea,
    adapters: { DZ: { buildSearchUrl: () => searchUrl } },
  });

  const pausedRun = await collector.startRun();
  assert.equal(pausedRun.status, "paused");
  const checkpoint = savedSession.get("pausedCollection");

  loggedIn = true;
  savedTabs.set(7, { id: 7, url: homeUrl, status: "complete" });
  const resumed = await collector.resumeFromDonghaiLogin(
    { type: "DONGHAI_LOGIN_READY", requestId: checkpoint.watch.requestId, airlineCode: "DZ" },
    { frameId: 0, tab: { id: 7 }, url: homeUrl },
  );

  assert.deepEqual(resumed, { accepted: true });
  assert.equal(runs[0].status, "complete");
  assert.equal(runs[0].successCount, 1);
  assert.equal(savedObservations.length, 1);
  assert.equal(savedObservations[0].flightNo, "DZ6234");
  assert.equal(savedTabs.has(7), false);
});

test("parses Donghai economy fares, flight schedules, and transfer counts", () => {
  const parser = vm.runInNewContext(`${parserSource}\nglobalThis.FlightPriceParser`);
  const direct = element("DZ 6234 深圳宝安T3 08:20 直飞 沈阳桃仙T3 11:45 总时长 3小时25分 经济舱 CNY 1,080");
  const transfer = element("DZ 6210 DZ 6288 深圳宝安T3 06:55 中转武汉 19:55 总时长 13小时 经济舱 ￥ 500");
  const unrelatedAirline = element("ZH 9421 深圳宝安T3 09:00 直飞 沈阳桃仙T3 12:00 经济舱 CNY 600");
  const document = { querySelectorAll: (selector) => selector === "*" ? [direct, transfer, unrelatedAirline] : [] };

  const result = JSON.parse(JSON.stringify(
    parser.collectVisibleRowsWithDiagnostics(document, "DZ", travelDate),
  ));

  assert.deepEqual(result.rows.map(({ flightNo, listedFareCny, departureTime, arrivalTime, durationMinutes, transferCount }) =>
    [flightNo, listedFareCny, departureTime, arrivalTime, durationMinutes, transferCount]), [
    ["DZ6234", 1080, "08:20", "11:45", 205, 0],
    ["DZ6210+DZ6288", 500, "06:55", "19:55", 780, 1],
  ]);
});

test("pauses on Donghai's expired-session message and pushes stable fares after login", async () => {
  let listener;
  let now = 0;
  let bodyText = "会话已过期，请重新登录";
  let cards = [];
  const intervals = new Map();
  const messages = [];
  const location = new URL(searchUrl);
  const context = vm.createContext({
    chrome: {
      runtime: {
        onMessage: { addListener(callback) { listener = callback; } },
        async sendMessage(message) {
          messages.push(structuredClone(message));
          return null;
        },
      },
    },
    document: {
      body: { get innerText() { return bodyText; } },
      querySelector: () => null,
      querySelectorAll: (selector) => selector === "*" ? cards : [],
    },
    location,
    URL,
    Date: { now: () => now },
    setTimeout(callback, delay) {
      queueMicrotask(() => {
        now += delay;
        callback();
      });
    },
    setInterval(callback, delay) {
      const timer = Symbol();
      intervals.set(timer, { callback, delay });
      return timer;
    },
    clearInterval(timer) { intervals.delete(timer); },
  });
  vm.runInContext(parserSource, context);
  vm.runInContext(resultPageSource, context);
  const request = (message) => new Promise((resolve) => listener(message, {}, resolve));

  const response = await request({
    type: "GET_COLLECTION_REQUEST",
    requestId: "donghai-run:0",
    airlineCode: "DZ",
    searchUrl,
    travelDate,
  });
  assert.deepEqual(JSON.parse(JSON.stringify(response)), {
    type: "COLLECTION_PAUSED",
    requestId: "donghai-run:0",
    airlineCode: "DZ",
    reason: "login-required",
  });

  await request({
    type: "WATCH_VERIFICATION_RESULTS",
    requestId: "donghai-run:0",
    airlineCode: "DZ",
    searchUrl,
  });
  bodyText = "东海航空 航班列表";
  cards = [element("DZ 6234 深圳 08:20 直飞 沈阳 11:45 经济舱 ￥ 1,080")];
  const stopAt = now + 2_000;
  while (intervals.size && now < stopAt) {
    const [{ callback, delay }] = intervals.values();
    now += delay;
    await callback();
  }

  const resultMessage = messages.find(({ type }) => type === "VERIFICATION_RESULTS_READY");
  assert.equal(resultMessage?.requestId, "donghai-run:0");
  assert.equal(resultMessage?.rows[0]?.flightNo, "DZ6234");
  assert.equal(resultMessage?.rows[0]?.listedFareCny, 1080);
});

test("navigates via Donghai homepage before pausing for login and keeping the result tab", async () => {
  const runs = [];
  const savedSession = new Map();
  const createdUrls = [];
  const sentMessages = [];
  const removedTabs = [];
  const savedTabs = new Map();
  const storage = {
    async listPlans() { return [plan]; },
    async listRuns() { return runs; },
    async saveRun(run) {
      const index = runs.findIndex(({ id }) => id === run.id);
      if (index < 0) runs.unshift(structuredClone(run));
      else runs[index] = structuredClone(run);
    },
    async saveObservations() {},
  };
  const sessionArea = {
    async get(key) { return { [key]: savedSession.get(key) }; },
    async set(values) { for (const [key, value] of Object.entries(values)) savedSession.set(key, value); },
    async remove(key) { savedSession.delete(key); },
  };
  const tabsApi = {
    async create({ url }) {
      createdUrls.push(url);
      const tab = { id: 1, url, status: "complete" };
      savedTabs.set(tab.id, tab);
      return tab;
    },
    async get(tabId) { return savedTabs.get(tabId); },
    async update(tabId, changes) {
      const tab = { ...savedTabs.get(tabId), ...changes };
      savedTabs.set(tabId, tab);
      return tab;
    },
    async remove(tabId) { removedTabs.push(tabId); savedTabs.delete(tabId); },
    async sendMessage(tabId, message) {
      sentMessages.push({ tabId, ...structuredClone(message) });
      if (message.type === "SUBMIT_DONGHAI_AIR_SEARCH") {
        savedTabs.set(tabId, { id: tabId, url: message.resultUrl, status: "complete" });
        return { submitted: true };
      }
      if (message.type === "GET_COLLECTION_REQUEST") {
        return {
          type: "COLLECTION_PAUSED",
          requestId: message.requestId,
          airlineCode: "DZ",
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
    adapters: { DZ: { buildSearchUrl: () => searchUrl } },
  });

  const run = await collector.startRun();

  assert.deepEqual(createdUrls, [homeUrl]);
  assert.equal(run.status, "paused");
  assert.equal(run.tasks[0].status, "awaiting-manual");
  assert.match(run.manualVerification.message, /完成登录/);
  assert.equal(savedSession.get("pausedCollection").tabId, 1);
  assert.deepEqual(removedTabs, []);
  assert.deepEqual(sentMessages.map(({ type }) => type), [
    "SUBMIT_DONGHAI_AIR_SEARCH",
    "GET_COLLECTION_REQUEST",
    "WATCH_VERIFICATION_RESULTS",
  ]);
});

test("opens Donghai Air quote jumps through the homepage so the results page keeps its referrer", async () => {
  const created = [];
  const sent = [];
  const tabs = new Map();
  const tabsApi = {
    async create(options) {
      created.push(options);
      const tab = { id: 9, url: options.url, status: "complete" };
      tabs.set(tab.id, tab);
      return tab;
    },
    async get(tabId) { return tabs.get(tabId); },
    async sendMessage(tabId, message, options) {
      sent.push({ tabId, message, options });
      tabs.set(tabId, { id: tabId, url: message.resultUrl, status: "complete" });
      return { submitted: true };
    },
  };

  const response = await openDonghaiAirQuoteSearch(tabsApi, { ...plan, airlineCode: "DZ", travelDate });
  assert.deepEqual(response, { submitted: true });
  assert.deepEqual(created, [{ url: homeUrl, active: true }]);
  assert.deepEqual(sent, [{
    tabId: 9,
    message: { type: "SUBMIT_DONGHAI_AIR_SEARCH", resultUrl: searchUrl },
    options: { frameId: 0 },
  }]);
});
