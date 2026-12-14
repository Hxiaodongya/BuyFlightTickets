import { buildChengduAirResultUrl, buildQuoteSearchUrl, buildSichuanAirResultUrl } from "../collectors/airline-config.js";
import { findCityByAirportCode, getCityById } from "../shared/cities.js";
import { AIRLINE_NAMES, normalizeObservations } from "../shared/domain.js";

const VERIFICATION_KEY = "pausedCollection";
const HAINAN_COLLECTION_TIMEOUT_MS = 120_000;
const DONGHAI_AIR_HOME_URL = "https://www.donghaiair.cn/html/index/index.html";

function createId() {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function asErrorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

function withTimeout(promise, timeoutMs, label) {
  let timer;
  return Promise.race([
    Promise.resolve(promise),
    new Promise((resolve, reject) => {
      timer = setTimeout(
        () => reject(new Error(`${label} timed out`)),
        timeoutMs,
      );
    }),
  ]).finally(() => clearTimeout(timer));
}

function waitForTabComplete(tabsApi, tab, timeoutMs) {
  if (tab.status === "complete") {
    return Promise.resolve(tab);
  }
  if (!tabsApi.onUpdated) {
    return Promise.reject(new Error("Tab update events are unavailable"));
  }

  let listener;
  const loaded = new Promise((resolve, reject) => {
    listener = (tabId, changeInfo, updatedTab) => {
      if (tabId !== tab.id) {
        return;
      }
      if (changeInfo.status === "complete") {
        resolve(updatedTab);
      } else if (changeInfo.status === "error") {
        reject(new Error("Airline page failed to load"));
      }
    };
    tabsApi.onUpdated.addListener(listener);
  });

  return withTimeout(
    loaded,
    timeoutMs,
    "Airline page load",
  ).finally(() => {
    if (listener && tabsApi.onUpdated?.removeListener) {
      tabsApi.onUpdated.removeListener(listener);
    }
  });
}

async function sendToAirlineFrame(tabsApi, tabId, request) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await tabsApi.sendMessage(tabId, request, { frameId: 0 });
    } catch (error) {
      if (attempt === 4 || !error.message?.includes("Receiving end does not exist")) throw error;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
}

function isHainanAirResultUrl(value) {
  try {
    const url = new URL(value);
    return url.origin === "https://new.hnair.com" &&
      url.pathname === "/hainanair/ibe/air/searchResults.do";
  } catch {
    return false;
  }
}

function isChengduAirResultUrl(value) {
  try {
    const url = new URL(value);
    return url.origin === "https://www.cdal.com.cn" &&
      url.pathname === "/stdair/searchResults/searchResultsOnewayTSDF";
  } catch {
    return false;
  }
}

function isDonghaiAirOrigin(origin) {
  return origin === "https://www.donghaiair.cn" || origin === "https://donghaiair.cn";
}

function isDonghaiAirHomeUrl(value) {
  try {
    const url = new URL(value);
    return isDonghaiAirOrigin(url.origin) &&
      ["/", "/html/index", "/html/index/", "/html/index/index.html"].includes(url.pathname);
  } catch {
    return false;
  }
}

function isDonghaiAirResultUrl(value) {
  try {
    const url = new URL(value);
    return isDonghaiAirOrigin(url.origin) &&
      url.pathname === "/html/booking-manage/choose-flight-two.html";
  } catch {
    return false;
  }
}

async function findHainanAirResultTab(tabsApi) {
  if (typeof tabsApi.query !== "function") return null;
  const tabs = await tabsApi.query({ url: "https://new.hnair.com/hainanair/ibe/air/searchResults.do*" });
  return tabs.find((tab) => isHainanAirResultUrl(tab.url)) ?? null;
}

async function createHainanResultTabWaiter(tabsApi, openerTabId, timeoutMs, onResultTab) {
  if (!tabsApi.onCreated || !tabsApi.onUpdated) {
    throw new Error("Chrome 标签页事件不可用，无法等待海南航空查询结果");
  }

  const existingTabs = typeof tabsApi.query === "function"
    ? await tabsApi.query({}).catch(() => [])
    : [];
  const existingUrls = new Map(existingTabs.map((tab) => [tab.id, tab.url]));
  const candidateTabIds = new Set();
  let timer;
  let pollTimer;
  let settled = false;
  let resolvePromise;
  let rejectPromise;
  let onCreated;
  let onUpdated;
  const cleanup = () => {
    clearTimeout(timer);
    clearTimeout(pollTimer);
    tabsApi.onCreated.removeListener(onCreated);
    tabsApi.onUpdated.removeListener(onUpdated);
  };
  const finish = (tab) => {
    const url = [tab?.pendingUrl, tab?.url].find(isHainanAirResultUrl);
    const isNewOrNavigated = !existingUrls.has(tab?.id) || !isHainanAirResultUrl(existingUrls.get(tab.id));
    if (settled || tab?.id == null || !url || !isNewOrNavigated) return;
    settled = true;
    cleanup();
    const resultTab = { ...tab, url };
    onResultTab?.(resultTab);
    resolvePromise(resultTab);
  };
  const inspectTabs = async () => {
    if (settled || typeof tabsApi.query !== "function") return;
    try {
      const tabs = await tabsApi.query({});
      const resultTab = tabs.find((tab) => tab.id !== openerTabId &&
        isHainanAirResultUrl(tab.pendingUrl ?? tab.url) &&
        (!existingUrls.has(tab.id) || !isHainanAirResultUrl(existingUrls.get(tab.id))));
      if (resultTab) finish(resultTab);
    } catch {
      // Tab events remain active if querying the tab list is unavailable.
    }
    if (!settled) pollTimer = setTimeout(inspectTabs, 200);
  };
  const promise = new Promise((resolve, reject) => {
    resolvePromise = resolve;
    rejectPromise = reject;
    onCreated = (tab) => {
      if (tab?.id == null) return;
      candidateTabIds.add(tab.id);
      finish(tab);
    };
    onUpdated = (tabId, changeInfo, tab) => {
      if (!candidateTabIds.has(tabId) && isHainanAirResultUrl(existingUrls.get(tabId))) return;
      const url = [changeInfo.url, tab.pendingUrl, tab.url].find(isHainanAirResultUrl);
      if (url) finish({ ...tab, url });
    };
    tabsApi.onCreated.addListener(onCreated);
    tabsApi.onUpdated.addListener(onUpdated);
    timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      rejectPromise(new Error("海南航空官网未打开航班查询结果"));
    }, timeoutMs);
    void inspectTabs();
  });

  return {
    promise,
    cancel() {
      if (settled) return;
      settled = true;
      cleanup();
      resolvePromise(null);
    },
  };
}

