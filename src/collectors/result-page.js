(function installFlightResultCollector() {
  const parser = globalThis.FlightPriceParser;
  const airline = {
    "www.airchina.com.cn": { code: "CA", name: "国航" },
    "b2c.csair.com": { code: "CZ", name: "南航" },
    "www.ceair.com": { code: "MU", name: "东航" },
    "www.cdal.com.cn": { code: "EU", name: "成都航空" },
    "www.loongair.cn": { code: "GJ", name: "长龙航空" },
    "flights.sichuanair.com": { code: "3U", name: "四川航空" },
    "www.xiamenair.com": { code: "MF", name: "厦门航空" },
    "new.hnair.com": { code: "HU", name: "海南航空" },
    "www.donghaiair.cn": { code: "DZ", name: "东海航空" },
    "donghaiair.cn": { code: "DZ", name: "东海航空" },
    "www.tianjin-air.com": { code: "GS", name: "天津航空" },
    "www.shenzhenair.com": { code: "ZH", name: "深圳航空" },
    "flights.ch.com": { code: "9C", name: "春秋航空" },
    "www.chinaexpressair.com": { code: "G5", name: "华夏航空" },
  }[location.hostname];
  if (!airline) return;
  const loongAir = airline.code === "GJ" ? globalThis.FlightTrackerLoongAir : null;
  if (airline.code === "GJ" && !loongAir) return;

  const nextNotice = "确认，查看下一个提示";
  const finalNotice = "我知道了";
  const resultStableDuration = 1_000;
  let verificationWatch;
  const actionControlSelector = [
    "button",
    '[role="button"]',
    "a",
    "[tabindex]",
    "[onclick]",
    '[class*="btn" i]',
    '[class*="button" i]',
    '[class*="query" i]',
    '[class*="search" i]',
  ].join(",");

  function normalizeLabel(element) {
    return String(element?.innerText ?? element?.textContent ?? "")
      .replaceAll(/\s+/g, "")
      .replaceAll(/[▼▾⌄∨]/g, "");
  }

  function isInteractiveControl(element) {
    return ["BUTTON", "A"].includes(String(element.tagName ?? "").toUpperCase()) ||
      element.getAttribute?.("role") === "button" ||
      element.hasAttribute?.("tabindex") ||
      element.hasAttribute?.("onclick");
  }

  function preferInteractiveControl(elements) {
    return elements.find(isInteractiveControl) ?? elements[0] ?? null;
  }

  function findAirChinaNotice() {
    for (const noticeElement of document.querySelectorAll('[class*="model_btn__"]')) {
      const label = normalizeLabel(noticeElement);
      if ((label !== nextNotice && label !== finalNotice) || noticeElement.getClientRects().length === 0) {
        continue;
      }

      const nestedControls = [...noticeElement.querySelectorAll(actionControlSelector)]
        .filter((element) => element.getClientRects().length > 0)
        .filter((element) => normalizeLabel(element) === label)
        .filter(isInteractiveControl);
      const button = preferInteractiveControl(nestedControls) ?? noticeElement;
      return {
        button,
        label,
        signature: getAirChinaNoticeSignature(noticeElement, label),
      };
    }
    return null;
  }

  function getVisibleAirChinaNoticeLabels() {
    if (airline.code !== "CA") return [];
    return [...document.querySelectorAll('[class*="model_btn__"]')]
      .filter((element) => element.getClientRects().length > 0)
      .map(normalizeLabel)
      .filter(Boolean)
      .slice(0, 4);
  }

  function formatCollectionDiagnostics(diagnostics) {
    const details = [
      `卡片 ${diagnostics.visibleCardCount}/${diagnostics.candidateCount}`,
      `含航班号 ${diagnostics.flightNumberCardCount}`,
      `含经济舱价 ${diagnostics.economyFareCardCount}`,
      `识别 ${diagnostics.parsedRowCount}`,
    ];
    if (diagnostics.visibleNoticeLabels?.length) {
      details.push(`提示按钮 ${diagnostics.visibleNoticeLabels.join("/")}`);
    }
    if (Number.isInteger(diagnostics.noticeClickCount)) {
      details.push(`点击 ${diagnostics.noticeClickCount} 次`);
    }
    return `（${details.join("，")}）`;
  }

  function makeCollectionError(message, diagnostics) {
    const error = new Error(`${message}${formatCollectionDiagnostics(diagnostics)}`);
    error.diagnostics = diagnostics;
    return error;
  }

  function getAirChinaNoticeSignature(button, label) {
    let container = button.parentElement;
    while (container && container !== document.body) {
      const content = normalizeLabel(container);
      if (content && content !== label) return content;
      container = container.parentElement;
    }
    return normalizeLabel(document.body) || label;
  }

  function findAirChinaRequeryButton() {
    const controls = [...document.querySelectorAll(actionControlSelector)]
      .filter((element) => element.getClientRects().length > 0);
    const exactMatches = controls.filter((element) => normalizeLabel(element) === "重新查询");
    const labeledMatches = exactMatches.length > 0
      ? exactMatches
      : controls.filter((element) => normalizeLabel(element).startsWith("重新查询"));
    return preferInteractiveControl(labeledMatches);
  }

  function findAirChinaSearchButton() {
    const controls = [...document.querySelectorAll(actionControlSelector)]
      .filter((element) => element.getClientRects().length > 0);
    const exactMatches = controls.filter((element) => normalizeLabel(element) === "查询");
    const labeledMatches = exactMatches.length > 0
      ? exactMatches
      : controls.filter((element) => normalizeLabel(element).startsWith("查询"));
    return preferInteractiveControl(labeledMatches);
  }

  function findChinaSouthernNotice() {
    for (const body of document.querySelectorAll(".trave-dialog-body")) {
      if (body.getClientRects().length === 0) continue;
      const title = normalizeLabel(body.querySelector(".subTitle"));
      const content = normalizeLabel(body);
      if (
        title !== "重要提示" ||
        !content.includes("舱位及价格实时变动") ||
        !content.includes("机型仅供参考")
      ) {
        continue;
      }

      let dialog = body.parentElement;
      while (dialog) {
        const className = String(dialog.className ?? "");
        const hasDialogContainerClass = className.split(/\s+/).includes("trave-dialog");
        if (dialog.getAttribute?.("role") === "dialog" || hasDialogContainerClass) {
          break;
        }
        dialog = dialog.parentElement;
      }
      let container = body;
      let button = null;
      while (dialog && container) {
        const matchingButtons = [...(container.querySelectorAll?.(actionControlSelector) ?? [])]
          .filter((element) => element.getClientRects().length > 0)
          .filter((element) => ["确认", "确定", "继续", "知道了", "我知道了"].includes(normalizeLabel(element)));
        button = preferInteractiveControl(matchingButtons);
        if (button || container === dialog) break;
        container = container.parentElement;
      }
      return {
        button,
        label: "南航重要提示",
      };
    }
    return null;
  }

  function matchesHainanSearch(travelDate, plan) {
    const currentUrl = new URL(location.href);
    const origin = document.querySelector("#quickSearchLocationOnewayOrg_input_location");
    const destination = document.querySelector("#quickSearchLocationOnewayDst_input_location");
    const dateInput = [...document.querySelectorAll("#searchForm input")]
      .find((input) => input.value === travelDate);
    const pageText = String(document.body?.innerText ?? "").replaceAll(/\s+/g, "");
    const routeMatchesText = plan?.originCityName && plan?.destinationCityName &&
      pageText.includes(String(plan.originCityName).replaceAll(/\s+/g, "")) &&
      pageText.includes(String(plan.destinationCityName).replaceAll(/\s+/g, ""));
    const dateMatchesText = pageText.includes(travelDate) ||
      pageText.includes(travelDate.replaceAll("-", "/"));
    return currentUrl.pathname === "/hainanair/ibe/air/searchResults.do" &&
      ((origin?.value?.includes(plan?.originCityName ?? "\0") &&
        destination?.value?.includes(plan?.destinationCityName ?? "\0") &&
        Boolean(dateInput)) || (routeMatchesText && dateMatchesText));
  }

  function isChengduAirLoading() {
    const loading = document.querySelector?.("#loadingPage");
    return Boolean(loading && loading.getClientRects().length > 0);
  }

  function isTianjinAirLoading() {
    const spinner = document.querySelector?.(".mh-spin-nested-loading .mh-spin-spin");
    return Boolean(spinner && spinner.getClientRects().length > 0);
  }

  function isChinaExpressLoading() {
    const mask = document.querySelector?.(".el-loading-mask");
    return Boolean(mask && mask.getClientRects().length > 0);
  }

  function matchesChinaExpressSearch(expectedUrl, travelDate) {
    const currentUrl = new URL(location.href);
    if (
      currentUrl.origin !== expectedUrl.origin ||
      currentUrl.pathname !== expectedUrl.pathname
    ) {
      return false;
    }
    const requiredParams = ["cityBegin", "cityEnd", "leaveDate", "singleOrNot"];
    const matchesParams = requiredParams.every((name) => {
      const expected = expectedUrl.searchParams.get(name);
      return !expected || currentUrl.searchParams.get(name)?.toUpperCase() === expected.toUpperCase();
    });
    if (!matchesParams) return false;

    const noFlight = document.querySelector?.(".noFlight");
    if (noFlight && noFlight.getClientRects().length > 0) return true;

    const formTime = document.querySelector?.(".form-time");
    const visibleDate = String(formTime?.innerText ?? formTime?.textContent ?? "").match(/\b\d{4}-\d{2}-\d{2}\b/)?.[0];
    if (visibleDate && travelDate && visibleDate !== travelDate) return false;
    return true;
  }

  function matchesTianjinAirSearch(expectedUrl, travelDate) {
    const currentUrl = new URL(location.href);
    if (
      currentUrl.origin !== expectedUrl.origin ||
      currentUrl.pathname.toLowerCase() !== expectedUrl.pathname.toLowerCase()
    ) {
      return false;
    }
    const emptyCalendar = document.querySelector?.(".low-price-calendar");
    if (emptyCalendar && emptyCalendar.getClientRects().length > 0) return true;
    const searchTime = document.querySelector?.(".search-info .search-time");
    const dateText = String(searchTime?.innerText ?? searchTime?.textContent ?? "");
    if (!dateText.trim()) return false;
    return Boolean(travelDate) && dateText.includes(travelDate);
  }

  function matchesShenzhenAirSearch(expectedUrl, travelDate) {
    const currentUrl = new URL(location.href);
    if (
      currentUrl.origin !== expectedUrl.origin ||
      currentUrl.pathname !== expectedUrl.pathname
    ) {
      return false;
    }

    const expectedOrg = expectedUrl.searchParams.get("orgCityCode");
    const expectedDst = expectedUrl.searchParams.get("dstCityCode");
    const expectedDate = expectedUrl.searchParams.get("orgDate") || travelDate;
    const expectedHcType = expectedUrl.searchParams.get("hcType");

    const actualOrg = currentUrl.searchParams.get("orgCityCode");
    const actualDst = currentUrl.searchParams.get("dstCityCode");
    const actualDate = currentUrl.searchParams.get("orgDate");
    const actualHcType = currentUrl.searchParams.get("hcType");

    const orgInput = String(document.querySelector?.("#orgCityCode")?.value ?? "").trim().toUpperCase();
    const dstInput = String(document.querySelector?.("#dstCityCode")?.value ?? "").trim().toUpperCase();
    const dateInput = String(document.querySelector?.("#orgDate")?.value ?? "").trim();

    if (actualOrg || actualDst || actualDate) {
      if (
        actualOrg?.toUpperCase() !== expectedOrg?.toUpperCase() ||
        actualDst?.toUpperCase() !== expectedDst?.toUpperCase() ||
        actualDate !== expectedDate ||
        (expectedHcType && actualHcType && actualHcType.toUpperCase() !== expectedHcType.toUpperCase())
      ) {
        return false;
      }
      if (/^\d{4}-\d{2}-\d{2}$/.test(dateInput) && dateInput !== expectedDate) {
        return false;
      }
      return true;
    }

    return Boolean(
      expectedOrg && expectedDst && expectedDate &&
      orgInput === expectedOrg.toUpperCase() &&
      dstInput === expectedDst.toUpperCase() &&
      dateInput === expectedDate,
    );
  }

  function matchesChengduAirSearch(expectedUrl, travelDate, plan) {
    const currentUrl = new URL(location.href);
    if (
      currentUrl.origin !== "https://www.cdal.com.cn" ||
      currentUrl.pathname !== "/stdair/searchResults/searchResultsOnewayTSDF" ||
      expectedUrl.origin !== currentUrl.origin ||
      expectedUrl.pathname !== currentUrl.pathname ||
      !plan?.originCityName || !plan?.destinationCityName || !travelDate
    ) {
      return false;
    }

    const normalize = (value) => String(value ?? "").replaceAll(/\s+/g, "");
    const expectedOrigin = normalize(plan.originCityName);
    const expectedDestination = normalize(plan.destinationCityName);
    const headerOrigin = normalize(document.querySelector?.("#DepartureCityName")?.innerText);
    const headerDestination = normalize(document.querySelector?.("#ArrivalCityName")?.innerText);
    const headerDate = normalize(document.querySelector?.("#date")?.innerText);
    if (headerOrigin && headerDestination && headerDate) {
      return headerOrigin.includes(expectedOrigin) &&
        headerDestination.includes(expectedDestination) &&
        (headerDate.includes(travelDate) || headerDate.includes(travelDate.replaceAll("-", "/")));
    }

    const summary = normalize(document.body?.innerText).slice(0, 1_200);
    return summary.includes(expectedOrigin) &&
      summary.includes(expectedDestination) &&
      (summary.includes(travelDate) || summary.includes(travelDate.replaceAll("-", "/")));
  }

  function matchesChinaEasternSearch(expectedUrl, travelDate, plan) {
    const currentUrl = new URL(location.href);
    const matchesUrl = currentUrl.origin === expectedUrl.origin &&
      currentUrl.pathname === expectedUrl.pathname &&
      [...expectedUrl.searchParams].every(([name, value]) => currentUrl.searchParams.get(name) === value);
    if (!matchesUrl || !plan?.originCityName || !plan?.destinationCityName || !travelDate) return false;

    const summary = document.querySelector(".one-and-round-info-box");
    const normalizedText = (value) => String(value ?? "").replaceAll(/\s+/g, "");
    const origin = normalizedText(summary?.querySelector(".flight-line-dept")?.innerText);
    const destination = normalizedText(summary?.querySelector(".flight-line-arr")?.innerText);
    const dateText = normalizedText(summary?.querySelector(".date-dept")?.innerText);
    if (origin !== normalizedText(plan.originCityName) ||
        destination !== normalizedText(plan.destinationCityName)) return false;

    const chineseDate = dateText.match(/(\d{4})年(\d{1,2})月(\d{1,2})日/);
    const visibleDate = dateText.match(/\d{4}-\d{2}-\d{2}/)?.[0] ??
      (chineseDate
        ? `${chineseDate[1]}-${chineseDate[2].padStart(2, "0")}-${chineseDate[3].padStart(2, "0")}`
        : "");
    return visibleDate === travelDate;
  }

  function matchesSpringAirSearch(expectedUrl, travelDate) {
    const currentUrl = new URL(location.href);
    if (
      currentUrl.origin !== expectedUrl.origin ||
      currentUrl.pathname.toLowerCase() !== expectedUrl.pathname.toLowerCase() ||
      currentUrl.searchParams.get("FDate") !== expectedUrl.searchParams.get("FDate")
    ) {
      return false;
    }
    const emptyState = document.querySelector?.(".no-flights-result");
    if (emptyState && emptyState.getClientRects().length > 0) return true;
    const currentTab = document.querySelector?.(".flight-date .J-date-picker li.current");
    const activeDate = currentTab?.getAttribute?.("data-date");
    if (activeDate) return Boolean(travelDate) && activeDate === travelDate;
    return Boolean(document.querySelector?.(".flight-row .flight-block"));
  }

  function matchesSearch(expectedUrl, travelDate, plan) {
    if (loongAir) return loongAir.matchesResult(expectedUrl);
    if (airline.code === "HU") return matchesHainanSearch(travelDate, plan);
    if (airline.code === "EU") return matchesChengduAirSearch(expectedUrl, travelDate, plan);
    if (airline.code === "MU") return matchesChinaEasternSearch(expectedUrl, travelDate, plan);
    if (airline.code === "GS") return matchesTianjinAirSearch(expectedUrl, travelDate);
    if (airline.code === "ZH") return matchesShenzhenAirSearch(expectedUrl, travelDate);
    if (airline.code === "9C") return matchesSpringAirSearch(expectedUrl, travelDate);
    if (airline.code === "G5") return matchesChinaExpressSearch(expectedUrl, travelDate);
    const currentUrl = new URL(location.href);
    const matchesUrl = currentUrl.origin === expectedUrl.origin &&
      currentUrl.pathname === expectedUrl.pathname &&
      [...expectedUrl.searchParams].every(([name, value]) => currentUrl.searchParams.get(name) === value);
    if (!matchesUrl || airline.code !== "3U") return matchesUrl;
    const summary = document.querySelector("#main .route-resume .date");
    const date = summary?.textContent?.match(/\b\d{4}-\d{2}-\d{2}\b/)?.[0];
    return summary?.getClientRects().length > 0 && Boolean(travelDate) && date === travelDate;
  }

  function detectCurrentPageIssue(options) {
    if (airline.code === "DZ" && /(?:会话已过期|请先登录|请重新登录)/.test(document.body?.innerText ?? "")) {
      return { reason: "login-required" };
    }
    if (
      airline.code === "G5" &&
      (new URL(location.href).pathname.startsWith("/b2cweb/login") ||
        /(?:暂未登录|token已经过期|会员密码登录|手机快速登录)/.test(document.body?.innerText ?? ""))
    ) {
      return { reason: "login-required" };
    }
    if (airline.code === "9C") {
      const sanitized = String(document.body?.innerText ?? "").replace(
        /((?:防电信诈骗|防诈骗|反诈骗|诈骗提醒|谨防|切勿|不要|请勿)[^。！？\n]{0,120}?(?:索要|提供|透露|泄露|告知|银行卡号和))验证\s*码/g,
        "$1",
      );
      return parser.detectPageIssue(sanitized, options);
    }
    return loongAir
      ? loongAir.getPageIssue(options)
      : parser.detectPageIssue(document.body?.innerText, options);
  }

  function readResults(travelDate) {
    const collection = parser.collectVisibleRowsWithDiagnostics(document, airline.code, travelDate);
    if (airline.code !== "3U") return collection;
    const rows = collection.rows.filter((row) => row.travelDate === travelDate);
    return { rows, diagnostics: { ...collection.diagnostics, parsedRowCount: rows.length } };
  }

  function watchVerificationResults(request) {
    if (!request?.requestId || request.airlineCode !== airline.code || !request.searchUrl) return false;
    if (verificationWatch?.requestId === request.requestId) return true;
    if (verificationWatch) clearInterval(verificationWatch.timer);

    const expectedUrl = new URL(request.resultUrl ?? request.searchUrl);
    let signature = null;
    let stableSince;
    let sending = false;
    const timer = setInterval(async () => {
      if (sending) return;
      if (!matchesSearch(expectedUrl, request.travelDate, request.plan) ||
          loongAir?.isLoading() ||
          (airline.code === "GS" && isTianjinAirLoading()) ||
          (airline.code === "G5" && isChinaExpressLoading()) ||
          detectCurrentPageIssue()) {
        signature = null;
        return;
      }
      const collection = readResults(request.travelDate);
      if (!collection.rows.length) {
        signature = null;
        return;
      }
      const currentSignature = JSON.stringify(collection);
      if (currentSignature !== signature) {
        stableSince = Date.now();
        signature = currentSignature;
        return;
      }
      if (Date.now() - stableSince < resultStableDuration) return;

      sending = true;
      try {
        const response = await chrome.runtime.sendMessage({
          type: "VERIFICATION_RESULTS_READY",
          requestId: request.requestId,
          airlineCode: airline.code,
          ...collection,
        });
        if (!response?.retry) {
          clearInterval(timer);
          if (verificationWatch?.timer === timer) verificationWatch = undefined;
        }
      } catch {
        signature = null;
      } finally {
        sending = false;
      }
    }, 500);
    verificationWatch = { requestId: request.requestId, timer };
    return true;
  }

  async function waitForResults({ searchUrl, resultUrl, travelDate, plan }) {
    const expectedUrl = new URL(resultUrl ?? searchUrl);
    if (loongAir) {
      const submission = await loongAir.submitSearch(expectedUrl);
      if (submission.pauseReason) return submission;
    }
    const deadline = Date.now() + (airline.code === "HU" ? 120_000 : 25_000);
    const acknowledged = new Set();
    let airChinaNoticeSequenceStarted = false;
    let airChinaNoticeSequenceComplete = false;
    let requeryTriggered = false;
    let searchSubmitted = false;
    let lastRowsSignature = null;
    let rowsStableSince = null;
    let latestRows = [];
    let noticeClickCount = 0;
    let searchMismatchSince;
    let latestDiagnostics = {
      candidateCount: 0,
      visibleCardCount: 0,
      flightNumberCardCount: 0,
      economyFareCardCount: 0,
      parsedRowCount: 0,
      noticeClickCount,
      visibleNoticeLabels: [],
    };

    while (true) {
      const pageIssue = detectCurrentPageIssue({ includeNoFlights: false });
      if (pageIssue?.reason === "human-verification" || pageIssue?.reason === "login-required") {
        return { pauseReason: pageIssue.reason };
      }
      if (pageIssue) throw new Error(pageIssue.message);
      if (!matchesSearch(expectedUrl, travelDate, plan)) {
        if (["HU", "MU", "EU", "GS", "9C", "G5"].includes(airline.code)) {
          searchMismatchSince ??= Date.now();
          if (((airline.code === "EU" && isChengduAirLoading()) ||
              (airline.code === "GS" && isTianjinAirLoading()) ||
              (airline.code === "G5" && isChinaExpressLoading())) && Date.now() < deadline ||
              Date.now() - searchMismatchSince < 15_000) {
            await new Promise((resolve) => setTimeout(resolve, 250));
            continue;
          }
        }
        if (airline.code === "3U") {
          const noFlights = detectCurrentPageIssue();
          if (noFlights?.message) throw new Error(noFlights.message);
        }
        throw new Error(`${airline.name}结果页与查询的航线或日期不匹配，未保存价格`);
      }
      searchMismatchSince = undefined;

      const collection = readResults(travelDate);
      const isLoongAirLoading = loongAir?.isLoading();
      const isChengduLoading = airline.code === "EU" && isChengduAirLoading();
      const isTianjinLoading = airline.code === "GS" && isTianjinAirLoading();
      const isChinaExpressLoadingNow = airline.code === "G5" && isChinaExpressLoading();
      latestRows = isLoongAirLoading || isChengduLoading || isTianjinLoading || isChinaExpressLoadingNow
        ? []
        : collection.rows;
      const notice = airline.code === "CA" && latestRows.length > 0
        ? null
        : airline.code === "CA"
          ? findAirChinaNotice()
          : airline.code === "CZ" ? findChinaSouthernNotice() : null;
      if (airline.code === "CA" && notice?.label === nextNotice) {
        airChinaNoticeSequenceStarted = true;
      }
      const acknowledgmentKey = airline.code === "CA" ? notice?.signature : notice?.label;
      if (notice?.button && !acknowledged.has(acknowledgmentKey)) {
        notice.button.click();
        noticeClickCount += 1;
        acknowledged.add(acknowledgmentKey);
        if (airline.code === "CA" && notice.label === finalNotice) {
          airChinaNoticeSequenceComplete = true;
        }
      }
      const waitingForNotice = Boolean(notice) ||
        (airline.code === "CA" && latestRows.length === 0 &&
          airChinaNoticeSequenceStarted && !airChinaNoticeSequenceComplete);
      latestDiagnostics = {
        ...collection.diagnostics,
        ...(airline.code === "CA"
          ? {
              noticeClickCount,
              visibleNoticeLabels: getVisibleAirChinaNoticeLabels(),
            }
          : {}),
      };
      if (!waitingForNotice) {
        if (latestRows.length > 0) {
          const signature = JSON.stringify({
            rows: latestRows,
            diagnostics: collection.diagnostics,
          });
          if (signature !== lastRowsSignature) {
            lastRowsSignature = signature;
            rowsStableSince = Date.now();
          } else if (Date.now() - rowsStableSince >= resultStableDuration) {
            return {
              rows: latestRows.map((row) => airline.code === "HU"
                ? { ...row }
                : { ...row, sourceUrl: resultUrl ?? location.href }),
              diagnostics: latestDiagnostics,
            };
          }
        } else {
          lastRowsSignature = null;
          rowsStableSince = null;
        }

        if (latestRows.length === 0 && airline.code === "CA" && !requeryTriggered) {
          const button = findAirChinaRequeryButton();
          if (button) {
            requeryTriggered = true;
            button.click();
          }
        } else if (latestRows.length === 0 && airline.code === "CA" && !searchSubmitted) {
          const button = findAirChinaSearchButton();
          if (button) {
            searchSubmitted = true;
            button.click();
          }
        }
      }

      if (Date.now() >= deadline) {
        if (isLoongAirLoading) {
          throw makeCollectionError("长龙航空官网航班列表仍在加载，未保存价格", latestDiagnostics);
        }
        if (isChengduLoading) {
          throw makeCollectionError("成都航空官网航班列表仍在加载，未保存价格", latestDiagnostics);
        }
        if (isTianjinLoading) {
          throw makeCollectionError("天津航空官网航班列表仍在加载，未保存价格", latestDiagnostics);
        }
        if (isChinaExpressLoadingNow) {
          throw makeCollectionError("华夏航空官网航班列表仍在加载，未保存价格", latestDiagnostics);
        }
        const message = waitingForNotice
          ? airline.code === "CA"
            ? "国航官网提示未关闭，未保存价格"
            : "南航重要提示未确认，未保存价格"
          : latestRows.length > 0
            ? "航班列表仍在变化，未保存不完整结果"
          : airline.code === "HU"
            ? "海南航空航班列表加载超时，未保存价格"
          : airline.code === "CA" && !requeryTriggered
            ? "未找到国航“重新查询”按钮，未触发查询"
            : airline.code === "CA" && !searchSubmitted
              ? "未找到国航“查询”按钮，未提交查询"
              : detectCurrentPageIssue()?.message ?? `未识别到${airline.name}航班列表中的经济舱票面价`;
        throw makeCollectionError(message, latestDiagnostics);
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }

  async function checkChengduAirResultPage(request) {
    const expectedUrl = new URL(request.resultUrl);
    const deadline = Date.now() + 15_000;
    while (true) {
      const issue = detectCurrentPageIssue({ includeNoFlights: false });
      if (issue?.reason) return { pauseReason: issue.reason };
      if (issue) return { error: issue.message };
      if (!isChengduAirLoading() && matchesSearch(expectedUrl, request.travelDate, request.plan)) {
        return { submitted: true };
      }
      if (Date.now() >= deadline) {
        return { error: "成都航空未进入指定航线和日期的查询结果" };
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }

  chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request?.type === "CHECK_CHENGDU_AIR_RESULT" && airline.code === "EU") {
      checkChengduAirResultPage(request).then(
        sendResponse,
        (error) => sendResponse({ error: error.message }),
      );
      return true;
    }
    if (request?.type === "CHECK_SICHUAN_AIR_RESULT" && airline.code === "3U") {
      const issue = detectCurrentPageIssue({ includeNoFlights: false });
      if (issue?.reason) sendResponse({ pauseReason: issue.reason });
      else if (issue) sendResponse({ error: issue.message });
      else if (matchesSearch(new URL(request.resultUrl), request.travelDate)) sendResponse({ submitted: true });
      else sendResponse({ error: "四川航空未进入指定航线和日期的查询结果" });
      return false;
    }
    if (request?.type === "OPEN_LOONG_AIR_QUOTE" && loongAir) {
      loongAir.submitSearch(new URL(request.searchUrl)).then(
        sendResponse,
        (error) => sendResponse({ error: error.message }),
      );
      return true;
    }
    if (request?.type === "WATCH_VERIFICATION_RESULTS") {
      sendResponse({ watching: watchVerificationResults(request) });
      return false;
    }
    if (request?.type !== "GET_COLLECTION_REQUEST" || request.airlineCode !== airline.code) {
      return false;
    }

    const response = {
      type: "COLLECTION_RESULT",
      requestId: request.requestId,
      airlineCode: airline.code,
    };
    waitForResults(request).then(
      ({ rows, diagnostics, pauseReason }) => sendResponse(pauseReason
        ? { ...response, type: "COLLECTION_PAUSED", reason: pauseReason }
        : { ...response, rows, diagnostics }),
      (error) => sendResponse({
        ...response,
        rows: [],
        diagnostics: error.diagnostics,
        error: error.message,
      }),
    );
    return true;
  });

  chrome.runtime.sendMessage({ type: "GET_VERIFICATION_WATCH" })
    .then(watchVerificationResults)
    .catch(() => {});
})();
