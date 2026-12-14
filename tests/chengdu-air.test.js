import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import { createCollector } from "../src/background/collector.js";
import { airlineAdapters, buildQuoteSearchUrl } from "../src/collectors/airline-config.js";
import { formatQuoteCsv } from "../src/dashboard/data-download.js";
import { buildChartModel, buildPriceChartView } from "../src/shared/chart-model.js";
import { AIRLINE_NAMES, normalizeObservations, normalizePlan } from "../src/shared/domain.js";

const travelDate = "2027-02-04";
const captureDate = "2026-12-14";
const resultUrl = "https://www.cdal.com.cn/stdair/searchResults/searchResultsOnewayTSDF";
const plan = {
  id: "chengdu-plan",
  originCityId: "city-ctu",
  destinationCityId: "city-csx",
  airlineCodes: ["EU"],
  travelDates: [travelDate],
};
const searchUrl = `https://www.cdal.com.cn/stdair/homepage?flightTrackerFrom=CTU&flightTrackerTo=CSX&flightTrackerDate=${travelDate}`;
const projectFile = (path) => new URL(`../${path}`, import.meta.url);
const parserSource = await readFile(projectFile("src/collectors/price-parser.js"), "utf8");
const resultPageSource = await readFile(projectFile("src/collectors/result-page.js"), "utf8");
const searchSource = await readFile(projectFile("src/collectors/chengdu-air-search.js"), "utf8");
const quoteTableSource = await readFile(projectFile("src/dashboard/components/QuoteTable.vue"), "utf8");
const manifest = JSON.parse(await readFile(projectFile("manifest.json"), "utf8"));

function element(text = "", selectors = {}, children = []) {
  return {
    innerText: text,
    textContent: text,
    children,
    className: "",
    getClientRects: () => [{}],
    querySelector: (selector) => selectors[selector]?.[0] ?? null,
    querySelectorAll: (selector) => selectors[selector] ?? [],
  };
}

function fareProduct(name, cabinCode, fare) {
  return element(`${name}\n舱位：${cabinCode}\n${fare}\n不含税`, {
    ".n-cabins_left": [element(`${name}\n舱位：${cabinCode}`)],
    ".n-cabins_price > p:first-child": [element(String(fare))],
  });
}

function chengduCard({ flightNo = "EU2726", departure = "21:25", arrival = "23:10", fares = [530, 400, 1680, 250] } = {}) {
  const products = [
    fareProduct("锦程经济舱", "P", fares[0]),
    fareProduct("舒适经济舱", "M", fares[1]),
    fareProduct("标准经济舱", "Y", fares[2]),
    fareProduct("特价经济舱", "N", fares[3]),
  ];
  const cabinList = element(products.map(({ innerText }) => innerText).join("\n"), { li: products }, products);
  const left = element(`成都天府机场 T2\n${departure}\n成都航空公司 ${flightNo} A32M`);
  const right = element(`长沙黄花机场 T1\n${arrival}`);
  const flightInfo = element(`${left.innerText}\n${right.innerText}`, {
    ".n-flight-info_left": [left],
    ".n-flight-info_right": [right],
  });
  return element(`经济舱 ￥${Math.min(...fares)} 起 不含税\n${flightInfo.innerText}\n${cabinList.innerText}`, {
    ".n-flight-info": [flightInfo],
    ".n-flight-info_left": [left],
    ".n-flight-info_right": [right],
    ".n-cabins_list:not(.n-cabins_list__hide)": [cabinList],
  });
}

function requestCollection(document, href = resultUrl) {
  let listener;
  let timestamp = 0;
  vm.runInNewContext(`${parserSource}\n${resultPageSource}`, {
    document,
    location: new URL(href),
    URL,
    Date: { now: () => timestamp += 1_001 },
    setTimeout: (callback) => queueMicrotask(callback),
    clearTimeout() {},
    setInterval: () => 1,
    clearInterval() {},
    chrome: { runtime: {
      onMessage: { addListener(handler) { listener = handler; } },
      async sendMessage() { return null; },
    } },
  });
  assert.equal(typeof listener, "function", "成都航空结果页应注册采集消息处理器");
  return new Promise((resolve) => {
    assert.equal(listener({
      type: "GET_COLLECTION_REQUEST",
      requestId: "eu-job",
      airlineCode: "EU",
      searchUrl,
      resultUrl,
      travelDate,
      plan: { originCityName: "成都", destinationCityName: "长沙" },
    }, {}, resolve), true);
  });
}

