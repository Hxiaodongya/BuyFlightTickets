(function installDonghaiAirSearch() {
  const allowedOrigins = new Set(["https://www.donghaiair.cn", "https://donghaiair.cn"]);
  const allowedHomePaths = new Set(["/", "/html/index", "/html/index/", "/html/index/index.html"]);
  const resultPath = "/html/booking-manage/choose-flight-two.html";
  const autoResumeStorageKey = "flightTrackerDonghaiAutoResumed";
  const loginStableDuration = 600;
  let navigating = false;
  let loginWatch;

  function pageIssue() {
    const text = document.body?.innerText ?? "";
    if (/(?:会话已过期|请先登录|请重新登录)/.test(text)) {
      return { reason: "login-required" };
    }
    return globalThis.FlightPriceParser?.detectPageIssue(text, { includeNoFlights: false }) ?? null;
  }

  function isHomePage() {
    try {
      const current = new URL(location.href);
      return allowedOrigins.has(current.origin) && allowedHomePaths.has(current.pathname);
    } catch {
      return false;
    }
  }

  function validateTargetUrl(resultUrl) {
    const current = new URL(location.href);
    const target = new URL(resultUrl);
    if (!allowedOrigins.has(current.origin) || !allowedHomePaths.has(current.pathname)) {
      throw new Error("东海航空首页与请求不匹配");
    }
    if (!allowedOrigins.has(target.origin) || target.pathname !== resultPath || !target.search) {
      throw new Error("东海航空航班结果页地址无效");
    }
    return `${target.pathname}${target.search}`;
  }

  function isLoggedInOnHomepage() {
    if (!isHomePage()) return false;
    const text = String(document.body?.innerText ?? "");
    if (!/旅客服务投诉热线|旅客须知|国内机票|东海航空/.test(text)) return false;
    if (pageIssue()) return false;

    const controls = [...(document.querySelectorAll?.("a, button, span, li") ?? [])];
    const hasVisibleLogin = controls.some((element) => {
      const rects = element?.getClientRects?.();
      const label = String(element?.innerText ?? element?.textContent ?? "").replaceAll(/\s+/g, "");
      return rects?.length > 0 && (label === "登录" || label === "立即登录" || label === "注册");
    });
    return !hasVisibleLogin;
  }

  function readAutoResumedRequestId() {
    try {
      return globalThis.sessionStorage?.getItem(autoResumeStorageKey) ?? null;
    } catch {
      return null;
    }
  }

  function markAutoResumedRequestId(requestId) {
    try {
      globalThis.sessionStorage?.setItem(autoResumeStorageKey, requestId);
    } catch {
      // Ignore storage failures in restricted frames.
    }
  }

  function stopLoginWatch() {
    if (!loginWatch) return;
    clearInterval(loginWatch.timer);
    loginWatch = undefined;
  }

  function watchHomepageLogin(watch) {
    if (!watch?.requestId || watch.airlineCode !== "DZ" || !watch.searchUrl || !isHomePage()) {
      return false;
    }
    if (readAutoResumedRequestId() === watch.requestId) return false;
    if (loginWatch?.requestId === watch.requestId) return true;
    stopLoginWatch();

    let stableSince = null;
    let sending = false;
    const check = async () => {
      if (sending || navigating) return;
      if (!isLoggedInOnHomepage()) {
        stableSince = null;
        return;
      }
      const now = Date.now();
      stableSince ??= now;
      if (now - stableSince < loginStableDuration) return;

      sending = true;
      markAutoResumedRequestId(watch.requestId);
      try {
        const response = await chrome.runtime.sendMessage({
          type: "DONGHAI_LOGIN_READY",
          requestId: watch.requestId,
          airlineCode: "DZ",
        });
        if (response?.retry) {
          try {
            globalThis.sessionStorage?.removeItem(autoResumeStorageKey);
          } catch {}
        } else {
          stopLoginWatch();
        }
      } catch {
        stableSince = null;
      } finally {
        sending = false;
      }
    };

    const timer = setInterval(() => { void check(); }, 300);
    loginWatch = { requestId: watch.requestId, timer };
    void check();
    return true;
  }

  chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request?.type !== "SUBMIT_DONGHAI_AIR_SEARCH") return false;
    if (navigating) {
      sendResponse({ error: "东海航空官网正在跳转到查询结果" });
      return false;
    }

    try {
      const issue = pageIssue();
      if (issue?.reason) {
        sendResponse({ pauseReason: issue.reason });
        return false;
      }
      if (issue) {
        sendResponse({ error: issue.message });
        return false;
      }
      const relativeTarget = validateTargetUrl(request.resultUrl);
      stopLoginWatch();
      navigating = true;
      sendResponse({ submitted: true });
      setTimeout(() => {
        try {
          if (location.search && typeof globalThis.history?.replaceState === "function") {
            globalThis.history.replaceState(null, "", location.pathname);
          }
          if (typeof location.assign === "function") location.assign(relativeTarget);
          else location.href = new URL(relativeTarget, location.href).href;
        } finally {
          navigating = false;
        }
      }, 0);
    } catch (error) {
      navigating = false;
      sendResponse({ error: error.message });
    }
    return false;
  });

  if (typeof chrome.runtime.sendMessage === "function") {
    chrome.runtime.sendMessage({ type: "GET_VERIFICATION_WATCH" })
      .then(watchHomepageLogin)
      .catch(() => {});
  }
})();
