import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import { createCollector, openHainanAirQuoteSearch } from "../src/background/collector.js";
import { airlineAdapters, buildQuoteSearchUrl } from "../src/collectors/airline-config.js";
import { normalizePlan } from "../src/shared/domain.js";

const travelDate = "2027-02-05";
const searchUrl = `https://www.hnair.com/?flightTrackerFrom=HGH&flightTrackerTo=CGQ&flightTrackerDate=${travelDate}`;
const resultUrl = "https://new.hnair.com/hainanair/ibe/air/searchResults.do";
const plan = {
  id: "hainan-plan",
  originCityId: "city-hgh",
  destinationCityId: "city-cgq",
  airlineCodes: ["HU"],
  travelDates: [travelDate],
};
const contents = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");
const parserSource = await contents("src/collectors/price-parser.js");
const searchSource = await contents("src/collectors/hainan-air-search.js");
const resultPageSource = await contents("src/collectors/result-page.js");
const parser = vm.runInNewContext(`${parserSource}\nglobalThis.FlightPriceParser`);
const manifest = JSON.parse(await contents("manifest.json"));

function element(text = "", children = {}, properties = {}) {
  return {
    innerText: text,
    textContent: text,
    getClientRects: () => [{}],
    querySelector: (selector) => children[selector]?.[0] ?? null,
    querySelectorAll: (selector) => children[selector] ?? [],
    ...properties,
  };
}

test("builds a clean Hainan Air search URL for plans and quote jumps", () => {
  const normalized = normalizePlan(plan);
  assert.deepEqual(normalized.airlineCodes, ["HU"]);
  assert.equal(airlineAdapters.HU.buildSearchUrl({ plan: normalized, travelDate }), searchUrl);
  assert.equal(buildQuoteSearchUrl({ ...plan, airlineCode: "HU", travelDate }), searchUrl);
  assert.equal(buildQuoteSearchUrl({ ...plan, airlineCode: "HU", travelDate: "2027-02-30" }), null);
});

test("parses Hainan Air transfer cards, economy fares, and next-day arrival", () => {
  const cards = [
    element("20:50 杭州萧山机场T3 2月5日(星期五) 总时长 18h55m 中转1次 15:45 长春龙嘉国际机场T2 2月6日(星期六) HU 7056 HU 7061 经济舱 ￥ 3120 余票充足"),
    element("21:10 杭州萧山机场T3 2月5日(星期五) 总时长 18h45m 中转1次 15:55 长春龙嘉国际机场T2 2月6日(星期六) HU 7386 HU 7373 经济舱 ￥ 4000 余票充足"),
    element("21:35 杭州萧山机场T3 2月5日(星期五) 总时长 18h25m 中转1次 16:00 长春龙嘉国际机场T2 2月6日(星期六) HU 7398 HU 7743 经济舱 ￥ 2510 余票充足"),
  ];
  const rows = JSON.parse(JSON.stringify(
    parser.collectVisibleRowsWithDiagnostics(element("", { "*": cards }), "HU", travelDate),
  ));

  assert.deepEqual(rows.rows.map(({ flightNo, listedFareCny, departureTime, arrivalTime, arrivalDayOffset, durationMinutes, transferCount }) =>
    [flightNo, listedFareCny, departureTime, arrivalTime, arrivalDayOffset, durationMinutes, transferCount]), [
    ["HU7056+HU7061", 3120, "20:50", "15:45", 1, 1135, 1],
    ["HU7386+HU7373", 4000, "21:10", "15:55", 1, 1125, 1],
    ["HU7398+HU7743", 2510, "21:35", "16:00", 1, 1105, 1],
  ]);
  assert.deepEqual(rows.diagnostics, {
    candidateCount: 3,
    visibleCardCount: 3,
    flightNumberCardCount: 3,
    economyFareCardCount: 3,
    parsedRowCount: 3,
  });
});

test("injects Hainan Air form and result collectors only on its booking pages", () => {
  const homeEntry = manifest.content_scripts.find(({ matches }) => matches.includes("https://www.hnair.com/*"));
  const resultEntry = manifest.content_scripts.find(({ matches, js }) =>
    matches.includes("https://new.hnair.com/hainanair/ibe/air/searchResults.do*") &&
    js.includes("src/collectors/hainan-air-search.js"));

  assert.equal(manifest.content_scripts.flatMap(({ matches }) => matches)
    .filter((match) => match === "https://new.hnair.com/hainanair/ibe/air/searchResults.do*").length, 1);
  assert.ok(homeEntry?.js.includes("src/collectors/hainan-air-search.js"));
  assert.ok(resultEntry?.js.includes("src/collectors/hainan-air-search.js"));
  assert.ok(resultEntry?.js.includes("src/collectors/price-parser.js"));
  assert.ok(resultEntry?.js.includes("src/collectors/result-page.js"));
});

