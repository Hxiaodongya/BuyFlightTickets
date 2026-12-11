import assert from "node:assert/strict";
import test from "node:test";
import { listCities } from "../src/shared/cities.js";
import { getCitiesForPicker } from "../src/dashboard/city-picker-model.js";

const cities = listCities();

test("shows popular cities in the airline picker order", () => {
  assert.deepEqual(
    getCitiesForPicker(cities, { groupId: "hot" }).map((city) => city.name),
    [
      "北京", "长春", "成都", "重庆", "长沙",
      "大连", "广州", "哈尔滨", "海口", "杭州",
      "昆明", "宁波", "南京", "青岛", "上海",
      "沈阳", "三亚", "深圳", "太原", "武汉",
      "乌鲁木齐", "西安", "厦门", "郑州",
    ],
  );
});

test("filters cities by pinyin initial ranges", () => {
  const selected = ["ABCDE", "FGHIJ", "KLMNO", "PQRST", "UVWXYZ"].map((groupId) =>
    getCitiesForPicker(cities, { groupId }),
  );

  assert.ok(selected[0].some((city) => city.name === "北京"));
  assert.ok(selected[0].some((city) => city.name === "成都"));
  assert.ok(selected[1].some((city) => city.name === "哈尔滨"));
  assert.ok(selected[2].some((city) => city.name === "南京"));
  assert.ok(selected[3].some((city) => city.name === "上海"));
  assert.ok(selected[4].some((city) => city.name === "乌鲁木齐"));
  assert.ok(selected.every((groupCities) => groupCities.length > 0));
});

test("searches every city by Chinese name or pinyin regardless of active group", () => {
  assert.deepEqual(
    getCitiesForPicker(cities, { groupId: "ABCDE", query: "wulumuqi" }).map((city) => city.name),
    ["乌鲁木齐"],
  );
  assert.deepEqual(
    getCitiesForPicker(cities, { groupId: "UVWXYZ", query: "上海" }).map((city) => city.name),
    ["上海"],
  );
});
