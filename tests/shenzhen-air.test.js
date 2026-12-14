import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import { createCollector } from "../src/background/collector.js";
import { airlineAdapters, buildQuoteSearchUrl } from "../src/collectors/airline-config.js";
import { AIRLINE_NAMES, normalizeObservations, normalizePlan } from "../src/shared/domain.js";

const travelDate = "2026-12-15";
const szxDlcPlan = {
  id: "shenzhen-dlc-plan",
  originCityId: "city-szx",
  destinationCityId: "city-dlc",
  airlineCodes: ["ZH"],
  travelDates: [travelDate],
};
const szxBjsPlan = {
  id: "shenzhen-bjs-plan",
  originCityId: "city-szx",
  destinationCityId: "city-bjs",
  airlineCodes: ["ZH"],
  travelDates: [travelDate],
};
const szxDlcUrl = "https://www.shenzhenair.com/szair_B2C/flightsearch.action?orgCityCode=SZX&dstCityCode=DLC&orgDate=2026-12-15&hcType=DC";
const szxPekUrl = "https://www.shenzhenair.com/szair_B2C/flightsearch.action?orgCityCode=SZX&dstCityCode=PEK&orgDate=2026-12-15&hcType=DC";
const szxPkxUrl = "https://www.shenzhenair.com/szair_B2C/flightsearch.action?orgCityCode=SZX&dstCityCode=PKX&orgDate=2026-12-15&hcType=DC";
const readProjectFile = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");
const parserSource = await readProjectFile("src/collectors/price-parser.js");
const resultPageSource = await readProjectFile("src/collectors/result-page.js");
const parser = vm.runInNewContext(`${parserSource}\nglobalThis.FlightPriceParser`);
const manifest = JSON.parse(await readProjectFile("manifest.json"));

function element(text = "", selectors = {}, properties = {}) {
  const classes = new Set(properties.classes ?? []);
  const attributes = properties.attributes ?? {};
  return {
    innerText: text,
    textContent: text,
    className: [...classes].join(" "),
    classList: { contains: (name) => classes.has(name) },
    getAttribute: (name) => Object.hasOwn(attributes, name) ? attributes[name] : null,
    getClientRects: () => properties.hidden ? [] : [{}],
    querySelector: (selector) => selectors[selector]?.[0] ?? null,
    querySelectorAll: (selector) => selectors[selector] ?? [],
    ...properties,
  };
}

function shenzhenHeaderRow() {
  const cells = [
    element("航班信息"),
    element("头等/公务舱 贵宾休息室服务", {}, {
      classes: ["FirstEconomy"],
      childNodes: [{ nodeType: 3, nodeValue: "头等/公务舱" }, { nodeType: 1 }],
    }),
    element("超值公务舱 贵宾休息室服务", {}, {
      classes: ["BusinessEconomy"],
      childNodes: [{ nodeType: 3, nodeValue: "超值公务舱" }, { nodeType: 1 }],
    }),
    element("舒适经济舱 宽敞座位", {}, {
      classes: ["ComfortEconomy"],
      childNodes: [{ nodeType: 3, nodeValue: "舒适经济舱" }, { nodeType: 1 }],
    }),
    element("经济舱", {}, {
      childNodes: [{ nodeType: 3, nodeValue: "经济舱" }],
    }),
    element(""),
  ];
  return element("航班信息 头等/公务舱 超值公务舱 舒适经济舱 经济舱", { "td, th": cells }, { children: cells });
}

function fareCell(price, { hovered = false, cabinCode = "V舱" } = {}) {
  if (!price) return element("");
  const notHover = element(price, {}, { classes: ["F22", "notHover"], hidden: hovered });
  const needHover = element(`${price} ${cabinCode} 预订`, {}, { classes: ["needHover"], hidden: !hovered });
  return element(`${price} 剩余座位：>9`, {
    ".F22.notHover": [notHover],
    ".needHover": [needHover],
  }, { classes: ["classInfo"] });
}

function shenzhenFlightRow({
  flightNo,
  timeText,
  stopoverCity = "",
  detailAttributes = {},
  detailClasses = ["F16", "detailInfo"],
  firstFare = "",
  businessFare = "",
  comfortFare = "",
  economyFare = "",
  economyHovered = false,
  hidden = false,
}) {
  const stopImg = stopoverCity
    ? element("", {}, {
        classes: ["tipsoTing", "tipso_style"],
        attributes: { id: "stopImggo0", src: "/szair_B2C/static/ued2/img2/stop.png", routename: stopoverCity },
      })
    : null;
  const detailInfo = element("航班详情", {}, {
    classes: stopoverCity ? [...detailClasses, "stopF"] : detailClasses,
    attributes: detailAttributes,
  });
  const flightCell = element(`${flightNo} ${timeText}`, {
    ".F20": [element(flightNo)],
    ".F22": [element(timeText)],
    ".detailInfo": [detailInfo],
    'img.tipsoTing, img[id^="stopImg"], img[src*="stop.png"]': stopImg ? [stopImg] : [],
  }, { classes: ["flightInfoForm"] });
  const cells = [
    flightCell,
    fareCell(firstFare),
    fareCell(businessFare),
    fareCell(comfortFare),
    fareCell(economyFare, { hovered: economyHovered }),
    element("所有价格", {}, { classes: ["lastTd"] }),
  ];
  return element(`${flightNo} ${timeText} ${economyFare}`, {
    "td.flightInfoForm": [flightCell],
    td: cells,
  }, { classes: ["flightTr"], children: cells, hidden });
}