async function submitHainanAirSearch(tabsApi, tab, request, timeoutMs, keepInBackground, onResultTab) {
  const resultTabWaiter = await createHainanResultTabWaiter(tabsApi, tab.id, timeoutMs, onResultTab);
  void resultTabWaiter.promise.catch(() => {});
  try {
    if (keepInBackground) await tabsApi.update(tab.id, { active: true });
    const response = await withTimeout(sendToAirlineFrame(tabsApi, tab.id, {
      type: "SUBMIT_HAINAN_AIR_SEARCH",
      searchUrl: request.searchUrl,
      originName: request.plan?.originCityName ?? request.originName,
      destinationName: request.plan?.destinationCityName ?? request.destinationName,
    }), timeoutMs, "海南航空提交查询");
    if (response?.pauseReason || !response?.submitted) return { response };

    const resultTab = await resultTabWaiter.promise;
    if (!resultTab) throw new Error("海南航空查询结果标签页已取消");
    const visibleResultTab = keepInBackground
      ? await tabsApi.update(resultTab.id, { active: true })
      : resultTab;
    const loadedResultTab = await waitForTabComplete(tabsApi, visibleResultTab, timeoutMs);
    return { response, resultTab: loadedResultTab };
  } finally {
    resultTabWaiter.cancel();
  }
}

export async function openHainanAirQuoteSearch(tabsApi, quote, timeoutMs = 45_000) {
  const searchUrl = quote?.airlineCode === "HU" ? buildQuoteSearchUrl(quote) : null;
  if (!searchUrl) throw new Error("海南航空报价缺少可查询的航线或出行日期");

  const tab = await tabsApi.create({ url: searchUrl, active: true });
  if (tab?.id == null) throw new Error("无法打开海南航空查询标签页");
  await waitForTabComplete(tabsApi, tab, timeoutMs);
  const originName = getCityById(quote.originCityId)?.name ?? findCityByAirportCode(quote.originCode)?.name;
  const destinationName = getCityById(quote.destinationCityId)?.name ?? findCityByAirportCode(quote.destinationCode)?.name;
  const { response, resultTab } = await submitHainanAirSearch(tabsApi, tab, {
    searchUrl,
    originName,
    destinationName,
  }, timeoutMs, false);
  if (response?.pauseReason) return response;
  if (!resultTab) throw new Error(response?.error || "海南航空没有确认查询");
  await tabsApi.remove(tab.id).catch(() => {});
  return { submitted: true };
}

export async function openLoongAirQuoteSearch(tabsApi, quote, timeoutMs = 45_000) {
  const searchUrl = quote?.airlineCode === "GJ" ? buildQuoteSearchUrl(quote) : null;
  if (!searchUrl) throw new Error("长龙航空报价缺少可查询的航线或出行日期");

  const tab = await tabsApi.create({ url: searchUrl, active: true });
  if (tab?.id == null) throw new Error("无法打开长龙航空查询标签页");
  await waitForTabComplete(tabsApi, tab, timeoutMs);
  const response = await withTimeout(
    sendToAirlineFrame(tabsApi, tab.id, { type: "OPEN_LOONG_AIR_QUOTE", searchUrl }),
    timeoutMs,
    "Loong Air quote search",
  );
  if (!response?.submitted && response?.pauseReason !== "human-verification") {
    throw new Error(response?.error || "长龙航空没有确认查询，请检查已打开的官网标签页");
  }
  return response;
}