test("submits the selected city and date through Hainan Air's official form", async () => {
  const actions = [];
  let openSuggestions = null;
  let calendarOpen = false;
  let listener;
  let timestamp = 0;
  let detailsExpanded = false;
  const schedule = (callback, duration) => {
    timestamp += duration;
    queueMicrotask(callback);
  };
  const input = (id, initialValue = "") => {
    const field = new EventTarget();
    Object.assign(field, {
      id,
      value: initialValue,
      dataset: {},
      getAttribute(name) { return name === "data-code" ? this.dataset.code ?? null : null; },
      getClientRects: () => [{}],
      focus() { this.dispatchEvent(new Event("focus")); },
      click() { this.dispatchEvent(new Event("click", { bubbles: true })); },
    });
    return field;
  };
  const origin = input("from_city1");
  const destination = input("to_city1");
  const departureDate = input("flightBeginDate1", "2026-12-12");
  departureDate.getClientRects = () => detailsExpanded ? [{}] : [];
  origin.addEventListener("click", () => {
    detailsExpanded = true;
    actions.push("expand-via-city");
  });
  origin.addEventListener("keyup", () => { openSuggestions = "origin"; });
  destination.addEventListener("keyup", () => { openSuggestions = "destination"; });
  departureDate.addEventListener("focus", () => { calendarOpen = true; });
  const suggestion = (name, code, target, value) => element(`${name} ${value} ${code}`, {}, {
    click() {
      target.value = value;
      openSuggestions = null;
      schedule(() => {
        target.dataset.code = code;
        actions.push(`code:${code}`);
      }, 200);
      actions.push(`city:${code}`);
    },
  });
  const originOption = suggestion("杭州", "HGH", origin, "杭州萧山机场");
  const destinationOption = suggestion("长春", "CGQ", destination, "长春龙嘉国际机场");
  const dayLink = element("5", {}, {
    click() {
      departureDate.value = travelDate;
      calendarOpen = false;
      initialSubmit.visible = false;
      currentSubmit = element("搜索航班", {}, {
        disabled: true,
        click() { actions.push("submit"); },
      });
      schedule(() => { currentSubmit.disabled = false; }, 300);
      actions.push(`date:${travelDate}`);
    },
  });
  const calendar = element("calendar");
  calendar.getClientRects = () => calendarOpen ? [{}] : [];
  const expandForm = element("搜索航班", {}, {
    getClientRects() { return detailsExpanded ? [] : [{}]; },
    click() { actions.push("expand-button-no-op"); },
  });
  const initialSubmit = element("搜索航班", {}, {
    getClientRects() { return detailsExpanded ? [{}] : []; },
    click() { actions.push("submit"); },
  });
  let currentSubmit = initialSubmit;
  const form = {
    querySelector(selector) {
      if (selector === ".row-1 .ticket-1-btn .btn-search") return expandForm;
      if (selector === ".row-5 .btn-search") return currentSubmit;
      return {
        "#from_city1": origin,
        "#to_city1": destination,
        "#flightBeginDate1": departureDate,
      }[selector] ?? null;
    },
    querySelectorAll(selector) {
      return selector === "button, a, [role='button']" ? [currentSubmit] : [];
    },
  };
  const context = vm.createContext({
    chrome: { runtime: { onMessage: { addListener(callback) { listener = callback; } } } },
    document: {
      body: { innerText: "海南航空机票预订" },
      querySelector(selector) {
        if (selector === "#ticket-1") return form;
        if (selector === "#ui-datepicker-div") return calendar;
        return null;
      },
      querySelectorAll(selector) {
        if (selector === "*") {
          if (openSuggestions === "origin") return [originOption];
          if (openSuggestions === "destination") return [destinationOption];
          return [];
        }
        if (selector.includes("data-handler=\"selectDay\"")) return calendarOpen ? [dayLink] : [];
        return [];
      },
    },
    location: new URL(searchUrl),
    URL,
    Event,
    KeyboardEvent: class extends Event {
      constructor(type, options) {
        super(type, options);
        this.key = options.key;
        this.keyCode = options.keyCode;
      }
    },
    Date: { now: () => timestamp },
    setTimeout: schedule,
  });
  vm.runInContext(parserSource, context);
  vm.runInContext(searchSource, context);

  const response = JSON.parse(JSON.stringify(await new Promise((resolve) => listener({
    type: "SUBMIT_HAINAN_AIR_SEARCH",
    searchUrl,
    originName: "杭州",
    destinationName: "长春",
  }, {}, resolve))));

  assert.deepEqual(response, { submitted: true });
  assert.deepEqual(actions, [
    "expand-button-no-op",
    "expand-via-city",
    "city:HGH",
    "code:HGH",
    "city:CGQ",
    "code:CGQ",
    `date:${travelDate}`,
    "submit",
  ]);
});