function collectResultPage({ href = szxDlcUrl, document, requestTravelDate = travelDate }) {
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
    requestId: "zh-run:0",
    airlineCode: "ZH",
    searchUrl: href,
    travelDate: requestTravelDate,
    plan: { originCityName: "深圳", destinationCityName: "大连" },
  }, {}, resolve));
}

test("builds airport-level Shenzhen Airlines URLs and preserves source airport route on quote jumps", () => {
  const normalizedDlc = normalizePlan(szxDlcPlan);
  const normalizedBjs = normalizePlan(szxBjsPlan);
  assert.equal(AIRLINE_NAMES.ZH, "深圳航空");
  assert.deepEqual(airlineAdapters.ZH.buildSearchRoutes({ plan: normalizedDlc }), ["SZX-DLC"]);
  assert.deepEqual(airlineAdapters.ZH.buildSearchRoutes({ plan: normalizedBjs }), ["SZX-PEK", "SZX-PKX"]);
  assert.equal(
    airlineAdapters.ZH.buildSearchUrl({ plan: normalizedDlc, travelDate, airportRoute: "SZX-DLC" }),
    szxDlcUrl,
  );
  assert.equal(
    airlineAdapters.ZH.buildSearchUrl({ plan: normalizedBjs, travelDate, airportRoute: "SZX-PKX" }),
    szxPkxUrl,
  );
  assert.equal(
    buildQuoteSearchUrl({ ...szxBjsPlan, airlineCode: "ZH", travelDate, sourceUrl: szxPkxUrl }),
    szxPkxUrl,
  );
  assert.equal(
    buildQuoteSearchUrl({ ...szxDlcPlan, airlineCode: "ZH", travelDate }),
    szxDlcUrl,
  );
  assert.equal(buildQuoteSearchUrl({ ...szxDlcPlan, airlineCode: "ZH", travelDate: "2026-02-30" }), null);
});

test("registers Shenzhen Airlines in the extension manifest", () => {
  const entry = manifest.content_scripts.find(({ matches }) =>
    matches.includes("https://www.shenzhenair.com/szair_B2C/flightsearch.action*"),
  );
  assert.ok(entry?.js.includes("src/collectors/price-parser.js"));
  assert.ok(entry?.js.includes("src/collectors/result-page.js"));
  assert.match(manifest.description, /深圳航空/);
});

test("parses Shenzhen Airlines stopover, direct, and overnight economy fares while excluding comfort economy and sold-out rows", () => {
  const header = shenzhenHeaderRow();
  const rows = [
    shenzhenFlightRow({
      flightNo: "ZH8893",
      timeText: "12:50 18:00",
      stopoverCity: "扬州泰州",
      detailAttributes: {
        "row1-starttime": "12:50",
        "row1-endtime": "15:10",
        "row1-flightno": "ZH8893",
        "row2-during": "1小时19分钟",
        "row2-info": "中转：扬州泰州",
        "row3-starttime": "16:30",
        "row3-endtime": "18:00",
        "row3-flightno": "ZH8893",
        "row4-during": "05小时10分",
      },
      businessFare: "￥3270",
      comfortFare: "￥2700",
      economyFare: "￥1400",
    }),
    shenzhenFlightRow({
      flightNo: "ZH9101",
      timeText: "08:15 11:30",
      detailAttributes: {
        "row1-starttime": "08:15",
        "row1-endtime": "11:30",
        "row1-flightno": "ZH9101",
        "row2-during": "03小时15分",
      },
      comfortFare: "￥1680",
      economyFare: "￥980",
    }),
    shenzhenFlightRow({
      flightNo: "ZH9509",
      timeText: "22:40 01:10 +1",
      detailAttributes: {
        "row1-starttime": "22:40",
        "row1-endtime": "01:10",
        "row1-flightno": "ZH9509",
      },
      economyFare: "¥760",
      economyHovered: true,
    }),
    shenzhenFlightRow({
      flightNo: "ZH9999",
      timeText: "10:00 13:00",
      comfortFare: "￥2100",
      economyFare: "",
    }),
    shenzhenFlightRow({
      flightNo: "CA1302",
      timeText: "09:00 12:00",
      economyFare: "￥1100",
    }),
    shenzhenFlightRow({
      flightNo: "ZH9000",
      timeText: "07:00 10:00",
      economyFare: "￥880",
      hidden: true,
    }),
  ];

  const document = {
    querySelector: (selector) => selector === "#flightTitle tr, .tblRouteListHeader tr" ? header : null,
    querySelectorAll: (selector) => selector === "#flightInfoListDC tr.flightTr" ? rows : [],
  };
  const collection = JSON.parse(JSON.stringify(
    parser.collectVisibleRowsWithDiagnostics(document, "ZH", travelDate),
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
      ["ZH8893", 1400, 1, 0, true, "扬州泰州", "12:50", "18:00", null, 310],
      ["ZH9101", 980, 0, 0, false, null, "08:15", "11:30", null, 195],
      ["ZH9509", 760, 0, 0, false, null, "22:40", "01:10", 1, null],
    ],
  );
  assert.deepEqual(collection.diagnostics, {
    candidateCount: 6,
    visibleCardCount: 5,
    flightNumberCardCount: 4,
    economyFareCardCount: 3,
    parsedRowCount: 3,
  });

  const observations = normalizeObservations(szxDlcPlan, "ZH", collection.rows, "2026-12-14T08:45:00Z");
  assert.equal(observations[0].airlineName, "深圳航空");
  assert.equal(observations[0].stopoverName, "扬州泰州");
  assert.equal(observations[0].durationMinutes, 310);
  assert.equal(observations[2].arrivalDate, "2026-12-16");
  assert.equal(observations[2].durationMinutes, 150);
});