test("builds Chengdu Air search and quote URLs for a city/date plan", () => {
  const normalizedPlan = normalizePlan(plan);
  assert.equal(airlineAdapters.EU.buildSearchUrl({ plan: normalizedPlan, travelDate }), searchUrl);
  assert.equal(buildQuoteSearchUrl({ ...plan, airlineCode: "EU", travelDate }), searchUrl);
  assert.equal(AIRLINE_NAMES.EU, "成都航空");
});

test("registers Chengdu Air search and result pages in the extension manifest", () => {
  assert.ok(manifest.content_scripts.some(({ matches, js }) =>
    matches.includes("https://www.cdal.com.cn/stdair/homepage*") &&
    js.includes("src/collectors/chengdu-air-search.js"),
  ));
  assert.ok(manifest.content_scripts.some(({ matches, js }) =>
    matches.includes("https://www.cdal.com.cn/stdair/searchResults/searchResultsOnewayTSDF*") &&
    js.includes("src/collectors/price-parser.js") &&
    js.includes("src/collectors/result-page.js"),
  ));
  assert.match(manifest.description, /成都航空/);
});

test("collects all four Chengdu Air economy products independently", () => {
  const parser = vm.runInNewContext(`${parserSource}\nglobalThis.FlightPriceParser`);
  const card = chengduCard();
  const document = {
    querySelectorAll: (selector) => selector === ".n-flight_item" ? [card] : [],
  };
  const result = JSON.parse(JSON.stringify(parser.collectVisibleRowsWithDiagnostics(document, "EU", travelDate)));

  assert.deepEqual(result.rows.map(({ flightNo, listedFareCny, fareProduct, departureTime, arrivalTime }) =>
    [flightNo, listedFareCny, fareProduct, departureTime, arrivalTime]), [
    ["EU2726", 530, "锦程经济舱", "21:25", "23:10"],
    ["EU2726", 400, "舒适经济舱", "21:25", "23:10"],
    ["EU2726", 1680, "标准经济舱", "21:25", "23:10"],
    ["EU2726", 250, "特价经济舱", "21:25", "23:10"],
  ]);
  assert.equal(result.diagnostics.parsedRowCount, 4);
  const observations = normalizeObservations(plan, "EU", result.rows, `${captureDate}T09:00:00.000Z`);
  assert.equal(new Set(observations.map(({ id }) => id)).size, 4);
});

test("validates Chengdu Air route and date before collecting result-page fares", async () => {
  const card = chengduCard();
  const document = {
    body: { innerText: `成都 → 长沙 ${travelDate} 1成人 0儿童 0婴儿` },
    querySelectorAll: (selector) => selector === ".n-flight_item" ? [card] : [],
  };
  const response = await requestCollection(document);

  assert.equal(response.type, "COLLECTION_RESULT");
  assert.equal(response.error, undefined);
  assert.equal(response.rows.length, 4);
  assert.deepEqual(JSON.parse(JSON.stringify(response.rows.map(({ fareProduct, listedFareCny }) => [fareProduct, listedFareCny]))), [
    ["锦程经济舱", 530],
    ["舒适经济舱", 400],
    ["标准经济舱", 1680],
    ["特价经济舱", 250],
  ]);
  assert.ok(response.rows.every((row) => row.sourceUrl === resultUrl));

  const wrongDate = await requestCollection({ ...document, body: { innerText: "成都 → 长沙 2027-02-05" } });
  assert.match(wrongDate.error, /航线或日期不匹配/);
});

test("waits for Chengdu Air async result loading and matches header selectors", async () => {
  const card = chengduCard();
  let polls = 0;
  let loaded = false;
  const loadingPage = {
    getClientRects() {
      polls += 1;
      if (polls >= 3) loaded = true;
      return loaded ? [] : [{}];
    },
  };
  const headerElements = {
    "#loadingPage": loadingPage,
    "#DepartureCityName": element("成都"),
    "#ArrivalCityName": element("长沙"),
    "#date": element(`${travelDate} 星期四 1成人 0儿童 0婴儿`),
  };
  const document = {
    body: { get innerText() { return loaded ? "成都航空航班选择" : "正在加载 ."; } },
    querySelector: (selector) => {
      if (selector === "#loadingPage") return loadingPage;
      return loaded ? (headerElements[selector] ?? null) : null;
    },
    querySelectorAll: (selector) => selector === ".n-flight_item" && loaded ? [card] : [],
  };

  const response = await requestCollection(document);
  assert.equal(response.type, "COLLECTION_RESULT");
  assert.equal(response.error, undefined);
  assert.equal(response.rows.length, 4);
  assert.ok(polls >= 3);
});