test("changes the route and date inside an existing Hainan results page", async () => {
  const actions = [];
  let listener;
  let timestamp = 0;
  const schedule = (callback, duration = 0) => {
    timestamp += duration;
    queueMicrotask(callback);
  };
  const input = (id, initialValue = "") => {
    const field = new EventTarget();
    Object.assign(field, {
      id,
      value: initialValue,
      dataset: {},
      getAttribute(name) { return name === "data-code" ? this.dataset.code ?? null : null; },
      getClientRects: () => [{}],
      focus() { this.dispatchEvent(new Event("focus")); },
      click() { this.dispatchEvent(new Event("click", { bubbles: true })); },
    });
    return field;
  };
  const origin = input("quickSearchLocationOnewayOrg_input_location", "北京");
  const destination = input("quickSearchLocationOnewayDst_input_location", "哈尔滨");
  const departureDate = input("quickSearchDateOneway_input_date", "2026-12-12");
  origin.addEventListener("input", () => actions.push(`origin:${origin.value}`));
  destination.addEventListener("input", () => actions.push(`destination:${destination.value}`));
  const suggestion = (name, code, target) => element(`${name} ${code}`, {}, {
    click() {
      target.dataset.code = code;
      actions.push(`select:${code}`);
    },
  });
  const options = [suggestion("杭州", "HGH", origin), suggestion("长春", "CGQ", destination)];
  const submit = element("搜索航班", {}, { click() { actions.push("submit"); } });
  const form = {
    querySelector(selector) {
      return {
        "#quickSearchLocationOnewayOrg_input_location": origin,
        "#quickSearchLocationOnewayDst_input_location": destination,
        "#quickSearchDateOneway_input_date": departureDate,
      }[selector] ?? null;
    },
    querySelectorAll(selector) {
      return selector.startsWith("button,") ? [submit] : [];
    },
  };
  const FakeDate = class extends Date {};
  FakeDate.now = () => timestamp;
  const context = vm.createContext({
    chrome: { runtime: { onMessage: { addListener(callback) { listener = callback; } } } },
    document: {
      body: { innerText: "海南航空航班查询" },
      querySelector(selector) { return selector === "#searchForm" ? form : null; },
      querySelectorAll(selector) { return selector === "*" ? options : []; },
    },
    location: new URL(`${resultUrl}?ark-trace-id=live-session`),
    URL,
    Event,
    KeyboardEvent: class extends Event {
      constructor(type, options) {
        super(type, options);
        this.key = options.key;
        this.keyCode = options.keyCode;
      }
    },
    Date: FakeDate,
    setTimeout: schedule,
  });
  vm.runInContext(parserSource, context);
  vm.runInContext(searchSource, context);

  const response = await new Promise((resolve) => listener({
    type: "SUBMIT_HAINAN_RESULT_SEARCH",
    searchUrl,
    originName: "杭州",
    destinationName: "长春",
  }, {}, resolve));

  assert.deepEqual(JSON.parse(JSON.stringify(response)), { submitted: true });
  assert.deepEqual(actions, ["origin:杭州", "select:HGH", "destination:长春", "select:CGQ", "submit"]);
  assert.equal(departureDate.value, travelDate);
});

