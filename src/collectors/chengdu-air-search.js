(function installChengduAirSearch() {
  const homepageOrigin = "https://www.cdal.com.cn";
  const homepagePath = "/stdair/homepage";
  const calendarSelector = "#ui-datepicker-div";
  const airportPattern = /^[A-Z]{3}$/;
  const datePattern = /^\d{4}-\d{2}-\d{2}$/;
  let submitting = false;

  function visible(element) {
    return element?.getClientRects().length > 0;
  }

  function normalizedText(element) {
    return String(element?.innerText || element?.textContent || element?.value || "")
      .replaceAll(/\s+/g, "")
      .trim();
  }

  function getSearchFields(searchUrl) {
    const expected = new URL(searchUrl);
    const current = new URL(location.href);
    const from = expected.searchParams.get("flightTrackerFrom");
    const to = expected.searchParams.get("flightTrackerTo");
    const date = expected.searchParams.get("flightTrackerDate");
    const matchesExpectedUrl = [...expected.searchParams].every(([name, value]) =>
      current.searchParams.get(name) === value,
    );
    if (
      expected.origin !== homepageOrigin || expected.pathname !== homepagePath ||
      current.origin !== homepageOrigin || current.pathname !== homepagePath || !matchesExpectedUrl ||
      !airportPattern.test(from ?? "") || !airportPattern.test(to ?? "") || from === to ||
      !datePattern.test(date ?? "")
    ) {
      throw new Error("成都航空查询页与请求不匹配");
    }
    return { from, to, date };
  }

  function pageIssue() {
    return globalThis.FlightPriceParser?.detectPageIssue(document.body?.innerText, { includeNoFlights: false });
  }

  function checkPage() {
    const issue = pageIssue();
    if (issue?.reason) throw Object.assign(new Error("成都航空需要人工验证"), { pauseReason: issue.reason });
    if (issue) throw new Error(issue.message);
  }

  function focusInput(input) {
    let focusReceived = false;
    const recordFocus = () => { focusReceived = true; };
    const capture = { capture: true };
    input.addEventListener?.("focus", recordFocus, capture);
    input.focus();
    input.removeEventListener?.("focus", recordFocus, capture);
    if (!focusReceived) input.dispatchEvent?.(new Event("focus"));
  }

  function updateInput(input, value) {
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
    const lastCharacter = value.at(-1) ?? "";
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

  function containsAirportCode(value, code) {
    return String(value ?? "").toUpperCase().split(/[^A-Z]+/).includes(code);
  }

  function findCityOption(input, cityName, cityCode) {
    const field = input.closest?.(".city-component-wrap");
    const localOptions = [...(field?.querySelectorAll?.("li, [role='option']") ?? [])];
    const candidates = [...new Set([
      ...localOptions,
      ...document.querySelectorAll(".city-list li, .city-select li, .city-option, [role='option'], li"),
    ])]
      .filter((element) => visible(element) && !input.contains?.(element))
      .filter((element) => normalizedText(element).includes(cityName.replaceAll(/\s+/g, "")))
      .filter((element) => normalizedText(element).length <= 100);
    candidates.sort((left, right) => {
      const leftMatchesCode = containsAirportCode(left.dataset?.code ?? normalizedText(left), cityCode);
      const rightMatchesCode = containsAirportCode(right.dataset?.code ?? normalizedText(right), cityCode);
      return Number(rightMatchesCode) - Number(leftMatchesCode) ||
        normalizedText(left).length - normalizedText(right).length;
    });
    return candidates[0] ?? null;
  }

  function citySelectionMatches(input, code, hiddenFields) {
    return [input.dataset?.citycode, input.getAttribute?.("data-code"), ...hiddenFields.map((field) => field?.value)]
      .some((value) => containsAirportCode(value, code));
  }

  async function chooseCity(form, direction, cityName, cityCode) {
    const suffix = direction === "departure" ? "Departure" : "Arrival";
    const input = form.querySelector(`#trp${suffix}`);
    const hiddenFields = [
      form.querySelector(`#${suffix}`),
      form.querySelector(`#local${suffix}`),
    ];
    if (!visible(input) || hiddenFields.some((field) => !field)) {
      throw new Error("成都航空官网未显示完整的城市选择框");
    }

    if (normalizedText(input).includes(cityName.replaceAll(/\s+/g, "")) &&
        citySelectionMatches(input, cityCode, hiddenFields)) {
      return;
    }

    focusInput(input);
    updateInput(input, cityName);
    const option = await waitFor(
      () => findCityOption(input, cityName, cityCode),
      `成都航空官网未提供 ${cityName}（${cityCode}）城市选项`,
    );
    option.click();
    await waitFor(
      () => normalizedText(input).includes(cityName.replaceAll(/\s+/g, "")) &&
        citySelectionMatches(input, cityCode, hiddenFields),
      `成都航空官网未确认选择 ${cityName}`,
    );
  }

  async function chooseDate(input, date) {
    if (!visible(input)) throw new Error("成都航空官网未显示出发日期选择框");

    const [year, month, day] = date.split("-").map(Number);
    focusInput(input);
    input.click();
    updateInput(input, date);
    const daySelector = `${calendarSelector} td[data-handler="selectDay"][data-year="${year}"][data-month="${month - 1}"] a`;
    const dayLink = await waitFor(
      () => [...document.querySelectorAll(daySelector)]
        .find((link) => visible(link) && Number(normalizedText(link)) === day),
      `成都航空官网未提供 ${date} 的出发日期选项`,
      1_000,
    ).catch(() => null);
    if (dayLink) dayLink.click();
    else input.dispatchEvent(new Event("change", { bubbles: true }));

    await waitFor(
      () => input.value === date && !visible(document.querySelector(calendarSelector)),
      `成都航空官网未确认出发日期 ${date}`,
    );
  }

  function findSubmitButton(form) {
    return [...form.querySelectorAll("button, a, [role='button'], input[type='button'], input[type='submit']")]
      .filter(visible)
      .find((control) => normalizedText(control) === "查询" ||
        String(control.value ?? "").trim() === "查询");
  }

  function findDepartureDateInput(form) {
    return [
      "#DepartDateInput",
      "#LowDepartDateInput",
      "input[name='DepartDateInput']",
      "input[name='LowDepartDateInput']",
    ].map((selector) => form.querySelector(selector)).find(Boolean) ?? null;
  }

  function findContinueBookingControl() {
    const modal = document.querySelector?.("#stdInfoModal, #hintModalDivAll");
    const scopes = modal ? [modal, document] : [document];
    for (const scope of scopes) {
      const controls = [...(scope.querySelectorAll?.("button, a, [role='button'], input[type='button']") ?? [])]
        .filter(visible);
      const match = controls.find((element) => {
        const label = normalizedText(element);
        return label === "继续购票" || label.endsWith("继续购票");
      });
      if (match) return match;
    }
    return null;
  }

  function dismissPromoModal() {
    const control = findContinueBookingControl();
    if (control) control.click();
  }

  function watchPostSubmitModals() {
    const clickedControls = new WeakSet();
    let remainingChecks = 60;
    const poll = () => {
      if (remainingChecks <= 0 || pageIssue()) {
        submitting = false;
        return;
      }
      remainingChecks -= 1;
      const control = findContinueBookingControl();
      if (control && !clickedControls.has(control)) {
        clickedControls.add(control);
        control.click();
      }
      if (remainingChecks > 0) {
        setTimeout(poll, 250);
      } else {
        submitting = false;
      }
    };
    setTimeout(poll, 250);
  }

  async function prepareSearch(request) {
    const { from, to, date } = getSearchFields(request.searchUrl);
    const form = await waitFor(
      () => {
        dismissPromoModal();
        const candidate = document.querySelector("#indexForm");
        return visible(candidate) ? candidate : null;
      },
      "未找到成都航空官网的机票查询表单",
    );
    await chooseCity(form, "departure", request.originName, from);
    await chooseCity(form, "arrival", request.destinationName, to);
    const dateInput = await waitFor(
      () => {
        const input = findDepartureDateInput(form);
        return visible(input) ? input : null;
      },
      "成都航空官网未显示出发日期选择框",
    );
    await chooseDate(dateInput, date);
    checkPage();

    const departure = form.querySelector("#Departure");
    const arrival = form.querySelector("#Arrival");
    const submit = await waitFor(
      () => {
        const button = findSubmitButton(form);
        return visible(button) && !button.disabled ? button : null;
      },
      "成都航空官网的查询按钮已不可用",
    );
    if (!citySelectionMatches(form.querySelector("#trpDeparture"), from, [departure]) ||
        !citySelectionMatches(form.querySelector("#trpArrival"), to, [arrival]) || dateInput.value !== date) {
      throw new Error("成都航空官网未确认本次查询的航线和日期");
    }
    return submit;
  }

  chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request?.type !== "SUBMIT_CHENGDU_AIR_SEARCH") return false;
    if (submitting) {
      sendResponse({ error: "成都航空官网正在提交查询" });
      return false;
    }

    submitting = true;
    prepareSearch(request).then((submit) => {
      sendResponse({ submitted: true });
      setTimeout(() => {
        try {
          if (!pageIssue()) {
            submit.click();
            watchPostSubmitModals();
          } else {
            submitting = false;
          }
        } catch {
          submitting = false;
        }
      }, 0);
    }, (error) => {
      submitting = false;
      sendResponse(error.pauseReason
        ? { pauseReason: error.pauseReason }
        : { error: error.message });
    });
    return true;
  });
})();