test("reports no Chengdu Air flights when the settled result page has no matching flights", async () => {
  const document = {
    body: {
      innerText: `${" \n\t ".repeat(600)} 成都 敦煌 ${travelDate} 星期四 1成人 很抱歉，没有搜索到符合条件的航班！请重新查询！`,
    },
    querySelector: (selector) => ({
      "#DepartureCityName": element("成都"),
      "#ArrivalCityName": element("长沙"),
      "#date": element(`${travelDate} 星期四 1成人 0儿童 0婴儿`),
    })[selector] ?? null,
    querySelectorAll: () => [],
  };

  const response = await requestCollection(document);
  assert.equal(response.type, "COLLECTION_RESULT");
  assert.equal(response.rows.length, 0);
  assert.match(response.error, /该日期没有可展示的航班/);
});

test("submits the selected route and date through Chengdu Air's official search form", async () => {
  let listener;
  let activeOptions = [];
  let calendarOpen = false;
  const actions = [];
  const hiddenFields = {
    Departure: { value: "" },
    localDeparture: { value: "" },
    Arrival: { value: "" },
    localArrival: { value: "" },
  };
  const makeCityInput = (id, cityName, cityCode, hiddenName, localName) => {
    const input = element("", {}, []);
    input.id = id;
    input.value = "";
    input.dataset = {};
    input.getAttribute = () => null;
    input.focus = () => {};
    input.click = () => {};
    input.contains = () => false;
    input.closest = () => ({ querySelectorAll: () => activeOptions });
    input.dispatchEvent = () => {
      const option = element(cityName);
      option.dataset = { code: cityCode };
      option.click = () => {
        input.value = cityName;
        input.dataset.citycode = cityCode;
        hiddenFields[hiddenName].value = cityCode;
        hiddenFields[localName].value = cityName;
        activeOptions = [];
        actions.push(`city:${cityCode}`);
      };
      activeOptions = [option];
      return true;
    };
    return input;
  };
  const origin = makeCityInput("trpDeparture", "成都", "CTU", "Departure", "localDeparture");
  const destination = makeCityInput("trpArrival", "长沙", "CSX", "Arrival", "localArrival");
  const dateInput = element("");
  dateInput.id = "DepartDateInput";
  dateInput.value = "";
  dateInput.focus = () => {};
  dateInput.click = () => { calendarOpen = true; };
  dateInput.dispatchEvent = () => true;
  const calendar = element("");
  calendar.getClientRects = () => calendarOpen ? [{}] : [];
  const dateLink = element("4");
  dateLink.click = () => {
    calendarOpen = false;
    actions.push(`date:${travelDate}`);
  };
  const submit = element("查询");
  submit.value = "查询";
  submit.disabled = false;
  submit.click = () => actions.push("submit");
  const form = element("", {}, []);
  form.querySelector = (selector) => ({
    "#trpDeparture": origin,
    "#Departure": hiddenFields.Departure,
    "#localDeparture": hiddenFields.localDeparture,
    "#trpArrival": destination,
    "#Arrival": hiddenFields.Arrival,
    "#localArrival": hiddenFields.localArrival,
    "#DepartDateInput": dateInput,
  })[selector] ?? null;
  form.querySelectorAll = (selector) => selector.includes("input[type='button']") ? [submit] : [];
  const context = vm.createContext({
    chrome: { runtime: { onMessage: { addListener(callback) { listener = callback; } } } },
    document: {
      body: { innerText: "成都航空机票预订" },
      querySelector: (selector) => selector === "#indexForm" ? form : selector === "#ui-datepicker-div" ? calendar : null,
      querySelectorAll(selector) {
        if (selector.startsWith("#ui-datepicker-div")) return [dateLink];
        if (selector.includes("[role='option']")) return activeOptions;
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
    setTimeout(callback) { queueMicrotask(callback); return 1; },
    clearTimeout() {},
  });
  vm.runInContext(`${parserSource}\n${searchSource}`, context);

  const response = await new Promise((resolve) => listener({
    type: "SUBMIT_CHENGDU_AIR_SEARCH",
    searchUrl,
    originName: "成都",
    destinationName: "长沙",
  }, {}, resolve));
  await Promise.resolve();

  assert.deepEqual(JSON.parse(JSON.stringify(response)), { submitted: true });
  assert.deepEqual(actions, ["city:CTU", "city:CSX", `date:${travelDate}`, "submit"]);
});

test("clicks Chengdu Air's post-submit confirmation modal to continue booking", async () => {
  let listener;
  let activeOptions = [];
  let calendarOpen = false;
  let confirmModalOpen = false;
  const actions = [];
  const hiddenFields = {
    Departure: { value: "" },
    localDeparture: { value: "" },
    Arrival: { value: "" },
    localArrival: { value: "" },
  };
  const makeCityInput = (id, cityName, cityCode, hiddenName, localName) => {
    const input = element("", {}, []);
    input.id = id;
    input.value = "";
    input.dataset = {};
    input.getAttribute = () => null;
    input.focus = () => {};
    input.click = () => {};
    input.contains = () => false;
    input.closest = () => ({ querySelectorAll: () => activeOptions });
    input.dispatchEvent = () => {
      const option = element(cityName);
      option.dataset = { code: cityCode };
      option.click = () => {
        input.value = cityName;
        input.dataset.citycode = cityCode;
        hiddenFields[hiddenName].value = cityCode;
        hiddenFields[localName].value = cityName;
        activeOptions = [];
        actions.push(`city:${cityCode}`);
      };
      activeOptions = [option];
      return true;
    };
    return input;
  };
  const origin = makeCityInput("trpDeparture", "深圳", "SZX", "Departure", "localDeparture");
  const destination = makeCityInput("trpArrival", "成都", "CTU", "Arrival", "localArrival");
  const dateInput = element("");
  dateInput.id = "DepartDateInput";
  dateInput.value = "";
  dateInput.focus = () => {};
  dateInput.click = () => { calendarOpen = true; };
  dateInput.dispatchEvent = () => true;
  const calendar = element("");
  calendar.getClientRects = () => calendarOpen ? [{}] : [];
  const dateLink = element("4");
  dateLink.click = () => {
    calendarOpen = false;
    actions.push(`date:${travelDate}`);
  };
  const continueButton = element("我已知晓，继续购票");
  continueButton.getClientRects = () => confirmModalOpen ? [{}] : [];
  continueButton.click = () => {
    confirmModalOpen = false;
    actions.push("confirm-modal");
  };
  const confirmModal = element("成都双流国际机场/成都天府国际机场安全检查措施", {
    "button, a, [role='button'], input[type='button']": [continueButton],
  });
  confirmModal.getClientRects = () => confirmModalOpen ? [{}] : [];
  const submit = element("查询");
  submit.value = "查询";
  submit.disabled = false;
  submit.click = () => {
    actions.push("submit");
    confirmModalOpen = true;
  };
  const form = element("", {}, []);
  form.querySelector = (selector) => ({
    "#trpDeparture": origin,
    "#Departure": hiddenFields.Departure,
    "#localDeparture": hiddenFields.localDeparture,
    "#trpArrival": destination,
    "#Arrival": hiddenFields.Arrival,
    "#localArrival": hiddenFields.localArrival,
    "#DepartDateInput": dateInput,
  })[selector] ?? null;
  form.querySelectorAll = (selector) => selector.includes("input[type='button']") ? [submit] : [];
  const szxToCtuUrl = `https://www.cdal.com.cn/stdair/homepage?flightTrackerFrom=SZX&flightTrackerTo=CTU&flightTrackerDate=${travelDate}`;
  const context = vm.createContext({
    chrome: { runtime: { onMessage: { addListener(callback) { listener = callback; } } } },
    document: {
      body: { innerText: "成都航空机票预订" },
      querySelector: (selector) => {
        if (selector === "#indexForm") return form;
        if (selector === "#ui-datepicker-div") return calendar;
        if (selector.includes("#stdInfoModal")) return confirmModalOpen ? confirmModal : null;
        return null;
      },
      querySelectorAll(selector) {
        if (selector.startsWith("#ui-datepicker-div")) return [dateLink];
        if (selector.includes("[role='option']")) return activeOptions;
        if (selector.includes("button") && confirmModalOpen) return [continueButton];
        return [];
      },
    },
    location: new URL(szxToCtuUrl),
    URL,
    Event,
    KeyboardEvent: class extends Event {
      constructor(type, options) {
        super(type, options);
        this.key = options.key;
        this.keyCode = options.keyCode;
      }
    },
    setTimeout(callback) { queueMicrotask(callback); return 1; },
    clearTimeout() {},
  });
  vm.runInContext(`${parserSource}\n${searchSource}`, context);

  const response = await new Promise((resolve) => listener({
    type: "SUBMIT_CHENGDU_AIR_SEARCH",
    searchUrl: szxToCtuUrl,
    originName: "深圳",
    destinationName: "成都",
  }, {}, resolve));
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.deepEqual(JSON.parse(JSON.stringify(response)), { submitted: true });
  assert.deepEqual(actions, ["city:SZX", "city:CTU", `date:${travelDate}`, "submit", "confirm-modal"]);
});

test("opens and activates the Chengdu Air tab in the foreground during collection", async () => {
  const runs = [];
  const savedObservations = [];
  const createdTabs = [];
  const updatedTabs = [];
  const savedTabs = new Map();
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
    async create(options) {
      createdTabs.push(options);
      const tab = { id: 12, url: options.url, status: "complete" };
      savedTabs.set(tab.id, tab);
      return tab;
    },
    async get(tabId) { return savedTabs.get(tabId); },
    async update(tabId, changes) {
      updatedTabs.push({ tabId, ...changes });
      const tab = { ...savedTabs.get(tabId), ...changes };
      savedTabs.set(tabId, tab);
      return tab;
    },
    async remove(tabId) { savedTabs.delete(tabId); },
    async sendMessage(tabId, message) {
      if (message.type === "SUBMIT_CHENGDU_AIR_SEARCH") {
        savedTabs.set(tabId, { id: tabId, url: resultUrl, status: "complete" });
        return { submitted: true };
      }
      if (message.type === "GET_COLLECTION_REQUEST") {
        return {
          type: "COLLECTION_RESULT",
          requestId: message.requestId,
          airlineCode: "EU",
          rows: [{ flightNo: "EU2726", listedFareCny: 450, cabin: "economy", travelDate }],
        };
      }
      return {};
    },
  };
  const collector = createCollector({
    tabsApi,
    storage,
    adapters: { EU: airlineAdapters.EU },
  });

  const run = await collector.startRun();
  assert.equal(run.status, "complete");
  assert.deepEqual(createdTabs, [{ url: searchUrl, active: true }]);
  assert.ok(updatedTabs.some(({ tabId, active }) => tabId === 12 && active === true));
  assert.equal(savedObservations.length, 1);
  assert.equal(savedObservations[0].flightNo, "EU2726");
});

test("keeps same-priced Chengdu products distinguishable in charts and quote exports", async () => {
  const products = ["锦程经济舱", "舒适经济舱", "标准经济舱", "特价经济舱"];
  const observations = products.map((fareProduct, index) => ({
    id: `eu-${index}`,
    planId: plan.id,
    travelDate,
    captureDate,
    capturedAt: `${captureDate}T09:00:00.000Z`,
    airlineCode: "EU",
    airlineName: "成都航空",
    flightNo: "EU2726",
    cabin: "economy",
    fareProduct,
    listedFareCny: index === 3 ? 250 : 530,
  }));
  const chart = buildPriceChartView(buildChartModel(observations));
  const csv = formatQuoteCsv(observations);

  assert.equal(chart.series.length, 4);
  assert.deepEqual(chart.series.map(({ fareProduct }) => fareProduct), products);
  assert.equal(chart.pointGroups.length, 2);
  assert.deepEqual(chart.pointGroups.map(({ observationIds }) => observationIds), [["eu-3"], ["eu-0", "eu-1", "eu-2"]]);
  assert.ok(quoteTableSource.includes("row.fareProduct"));
  for (const product of products) {
    assert.match(csv, new RegExp(product));
  }
  assert.match(await readFile(projectFile("src/dashboard/components/PriceChart.vue"), "utf8"), /row\.fareProduct/);
  assert.match(csv.split("\r\n")[0], /舱位产品/);
});