test("waits for a slow Hainan Air flight list before collecting", async () => {
  const cards = [
    element("20:50 杭州萧山机场T3 2月5日 总时长 18h55m 中转1次 15:45 长春龙嘉国际机场T2 2月6日 HU 7056 HU 7061 经济舱 ￥ 3120"),
  ];
  const origin = { value: "杭州" };
  const destination = { value: "长春" };
  const date = { value: travelDate };
  let listener;
  let timestamp = 0;
  let cardReadCount = 0;
  const document = {
    body: { innerText: "杭州到长春航班查询" },
    querySelector(selector) {
      return {
        "#quickSearchLocationOnewayOrg_input_location": origin,
        "#quickSearchLocationOnewayDst_input_location": destination,
      }[selector] ?? null;
    },
    querySelectorAll(selector) {
      if (selector === "*") {
        cardReadCount += 1;
        return cardReadCount > 30 ? cards : [];
      }
      if (selector === "#searchForm input") return [origin, destination, date];
      return [];
    },
  };
  const FakeDate = class extends Date {};
  FakeDate.now = () => timestamp += 1_001;
  vm.runInNewContext(`${parserSource}\n${resultPageSource}`, {
    chrome: { runtime: {
      onMessage: { addListener(callback) { listener = callback; } },
      async sendMessage() { return null; },
    } },
    document,
    location: new URL(`${resultUrl}?ark-trace-id=temporary-session-value`),
    URL,
    Date: FakeDate,
    setTimeout(callback) { queueMicrotask(callback); },
    setInterval() { return 1; },
    clearInterval() {},
  });

  const response = await new Promise((resolve) => listener({
    type: "GET_COLLECTION_REQUEST",
    requestId: "hu-job",
    airlineCode: "HU",
    searchUrl,
    plan: { originCityName: "杭州", destinationCityName: "长春" },
    travelDate,
  }, {}, resolve));

  assert.equal(response.error, undefined);
  assert.equal(response.rows[0].flightNo, "HU7056+HU7061");
  assert.equal(response.rows[0].listedFareCny, 3120);
  assert.equal(response.rows[0].arrivalDate, "2027-02-06");
  assert.equal(Object.hasOwn(response.rows[0], "sourceUrl"), false);
  assert.ok(cardReadCount > 30);
});

function createEventHub() {
  const listeners = new Set();
  return {
    addListener(listener) { listeners.add(listener); },
    removeListener(listener) { listeners.delete(listener); },
    emit(...args) { for (const listener of listeners) listener(...args); },
  };
}

function createHainanTabsApi({ onMessage }) {
  const created = [];
  const removed = [];
  const activated = [];
  let nextId = 0;
  const onCreated = createEventHub();
  const onUpdated = createEventHub();
  return {
    created,
    removed,
    activated,
    onCreated,
    onUpdated,
    async create(options) {
      const tab = { id: ++nextId, status: "complete", ...options };
      created.push(tab);
      return tab;
    },
    async get(tabId) { return created.find(({ id }) => id === tabId); },
    async query() { return created; },
    async update(tabId, options) {
      const tab = await this.get(tabId);
      Object.assign(tab, options);
      if (options.active) activated.push(tabId);
      return tab;
    },
    async sendMessage(tabId, message) { return onMessage({ tabId, message, tabsApi: this }); },
    async remove(tabId) { removed.push(tabId); },
  };
}

test("opens the result page for an HU quote and closes the temporary form tab", async () => {
  const tabsApi = createHainanTabsApi({
    async onMessage({ tabId, message, tabsApi: tabs }) {
      assert.equal(message.type, "SUBMIT_HAINAN_AIR_SEARCH");
      assert.equal(message.originName, "杭州");
      const resultTab = {
        id: 2,
        status: "complete",
        openerTabId: tabId,
        url: `${resultUrl}?ark-trace-id=live-session`,
      };
      tabs.created.push(resultTab);
      tabs.onCreated.emit(resultTab);
      return { submitted: true };
    },
  });
  const response = await openHainanAirQuoteSearch(tabsApi, {
    airlineCode: "HU",
    originCityId: "city-hgh",
    destinationCityId: "city-cgq",
    travelDate,
  });

  assert.deepEqual(response, { submitted: true });
  assert.equal(tabsApi.created[0].url, searchUrl);
  assert.equal(tabsApi.created[1].url.startsWith(resultUrl), true);
  assert.deepEqual(tabsApi.removed, [1]);
});

test("finds the Hainan result by querying tabs when tab events are missed", async () => {
  const tabsApi = createHainanTabsApi({
    async onMessage({ message, tabsApi: tabs }) {
      assert.equal(message.type, "SUBMIT_HAINAN_AIR_SEARCH");
      tabs.created.push({
        id: 2,
        status: "complete",
        url: `${resultUrl}?ark-trace-id=temporary-session-value`,
      });
      return { submitted: true };
    },
  });
  const response = await openHainanAirQuoteSearch(tabsApi, {
    airlineCode: "HU",
    originCityId: "city-hgh",
    destinationCityId: "city-cgq",
    travelDate,
  }, 500);

  assert.deepEqual(response, { submitted: true });
  assert.equal(tabsApi.created[1].url.startsWith(resultUrl), true);
});

