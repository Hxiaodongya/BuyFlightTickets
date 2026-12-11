export const CITY_PICKER_GROUPS = Object.freeze([
  { id: "hot", label: "热门" },
  { id: "ABCDE", label: "ABCDE", initials: "abcde" },
  { id: "FGHIJ", label: "FGHIJ", initials: "fghij" },
  { id: "KLMNO", label: "KLMNO", initials: "klmno" },
  { id: "PQRST", label: "PQRST", initials: "pqrst" },
  { id: "UVWXYZ", label: "UVWXYZ", initials: "uvwxyz" },
]);

const HOT_CITY_NAMES = [
  "北京", "长春", "成都", "重庆", "长沙",
  "大连", "广州", "哈尔滨", "海口", "杭州",
  "昆明", "宁波", "南京", "青岛", "上海",
  "沈阳", "三亚", "深圳", "太原", "武汉",
  "乌鲁木齐", "西安", "厦门", "郑州",
];

export function getCitiesForPicker(cities, { groupId = "hot", query = "" } = {}) {
  const normalizedQuery = String(query).trim().toLowerCase();
  const sortedCities = [...cities].sort((first, second) => first.pinyin.localeCompare(second.pinyin));

  if (normalizedQuery) {
    return sortedCities.filter((city) =>
      city.name.includes(normalizedQuery) || city.pinyin.includes(normalizedQuery),
    );
  }

  if (groupId === "hot") {
    const citiesByName = new Map(cities.map((city) => [city.name, city]));
    return HOT_CITY_NAMES.map((name) => citiesByName.get(name)).filter(Boolean);
  }

  const group = CITY_PICKER_GROUPS.find((item) => item.id === groupId);
  if (!group?.initials) {
    return [];
  }

  return sortedCities.filter((city) => group.initials.includes(city.pinyin[0].toLowerCase()));
}
