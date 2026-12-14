import { findCityByAirportCode, getCityById } from "../shared/cities.js";
import { isValidDate } from "../shared/domain.js";

const sichuanAirHome = "https://www.sichuanair.com";
const sichuanAirBooking = "https://flights.sichuanair.com";
const chengduAirHome = "https://www.cdal.com.cn/stdair/homepage";
const chengduAirResults = "https://www.cdal.com.cn/stdair/searchResults/searchResultsOnewayTSDF";
const tianjinAirResults = "https://www.tianjin-air.com/flights/results";
const shenzhenAirResults = "https://www.shenzhenair.com/szair_B2C/flightsearch.action";
const chinaExpressResults = "https://www.chinaexpressair.com/b2cweb/flightQuery";
const airportRoutePattern = /^[A-Z]{3}-[A-Z]{3}$/;

function getRouteCities(plan) {
  const origin = getCityById(plan.originCityId);
  const destination = getCityById(plan.destinationCityId);
  if (!origin || !destination) {
    throw new Error("无法识别查询计划的出发或到达城市");
  }
  return { origin, destination };
}

function getCityAirports(city) {
  const codes = city.airportCodes.filter((code) => findCityByAirportCode(code)?.id === city.id);
  return codes.join("-") || city.cityCode;
}

function getCitySearchLocation(city) {
  return {
    routeCode: city.cityCode,
    cityCode: city.cityCode,
    airportRange: getCityAirports(city),
    cityName: city.name,
  };
}

function getQuoteSearchLocation(cityId, legacyCode) {
  const city = getCityById(cityId);
  if (city) return getCitySearchLocation(city);

  const code = String(legacyCode ?? "").trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(code)) return null;

  const matchingCity = findCityByAirportCode(code);
  if (matchingCity?.cityCode === code && !matchingCity.airportCodes.includes(code)) {
    return getCitySearchLocation(matchingCity);
  }

  return {
    routeCode: code,
    cityCode: matchingCity?.cityCode ?? code,
    airportRange: code,
    cityName: matchingCity?.name,
  };
}

function createAirlineAdapter(buildRouteSearchUrl) {
  return Object.freeze({
    buildRouteSearchUrl,
    buildSearchUrl({ plan, travelDate }) {
      const { origin, destination } = getRouteCities(plan);
      return buildRouteSearchUrl({
        origin: getCitySearchLocation(origin),
        destination: getCitySearchLocation(destination),
        travelDate,
      });
    },
  });
}

function airportRoutes(origin, destination) {
  return origin.airportRange.split("-").flatMap((from) =>
    destination.airportRange.split("-").filter((to) => from !== to).map((to) => `${from}-${to}`),
  );
}

function buildSichuanAirSearchUrl(route, travelDate) {
  if (!airportRoutePattern.test(route) || !isValidDate(travelDate)) return null;
  const [from, to] = route.split("-");
  const url = new URL(sichuanAirHome);
  url.search = new URLSearchParams({
    flightTrackerFrom: from,
    flightTrackerTo: to,
    flightTrackerDate: travelDate,
  }).toString();
  return url.href;
}

function buildChinaEasternSearchUrl({ origin, destination, travelDate }) {
  if (!isValidDate(travelDate)) return null;
  const airportList = (location) => location.airportRange.replaceAll("-", ",");
  if (![origin, destination].every((location) => /^[A-Z]{3}(?:-[A-Z]{3})*$/.test(location.airportRange))) {
    return null;
  }
  const route = `${airportList(origin)}-${airportList(destination)}`;
  return `https://www.ceair.com/zh/cny/shopping/oneway/${route}/${travelDate}`;
}

function buildChengduAirSearchUrl({ origin, destination, travelDate }) {
  if (!isValidDate(travelDate) || ![origin.cityCode, destination.cityCode].every((code) => /^[A-Z]{3}$/.test(code))) {
    return null;
  }
  if (origin.cityCode === destination.cityCode) return null;

  const url = new URL(chengduAirHome);
  url.search = new URLSearchParams({
    flightTrackerFrom: origin.cityCode,
    flightTrackerTo: destination.cityCode,
    flightTrackerDate: travelDate,
  }).toString();
  return url.href;
}