test("collects Hainan Air by searching in the result page tab", async () => {
  const savedRuns = new Map();
  const savedObservations = [];
  const storage = {
    async listPlans() { return [{ ...plan, originCityName: "杭州", destinationCityName: "长春", enabled: true }]; },
    async listRuns() { return [...savedRuns.values()]; },
    async saveRun(run) { savedRuns.set(run.id, structuredClone(run)); },
    async saveObservations(rows) { savedObservations.push(...rows); },
  };
  const tabsApi = createHainanTabsApi({
    async onMessage({ tabId, message, tabsApi: tabs }) {
      if (message.type === "SUBMIT_HAINAN_AIR_SEARCH") {
        assert.equal(tabs.created.find(({ id }) => id === tabId).active, true);
        const resultTab = {
          id: 2,
          status: "complete",
          openerTabId: tabId,
          url: `${resultUrl}?ark-trace-id=live-session`,
        };
        tabs.created.push(resultTab);
        tabs.onCreated.emit(resultTab);
        return { submitted: true };
      }
      assert.equal(tabs.created.find(({ id }) => id === tabId).active, true);
      await new Promise((resolve) => setTimeout(resolve, 50));
      return {
        type: "COLLECTION_RESULT",
        requestId: message.requestId,
        airlineCode: "HU",
        rows: [{ flightNo: "HU7056+HU7061", listedFareCny: 3120, cabin: "economy", transferCount: 1 }],
      };
    },
  });
  const collector = createCollector({ tabsApi, storage, adapters: airlineAdapters, timeoutMs: 10 });
  const run = await collector.startRun("manual");

  assert.equal(run.status, "complete");
  assert.equal(run.successCount, 1);
  assert.equal(savedObservations[0].airlineCode, "HU");
  assert.equal(tabsApi.created[0].url, searchUrl);
  assert.equal(tabsApi.created[1].url.startsWith(resultUrl), true);
  assert.deepEqual(tabsApi.activated, [1, 2]);
  assert.deepEqual(tabsApi.removed, [1, 2]);
});

test("retries from an existing Hainan result page and searches within that tab", async () => {
  const savedRuns = new Map();
  const savedObservations = [];
  const storage = {
    async listPlans() { return [{ ...plan, originCityName: "杭州", destinationCityName: "长春", enabled: true }]; },
    async listRuns() { return [...savedRuns.values()]; },
    async saveRun(run) { savedRuns.set(run.id, structuredClone(run)); },
    async saveObservations(rows) { savedObservations.push(...rows); },
  };
  const tabsApi = createHainanTabsApi({
    async onMessage({ tabId, message }) {
      assert.equal(tabId, 1);
      if (message.type === "SUBMIT_HAINAN_RESULT_SEARCH") {
        assert.equal(message.searchUrl, searchUrl);
        return { submitted: true };
      }
      assert.equal(message.type, "GET_COLLECTION_REQUEST");
      return {
        type: "COLLECTION_RESULT",
        requestId: message.requestId,
        airlineCode: "HU",
        rows: [{ flightNo: "HU7056+HU7061", listedFareCny: 3120, cabin: "economy", transferCount: 1 }],
      };
    },
  });
  tabsApi.created.push({ id: 1, status: "complete", active: true, url: `${resultUrl}?ark-trace-id=live-session` });
  const collector = createCollector({ tabsApi, storage, adapters: airlineAdapters, timeoutMs: 100 });
  const run = await collector.startRun("manual");

  assert.equal(run.status, "complete");
  assert.equal(savedObservations.length, 1);
  assert.deepEqual(tabsApi.removed, []);
});

test("closes the Hainan result page tab when collection fails", async () => {
  const savedRuns = new Map();
  const storage = {
    async listPlans() { return [{ ...plan, originCityName: "杭州", destinationCityName: "长春", enabled: true }]; },
    async listRuns() { return [...savedRuns.values()]; },
    async saveRun(run) { savedRuns.set(run.id, structuredClone(run)); },
    async saveObservations() {},
  };
  const tabsApi = createHainanTabsApi({
    async onMessage({ tabId, message, tabsApi: tabs }) {
      if (message.type === "SUBMIT_HAINAN_AIR_SEARCH") {
        const resultTab = {
          id: 2,
          status: "complete",
          openerTabId: tabId,
          url: `${resultUrl}?ark-trace-id=live-session`,
        };
        tabs.created.push(resultTab);
        tabs.onCreated.emit(resultTab);
        return { submitted: true };
      }
      return {
        type: "COLLECTION_RESULT",
        requestId: message.requestId,
        airlineCode: "HU",
        error: "结果页解析失败",
      };
    },
  });
  const collector = createCollector({ tabsApi, storage, adapters: airlineAdapters, timeoutMs: 100 });
  const run = await collector.startRun("manual");

  assert.equal(run.status, "failed");
  assert.equal(tabsApi.created[0].url, searchUrl);
  assert.equal(tabsApi.created[1].url.startsWith(resultUrl), true);
  assert.deepEqual(tabsApi.removed, [1, 2]);
});
