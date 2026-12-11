<template>
  <div class="city-picker-control">
    <el-popover
      v-model:visible="popoverVisible"
      trigger="click"
      placement="bottom-start"
      :width="popoverWidth"
      :show-arrow="false"
      :disabled="!active"
      popper-class="city-picker-popper"
    >
      <template #reference>
        <button
          ref="triggerRef"
          type="button"
          class="city-picker-trigger"
          :class="{ 'has-value': selectedCity }"
          :disabled="!active"
          :aria-label="`${label}，${selectedCity?.name ?? placeholder}`"
          aria-haspopup="dialog"
          :aria-expanded="popoverVisible"
        >
          <span class="city-picker-value">{{ selectedCity?.name ?? placeholder }}</span>
          <span class="city-picker-caret" aria-hidden="true"></span>
        </button>
      </template>

      <div
        class="city-picker-panel"
        role="dialog"
        :aria-label="`选择${label}城市`"
        @keydown.esc.stop.prevent="closePicker"
      >
        <el-input
          v-model="query"
          class="city-picker-search"
          clearable
          placeholder="搜索城市或拼音"
          aria-label="搜索城市或拼音"
        />

        <div v-if="!hasSearchQuery" class="city-picker-tabs" role="group" aria-label="按拼音首字母筛选城市">
          <button
            v-for="group in CITY_PICKER_GROUPS"
            :key="group.id"
            type="button"
            class="city-picker-tab"
            :aria-pressed="activeGroup === group.id"
            @click="activeGroup = group.id"
          >
            {{ group.label }}
          </button>
        </div>

        <div v-if="visibleCities.length" class="city-picker-results" role="group" aria-label="城市选项">
          <button
            v-for="city in visibleCities"
            :key="city.id"
            type="button"
            class="city-picker-option"
            :aria-pressed="modelValue === city.id"
            @click="selectCity(city)"
          >
            {{ city.name }}
          </button>
        </div>
        <p v-else class="city-picker-empty">没有找到匹配的城市</p>
      </div>
    </el-popover>

    <button
      v-if="modelValue && active"
      type="button"
      class="city-picker-clear"
      :aria-label="`清除${label}`"
      @click="clearCity"
    >
      <span aria-hidden="true"></span>
    </button>
  </div>
</template>

<script setup>
import { computed, nextTick, ref, watch } from "vue";
import { CITY_PICKER_GROUPS, getCitiesForPicker } from "../city-picker-model.js";

const props = defineProps({
  active: { type: Boolean, default: true },
  cities: { type: Array, default: () => [] },
  label: { type: String, required: true },
  modelValue: { type: String, default: "" },
  placeholder: { type: String, default: "选择城市" },
});

const emit = defineEmits(["update:modelValue"]);
const triggerRef = ref();
const popoverVisible = ref(false);
const activeGroup = ref("hot");
const query = ref("");
const popoverWidth = "min(560px, calc(100vw - 48px))";

const selectedCity = computed(() => props.cities.find((city) => city.id === props.modelValue));
const hasSearchQuery = computed(() => Boolean(query.value.trim()));
const visibleCities = computed(() =>
  getCitiesForPicker(props.cities, { groupId: activeGroup.value, query: query.value }),
);

watch(popoverVisible, (visible) => {
  if (!visible) {
    query.value = "";
    activeGroup.value = "hot";
  }
});

watch(() => props.active, (active) => {
  if (!active) {
    popoverVisible.value = false;
  }
});

function focusTrigger() {
  nextTick(() => triggerRef.value?.focus());
}

function selectCity(city) {
  emit("update:modelValue", city.id);
  popoverVisible.value = false;
  focusTrigger();
}

function clearCity() {
  emit("update:modelValue", "");
  popoverVisible.value = false;
  focusTrigger();
}

function closePicker() {
  popoverVisible.value = false;
  focusTrigger();
}
</script>