export function buildChengduAirResultUrl(searchUrl) {
  const url = new URL(searchUrl);
  const from = url.searchParams.get("flightTrackerFrom");
  const to = url.searchParams.get("flightTrackerTo");
  const travelDate = url.searchParams.get("flightTrackerDate");
  if (
    url.origin !== "https://www.cdal.com.cn" || url.pathname !== "/stdair/homepage" ||
    !/^[A-Z]{3}$/.test(from ?? "") || !/^[A-Z]{3}$/.test(to ?? "") || from === to ||
    !isValidDate(travelDate)
  ) {
    throw new Error("成都航空缺少有效的航线或出行日期");
  }
  return chengduAirResults;
}

export function buildSichuanAirResultUrl(searchUrl) {
  const url = new URL(searchUrl);
  const route = `${url.searchParams.get("flightTrackerFrom")}-${url.searchParams.get("flightTrackerTo")}`;
  if (url.origin !== sichuanAirHome || !airportRoutePattern.test(route)) {
    throw new Error("四川航空缺少有效的机场航线");
  }
  return `${sichuanAirBooking}/3uair/ibe/ticket/${route.toLowerCase()}.html`;
}

function getSichuanAirSearchRoutes({ plan }) {
  const { origin, destination } = getRouteCities(plan);
  return airportRoutes(getCitySearchLocation(origin), getCitySearchLocation(destination));
}

function getSichuanAirSourceRoute(sourceUrl) {
  try {
    const url = new URL(sourceUrl);
    if (url.origin !== sichuanAirBooking) return null;
    return url.pathname.match(/^\/3uair\/ibe\/ticket\/([a-z]{3}-[a-z]{3})\.html$/i)?.[1].toUpperCase() ?? null;
  } catch {
    return null;
  }
}

function buildTianjinAirSearchUrl(route, travelDate) {
  if (!airportRoutePattern.test(route) || !isValidDate(travelDate)) return null;
  const compactDate = travelDate.slice(2).replaceAll("-", "");
  return `${tianjinAirResults}/${route}-${compactDate}-100-0`;
}

function getTianjinAirSearchRoutes({ plan }) {
  const { origin, destination } = getRouteCities(plan);
  return airportRoutes(getCitySearchLocation(origin), getCitySearchLocation(destination));
}

function getTianjinAirSourceRoute(sourceUrl) {
  try {
    const url = new URL(sourceUrl);
    if (url.origin !== "https://www.tianjin-air.com") return null;
    return url.pathname.match(/^\/flights\/results\/([a-z]{3}-[a-z]{3})-\d{6}-100-0$/i)?.[1].toUpperCase() ?? null;
  } catch {
    return null;
  }
}

function buildShenzhenAirSearchUrl(route, travelDate) {
  if (!airportRoutePattern.test(route) || !isValidDate(travelDate)) return null;
  const [orgCityCode, dstCityCode] = route.split("-");
  const url = new URL(shenzhenAirResults);
  url.search = new URLSearchParams({
    orgCityCode,
    dstCityCode,
    orgDate: travelDate,
    hcType: "DC",
  }).toString();
  return url.href;
}

function getShenzhenAirSearchRoutes({ plan }) {
  const { origin, destination } = getRouteCities(plan);
  return airportRoutes(getCitySearchLocation(origin), getCitySearchLocation(destination));
}

function getShenzhenAirSourceRoute(sourceUrl) {
  try {
    const url = new URL(sourceUrl);
    if (url.origin !== "https://www.shenzhenair.com" || url.pathname !== "/szair_B2C/flightsearch.action") {
      return null;
    }
    const from = String(url.searchParams.get("orgCityCode") ?? "").trim().toUpperCase();
    const to = String(url.searchParams.get("dstCityCode") ?? "").trim().toUpperCase();
    const route = `${from}-${to}`;
    return airportRoutePattern.test(route) ? route : null;
  } catch {
    return null;
  }
}

function buildChinaExpressSearchUrl(route, travelDate, originName, destinationName) {
  if (!airportRoutePattern.test(route) || !isValidDate(travelDate)) return null;
  const [cityBegin, cityEnd] = route.split("-");
  const url = new URL(chinaExpressResults);
  url.search = new URLSearchParams({
    from: "home",
    singleOrNot: "1",
    cityBeginName: originName || findCityByAirportCode(cityBegin)?.name || cityBegin,
    trainBegin: "undefined",
    cityBegin,
    cityEndName: destinationName || findCityByAirportCode(cityEnd)?.name || cityEnd,
    trainEnd: "undefined",
    cityEnd,
    leaveDate: travelDate,
    adultCount: "1",
    childCount: "0",
    babyCount: "0",
    gmCount: "0",
    jcCount: "0",
    gpCount: "0",
  }).toString();
  return url.href;
}