async function reachSichuanAirBooking(tabsApi, tab, { searchUrl, resultUrl }, timeoutMs) {
  const booking = new URL(resultUrl).origin;
  const onBooking = (current) => current.url?.startsWith(`${booking}/`);
  const deadline = Date.now() + timeoutMs;
  if (!onBooking(tab)) {
    const { searchParams } = new URL(searchUrl);
    const submission = await withTimeout(
      sendToAirlineFrame(tabsApi, tab.id, {
        type: "SUBMIT_SICHUAN_AIR_SEARCH",
        searchUrl,
        originName: findCityByAirportCode(searchParams.get("flightTrackerFrom"))?.name,
        destinationName: findCityByAirportCode(searchParams.get("flightTrackerTo"))?.name,
      }),
      timeoutMs,
      "四川航空提交查询",
    );
    if (submission?.pauseReason) return submission;
    if (!submission?.submitted) throw new Error(submission?.error || "四川航空官网未确认查询");
  }

  do {
    const current = await tabsApi.get(tab.id);
    if (current.status === "complete") {
      if (onBooking(current)) return null;
      const issue = await tabsApi.sendMessage(tab.id, { type: "GET_SICHUAN_SEARCH_ISSUE" }, { frameId: 0 }).catch(() => null);
      if (issue?.pauseReason) return issue;
      if (issue?.error) throw new Error(issue.error);
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  } while (Date.now() < deadline);
  throw new Error("四川航空官网未跳转到航班查询结果");
}

export async function openSichuanAirQuoteSearch(tabsApi, quote, timeoutMs = 45_000) {
  const searchUrl = quote?.airlineCode === "3U" ? buildQuoteSearchUrl(quote) : null;
  if (!searchUrl) throw new Error("四川航空报价缺少可查询的航线或出行日期");

  const tab = await tabsApi.create({ url: searchUrl, active: true });
  if (tab?.id == null) throw new Error("无法打开四川航空查询标签页");
  const resultUrl = buildSichuanAirResultUrl(searchUrl);
  await waitForTabComplete(tabsApi, tab, timeoutMs);
  const issue = await reachSichuanAirBooking(tabsApi, tab, { searchUrl, resultUrl }, timeoutMs);
  if (issue) return issue;
  const response = await withTimeout(sendToAirlineFrame(tabsApi, tab.id, {
    type: "CHECK_SICHUAN_AIR_RESULT", resultUrl, travelDate: quote.travelDate,
  }), timeoutMs, "四川航空结果页检查");
  if (!response?.submitted && !response?.pauseReason) {
    throw new Error(response?.error || "四川航空未进入指定航线和日期的查询结果");
  }
  return response;
}

async function waitForChengduAirResultTab(tabsApi, tabId, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  do {
    const tab = await tabsApi.get(tabId);
    if (tab.status === "complete" && isChengduAirResultUrl(tab.url)) return tab;
    await new Promise((resolve) => setTimeout(resolve, 250));
  } while (Date.now() < deadline);
  throw new Error("成都航空官网未跳转到航班查询结果");
}

async function submitChengduAirSearch(tabsApi, tab, request, timeoutMs) {
  if (typeof tabsApi.update === "function") {
    await tabsApi.update(tab.id, { active: true });
  }
  const response = await withTimeout(sendToAirlineFrame(tabsApi, tab.id, {
    type: "SUBMIT_CHENGDU_AIR_SEARCH",
    searchUrl: request.searchUrl,
    originName: request.plan?.originCityName ?? request.originName,
    destinationName: request.plan?.destinationCityName ?? request.destinationName,
  }), timeoutMs, "成都航空提交查询");
  if (response?.pauseReason || !response?.submitted) return { response };

  const resultTab = await waitForChengduAirResultTab(tabsApi, tab.id, timeoutMs);
  if (typeof tabsApi.update === "function") {
    await tabsApi.update(resultTab.id, { active: true });
  }
  return { response, resultTab };
}

async function checkChengduAirResult(tabsApi, tab, request, timeoutMs) {
  return withTimeout(sendToAirlineFrame(tabsApi, tab.id, {
    type: "CHECK_CHENGDU_AIR_RESULT",
    resultUrl: request.resultUrl,
    travelDate: request.travelDate,
    plan: request.plan,
  }), timeoutMs, "成都航空结果页检查");
}

export async function openChengduAirQuoteSearch(tabsApi, quote, timeoutMs = 45_000) {
  const searchUrl = quote?.airlineCode === "EU" ? buildQuoteSearchUrl(quote) : null;
  if (!searchUrl) throw new Error("成都航空报价缺少可查询的航线或出行日期");

  const tab = await tabsApi.create({ url: searchUrl, active: true });
  if (tab?.id == null) throw new Error("无法打开成都航空查询标签页");
  await waitForTabComplete(tabsApi, tab, timeoutMs);
  const request = {
    searchUrl,
    resultUrl: buildChengduAirResultUrl(searchUrl),
    travelDate: quote.travelDate,
    plan: {
      originCityName: getCityById(quote.originCityId)?.name ?? findCityByAirportCode(quote.originCode)?.name,
      destinationCityName: getCityById(quote.destinationCityId)?.name ?? findCityByAirportCode(quote.destinationCode)?.name,
    },
  };
  const submission = await submitChengduAirSearch(tabsApi, tab, request, timeoutMs);
  if (submission.response?.pauseReason) return submission.response;
  if (!submission.response?.submitted || !submission.resultTab) {
    throw new Error(submission.response?.error || "成都航空没有确认查询");
  }

  const result = await checkChengduAirResult(tabsApi, submission.resultTab, request, timeoutMs);
  if (!result?.submitted && !result?.pauseReason) {
    throw new Error(result?.error || "成都航空未进入指定航线和日期的查询结果");
  }
  return result;
}

async function waitForDonghaiAirResultTab(tabsApi, tabId, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  do {
    const tab = await tabsApi.get(tabId);
    if (tab.status === "complete" && isDonghaiAirResultUrl(tab.url)) return tab;
    await new Promise((resolve) => setTimeout(resolve, 250));
  } while (Date.now() < deadline);
  throw new Error("东海航空官网未跳转到航班查询结果");
}

async function submitDonghaiAirSearch(tabsApi, tab, resultUrl, timeoutMs) {
  const response = await withTimeout(sendToAirlineFrame(tabsApi, tab.id, {
    type: "SUBMIT_DONGHAI_AIR_SEARCH",
    resultUrl,
  }), timeoutMs, "东海航空提交查询");
  if (response?.pauseReason || !response?.submitted) return { response };

  const resultTab = await waitForDonghaiAirResultTab(tabsApi, tab.id, timeoutMs);
  return { response, resultTab };
}

export async function openDonghaiAirQuoteSearch(tabsApi, quote, timeoutMs = 45_000) {
  const resultUrl = quote?.airlineCode === "DZ" ? buildQuoteSearchUrl(quote) : null;
  if (!resultUrl) throw new Error("东海航空报价缺少可查询的航线或出行日期");

  const tab = await tabsApi.create({ url: DONGHAI_AIR_HOME_URL, active: true });
  if (tab?.id == null) throw new Error("无法打开东海航空查询标签页");
  await waitForTabComplete(tabsApi, tab, timeoutMs);
  const submission = await submitDonghaiAirSearch(tabsApi, tab, resultUrl, timeoutMs);
  if (submission.response?.pauseReason) return submission.response;
  if (!submission.response?.submitted || !submission.resultTab) {
    throw new Error(submission.response?.error || "东海航空未进入指定航线和日期的查询结果");
  }
  return { submitted: true };
}

function createRuntimeResultWaiter(runtimeApi, requestId, airlineCode, timeoutMs) {
  if (!runtimeApi?.onMessage) {
    return null;
  }

  let listener;
  let timer;
  let settled = false;
  let resolvePromise;
  let rejectPromise;
  const cleanup = () => {
    clearTimeout(timer);
    if (listener) {
      runtimeApi.onMessage.removeListener(listener);
    }
  };
  const promise = new Promise((resolve, reject) => {
    resolvePromise = resolve;
    rejectPromise = reject;
    listener = (message) => {
      if (
        message?.type !== "COLLECTION_RESULT_PUSH" ||
        message.requestId !== requestId
      ) {
        return;
      }
      if (message.airlineCode !== airlineCode) {
        settled = true;
        cleanup();
        rejectPromise(new Error("Pushed result airline does not match the request"));
        return;
      }
      settled = true;
      cleanup();
      resolvePromise({ ...message, type: "COLLECTION_RESULT" });
    };
    runtimeApi.onMessage.addListener(listener);
    timer = setTimeout(() => {
      settled = true;
      cleanup();
      rejectPromise(new Error("Airline result timed out"));
    }, timeoutMs);
  });

  return {
    promise,
    cancel() {
      if (!settled) {
        settled = true;
        cleanup();
        resolvePromise(null);
      }
    },
  };
}

function collectionError(message, code) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function matchesSearchUrl(actualUrl, searchUrl) {
  try {
    const actual = new URL(actualUrl);
    const expected = new URL(searchUrl);
    return actual.origin === expected.origin &&
      actual.pathname === expected.pathname &&
      [...expected.searchParams].every(([name, value]) => actual.searchParams.get(name) === value);
  } catch {
    return false;
  }
}

export function createCollector({
  tabsApi,
  windowsApi,
  runtimeApi,
  storage,
  sessionArea,
  adapters,
  timeoutMs = 45_000,
  now = () => new Date(),
}) {
  if (!tabsApi || !storage || !adapters) {
    throw new TypeError("Tabs, storage, and airline adapters are required");
  }

  let activeRun = null;
  let lastRun = null;
  let actionInProgress = false;

  function currentTimestamp() {
    return new Date(now()).toISOString();
  }

  async function withRunLock(action) {
    if (actionInProgress) {
      throw collectionError("已有采集操作正在进行", "RUN_ALREADY_ACTIVE");
    }

    actionInProgress = true;
    try {
      return await action();
    } finally {
      actionInProgress = false;
    }
  }

  async function openTab(tabId) {
    const tab = await tabsApi.update(tabId, { active: true });
    if (Number.isInteger(tab?.windowId)) {
      await windowsApi?.update(tab.windowId, { focused: true });
    }
  }

  async function closeTab(tabId) {
    if (tabId != null) await tabsApi.remove(tabId).catch(() => {});
  }

  async function findPausedRun() {
    const checkpoint = (await sessionArea?.get(VERIFICATION_KEY))?.[VERIFICATION_KEY];
    if (!checkpoint) return null;

    const run = (await storage.listRuns()).find(({ id }) => id === checkpoint.runId);
    if (
      run?.status !== "paused" ||
      run.manualVerification?.taskIndex !== checkpoint.taskIndex ||
      run.tasks?.[checkpoint.taskIndex]?.status !== "awaiting-manual"
    ) {
      return null;
    }
    return { run, checkpoint };
  }

  function getRetainedTab(tabId) {
    return tabsApi.get(tabId).catch(() => {
      throw new Error("验证标签页已关闭，本项未保存价格");
    });
  }

  async function pauseForVerification(run, task, tabId, plans, request, { message, retryTaskIndexes } = {}) {
    if (!sessionArea) throw new Error("无法在当前 Chrome 会话中保存待验证任务");

    const taskIndex = run.tasks.indexOf(task);
    const pausedRun = {
      ...run,
      status: "paused",
      updatedAt: currentTimestamp(),
      manualVerification: message ? { taskIndex, message } : { taskIndex },
      tasks: run.tasks.map((entry) => entry === task ? { ...task, status: "awaiting-manual" } : entry),
    };
    const { requestId, airlineCode, searchUrl, resultUrl, travelDate } = request;
    const watch = {
      requestId, airlineCode, searchUrl,
      ...(resultUrl ? { resultUrl, travelDate } : {}),
      ...(airlineCode === "HU" || airlineCode === "EU" || airlineCode === "GS" || airlineCode === "9C" ? { travelDate, plan: request.plan } : {}),
    };
    const checkpoint = { runId: run.id, taskIndex, tabId, plans, watch };
    if (retryTaskIndexes) checkpoint.retryTaskIndexes = retryTaskIndexes;
    await sessionArea.set({ [VERIFICATION_KEY]: checkpoint });
    try {
      await storage.saveRun(pausedRun);
    } catch (error) {
      await sessionArea.remove(VERIFICATION_KEY).catch(() => {});
      throw error;
    }
    Object.assign(run, pausedRun);
    await openTab(tabId).catch(() => {});
    void tabsApi.sendMessage(tabId, { type: "WATCH_VERIFICATION_RESULTS", ...watch }, { frameId: 0 }).catch(() => {});
  }

  async function requestResult(tabId, request, adapter, responseTimeoutMs = timeoutMs) {
    const resultWaiter = adapter.pushResult
      ? createRuntimeResultWaiter(runtimeApi, request.requestId, request.airlineCode, responseTimeoutMs)
      : null;
    try {
      const response = await withTimeout(
        ["GJ", "3U", "HU", "EU", "DZ", "GS", "ZH", "9C", "G5"].includes(request.airlineCode)
          ? sendToAirlineFrame(tabsApi, tabId, request)
          : tabsApi.sendMessage(tabId, request),
        responseTimeoutMs,
        "Airline response",
      );
      if (response?.type === "COLLECTION_PENDING") {
        if (!resultWaiter) {
          throw new Error("The airline page continued without a result channel");
        }
        return await resultWaiter.promise;
      }
      return response;
    } finally {
      resultWaiter?.cancel();
    }
  }

  async function storeCollectedObservations(task, observations) {
    if (observations.length === 0) {
      throw new Error("No valid listed fares were found on the result page");
    }
    await storage.saveObservations(observations);
    task.observationCount = observations.length;
  }

  async function collectJob(run, task, { plans, retainedTabId, verifiedResult, retryTaskIndexes }) {
    let tabId = retainedTabId;
    let keepTab = false;
    const createdTabIds = new Set();
    const taskTimeoutMs = task.airlineCode === "HU"
      ? Math.max(timeoutMs, HAINAN_COLLECTION_TIMEOUT_MS)
      : timeoutMs;
    try {
      const plan = plans.find(({ id }) => id === task.planId);
      if (!plan) throw new Error("查询计划已删除，本项未采集");
      if (verifiedResult) {
        if (verifiedResult.diagnostics) task.diagnostics = verifiedResult.diagnostics;
        await storeCollectedObservations(task, verifiedResult.observations);
        return;
      }

      const adapter = adapters[task.airlineCode];
      if (!adapter?.buildSearchUrl) {
        throw new Error(`No collector is available for ${task.airlineCode}`);
      }
      if (retryTaskIndexes && adapter.buildSearchRoutes) {
        const routes = adapter.buildSearchRoutes({ plan }) ?? [];
        if (!routes.includes(task.airportRoute)) {
          throw new Error("失败任务的机场组合已不在当前查询计划中，无法补采");
        }
      }
      const travelPlan = {
        ...plan,
        travelDates: [task.travelDate],
        adultCount: 1,
        cabin: "economy",
      };
      const searchUrl = adapter.buildSearchUrl({ plan: travelPlan, travelDate: task.travelDate, airportRoute: task.airportRoute });
      if (typeof searchUrl !== "string" || !searchUrl.startsWith("https://")) {
        throw new Error("Airline adapter returned an invalid HTTPS URL");
      }

      const existingHainanResultTab = tabId == null && task.airlineCode === "HU"
        ? await findHainanAirResultTab(tabsApi)
        : null;
      const initialUrl = task.airlineCode === "DZ" ? DONGHAI_AIR_HOME_URL : searchUrl;
      const tab = tabId == null
        ? existingHainanResultTab ?? await tabsApi.create({ url: initialUrl, active: task.airlineCode === "EU" })
        : await getRetainedTab(tabId);
      tabId = tab?.id;
      if (tabId == null) {
        throw new Error("Chrome did not create an airline tab");
      }
      if (retainedTabId == null && !existingHainanResultTab) createdTabIds.add(tabId);
      const requestId = retryTaskIndexes ? createId() : `${run.id}:${run.tasks.indexOf(task)}`;
      const request = {
        type: "GET_COLLECTION_REQUEST",
        requestId,
        airlineCode: task.airlineCode,
        plan: travelPlan,
        travelDate: task.travelDate,
        searchUrl,
        trigger: retryTaskIndexes ? "manual" : run.trigger,
      };
      if (task.airlineCode === "3U") request.resultUrl = buildSichuanAirResultUrl(searchUrl);
      if (task.airlineCode === "EU") request.resultUrl = buildChengduAirResultUrl(searchUrl);
      let response;
      try {
        const loadedTab = task.airlineCode === "G5"
          ? await waitForTabComplete(tabsApi, tab, Math.min(taskTimeoutMs, 8_000)).catch((error) => {
              if (error?.message === "Airline page load timed out") return tab;
              throw error;
            })
          : await waitForTabComplete(tabsApi, tab, taskTimeoutMs);
        const issue = task.airlineCode === "3U"
          ? await reachSichuanAirBooking(tabsApi, loadedTab, request, timeoutMs)
          : null;
        if (issue) {
          response = { type: "COLLECTION_PAUSED", requestId, airlineCode: task.airlineCode, reason: issue.pauseReason };
        } else if (task.airlineCode === "HU" && isHainanAirResultUrl(loadedTab.url)) {
          await tabsApi.update(tabId, { active: true });
          const submission = await withTimeout(sendToAirlineFrame(tabsApi, tabId, {
            type: "SUBMIT_HAINAN_RESULT_SEARCH",
            searchUrl,
            originName: travelPlan.originCityName,
            destinationName: travelPlan.destinationCityName,
          }), taskTimeoutMs, "海南航空列表页提交查询");
          if (submission?.pauseReason) {
            response = {
              type: "COLLECTION_PAUSED", requestId, airlineCode: task.airlineCode,
              reason: submission.pauseReason,
            };
          } else if (!submission?.submitted) {
            throw new Error(submission?.error || "海南航空列表页没有确认查询");
          } else {
            response = await requestResult(tabId, request, adapter, taskTimeoutMs);
          }
        } else if (task.airlineCode === "HU") {
          const submission = await submitHainanAirSearch(
            tabsApi,
            loadedTab,
            request,
            taskTimeoutMs,
            true,
            (resultTab) => createdTabIds.add(resultTab.id),
          );
          if (submission.response?.pauseReason) {
            response = {
              type: "COLLECTION_PAUSED", requestId, airlineCode: task.airlineCode,
              reason: submission.response.pauseReason,
            };
          } else if (!submission.response?.submitted || !submission.resultTab) {
            throw new Error(submission.response?.error || "海南航空没有确认查询");
          } else {
            createdTabIds.add(submission.resultTab.id);
            tabId = submission.resultTab.id;
            response = await requestResult(tabId, request, adapter, taskTimeoutMs);
          }
        } else if (task.airlineCode === "EU" && isChengduAirResultUrl(loadedTab.url)) {
          if (typeof tabsApi.update === "function") await tabsApi.update(tabId, { active: true });
          const check = await checkChengduAirResult(tabsApi, loadedTab, request, taskTimeoutMs);
          if (check?.pauseReason) {
            response = { type: "COLLECTION_PAUSED", requestId, airlineCode: task.airlineCode, reason: check.pauseReason };
          } else if (!check?.submitted) {
            throw new Error(check?.error || "成都航空结果页与本次查询不匹配");
          } else {
            response = await requestResult(tabId, request, adapter, taskTimeoutMs);
          }
        } else if (task.airlineCode === "EU") {
          await openTab(tabId).catch(() => {});
          const submission = await submitChengduAirSearch(tabsApi, loadedTab, request, taskTimeoutMs);
          if (submission.response?.pauseReason) {
            response = {
              type: "COLLECTION_PAUSED", requestId, airlineCode: task.airlineCode,
              reason: submission.response.pauseReason,
            };
          } else if (!submission.response?.submitted || !submission.resultTab) {
            throw new Error(submission.response?.error || "成都航空没有确认查询");
          } else {
            tabId = submission.resultTab.id;
            response = await requestResult(tabId, request, adapter, taskTimeoutMs);
          }
        } else if (task.airlineCode === "DZ" && !isDonghaiAirResultUrl(loadedTab.url)) {
          const submission = await submitDonghaiAirSearch(tabsApi, loadedTab, searchUrl, taskTimeoutMs);
          if (submission.response?.pauseReason) {
            response = {
              type: "COLLECTION_PAUSED", requestId, airlineCode: task.airlineCode,
              reason: submission.response.pauseReason,
            };
          } else if (!submission.response?.submitted || !submission.resultTab) {
            throw new Error(submission.response?.error || "东海航空没有确认查询");
          } else {
            tabId = submission.resultTab.id;
            response = await requestResult(tabId, request, adapter, taskTimeoutMs);
          }
        } else {
          response = await requestResult(tabId, request, adapter);
        }
      } catch (error) {
        if (retainedTabId == null) throw error;
        await getRetainedTab(tabId);
        await pauseForVerification(run, task, tabId, plans, request, {
          message: "暂时无法读取原标签页，请确认已返回本次航班列表。", retryTaskIndexes,
        });
        keepTab = true;
        return;
      }
      const pauseReason = response?.type === "COLLECTION_PAUSED" ? response.reason : null;
      const needsVerification = ["human-verification", "login-required"].includes(pauseReason);
      if (
        (!needsVerification && response?.type !== "COLLECTION_RESULT") ||
        response.requestId !== requestId ||
        response.airlineCode !== task.airlineCode
      ) {
        throw new Error("Airline page returned an invalid collection response");
      }

      if (needsVerification) {
        const message = pauseReason === "login-required"
          ? `请在原${AIRLINE_NAMES[task.airlineCode] ?? "航司"}标签页完成登录。`
          : undefined;
        await pauseForVerification(run, task, tabId, plans, request, { message, retryTaskIndexes });
        keepTab = true;
        return;
      }
      if (response.diagnostics) {
        task.diagnostics = response.diagnostics;
      }
      if (response.error) throw new Error(response.error);

      const observations = normalizeObservations(
        travelPlan,
        task.airlineCode,
        request.resultUrl ? response.rows?.filter((row) => row?.travelDate === task.travelDate) : response.rows,
        currentTimestamp(),
        request.trigger,
      );
      await storeCollectedObservations(task, observations);
    } finally {
      if (!keepTab && tabId != null && retainedTabId != null) createdTabIds.add(tabId);
      if (keepTab) createdTabIds.delete(tabId);
      for (const createdTabId of createdTabIds) await closeTab(createdTabId);
    }
  }

  async function executeRun(run, checkpoint, {
    skipPausedTask = false, verifiedResult, retryTaskIndexes = checkpoint?.retryTaskIndexes,
  } = {}) {
    const savedPlans = await storage.listPlans();
    const planIds = retryTaskIndexes?.map((taskIndex) => run.tasks[taskIndex].planId) ?? run.planIds;
    const plans = checkpoint
      ? checkpoint.plans.filter(({ id }) => savedPlans.some((plan) => plan.id === id))
      : savedPlans.filter((plan) => (retryTaskIndexes || run.trigger === "manual" || plan.enabled) && (!planIds || planIds.includes(plan.id)));
    if (!checkpoint && !retryTaskIndexes) {
      run.tasks = plans.flatMap((plan) =>
        plan.travelDates.flatMap((travelDate) =>
          plan.airlineCodes.flatMap((airlineCode) => {
            const task = { planId: plan.id, travelDate, airlineCode, status: "pending", observationCount: 0 };
            const routes = adapters[airlineCode]?.buildSearchRoutes?.({ plan });
            return routes?.length ? routes.map((airportRoute) => ({ ...task, airportRoute })) : [task];
          }),
        ),
      );
      await storage.saveRun(run);
    }

    for (const [taskIndex, task] of run.tasks.entries()) {
      if (retryTaskIndexes && (!retryTaskIndexes.includes(taskIndex) || taskIndex < (checkpoint?.taskIndex ?? 0))) continue;
      const isPausedTask = checkpoint?.taskIndex === taskIndex;
      if (!isPausedTask && task.status !== (retryTaskIndexes ? "failed" : "pending")) continue;
      if (task.status === "failed") {
        run.failureCount -= 1;
        task.observationCount = 0;
        delete task.error;
        delete task.diagnostics;
        delete task.startedAt;
        delete task.endedAt;
      }

      run.status = "running";
      delete run.manualVerification;
      task.status = "running";
      task.startedAt ??= currentTimestamp();
      run.updatedAt = currentTimestamp();
      await storage.saveRun(run);

      try {
        const retainedTabId = isPausedTask ? checkpoint.tabId : undefined;
        if (isPausedTask && skipPausedTask) {
          await closeTab(retainedTabId);
          throw new Error("已跳过需要人工验证的任务，未保存价格");
        }
        await collectJob(run, task, {
          plans, retainedTabId, retryTaskIndexes, verifiedResult: isPausedTask ? verifiedResult : undefined,
        });
        if (run.status === "paused") return;

        task.status = "complete";
        run.successCount += 1;
      } catch (error) {
        task.status = "failed";
        task.error = asErrorMessage(error);
        run.failureCount += 1;
      }

      task.endedAt = currentTimestamp();
      run.updatedAt = task.endedAt;
      await storage.saveRun(run);
    }

    run.endedAt = currentTimestamp();
    run.updatedAt = run.endedAt;
    if (retryTaskIndexes && run.successCount === run.tasks.length) delete run.error;
    run.status =
      run.failureCount === 0 && !run.error
        ? "complete"
        : run.successCount > 0
          ? "partial"
          : "failed";
    await storage.saveRun(run);
  }

  async function runAndRecord(run, checkpoint, options) {
    activeRun = run;
    try {
      await executeRun(run, checkpoint, options);
      lastRun = structuredClone(run);
      return structuredClone(lastRun);
    } catch (error) {
      if (checkpoint) await closeTab(checkpoint.tabId);
      delete run.manualVerification;
      run.error = asErrorMessage(error);
      run.endedAt = currentTimestamp();
      run.updatedAt = run.endedAt;
      for (const task of run.tasks) {
        if (task.status !== "running" && task.status !== "awaiting-manual") continue;
        task.status = "failed";
        task.error = run.error;
        task.endedAt = run.endedAt;
        run.failureCount += 1;
      }
      run.status = run.successCount > 0 ? "partial" : "failed";
      try {
        await storage.saveRun(run);
      } catch {}
      lastRun = structuredClone(run);
      throw error;
    } finally {
      activeRun = null;
      if (checkpoint && run.status !== "paused") {
        await sessionArea.remove(VERIFICATION_KEY).catch(() => {});
      }
    }
  }

  function actOnVerification(runId, taskIndex, action) {
    return withRunLock(async () => {
      const paused = await findPausedRun();
      if (!paused || paused.run.id !== runId || paused.checkpoint.taskIndex !== taskIndex) {
        throw collectionError("这项采集已不在等待人工验证，请刷新采集状态", "NO_VERIFICATION_PENDING");
      }
      if (action === "open") {
        try {
          await openTab(paused.checkpoint.tabId);
          return { opened: true };
        } catch {
          throw new Error("无法打开原验证标签页。若已关闭，请跳过本项");
        }
      }
      return runAndRecord(paused.run, paused.checkpoint, { skipPausedTask: action === "skip" });
    });
  }

  async function findVerificationForSender(sender) {
    if (sender?.frameId !== 0 || !Number.isInteger(sender?.tab?.id)) return null;
    const paused = await findPausedRun();
    return paused?.checkpoint.tabId === sender.tab.id ? paused : null;
  }

  async function resumeFromVerifiedResults(message, sender) {
    if (actionInProgress) return { accepted: false, retry: true };

    return withRunLock(async () => {
      const paused = await findVerificationForSender(sender);
      const watch = paused?.checkpoint.watch;
      if (!watch || message.requestId !== watch.requestId || message.airlineCode !== watch.airlineCode) {
        return { accepted: false };
      }
      if (!matchesSearchUrl(sender.url, watch.resultUrl ?? watch.searchUrl) || !Array.isArray(message.rows)) {
        return { accepted: false, retry: true };
      }

      const { run, checkpoint } = paused;
      const task = run.tasks[checkpoint.taskIndex];
      const plan = checkpoint.plans.find(({ id }) => id === task.planId);
      if (!plan) return { accepted: false };
      const rows = message.rows.filter((row) => row && typeof row === "object" &&
          (!watch.resultUrl || row.travelDate === task.travelDate))
        .map((row) => ({ ...row, sourceUrl: watch.resultUrl ?? sender.url }));
      const observations = normalizeObservations(
        { ...plan, travelDates: [task.travelDate] },
        task.airlineCode,
        rows,
        currentTimestamp(),
        checkpoint.retryTaskIndexes ? "manual" : run.trigger,
      );
      if (!observations.length) return { accepted: false, retry: true };

      await runAndRecord(run, checkpoint, { verifiedResult: { observations, diagnostics: message.diagnostics } });
      return { accepted: true };
    });
  }

  async function resumeFromDonghaiLogin(message, sender) {
    if (actionInProgress) return { accepted: false, retry: true };

    return withRunLock(async () => {
      const paused = await findVerificationForSender(sender);
      const watch = paused?.checkpoint.watch;
      if (
        !watch ||
        watch.airlineCode !== "DZ" ||
        message?.airlineCode !== "DZ" ||
        message?.requestId !== watch.requestId ||
        !isDonghaiAirHomeUrl(sender.url)
      ) {
        return { accepted: false };
      }

      await runAndRecord(paused.run, paused.checkpoint);
      return { accepted: true };
    });
  }

  function retryRun(runId, { taskIndex, all = false }) {
    return withRunLock(async () => {
      if (await findPausedRun()) {
        throw collectionError("有任务正在等待人工验证，请继续采集或跳过本项", "RUN_ALREADY_ACTIVE");
      }

      const run = (await storage.listRuns()).find(({ id }) => id === runId);
      if (!run) throw new Error("采集记录不存在，无法补采");
      if (["running", "paused"].includes(run.status)) {
        throw collectionError("请等待当前采集结束后再补采", "RUN_ALREADY_ACTIVE");
      }

      const failedTaskIndexes = run.tasks?.flatMap((task, index) => task.status === "failed" ? [index] : []) ?? [];
      const retryTaskIndexes = all ? failedTaskIndexes : failedTaskIndexes.filter((index) => index === taskIndex);
      if (!retryTaskIndexes.length) throw new Error("仅支持补采失败任务");

      run.successCount = run.tasks.filter(({ status }) => status === "complete" || status === "completed").length;
      run.failureCount = failedTaskIndexes.length;
      return runAndRecord(run, undefined, { retryTaskIndexes });
    });
  }

  return {
    restoreWhileIdle(restore) {
      return withRunLock(async () => {
        if (await findPausedRun()) {
          throw collectionError("请先完成或跳过待验证任务，再恢复备份", "RUN_ALREADY_ACTIVE");
        }

        const result = await restore();
        lastRun = null;
        return result;
      });
    },

    startRun(trigger = "manual", options = {}) {
      return withRunLock(async () => {
        if (trigger !== "manual" && trigger !== "scheduled") {
          throw new TypeError("Trigger must be manual or scheduled");
        }
        if (await findPausedRun()) {
          throw collectionError("有任务正在等待人工验证，请继续采集或跳过本项", "RUN_ALREADY_ACTIVE");
        }

        const startedAt = currentTimestamp();
        return runAndRecord({
          id: createId(),
          trigger,
          planIds: options.planIds ? [...options.planIds] : null,
          startedAt,
          updatedAt: startedAt,
          status: "running",
          successCount: 0,
          failureCount: 0,
          tasks: [],
        });
      });
    },

    retryFailedTask: (runId, taskIndex) => retryRun(runId, { taskIndex }),
    retryFailedTasks: (runId) => retryRun(runId, { all: true }),

    openVerificationTab: (runId, taskIndex) => actOnVerification(runId, taskIndex, "open"),
    resumeRun: (runId, taskIndex) => actOnVerification(runId, taskIndex, "resume"),
    skipVerificationTask: (runId, taskIndex) => actOnVerification(runId, taskIndex, "skip"),
    resumeFromVerifiedResults,
    resumeFromDonghaiLogin,

    async getVerificationWatch(sender) {
      return (await findVerificationForSender(sender))?.checkpoint.watch ?? null;
    },

    async getResumableRunId() {
      return (await findPausedRun())?.run.id ?? null;
    },

    async getStatus() {
      if (activeRun) {
        return structuredClone(activeRun);
      }
      const paused = await findPausedRun();
      if (paused) return paused.run;
      if (lastRun) {
        return structuredClone(lastRun);
      }
      return (await storage.listRuns())[0] ?? null;
    },
  };
}
