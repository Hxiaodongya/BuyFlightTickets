(function installHainanAirSearch() {
  const airportPattern = /^[A-Z]{3}$/;
  const datePattern = /^\d{4}-\d{2}-\d{2}$/;
  const calendarSelector = "#ui-datepicker-div";
  let submitting = false;

  function visible(element) {
    return element?.getClientRects().length > 0;
  }

  function normalizedText(element) {
    return String(element?.innerText ?? element?.textContent ?? "").replaceAll(/\s+/g, "").trim();
  }

  function pageIssue() {
    return globalThis.FlightPriceParser?.detectPageIssue(document.body?.innerText, { includeNoFlights: false });
  }

  function checkPage() {
    const issue = pageIssue();
    if (issue?.reason) throw Object.assign(new Error("海南航空需要人工验证"), { pauseReason: issue.reason });
    if (issue) throw new Error(issue.message);
  }

  function getSearchFields(searchUrl) {
    const expected = new URL(searchUrl);
    const current = new URL(location.href);
    const from = expected.searchParams.get("flightTrackerFrom");
    const to = expected.searchParams.get("flightTrackerTo");
    const date = expected.searchParams.get("flightTrackerDate");
    const isHomeSearch = current.origin === "https://www.hnair.com" && current.pathname === "/" &&
      expected.origin === current.origin && expected.pathname === current.pathname &&
      [...expected.searchParams].every(([name, value]) => current.searchParams.get(name) === value);
    const isResultsSearch = current.origin === "https://new.hnair.com" &&
      current.pathname === "/hainanair/ibe/air/searchResults.do";
    if ((!isHomeSearch && !isResultsSearch) ||
        expected.origin !== "https://www.hnair.com" || expected.pathname !== "/" ||
        !airportPattern.test(from) || !airportPattern.test(to) || from === to || !datePattern.test(date)) {
      throw new Error("海南航空查询页与请求不匹配");
    }
    return { from, to, date, isResultsSearch };
  }

  function focusInput(input) {
    let receivedFocus = false;
    const recordFocus = () => { receivedFocus = true; };
    input.addEventListener("focus", recordFocus);
    input.focus();
    input.removeEventListener("focus", recordFocus);
    if (!receivedFocus) input.dispatchEvent(new Event("focus", { bubbles: true }));
  }

  function typeValue(input, value) {
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    const lastCharacter = value.at(-1) ?? "";
    input.dispatchEvent(new KeyboardEvent("keydown", {
      key: lastCharacter,
      keyCode: lastCharacter.charCodeAt(0),
      bubbles: true,
    }));
    input.dispatchEvent(new KeyboardEvent("keyup", {
      key: lastCharacter,
      keyCode: lastCharacter.charCodeAt(0),
      bubbles: true,
    }));
  }

  async function waitFor(lookup, message, timeoutMs = 8_000) {
    const deadline = Date.now() + timeoutMs;
    do {
      checkPage();
      const match = lookup();
      if (match) return match;
      await new Promise((resolve) => setTimeout(resolve, 100));
    } while (Date.now() < deadline);
    throw new Error(message);
  }

  function findCityOption(cityName, cityCode) {
    const compactName = cityName.replaceAll(/\s+/g, "");
    const codePattern = new RegExp(`(?:^|[^A-Z])${cityCode}(?:$|[^A-Z])`, "i");
    return [...document.querySelectorAll("*")]
      .filter(visible)
      .filter((element) => {
        const text = normalizedText(element);
        return text.includes(compactName) && codePattern.test(text);
      })
      .sort((left, right) => normalizedText(left).length - normalizedText(right).length)[0] ?? null;
  }

  async function chooseCity(input, cityName, cityCode) {
    if (!visible(input)) throw new Error("海南航空官网未显示城市选择框");
    focusInput(input);
    typeValue(input, cityName);
    const option = await waitFor(
      () => findCityOption(cityName, cityCode),
      `海南航空官网未提供 ${cityName}（${cityCode}）城市选项`,
    );
    option.click();
    await waitFor(
      () => (input.getAttribute("data-code") ?? input.dataset?.code ?? "").toUpperCase() === cityCode,
      `海南航空官网未确认选择 ${cityName}`,
    );
  }

  async function chooseDate(input, date) {
    if (!visible(input)) throw new Error("海南航空官网未显示出发日期选择框");
    const [year, month, day] = date.split("-").map(Number);
    focusInput(input);
    input.click();
    input.value = date;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("keyup", { bubbles: true }));
    const selector = `${calendarSelector} td[data-handler="selectDay"][data-year="${year}"][data-month="${month - 1}"] a`;
    const dayLink = await waitFor(
      () => [...document.querySelectorAll(selector)].find((link) => visible(link) && Number(link.textContent.trim()) === day),
      `海南航空官网未提供 ${date} 的出发日期选项`,
      1_000,
    ).catch(() => null);
    if (dayLink) dayLink.click();
    else input.dispatchEvent(new Event("change", { bubbles: true }));
    await waitFor(
      () => input.value === date && !visible(document.querySelector(calendarSelector)),
      `海南航空官网未确认出发日期 ${date}`,
    );
  }

  function findResultDateInput(form) {
    const preferredSelectors = [
      "#quickSearchDateOneway_input_date",
      "#quickSearchDateOneway_input",
      "input[name*='orgDate' i]",
      "input[id*='orgDate' i]",
      "input[name*='departDate' i]",
      "input[id*='departDate' i]",
    ];
    for (const selector of preferredSelectors) {
      const input = form.querySelector(selector);
      if (input) return input;
    }
    return [...form.querySelectorAll("input")].find((input) => datePattern.test(input.value));
  }

  function findResultSearchButton(form) {
    const controls = [...form.querySelectorAll("button, a, [role='button'], input[type='button'], input[type='submit']")]
      .filter(visible);
    return controls.find((control) => normalizedText(control).includes("搜索航班") ||
      String(control.value ?? "").includes("搜索航班")) ?? null;
  }

  async function submitSearch(request, isResultsSearch) {
    const { from, to, date } = getSearchFields(request.searchUrl);
    const form = isResultsSearch
      ? document.querySelector("#searchForm") ?? document
      : document.querySelector("#ticket-1") ?? document;
    const origin = form.querySelector(isResultsSearch
      ? "#quickSearchLocationOnewayOrg_input_location"
      : "#from_city1");
    const destination = form.querySelector(isResultsSearch
      ? "#quickSearchLocationOnewayDst_input_location"
      : "#to_city1");
    const departureDate = isResultsSearch
      ? findResultDateInput(form)
      : form.querySelector("#flightBeginDate1");
    if (!origin || !destination || !departureDate) {
      throw new Error("未找到海南航空官网可用的航班查询表单");
    }

    if (!isResultsSearch && !visible(departureDate)) {
      const expandForm = form.querySelector(".row-1 .ticket-1-btn .btn-search");
      if (!visible(expandForm)) throw new Error("海南航空官网未显示完整的航班查询表单");
      expandForm.click();
      await new Promise((resolve) => setTimeout(resolve, 250));
      if (!visible(departureDate)) origin.click();
      await waitFor(
        () => visible(departureDate),
        "海南航空官网未展开日期和乘机人表单",
      );
    }

    await chooseCity(origin, request.originName, from);
    await chooseCity(destination, request.destinationName, to);
    await chooseDate(departureDate, date);
    checkPage();
    const submit = await waitFor(
      () => {
        const button = isResultsSearch
          ? findResultSearchButton(form)
          : form.querySelector(".row-5 .btn-search");
        return visible(button) && !button.disabled ? button : null;
      },
      "海南航空官网的查询按钮已不可用",
    );
    submit.click();
    return { submitted: true };
  }

  chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request?.type !== "SUBMIT_HAINAN_AIR_SEARCH" &&
        request?.type !== "SUBMIT_HAINAN_RESULT_SEARCH" &&
        request?.type !== "OPEN_HAINAN_AIR_QUOTE") {
      return false;
    }
    if (submitting) {
      sendResponse({ error: "海南航空官网正在提交查询" });
      return false;
    }

    submitting = true;
    submitSearch(request, request.type === "SUBMIT_HAINAN_RESULT_SEARCH").then(
      sendResponse,
      (error) => sendResponse(error.pauseReason
        ? { pauseReason: error.pauseReason }
        : { error: error.message }),
    ).finally(() => { submitting = false; });
    return true;
  });
})();