function getChinaExpressSearchRoutes({ plan }) {
  const { origin, destination } = getRouteCities(plan);
  return airportRoutes(getCitySearchLocation(origin), getCitySearchLocation(destination));
}

function getChinaExpressSourceRoute(sourceUrl) {
  try {
    const url = new URL(sourceUrl);
    if (url.origin !== "https://www.chinaexpressair.com" || url.pathname !== "/b2cweb/flightQuery") {
      return null;
    }
    const from = String(url.searchParams.get("cityBegin") ?? "").trim().toUpperCase();
    const to = String(url.searchParams.get("cityEnd") ?? "").trim().toUpperCase();
    const route = `${from}-${to}`;
    return airportRoutePattern.test(route) ? route : null;
  } catch {
    return null;
  }
}

function buildSpringAirSearchUrl({ origin, destination, travelDate }) {
  if (!isValidDate(travelDate) || ![origin.cityCode, destination.cityCode].every((code) => /^[A-Z]{3}$/.test(code))) {
    return null;
  }
  if (origin.cityCode === destination.cityCode) return null;

  const url = new URL(`https://flights.ch.com/${origin.cityCode}-${destination.cityCode}.html`);
  const params = new URLSearchParams();
  if (origin.cityName) params.set("Departure", origin.cityName);
  if (destination.cityName) params.set("Arrival", destination.cityName);
  params.set("FDate", travelDate);
  params.set("DepartCityCode", "");
  params.set("ArriveCityCode", "");
  params.set("IsSearchDepAirport", "false");
  params.set("IsSearchArrAirport", "false");
  params.set("isOnlyZf", "false");
  params.set("ANum", "1");
  params.set("CNum", "0");
  params.set("INum", "0");
  params.set("IfRet", "false");
  params.set("SType", "01");
  params.set("MType", "0");
  params.set("IsNew", "1");
  url.search = params.toString();
  return url.href;
}