test("waits for Shenzhen Airlines flight list to load and returns stable results", async () => {
  const header = shenzhenHeaderRow();
  const row = shenzhenFlightRow({
    flightNo: "ZH8893",
    timeText: "12:50 18:00",
    stopoverCity: "扬州泰州",
    detailAttributes: { "row4-during": "05小时10分" },
    economyFare: "￥1400",
  });
  let polls = 0;
  const document = {
    body: { get innerText() { return polls >= 2 ? "去程：深圳-大连 ZH8893 ￥1400" : "正在查询航班"; } },
    querySelector(selector) {
      if (selector === "#flightTitle tr, .tblRouteListHeader tr") return header;
      if (selector === "#orgDate") return { value: travelDate };
      return null;
    },
    querySelectorAll(selector) {
      if (selector === "#flightInfoListDC tr.flightTr") {
        polls += 1;
        return polls >= 2 ? [row] : [];
      }
      return [];
    },
  };

  const response = await collectResultPage({ document });
  assert.equal(response.type, "COLLECTION_RESULT");
  assert.equal(response.error, undefined);
  assert.equal(response.rows.length, 1);
  assert.equal(response.rows[0].flightNo, "ZH8893");
  assert.equal(response.rows[0].listedFareCny, 1400);
  assert.equal(response.rows[0].sourceUrl, szxDlcUrl);
});

test("rejects Shenzhen Airlines results when the page departure date does not match", async () => {
  const document = {
    body: { innerText: "去程：深圳-大连" },
    querySelector(selector) {
      if (selector === "#orgDate") return { value: "2026-12-16" };
      return null;
    },
    querySelectorAll: () => [],
  };

  const response = await collectResultPage({ document });
  assert.equal(response.type, "COLLECTION_RESULT");
  assert.equal(response.rows.length, 0);
  assert.match(response.error, /深圳航空结果页与查询的航线或日期不匹配/);
});

test("reports no Shenzhen Airlines flights when the page indicates none are available", async () => {
  const document = {
    body: { innerText: "去程：深圳-大连 抱歉，暂无符合条件的航班" },
    querySelector: (selector) => selector === "#orgDate" ? { value: travelDate } : null,
    querySelectorAll: () => [],
  };

  const response = await collectResultPage({ document });
  assert.equal(response.type, "COLLECTION_RESULT");
  assert.equal(response.rows.length, 0);
  assert.match(response.error, /该日期没有可展示的航班/);
});

test("splits multi-airport Shenzhen Airlines plans into separate tasks and collects each airport route", async () => {
  const runs = [];
  const savedObservations = [];
  const openedUrls = [];
  const storage = {
    async listPlans() { return [szxBjsPlan]; },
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
        airlineCode: "ZH",
        rows: [{
          flightNo: request.searchUrl === szxPekUrl ? "ZH9101" : "ZH9103",
          listedFareCny: request.searchUrl === szxPekUrl ? 1280 : 1190,
          cabin: "economy",
          sourceUrl: request.searchUrl,
        }],
      };
    },
  };

  const collector = createCollector({
    tabsApi,
    storage,
    adapters: { ZH: airlineAdapters.ZH },
  });

  const run = await collector.startRun();
  assert.equal(run.status, "complete");
  assert.deepEqual(openedUrls, [szxPekUrl, szxPkxUrl]);
  assert.deepEqual(run.tasks.map(({ airportRoute }) => airportRoute), ["SZX-PEK", "SZX-PKX"]);
  assert.equal(savedObservations.length, 2);
});
