(function installFlightPriceParser(root) {
  const FLIGHT_NUMBER_PATTERN = /\b(?:CA|CZ|MU|EU|3U|MF|HU|DZ|GS|ZH|9C|G5)\s*\d{2,4}\b/gi;
  const FARE_AMOUNT_PATTERN = "(?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d{1,2})?";
  const CNY_FARE_PATTERN = new RegExp(
    `(?:(?:CNY|人民币)\\s*|[¥￥]\\s*)(${FARE_AMOUNT_PATTERN})(?![\\d,.])|(${FARE_AMOUNT_PATTERN})\\s*(?:CNY|人民币)(?![\\d,.])`,
    "i",
  );
  const CLOCK_PATTERN = /\b(?:[01]\d|2[0-3]):[0-5]\d\b/;
  const DATE_PATTERN = /\b\d{4}-\d{2}-\d{2}\b/;
  const ARRIVAL_DAY_MARKER = /(?:[+＋][ \t]*\d+(?:[ \t]*[天日])?|次日)/;
  const ARRIVAL_PREFIX = new RegExp(`${ARRIVAL_DAY_MARKER.source}\\s*$`);
  const ARRIVAL_SUFFIX = new RegExp(`^\\s*(?:${ARRIVAL_DAY_MARKER.source}|${DATE_PATTERN.source})`);

  function parseListedFare(value) {
    const text = String(value ?? "").trim();
    if (!text || /(税费|含税|总价|总额|合计|服务费)/i.test(text)) {
      return null;
    }

    const match = text.match(CNY_FARE_PATTERN);
    if (!match) {
      return null;
    }

    const fare = Number((match[1] ?? match[2]).replaceAll(",", ""));
    return Number.isFinite(fare) && fare > 0 ? fare : null;
  }

  function extractFareText(value) {
    return String(value ?? "").match(CNY_FARE_PATTERN)?.[0] ?? "";
  }

  function hasFareEvidence(value) {
    return Boolean(extractFareText(value));
  }

  function findLabeledFareText(value, labelPattern, maxChars = 120) {
    const text = String(value ?? "");
    const labelMatch = text.match(labelPattern);
    if (!labelMatch) return "";
    return extractFareText(text.slice(labelMatch.index, labelMatch.index + labelMatch[0].length + maxChars));
  }

  function parseRoute(value, segmentCount = 0) {
    const rawText = String(value ?? "");
    const withoutDeniedStopovers = rawText.replace(/(?:无须|无需|无|不)\s*经停/g, "");
    const text = withoutDeniedStopovers.replace(/(?:无须|无需|不用|不必|不需要?|无|不)\s*(?:中转|转机)/g, "");
    const direct = /直达|直飞|\b(?:non[- ]?stop|direct)\b/i.test(text);
    const stopover = /经停|\b(?:technical|en[- ]?route) stops?\b/i.test(text);
    const explicitStopovers = text.match(/经停[ \t:：]*(\d+)[ \t]*次/);
    const explicitTransfers = text.match(/(?:中转|转机|(?:^|\s)转)[ \t:：]*(\d+)[ \t]*次|\b(\d+)[ \t]+transfers?\b/i);
    const transfer = /中转|转机|(?:^|\s)转(?=[\s:：\d]|$)|\btransfers?\b/i.test(text);
    const segmentTransfers = segmentCount > 0 ? segmentCount - 1 : null;
    let transferCount = segmentTransfers;
    if (explicitTransfers) transferCount = Number(explicitTransfers[1] ?? explicitTransfers[2]);
    else if (transfer) transferCount = Math.max(1, segmentTransfers ?? 0);
    else if (direct || stopover) transferCount = 0;

    const stopoverCount = explicitStopovers ? Number(explicitStopovers[1]) : Number(stopover);
    const hasStopover = stopoverCount > 0 ? true : (transferCount === 0 || withoutDeniedStopovers !== rawText ? false : null);
    return {
      stopCount: transferCount === null ? null : transferCount + stopoverCount,
      transferCount,
      hasStopover,
      stopoverName: hasStopover ? text.match(/经停[ \t]*[·:：][ \t]*([\p{Script=Han}]+|[A-Z]{3}\b)/u)?.[1] ?? null : null,
    };
  }

  function parseFlightRow(record, airlineCode) {
    const code = String(airlineCode ?? "").toUpperCase();
    const flightText = String(record.flightNo ?? record.flightText ?? "");
    const flightNumbers = (flightText.match(FLIGHT_NUMBER_PATTERN) ?? [])
      .map((value) => value.replaceAll(/\s+/g, "").toUpperCase())
      .filter((value) => value.startsWith(code));
    const flightNo = [...new Set(flightNumbers)].join("+");
    const listedFareCny = parseListedFare(record.fareText);
    if (!flightNo || listedFareCny === null) {
      return null;
    }

    return {
      flightNo,
      listedFareCny,
      ...parseRoute(record.routeText, record.segmentCount),
      cabin: record.cabin || null,
      fareProduct: record.fareProduct || null,
      ...readSchedule(record.departure, record.arrival, record.duration),
      ...(DATE_PATTERN.test(String(record.arrivalDate ?? "")) ? { arrivalDate: record.arrivalDate } : {}),
      ...(Number.isInteger(record.arrivalDayOffset) && record.arrivalDayOffset >= 0
        ? { arrivalDayOffset: record.arrivalDayOffset }
        : {}),
    };
  }

  function isVisible(element) {
    return element != null && element.getClientRects().length > 0;
  }

  function textOf(element) {
    return (element?.innerText ?? element?.textContent ?? "").trim();
  }

  function shouldReplaceFlightCandidate(existing, candidate) {
    if (!existing) return true;
    const existingHasFare = hasFareEvidence(existing.text);
    const candidateHasFare = hasFareEvidence(candidate.text);
    return Number(candidateHasFare) > Number(existingHasFare) ||
      (candidateHasFare === existingHasFare && candidate.text.length < existing.text.length);
  }

  function readSchedule(departure = "", arrival = "", duration = "", date = "") {
    const dayOffset = arrival.match(/[+＋]\s*(\d+)/)?.[1];
    const elapsed = duration.match(/(?:(\d+)\s*(?:小时|时|h)(?:\s*(\d+)\s*(?:分钟|分|m))?|(\d+)\s*(?:分钟|分|m))/i);
    return {
      departureTime: departure.match(CLOCK_PATTERN)?.[0] ?? null,
      arrivalTime: arrival.match(CLOCK_PATTERN)?.[0] ?? null,
      arrivalDate: date.match(DATE_PATTERN)?.[0] ?? arrival.match(DATE_PATTERN)?.[0] ?? null,
      arrivalDayOffset: dayOffset !== undefined ? Number(dayOffset) : (/次日/.test(arrival) ? 1 : null),
      durationMinutes: elapsed ? Number(elapsed[1] ?? 0) * 60 + Number(elapsed[2] ?? elapsed[3] ?? 0) : null,
    };
  }

  function collectAirChinaRows(document) {
    const cards = document.querySelectorAll(
      '[class*="style_tableContentWrapper__"] [class*="style_singleFightWrapper__"]',
    );
    return [...cards].filter(isVisible).map((card) => {
      const flightNumbers = [...card.querySelectorAll('[class*="shared-flights_number__"]')]
        .filter(isVisible)
        .map(textOf)
        .filter(Boolean);
      const segmentCount = [...card.querySelectorAll('[class*="baseContent_aircraftWrapper__"]')]
        .filter(isVisible).length;
      const fare = card.querySelector(
        '[class*="cabinContent_economy__"] [class*="cabinContent_price__"]',
      );
      const layover = textOf(card.querySelector('[class*="baseContent_layover__"]'));
      return parseFlightRow({
        flightText: flightNumbers.join(" "),
        fareText: isVisible(fare) ? textOf(fare) : "",
        routeText: layover,
        segmentCount,
        cabin: "economy",
        departure: textOf(card.querySelector(
          '[class*="baseContent_departure__"] [class*="baseContent_time__"]',
        )),
        arrival: textOf(card.querySelector('[class*="baseContent_arrive__"]') ?? card.querySelector(
          '[class*="baseContent_arrive__"] [class*="baseContent_time__"]',
        )),
        duration: textOf(card.querySelector('[class*="baseContent_totalTime__"]')),
      }, "CA");
    }).filter(Boolean);
  }

  function collectChinaSouthernRows(document) {
    const cards = document.querySelectorAll(".zls-flight-cell");
    return [...cards].filter(isVisible).map((card) => {
      const rowText = textOf(card);
      const [departure, arrival] = rowText.matchAll(new RegExp(CLOCK_PATTERN.source, "g"));
      let arrivalText = "";
      if (arrival) {
        const betweenTimes = rowText.slice(departure.index + departure[0].length, arrival.index);
        const afterArrival = rowText.slice(arrival.index + arrival[0].length);
        const prefix = betweenTimes.match(ARRIVAL_PREFIX)?.[0] ?? "";
        const suffix = afterArrival.match(ARRIVAL_SUFFIX)?.[0] ?? "";
        arrivalText = `${prefix} ${arrival[0]} ${suffix}`;
      }
      const duration = rowText.match(/(?:总(?:用时|时长|耗时|历时)|全程(?:用时|时长|耗时|历时)?)[\s:：]*(\d[^\n]*)/)?.[1];
      const fare = card.querySelector('[data-cabin="3"]');
      return parseFlightRow({
        flightText: rowText,
        fareText: isVisible(fare) ? textOf(fare) : "",
        routeText: rowText,
        cabin: "economy",
        departure: departure?.[0],
        arrival: arrivalText,
        duration,
      }, "CZ");
    }).filter(Boolean);
  }

  function collectXiamenAir(document) {
    const structuredCards = [...document.querySelectorAll(".list-group")].filter(isVisible);
    if (structuredCards.length > 0) {
      const rows = [];
      let flightNumberCardCount = 0;
      let economyFareCardCount = 0;

      for (const card of structuredCards) {
        const flightNumber = textOf(card.querySelector(".flight-num"));
        const flightNumbers = flightNumber.match(/\bMF\s*\d{2,4}\b/gi) ?? [];
        if (!flightNumbers.length) continue;
        flightNumberCardCount += 1;

        const economyItem = [...card.querySelectorAll(".price-item")]
          .find((item) => /经济舱/.test(textOf(item.querySelector(".price-cabin"))));
        const fareText = textOf(economyItem?.querySelector(".price-num"));
        if (parseListedFare(fareText) === null) continue;
        economyFareCardCount += 1;

        const departure = textOf(card.querySelector(".od-info .start .time"));
        const arrival = textOf(card.querySelector(".od-info .end .time"));
        const duration = textOf(card.querySelector(".od-info .total-time"));
        const row = parseFlightRow({
          flightNo: flightNumbers.join(" "),
          fareText,
          routeText: textOf(card),
          departure,
          arrival,
          duration,
          cabin: "economy",
        }, "MF");
        if (row) rows.push(row);
      }

      return {
        rows,
        diagnostics: {
          candidateCount: structuredCards.length,
          visibleCardCount: structuredCards.length,
          flightNumberCardCount,
          economyFareCardCount,
          parsedRowCount: rows.length,
        },
      };
    }

    const flightPattern = /\bMF\s*\d{2,4}\b/gi;
    const cardsByFlight = new Map();
    const visibleElements = [...document.querySelectorAll("*")].filter(isVisible);

    for (const element of visibleElements) {
      const text = textOf(element);
      if (!/\bMF\s*\d{2,4}\b/i.test(text) ||
          (!findLabeledFareText(text, /经济舱/i, 180) && !hasFareEvidence(text))) continue;
      const times = [...text.matchAll(new RegExp(CLOCK_PATTERN.source, "g"))];
      if (times.length < 2) continue;
      for (const flightNumber of new Set(text.match(flightPattern) ?? [])) {
        const existing = cardsByFlight.get(flightNumber);
        const candidate = { element, text, length: text.length };
        if (shouldReplaceFlightCandidate(existing, candidate)) {
          cardsByFlight.set(flightNumber, candidate);
        }
      }
    }

    const rows = [];
    let economyFareCardCount = 0;
    for (const [flightNumber, { text }] of cardsByFlight) {
      const fareText = findLabeledFareText(text, /经济舱/i, 180) || extractFareText(text);
      if (!fareText) continue;
      economyFareCardCount += 1;
      const times = [...text.matchAll(new RegExp(CLOCK_PATTERN.source, "g"))];
      const duration = text.match(/(\d+\s*(?:小时|时|h)(?:\s*\d+\s*(?:分钟|分|m))?|\d+\s*(?:分钟|分|m))/i)?.[0];
      const row = parseFlightRow({
        flightNo: flightNumber,
        fareText,
        routeText: text,
        departure: times[0]?.[0],
        arrival: times[1]?.[0],
        duration,
        cabin: "economy",
      }, "MF");
      if (row) rows.push(row);
    }

    return {
      rows,
      diagnostics: {
        candidateCount: cardsByFlight.size,
        visibleCardCount: cardsByFlight.size,
        flightNumberCardCount: cardsByFlight.size,
        economyFareCardCount,
        parsedRowCount: rows.length,
      },
    };
  }

  function collectHainanAir(document, travelDate) {
    const flightPattern = /\bHU\s*\d{2,4}\b/gi;
    const candidates = new Map();
    const visibleElements = [...document.querySelectorAll("*")].filter(isVisible);

    for (const element of visibleElements) {
      const text = textOf(element);
      const flightNumbers = [...new Set((text.match(flightPattern) ?? [])
        .map((flightNumber) => flightNumber.replaceAll(/\s+/g, "").toUpperCase()))];
      const times = [...text.matchAll(new RegExp(CLOCK_PATTERN.source, "g"))];
      if (!flightNumbers.length || times.length < 2) continue;

      const flightNo = flightNumbers.join("+");
      const existing = candidates.get(flightNo);
      const candidate = { text };
      if (shouldReplaceFlightCandidate(existing, candidate)) candidates.set(flightNo, candidate);
    }

    const rows = [];
    let economyFareCardCount = 0;
    for (const [flightNo, { text }] of candidates) {
      const fareText = findLabeledFareText(text, /经济舱/i, 120) || extractFareText(text);
      if (!fareText) continue;
      economyFareCardCount += 1;
      const times = [...text.matchAll(new RegExp(CLOCK_PATTERN.source, "g"))];
      const duration = text.match(/(\d+\s*(?:小时|时|h)(?:\s*(\d+)\s*(?:分钟|分|m))?|\d+\s*(?:分钟|分|m))/i)?.[0];
      const dateParts = [...text.matchAll(/(\d{1,2})月(\d{1,2})日/g)];
      const arrival = getHainanArrivalDate(travelDate, dateParts[0], dateParts[1]);
      const row = parseFlightRow({
        flightNo,
        fareText,
        routeText: text,
        segmentCount: flightNo.split("+").length,
        departure: times[0]?.[0],
        arrival: times[1]?.[0],
        duration,
        cabin: "economy",
        arrivalDate: arrival?.date,
        arrivalDayOffset: arrival?.dayOffset,
      }, "HU");
      if (row) rows.push(row);
    }

    return {
      rows,
      diagnostics: {
        candidateCount: candidates.size,
        visibleCardCount: candidates.size,
        flightNumberCardCount: candidates.size,
        economyFareCardCount,
        parsedRowCount: rows.length,
      },
    };
  }

  function isChinaEasternFareCell(value) {
    const text = String(value ?? "").replaceAll(/\s+/g, "");
    return /^(?:CNY)?[¥￥](?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?(?:起)?$/i.test(text) ||
      /^[—–－-]{1,3}$/.test(text);
  }

  function getChinaEasternEconomyFare(card, text) {
    const fareCells = [...card.querySelectorAll("*")]
      .filter(isVisible)
      .map(textOf)
      .filter(isChinaEasternFareCell);
    if (fareCells.length > 0) return fareCells[0];
    return text.match(CNY_FARE_PATTERN)?.[0] ?? "";
  }

  function getChinaEasternArrivalText(text, timeMatch) {
    const before = text.slice(Math.max(0, timeMatch.index - 12), timeMatch.index);
    const after = text.slice(timeMatch.index + timeMatch[0].length, timeMatch.index + timeMatch[0].length + 16);
    const prefix = before.match(ARRIVAL_PREFIX)?.[0] ?? "";
    const suffix = after.match(ARRIVAL_SUFFIX)?.[0] ?? "";
    return `${prefix} ${timeMatch[0]} ${suffix}`;
  }

  function containsMultipleChinaEasternFlightRows(element) {
    const rows = new Set();
    for (const child of element.querySelectorAll("*")) {
      if (!isVisible(child)) continue;
      const text = textOf(child);
      const flightNumbers = [...new Set((text.match(/\bMU\s*\d{2,4}\b/gi) ?? [])
        .map((number) => number.replaceAll(/\s+/g, "").toUpperCase()))];
      const times = [...text.matchAll(new RegExp(CLOCK_PATTERN.source, "g"))];
      if (!flightNumbers.length || times.length < 2 || !hasFareEvidence(text)) continue;
      rows.add(JSON.stringify([flightNumbers, times[0][0], times.at(-1)[0]]));
      if (rows.size > 1) return true;
    }
    return false;
  }

  function collectChinaEasternAir(document) {
    const structuredCards = [...document.querySelectorAll(".shopping-parent-item-container")].filter(isVisible);
    if (structuredCards.length > 0) {
      const rows = [];
      let flightNumberCardCount = 0;
      let economyFareCardCount = 0;

      for (const card of structuredCards) {
        const flightNumbers = [...card.querySelectorAll(".title-flight-no")]
          .filter(isVisible)
          .flatMap((element) => textOf(element).match(/\bMU\s*\d{2,4}\b/gi) ?? []);
        if (!flightNumbers.length) continue;
        flightNumberCardCount += 1;

        const fareText = textOf(card.querySelector(".cabin-level-item .cabin-amt"));
        if (parseListedFare(fareText) === null) continue;
        economyFareCardCount += 1;

        const departure = textOf(card.querySelector(".flight-info-dep-time"));
        const arrivalElement = card.querySelector(".flight-info-arr-time");
        const arrival = `${textOf(arrivalElement)} ${textOf(card.querySelector(".flight-info-arr"))}`;
        const duration = textOf(card.querySelector(".flight-info-time .time"));
        const routeText = textOf(card.querySelector(".shopping-flight-info"));
        const row = parseFlightRow({
          flightNo: flightNumbers.join(" "),
          fareText,
          routeText,
          segmentCount: flightNumbers.length,
          cabin: "economy",
          departure,
          arrival,
          duration,
        }, "MU");
        if (row) rows.push(row);
      }

      return {
        rows,
        diagnostics: {
          candidateCount: structuredCards.length,
          visibleCardCount: structuredCards.length,
          flightNumberCardCount,
          economyFareCardCount,
          parsedRowCount: rows.length,
        },
      };
    }

    const candidates = new Map();
    const visibleElements = [...document.querySelectorAll("*")].filter(isVisible);

    for (const element of visibleElements) {
      const text = textOf(element);
      const flightNumbers = [...new Set((text.match(/\bMU\s*\d{2,4}\b/gi) ?? [])
        .map((number) => number.replaceAll(/\s+/g, "").toUpperCase()))];
      const times = [...text.matchAll(new RegExp(CLOCK_PATTERN.source, "g"))];
      if (!flightNumbers.length || times.length < 2) continue;
      if (containsMultipleChinaEasternFlightRows(element)) continue;

      const flightNo = flightNumbers.join("+");
      const existing = candidates.get(flightNo);
      const candidate = { element, text };
      if (shouldReplaceFlightCandidate(existing, candidate)) candidates.set(flightNo, candidate);
    }

    const rows = [];
    let economyFareCardCount = 0;
    for (const { element, text } of candidates.values()) {
      const fareText = getChinaEasternEconomyFare(element, text);
      if (parseListedFare(fareText) === null) continue;
      economyFareCardCount += 1;
      const flightNumbers = [...new Set((text.match(/\bMU\s*\d{2,4}\b/gi) ?? [])
        .map((number) => number.replaceAll(/\s+/g, "").toUpperCase()))];
      const times = [...text.matchAll(new RegExp(CLOCK_PATTERN.source, "g"))];
      const duration = text.match(/总(?:用时|时长|耗时|历时)[\s:：]*(\d+\s*(?:小时|时|h)(?:\s*\d+\s*(?:分钟|分|m))?|\d+\s*(?:分钟|分|m))/i)?.[1] ??
        [...text.matchAll(/(?<![A-Z0-9])\d+\s*(?:小时|时|h)(?:\s*\d+\s*(?:分钟|分|m))?|(?<![A-Z0-9])\d+\s*(?:分钟|分|m)/gi)][0]?.[0];
      const row = parseFlightRow({
        flightNo: flightNumbers.join(" "),
        fareText,
        routeText: text,
        segmentCount: flightNumbers.length,
        cabin: "economy",
        departure: times[0]?.[0],
        arrival: getChinaEasternArrivalText(text, times[1]),
        duration,
      }, "MU");
      if (row) rows.push(row);
    }

    return {
      rows,
      diagnostics: {
        candidateCount: candidates.size,
        visibleCardCount: candidates.size,
        flightNumberCardCount: candidates.size,
        economyFareCardCount,
        parsedRowCount: rows.length,
      },
    };
  }

  function collectDonghaiAir(document) {
    const candidates = new Map();
    const visibleElements = [...document.querySelectorAll("*")].filter(isVisible);

    for (const element of visibleElements) {
      const text = textOf(element);
      const flightNumbers = [...new Set((text.match(/\bDZ\s*\d{2,4}\b/gi) ?? [])
        .map((number) => number.replaceAll(/\s+/g, "").toUpperCase()))];
      const times = [...text.matchAll(new RegExp(CLOCK_PATTERN.source, "g"))];
      if (!flightNumbers.length || times.length < 2) continue;

      const flightNo = flightNumbers.join("+");
      const existing = candidates.get(flightNo);
      const candidate = { text };
      if (shouldReplaceFlightCandidate(existing, candidate)) candidates.set(flightNo, candidate);
    }

    const rows = [];
    let economyFareCardCount = 0;
    for (const { text } of candidates.values()) {
      const fareText = findLabeledFareText(text, /(?:经济舱|经济)/i, 120) || extractFareText(text);
      if (parseListedFare(fareText) === null) continue;
      economyFareCardCount += 1;
      const flightNumbers = [...new Set((text.match(/\bDZ\s*\d{2,4}\b/gi) ?? [])
        .map((number) => number.replaceAll(/\s+/g, "").toUpperCase()))];
      const times = [...text.matchAll(new RegExp(CLOCK_PATTERN.source, "g"))];
      const duration = text.match(/(?:总(?:用时|时长|耗时|历时)[\s:：]*)?(\d+\s*(?:小时|时|h)(?:\s*\d+\s*(?:分钟|分|m))?|\d+\s*(?:分钟|分|m))/i)?.[1] ?? "";
      const row = parseFlightRow({
        flightNo: flightNumbers.join(" "),
        segmentCount: flightNumbers.length,
        fareText,
        routeText: text,
        departure: times[0]?.[0],
        arrival: times[1]?.[0],
        duration,
        cabin: "economy",
      }, "DZ");
      if (row) rows.push(row);
    }

    return {
      rows,
      diagnostics: {
        candidateCount: candidates.size,
        visibleCardCount: candidates.size,
        flightNumberCardCount: candidates.size,
        economyFareCardCount,
        parsedRowCount: rows.length,
      },
    };
  }

  function collectChengduAir(document, travelDate) {
    const cards = [...document.querySelectorAll(".n-flight_item")];
    const visibleCards = cards.filter(isVisible);
    const rows = [];
    let flightNumberCardCount = 0;
    let economyFareCardCount = 0;

    for (const card of visibleCards) {
      const flightInfo = card.querySelector(".n-flight-info");
      const flightText = textOf(flightInfo ?? card);
      const flightNumbers = [...new Set((flightText.match(/\bEU\s*\d{2,4}\b/gi) ?? [])
        .map((number) => number.replaceAll(/\s+/g, "").toUpperCase()))];
      if (!flightNumbers.length) continue;
      flightNumberCardCount += 1;

      const departureText = textOf(card.querySelector(".n-flight-info_left"));
      const arrivalText = textOf(card.querySelector(".n-flight-info_right"));
      const departure = departureText.match(CLOCK_PATTERN)?.[0] ?? "";
      const arrival = `${arrivalText.match(CLOCK_PATTERN)?.[0] ?? ""} ${arrivalText}`;
      const duration = textOf(card.querySelector(".n-flight-info_middle")) ||
        textOf(card).match(/(?:总(?:用时|时长|耗时|历时))\s*[：:]?\s*([^\n]+)/)?.[1] || "";
      const segmentCount = flightNumbers.length;
      let parsedProducts = 0;

      const productLists = [...card.querySelectorAll(".n-cabins_list:not(.n-cabins_list__hide)")]
        .filter(isVisible);
      for (const productList of productLists) {
        for (const product of productList.querySelectorAll("li")) {
          if (!isVisible(product)) continue;
          const productLabel = textOf(product.querySelector(".n-cabins_left"))
            .split(/\r?\n/)[0]
            .trim();
          if (!/经济舱/.test(productLabel)) continue;

          const rawFare = textOf(product.querySelector(".n-cabins_price > p:first-child"));
          const fareText = /^\d[\d,]*(?:\.\d{1,2})?$/.test(rawFare) ? `CNY ${rawFare}` : rawFare;
          const row = parseFlightRow({
            flightNo: flightNumbers.join(" "),
            fareText,
            fareProduct: productLabel,
            cabin: "economy",
            routeText: textOf(card),
            segmentCount,
            departure,
            arrival,
            duration,
          }, "EU");
          if (row && DATE_PATTERN.test(String(travelDate ?? ""))) {
            rows.push({ ...row, travelDate });
            parsedProducts += 1;
          }
        }
      }

      if (parsedProducts > 0) economyFareCardCount += 1;
    }

    return {
      rows,
      diagnostics: {
        candidateCount: cards.length,
        visibleCardCount: visibleCards.length,
        flightNumberCardCount,
        economyFareCardCount,
        parsedRowCount: rows.length,
      },
    };
  }

  function getHainanArrivalDate(travelDate, departureMatch, arrivalMatch) {
    if (!DATE_PATTERN.test(String(travelDate ?? "")) || !departureMatch || !arrivalMatch) return null;
    const [, departureMonth, departureDay] = departureMatch;
    const [, arrivalMonth, arrivalDay] = arrivalMatch;
    const [year] = travelDate.split("-").map(Number);
    const departure = new Date(Date.UTC(year, Number(departureMonth) - 1, Number(departureDay)));
    let arrival = new Date(Date.UTC(year, Number(arrivalMonth) - 1, Number(arrivalDay)));
    if (arrival < departure) arrival = new Date(Date.UTC(year + 1, Number(arrivalMonth) - 1, Number(arrivalDay)));
    const date = arrival.toISOString().slice(0, 10);
    const dayOffset = (arrival.valueOf() - departure.valueOf()) / 86_400_000;
    return { date, dayOffset };
  }

  function collectLoongAir(document) {
    const cards = [...document.querySelectorAll(".search .flights .flight_item")];
    const visibleCards = cards.filter(isVisible);
    const rows = [];
    let flightNumberCardCount = 0;
    let economyFareCardCount = 0;

    for (const card of visibleCards) {
      const heading = card.querySelector(".fight_card");
      if (!isVisible(heading)) continue;
      const segmentNumbers = [...heading.querySelectorAll(".left .top .icomoon")]
        .filter(isVisible)
        .map((element) => textOf(element).match(/^([A-Z0-9]{2})\s*(\d{2,4})(?=\s*(?:-|$))/i))
        .filter(Boolean)
        .map(([, code, number]) => `${code.toUpperCase()}${number}`);
      const hasLoongAirFlight = segmentNumbers.some((number) => number.startsWith("GJ"));
      if (hasLoongAirFlight) flightNumberCardCount += 1;

      const fare = heading.querySelector(".right li:has(> b.eco) > h4");
      const listedFareCny = isVisible(fare) && !heading.querySelector(".right .tax_total_tip")
        ? parseListedFare(textOf(fare))
        : null;
      if (listedFareCny !== null) economyFareCardCount += 1;
      if (!hasLoongAirFlight || listedFareCny === null) continue;

      const [departure, arrival] = heading.querySelectorAll(".center .center_item .time p");
      const [departureDate, arrivalDate] = heading.querySelectorAll(".center .center_item .date");
      rows.push({
        flightNo: [...new Set(segmentNumbers)].join("+"),
        listedFareCny,
        travelDate: textOf(departureDate).match(DATE_PATTERN)?.[0] ?? null,
        ...parseRoute(textOf(heading.querySelector(".center_trip")), segmentNumbers.length),
        cabin: "economy",
        fareProduct: null,
        ...readSchedule(
          textOf(departure),
          textOf(arrival?.parentElement ?? arrival),
          textOf(heading.querySelector(".center .center_arrow_wrap .stop_over")),
          textOf(arrivalDate),
        ),
      });
    }

    return {
      rows,
      diagnostics: {
        candidateCount: cards.length,
        visibleCardCount: visibleCards.length,
        flightNumberCardCount,
        economyFareCardCount,
        parsedRowCount: rows.length,
      },
    };
  }

  function collectSichuanAir(document) {
    const table = document.querySelector("#main .zt-flight-choose");
    const headers = Array.from(table?.querySelector(".tbh-section .th-tr")?.children ?? [], textOf);
    const cards = Array.from(table?.querySelectorAll(".tbd-section .tb-tr") ?? []);
    const visibleCards = cards.filter(isVisible);
    const rows = [];
    let flightNumberCardCount = 0;
    let economyFareCardCount = 0;

    for (const card of visibleCards) {
      const flight = card.children[0];
      if (!flight) continue;
      const flightNumbers = [...flight.querySelectorAll(".route-info .flight-code")].filter(isVisible).map(textOf);
      if (flightNumbers.some((number) => /\b3U\s*\d{2,4}\b/i.test(number))) flightNumberCardCount += 1;
      let lowestFare;
      if (card.children.length !== headers.length) continue;
      for (const [index, label] of headers.entries()) {
        if (!label.endsWith("经济舱")) continue;
        const price = card.children[index].querySelector(".ticket-price");
        if (!isVisible(price)) continue;
        const fareText = textOf(price);
        const amount = parseListedFare(fareText);
        if (amount !== null && (!lowestFare || amount < lowestFare.amount)) {
          lowestFare = { fareText, amount };
        }
      }
      if (!lowestFare) continue;

      economyFareCardCount += 1;
      const departureDate = textOf(flight.querySelector(".route-start .route-date"));
      const arrivalDate = textOf(flight.querySelector(".route-end .route-date"));
      const row = parseFlightRow({
        flightNo: flightNumbers.join(" "),
        segmentCount: new Set(flightNumbers).size,
        fareText: lowestFare.fareText,
        fareProduct: "最低经济舱",
        cabin: "economy",
        routeText: textOf(flight),
        departure: textOf(flight.querySelector(".route-start .route-time")),
        arrival: `${textOf(flight.querySelector(".route-end .route-time"))} ${arrivalDate}`,
        duration: textOf(flight.querySelector(".period-time")),
      }, "3U");
      const travelDate = departureDate.match(DATE_PATTERN)?.[0];
      if (row && travelDate) rows.push({ ...row, travelDate });
    }

    return {
      rows,
      diagnostics: {
        candidateCount: cards.length,
        visibleCardCount: visibleCards.length,
        flightNumberCardCount,
        economyFareCardCount,
        parsedRowCount: rows.length,
      },
    };
  }

  function collectTianjinAir(document) {
    const cards = [...document.querySelectorAll(".flight-con .flight-searchItem")];
    const visibleCards = cards.filter(isVisible);
    const rows = [];
    let flightNumberCardCount = 0;
    let economyFareCardCount = 0;

    for (const card of visibleCards) {
      const segmentNumbers = [...card.querySelectorAll(".flight-info .flight-logo .flight-num")]
        .filter(isVisible)
        .flatMap((element) => (textOf(element).match(/\b[A-Z0-9]{2}\s*\d{2,4}\b/gi) ?? []))
        .map((number) => number.replaceAll(/\s+/g, "").toUpperCase());
      const hasTianjinFlight = segmentNumbers.some((number) => number.startsWith("GS"));
      if (!hasTianjinFlight) continue;
      flightNumberCardCount += 1;

      const economyCard = [...card.querySelectorAll("ul.flight-cards > li.flight-card")]
        .filter((item) => isVisible(item) && !item.classList?.contains("flight-card__out"))
        .find((item) => textOf(item.querySelector(".card-title")).replaceAll(/\s+/g, "") === "经济舱");
      if (!economyCard || isVisible(economyCard.querySelector(".card-out"))) continue;

      const listedFareCny = parseListedFare(textOf(economyCard.querySelector(".card-price")));
      if (listedFareCny === null) continue;
      economyFareCardCount += 1;

      const departure = textOf(card.querySelector(".flight-time__top .flight-start"));
      const arrival = textOf(card.querySelector(".flight-time__top .flight-end"));
      const duration = textOf(card.querySelector(".flight-time__top .flight-to p"));
      const transferText = textOf(card.querySelector(".flight-time__bottom .flight-trans"));
      const routeText = transferText || textOf(card.querySelector(".flight-time__bottom"));
      rows.push({
        flightNo: [...new Set(segmentNumbers)].join("+"),
        listedFareCny,
        ...parseRoute(routeText, segmentNumbers.length),
        cabin: "economy",
        fareProduct: null,
        ...readSchedule(departure, arrival, duration),
      });
    }

    return {
      rows,
      diagnostics: {
        candidateCount: cards.length,
        visibleCardCount: visibleCards.length,
        flightNumberCardCount,
        economyFareCardCount,
        parsedRowCount: rows.length,
      },
    };
  }

  function getShenzhenHeaderLabel(cell) {
    const directText = Array.from(cell?.childNodes ?? [])
      .filter((node) => node?.nodeType === 3)
      .map((node) => String(node.nodeValue ?? "").trim())
      .filter(Boolean)
      .join(" ");
    return (directText || textOf(cell).split(/\r?\n/)[0] || "").replaceAll(/\s+/g, "");
  }

  function collectShenzhenAir(document) {
    const headerRow = document.querySelector?.("#flightTitle tr, .tblRouteListHeader tr");
    const headerCells = Array.from(headerRow?.children ?? headerRow?.querySelectorAll?.("td, th") ?? []);
    const economyColumnIndexes = [];
    for (const [index, cell] of headerCells.entries()) {
      if (index === 0) continue;
      const className = String(cell?.className ?? "");
      if (/\b(?:First|Business|Comfort)Economy\b/i.test(className)) continue;
      const label = getShenzhenHeaderLabel(cell);
      if (label.endsWith("经济舱") && !/舒适|尊享|超级|明珠|高端|优选/.test(label)) {
        economyColumnIndexes.push(index);
      }
    }

    const primaryCards = [...document.querySelectorAll("#flightInfoListDC tr.flightTr")];
    const cards = primaryCards.length > 0
      ? primaryCards
      : [...document.querySelectorAll(".tblRouteList tr.flightTr")];
    const visibleCards = cards.filter(isVisible);
    const rows = [];
    let flightNumberCardCount = 0;
    let economyFareCardCount = 0;

    for (const card of visibleCards) {
      const cells = Array.from(card.children ?? card.querySelectorAll?.("td") ?? []);
      const flightCell = card.querySelector?.("td.flightInfoForm") ?? cells[0];
      if (!flightCell) continue;

      const flightHeader = flightCell.querySelector?.(".F20");
      const detailInfo = flightCell.querySelector?.(".detailInfo");
      const detailFlightNos = ["row1-flightno", "row3-flightno", "row5-flightno"]
        .map((attr) => detailInfo?.getAttribute?.(attr))
        .filter(Boolean);
      const rawFlightText = [textOf(flightHeader ?? flightCell), ...detailFlightNos].join(" ");
      const flightNumbers = [...new Set(
        (rawFlightText.match(/\bZH\s*\d{2,4}\b/gi) ?? [])
          .map((number) => number.replaceAll(/\s+/g, "").toUpperCase()),
      )];
      if (!flightNumbers.length) continue;
      flightNumberCardCount += 1;

      let lowestFare;
      for (const index of economyColumnIndexes) {
        const cell = cells[index];
        if (!isVisible(cell)) continue;
        const notHover = cell.querySelector?.(".F22.notHover");
        const needHover = cell.querySelector?.(".needHover");
        const fareSource = isVisible(notHover)
          ? textOf(notHover)
          : isVisible(needHover)
            ? textOf(needHover)
            : textOf(cell);
        const fareText = extractFareText(fareSource);
        const amount = parseListedFare(fareText);
        if (amount !== null && (!lowestFare || amount < lowestFare.amount)) {
          lowestFare = { fareText, amount };
        }
      }
      if (!lowestFare) continue;
      economyFareCardCount += 1;

      const timeElement = flightCell.querySelector?.(".F22");
      const timeText = textOf(timeElement ?? flightCell);
      const times = [...timeText.matchAll(new RegExp(CLOCK_PATTERN.source, "g"))];
      const departure = times[0]?.[0] ?? detailInfo?.getAttribute?.("row1-starttime") ?? "";
      let arrival = "";
      if (times[1]) {
        const betweenTimes = timeText.slice(times[0].index + times[0][0].length, times[1].index);
        const afterArrival = timeText.slice(times[1].index + times[1][0].length);
        const prefix = betweenTimes.match(ARRIVAL_PREFIX)?.[0] ?? "";
        const suffix = afterArrival.match(ARRIVAL_SUFFIX)?.[0] ?? "";
        arrival = `${prefix} ${times[1][0]} ${suffix}`.trim();
      } else {
        arrival = detailInfo?.getAttribute?.("row3-endtime") || detailInfo?.getAttribute?.("row1-endtime") || "";
      }

      const hasSecondLeg = Boolean(detailInfo?.getAttribute?.("row3-starttime"));
      const duration = detailInfo?.getAttribute?.("row4-during") ||
        (!hasSecondLeg ? (detailInfo?.getAttribute?.("row2-during") || detailInfo?.getAttribute?.("row1-during")) : "") ||
        "";

      const stopImg = flightCell.querySelector?.('img.tipsoTing, img[id^="stopImg"], img[src*="stop.png"]');
      const isStopoverClass = Boolean(
        detailInfo?.classList?.contains?.("stopF") || /\bstopF\b/.test(String(detailInfo?.className ?? "")),
      );
      const row2Info = String(detailInfo?.getAttribute?.("row2-info") ?? "").trim();
      let routeText = "直飞";
      let segmentCount = flightNumbers.length;
      if (flightNumbers.length > 1) {
        routeText = row2Info || "中转";
      } else if (stopImg || isStopoverClass) {
        const stopoverCity = String(stopImg?.getAttribute?.("routename") ?? "").trim() ||
          row2Info.replace(/^(?:经停|中转)[：:]\s*/, "").trim();
        routeText = stopoverCity ? `经停：${stopoverCity}` : "经停";
        segmentCount = 1;
      } else if (/经停|中转/.test(row2Info || textOf(flightCell))) {
        routeText = row2Info || textOf(flightCell);
      }

      const row = parseFlightRow({
        flightNo: flightNumbers.join(" "),
        fareText: lowestFare.fareText,
        routeText,
        segmentCount,
        cabin: "economy",
        departure,
        arrival,
        duration,
      }, "ZH");
      if (row) rows.push(row);
    }

    return {
      rows,
      diagnostics: {
        candidateCount: cards.length,
        visibleCardCount: visibleCards.length,
        flightNumberCardCount,
        economyFareCardCount,
        parsedRowCount: rows.length,
      },
    };
  }

  function collectSpringAir(document) {
    const cards = [...document.querySelectorAll(".flight-row .flight-block")];
    const visibleCards = cards.filter(isVisible);
    const rows = [];
    let flightNumberCardCount = 0;
    let economyFareCardCount = 0;

    for (const card of visibleCards) {
      const segmentNumbers = [...card.querySelectorAll(".f-base-info .f-c-name")]
        .filter(isVisible)
        .flatMap((element) => (textOf(element).match(/\b[A-Z0-9]{2}\s*\d{2,4}\b/gi) ?? []))
        .map((number) => number.replaceAll(/\s+/g, "").toUpperCase());
      const hasSpringFlight = segmentNumbers.some((number) => number.startsWith("9C"));
      if (!hasSpringFlight) continue;
      flightNumberCardCount += 1;

      const priceElement = card.querySelector(".p-info .price");
      const listedFareCny = isVisible(priceElement) ? parseListedFare(textOf(priceElement)) : null;
      if (listedFareCny === null) continue;
      economyFareCardCount += 1;

      const departure = textOf(card.querySelector(".f-ori .f-time"));
      const arrival = textOf(card.querySelector(".f-des .f-time"));
      const rawDuration = textOf(card.querySelector(".f-during .f-time"));
      const duration = /停留|中转/.test(rawDuration) ? "" : rawDuration;
      const routeText = textOf(card.querySelector(".f-during .f-arrow"));
      rows.push({
        flightNo: [...new Set(segmentNumbers)].join("+"),
        listedFareCny,
        ...parseRoute(routeText, segmentNumbers.length),
        cabin: "economy",
        fareProduct: null,
        ...readSchedule(departure, arrival, duration),
      });
    }

    return {
      rows,
      diagnostics: {
        candidateCount: cards.length,
        visibleCardCount: visibleCards.length,
        flightNumberCardCount,
        economyFareCardCount,
        parsedRowCount: rows.length,
      },
    };
  }

  function collectChinaExpressAir(document) {
    const cards = [...document.querySelectorAll(".aviationlis-box")];
    const visibleCards = cards.filter(isVisible);
    const rows = [];
    let flightNumberCardCount = 0;
    let economyFareCardCount = 0;

    for (const card of visibleCards) {
      const flightNoElement = card.querySelector?.(".avas-tl .fs-16 > span.m-l-6") ??
        card.querySelector?.(".avas-tl .fs-16");
      const rawFlightText = textOf(flightNoElement ?? card.querySelector?.(".avas-tl"));
      const flightNumbers = [...new Set(
        (rawFlightText.match(/\bG5\s*(?=[A-Z0-9]*\d)[A-Z0-9]{2,6}\b/gi) ?? [])
          .map((number) => number.replaceAll(/\s+/g, "").toUpperCase()),
      )];
      if (!flightNumbers.length) continue;
      flightNumberCardCount += 1;

      const economyButton = card.querySelector?.(".booking_button_content .booking_button.l-256");
      const priceElement = economyButton?.querySelector?.(".bottomPrice") ?? economyButton;
      const listedFareCny = isVisible(economyButton) && isVisible(priceElement)
        ? parseListedFare(textOf(priceElement))
        : null;
      if (listedFareCny === null) continue;
      economyFareCardCount += 1;

      const departure = textOf(card.querySelector?.(".avas-ttim .w-206 .fs-32"));
      const arrival = textOf(card.querySelector?.(".avas-ttim .w-197 .fs-32"));
      const rawTlong = textOf(card.querySelector?.(".avas-ttim .w-200 .tlong"));
      const duration = /^(?:飞行|总(?:用时|时长|耗时|历时)|历时)/.test(rawTlong) && !/停/.test(rawTlong)
        ? rawTlong
        : "";
      const btcElement = card.querySelector?.(".avas-ttim .w-200 .btc");
      const btcText = textOf(btcElement);
      const flightBlockText = textOf(card.querySelector?.(".flight-block .tc-text"));
      const isConnecting = /通程|联程|中转|转机/.test(btcText) || Boolean(card.querySelector?.(".flight-block"));
      const isStopover = !isConnecting && (/经停/.test(btcText) ||
        Boolean(btcElement?.classList?.contains?.("btc1") || /\bbtc1\b/.test(String(btcElement?.className ?? ""))));

      let routeText = btcText || "直飞";
      let segmentCount = 1;
      if (isConnecting) {
        const segmentLabels = [...new Set(flightBlockText.match(/第[一二三四五]程/g) ?? [])];
        segmentCount = Math.max(2, segmentLabels.length);
        routeText = "中转";
      } else if (isStopover) {
        routeText = /经停/.test(btcText) ? btcText : `经停：${btcText}`;
        segmentCount = 1;
      }

      rows.push({
        flightNo: flightNumbers.join("+"),
        listedFareCny,
        ...parseRoute(routeText, segmentCount),
        cabin: "economy",
        fareProduct: null,
        ...readSchedule(departure, arrival, duration),
      });
    }

    return {
      rows,
      diagnostics: {
        candidateCount: cards.length,
        visibleCardCount: visibleCards.length,
        flightNumberCardCount,
        economyFareCardCount,
        parsedRowCount: rows.length,
      },
    };
  }

  function collectVisibleRows(document, airlineCode, travelDate) {
    if (airlineCode === "CA") return collectAirChinaRows(document);
    if (airlineCode === "CZ") return collectChinaSouthernRows(document);
    if (airlineCode === "MU") return collectChinaEasternAir(document).rows;
    if (airlineCode === "EU") return collectChengduAir(document, travelDate).rows;
    if (airlineCode === "DZ") return collectDonghaiAir(document).rows;
    if (airlineCode === "GS") return collectTianjinAir(document).rows;
    if (airlineCode === "ZH") return collectShenzhenAir(document).rows;
    if (airlineCode === "9C") return collectSpringAir(document).rows;
    if (airlineCode === "G5") return collectChinaExpressAir(document).rows;
    if (airlineCode === "MF") return collectXiamenAir(document).rows;
    if (airlineCode === "HU") return collectHainanAir(document, travelDate).rows;
    if (airlineCode === "GJ") return collectLoongAir(document).rows;
    if (airlineCode === "3U") return collectSichuanAir(document).rows;
    return [];
  }

  function collectVisibleRowsWithDiagnostics(document, airlineCode, travelDate) {
    if (airlineCode === "GJ") return collectLoongAir(document);
    if (airlineCode === "3U") return collectSichuanAir(document);
    if (airlineCode === "MU") return collectChinaEasternAir(document);
    if (airlineCode === "EU") return collectChengduAir(document, travelDate);
    if (airlineCode === "DZ") return collectDonghaiAir(document);
    if (airlineCode === "GS") return collectTianjinAir(document);
    if (airlineCode === "ZH") return collectShenzhenAir(document);
    if (airlineCode === "9C") return collectSpringAir(document);
    if (airlineCode === "G5") return collectChinaExpressAir(document);
    if (airlineCode === "MF") return collectXiamenAir(document);
    if (airlineCode === "HU") return collectHainanAir(document, travelDate);
    const selectors = {
      CA: {
        card: '[class*="style_tableContentWrapper__"] [class*="style_singleFightWrapper__"]',
        fare: '[class*="cabinContent_economy__"] [class*="cabinContent_price__"]',
      },
      CZ: {
        card: ".zls-flight-cell",
        fare: '[data-cabin="3"]',
      },
    }[airlineCode];
    const cards = selectors ? [...document.querySelectorAll(selectors.card)] : [];
    const visibleCards = cards.filter(isVisible);
    const rows = collectVisibleRows(document, airlineCode);

    return {
      rows,
      diagnostics: {
        candidateCount: cards.length,
        visibleCardCount: visibleCards.length,
        flightNumberCardCount: visibleCards.filter((card) =>
          (textOf(card).match(FLIGHT_NUMBER_PATTERN) ?? []).length > 0,
        ).length,
        economyFareCardCount: visibleCards.filter((card) =>
          isVisible(card.querySelector(selectors?.fare)),
        ).length,
        parsedRowCount: rows.length,
      },
    };
  }

  function detectPageIssue(value, { includeNoFlights = true } = {}) {
    const text = String(value ?? "");
    if (/验证码|安全验证|请完成验证|captcha|robot check/i.test(text)) {
      return { reason: "human-verification" };
    }
    if (/访问受限|异常访问|access denied|temporarily blocked/i.test(text)) {
      return { message: "航司页面限制了本次访问，未保存价格" };
    }
    if (/请先登录|登录后查看|login to continue/i.test(text)) {
      return { message: "航司页面要求登录，未保存价格" };
    }
    if (includeNoFlights && /暂无(?:(?:符合条件|可预订)的?)?航班|没有(?:(?:搜索|查询|找)到)?(?:符合条件|可预订)的?航班|未(?:搜索|查询|找)到(?:符合条件|可预订)?的?航班|无航班|当日无该航班|无可销售航班|no flights found/i.test(text)) {
      return { message: "该日期没有可展示的航班" };
    }
    return null;
  }

  root.FlightPriceParser = Object.freeze({
    collectVisibleRows,
    collectVisibleRowsWithDiagnostics,
    detectPageIssue,
    parseFlightRow,
    parseListedFare,
    parseRoute,
  });
})(globalThis);