export const airlineAdapters = Object.freeze({
  CA: createAirlineAdapter(({ origin, destination, travelDate }) => {
    const route = `${origin.routeCode.toLowerCase()}-${destination.routeCode.toLowerCase()}`;
    return `https://www.airchina.com.cn/flight/oneway/${route}/${travelDate}`;
  }),
  CZ: createAirlineAdapter(({ origin, destination, travelDate }) => {
    const url = new URL("https://b2c.csair.com/B2C40/newTrips/static/main/page/booking/index.html");
    url.search = new URLSearchParams({
      t: "S",
      c1: origin.cityCode,
      c2: destination.cityCode,
      d1: travelDate,
      at: "1",
      ct: "0",
      it: "0",
      b1: origin.airportRange,
      b2: destination.airportRange,
      orderChannel: "JPSS-YDXC",
    }).toString();
    return url.href;
  }),
  MU: createAirlineAdapter(buildChinaEasternSearchUrl),
  EU: createAirlineAdapter(buildChengduAirSearchUrl),
  MF: createAirlineAdapter(({ origin, destination, travelDate }) => {
    const url = new URL("https://www.xiamenair.com/zh-cn/nticket.html");
    url.search = new URLSearchParams({
      tripType: "OW",
      "orgCodeArr[0]": origin.cityCode,
      "dstCodeArr[0]": destination.cityCode,
      "orgDateArr[0]": travelDate,
      dstDate: "",
      isInter: "false",
      adtNum: "1",
      chdNum: "0",
      infNum: "0",
      JFCabinFirst: "false",
      acntCd: "",
      mode: "Money",
      partner: "false",
      jcgm: "false",
      paxType: "",
      isPet: "false",
      petType: "noseat",
    }).toString();
    return url.href;
  }),
  HU: createAirlineAdapter(({ origin, destination, travelDate }) => {
    const url = new URL("https://www.hnair.com/");
    url.search = new URLSearchParams({
      flightTrackerFrom: origin.cityCode,
      flightTrackerTo: destination.cityCode,
      flightTrackerDate: travelDate,
    }).toString();
    return url.href;
  }),
  DZ: createAirlineAdapter(({ origin, destination, travelDate }) => {
    if (!origin.cityName || !destination.cityName) return null;
    const url = new URL("https://www.donghaiair.cn/html/booking-manage/choose-flight-two.html");
    url.search = new URLSearchParams({
      flightType: "1",
      orgCode: origin.routeCode,
      destCode: destination.routeCode,
      starCity: origin.cityName,
      arrviceCity: destination.cityName,
      departureDateStr: travelDate,
      adult: "1",
      child: "0",
      infant: "0",
      airCode: "DZ",
      direct: "true",
      noneStop: "true",
    }).toString();
    return url.href;
  }),
  GJ: createAirlineAdapter(({ origin, destination, travelDate }) => {
    const url = new URL("https://www.loongair.cn/#/web/home");
    url.search = new URLSearchParams({
      flightTrackerFrom: origin.routeCode,
      flightTrackerTo: destination.routeCode,
      flightTrackerDate: travelDate,
    }).toString();
    return url.href;
  }),
  "3U": Object.freeze({
    buildSearchRoutes: getSichuanAirSearchRoutes,
    buildSearchUrl({ plan, travelDate, airportRoute }) {
      return buildSichuanAirSearchUrl(airportRoute ?? getSichuanAirSearchRoutes({ plan })[0], travelDate);
    },
    buildRouteSearchUrl({ origin, destination, travelDate, sourceUrl }) {
      const routes = airportRoutes(origin, destination);
      const sourceRoute = getSichuanAirSourceRoute(sourceUrl);
      return buildSichuanAirSearchUrl(routes.includes(sourceRoute) ? sourceRoute : routes[0], travelDate);
    },
  }),
  GS: Object.freeze({
    buildSearchRoutes: getTianjinAirSearchRoutes,
    buildSearchUrl({ plan, travelDate, airportRoute }) {
      return buildTianjinAirSearchUrl(airportRoute ?? getTianjinAirSearchRoutes({ plan })[0], travelDate);
    },
    buildRouteSearchUrl({ origin, destination, travelDate, sourceUrl }) {
      const routes = airportRoutes(origin, destination);
      const sourceRoute = getTianjinAirSourceRoute(sourceUrl);
      return buildTianjinAirSearchUrl(routes.includes(sourceRoute) ? sourceRoute : routes[0], travelDate);
    },
  }),
  ZH: Object.freeze({
    buildSearchRoutes: getShenzhenAirSearchRoutes,
    buildSearchUrl({ plan, travelDate, airportRoute }) {
      return buildShenzhenAirSearchUrl(airportRoute ?? getShenzhenAirSearchRoutes({ plan })[0], travelDate);
    },
    buildRouteSearchUrl({ origin, destination, travelDate, sourceUrl }) {
      const routes = airportRoutes(origin, destination);
      const sourceRoute = getShenzhenAirSourceRoute(sourceUrl);
      return buildShenzhenAirSearchUrl(routes.includes(sourceRoute) ? sourceRoute : routes[0], travelDate);
    },
  }),
  "9C": createAirlineAdapter(buildSpringAirSearchUrl),
  G5: Object.freeze({
    buildSearchRoutes: getChinaExpressSearchRoutes,
    buildSearchUrl({ plan, travelDate, airportRoute }) {
      const { origin, destination } = getRouteCities(plan);
      const route = airportRoute ?? airportRoutes(getCitySearchLocation(origin), getCitySearchLocation(destination))[0];
      return buildChinaExpressSearchUrl(route, travelDate, origin.name, destination.name);
    },
    buildRouteSearchUrl({ origin, destination, travelDate, sourceUrl }) {
      const routes = airportRoutes(origin, destination);
      const sourceRoute = getChinaExpressSourceRoute(sourceUrl);
      return buildChinaExpressSearchUrl(
        routes.includes(sourceRoute) ? sourceRoute : routes[0],
        travelDate,
        origin.cityName,
        destination.cityName,
      );
    },
  }),
});

export function buildQuoteSearchUrl(quote) {
  const { airlineCode, travelDate, sourceUrl } = quote;
  if (!Object.hasOwn(airlineAdapters, airlineCode) || !isValidDate(travelDate)) {
    return null;
  }

  const origin = getQuoteSearchLocation(quote.originCityId, quote.originCode);
  const destination = getQuoteSearchLocation(quote.destinationCityId, quote.destinationCode);
  if (!origin || !destination || origin.routeCode === destination.routeCode) {
    return null;
  }

  return airlineAdapters[airlineCode].buildRouteSearchUrl({ origin, destination, travelDate, sourceUrl });
}
