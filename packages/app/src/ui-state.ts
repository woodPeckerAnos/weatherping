import type { Rule, RuleState, SourceConfig, SourcePayload, WeatherValues } from "@weatherping/core";
import type { RuntimeLocation } from "./runtime-store.js";

export type OrbState = "standby" | "offline" | "thunderstorm" | "rain-heavy" |
  "rain-light" | "snow" | "windy" | "fog-haze" | "cloudy" | "clear-night" | "clear-day";

/** Deliberately small public contract: no clauses, logs, coordinates or tokens. */
export interface WeatherUiSnapshot {
  readonly configured: boolean;
  readonly locationName?: string;
  readonly timeZone?: string;
  readonly updatedAt?: string;
  readonly stale: boolean;
  readonly sourcePrimary: "hardware" | "cloud" | "none";
  readonly sourceLabel: string;
  readonly condition: {
    readonly orbState: OrbState;
    readonly label: string;
    readonly tempC?: number;
    readonly clearingHold?: boolean;
  };
  readonly activeRules: readonly {
    readonly id: string;
    readonly name: string;
    readonly enabled: boolean;
    readonly status: string;
  }[];
}

export interface UiSourceSnapshot {
  readonly config: SourceConfig;
  readonly payload?: SourcePayload;
}

export interface WeatherUiProjectionInput {
  readonly location: RuntimeLocation | null;
  readonly rules: readonly Rule[];
  readonly ruleStates: Readonly<Record<string, RuleState>>;
  readonly sources: readonly UiSourceSnapshot[];
  readonly now: Date;
}

function fresh(source: UiSourceSnapshot, now: Date): source is UiSourceSnapshot & { payload: SourcePayload } {
  return source.config.enabled && source.payload !== undefined &&
    now.getTime() - source.payload.at.getTime() <= source.config.staleAfterMinutes * 60_000;
}

function latestPayload(sources: readonly UiSourceSnapshot[], now: Date): SourcePayload | undefined {
  return sources.filter((source) => fresh(source, now))
    .sort((a, b) => a.config.priority - b.config.priority)[0]?.payload;
}

function mergedValues(cloud: SourcePayload | undefined, hardware: SourcePayload | undefined): WeatherValues {
  // A fresh home-rain observation owns precipitation and wind. The cloud fills
  // temperature, sky cover and daylight without overriding those local values.
  const merged: WeatherValues = { ...cloud?.values };
  if (hardware?.values?.is_precipitating !== undefined || hardware?.values?.precipitation_rate !== undefined) {
    delete merged.is_precipitating;
    delete merged.precipitation_rate;
    const locallyWet = hardware.values?.is_precipitating === 1 || (hardware.values?.precipitation_rate ?? 0) > 0;
    if (!locallyWet && merged.weather_code !== undefined && [71, 73, 75, 77, 85, 86, 95, 96, 99].includes(merged.weather_code)) {
      delete merged.weather_code;
    }
  }
  if (hardware?.values?.wind_speed !== undefined) delete merged.wind_speed;
  return { ...merged, ...hardware?.values };
}

const LABELS: Record<OrbState, string> = {
  standby: "待配置",
  offline: "数据已过期",
  thunderstorm: "雷阵雨",
  "rain-heavy": "大雨",
  "rain-light": "小雨",
  snow: "降雪",
  windy: "大风",
  "fog-haze": "雾霾",
  cloudy: "多云",
  "clear-night": "晴夜",
  "clear-day": "晴朗"
};

/** Manifest order is intentional; do not rearrange these weather branches. */
export function orbStateFromValues(values: WeatherValues): OrbState {
  const code = values.weather_code;
  const precipitating = values.is_precipitating === 1 || (values.precipitation_rate ?? 0) > 0;
  if (code !== undefined && [95, 96, 99].includes(code)) return "thunderstorm";
  if ((values.precipitation_rate ?? 0) >= 4) return "rain-heavy";
  if (precipitating) return "rain-light";
  if (code !== undefined && [71, 73, 75, 77, 85, 86].includes(code)) return "snow";
  if ((values.wind_speed ?? 0) >= 8 && !precipitating) return "windy";
  if ((code !== undefined && [45, 48].includes(code)) ||
      (values.visibility !== undefined && values.visibility < 2)) return "fog-haze";
  if ((values.cloud_cover ?? 0) >= 40) return "cloudy";
  if (values.is_day === 0) return "clear-night";
  return "clear-day";
}

function clearingHold(
  hardware: SourcePayload | undefined,
  rules: readonly Rule[],
  now: Date
): boolean {
  const drySince = hardware?.observationMeta?.drySince;
  if (!drySince) return false;
  return rules.some((rule) => rule.enabled && (rule.clearHoldMinutes ?? 0) > 0 &&
    now.getTime() < drySince.getTime() + rule.clearHoldMinutes! * 60_000);
}

export function createWeatherUiSnapshot(input: WeatherUiProjectionInput): WeatherUiSnapshot {
  const { location, rules, ruleStates, sources, now } = input;
  const hardware = latestPayload(sources.filter((source) => source.config.id === "home-rain" && source.config.kind === "device"), now);
  const cloud = latestPayload(sources.filter((source) => source.config.kind === "api"), now);
  const freshest = sources.filter((source) => fresh(source, now))
    .map((source) => source.payload!).sort((a, b) => b.at.getTime() - a.at.getTime())[0];
  const standby = !location || rules.length === 0;
  // Stale means the daemon itself has no usable observation: every source is
  // past its own staleAfterMinutes, which is when rule evaluation degrades.
  // A `pollSeconds * 3` age limit would flag normal cached operation as
  // offline, because sources are reused for staleAfterMinutes and the idle
  // scheduler polls less often than pollSeconds.
  const stale = !standby && freshest === undefined;
  const hold = clearingHold(hardware, rules, now);
  const orbState = standby ? "standby" : stale ? "offline" : orbStateFromValues(mergedValues(cloud, hardware));
  const tempC = cloud?.values?.temperature ?? hardware?.values?.temperature;
  return {
    configured: location !== null,
    ...(location?.name ? { locationName: location.name } : {}),
    ...(location ? { timeZone: location.timeZone } : {}),
    ...(freshest ? { updatedAt: freshest.at.toISOString() } : {}),
    stale,
    sourcePrimary: hardware ? "hardware" : cloud ? "cloud" : "none",
    sourceLabel: hardware ? "本地实时" : cloud ? "云端实时" : "暂无数据",
    condition: {
      orbState,
      label: standby ? LABELS.standby : stale ? LABELS.offline : hold ? "转干确认中" : LABELS[orbState],
      ...(tempC !== undefined ? { tempC } : {}),
      ...(hold ? { clearingHold: true } : {})
    },
    activeRules: rules.map((rule) => ({
      id: rule.id,
      name: rule.name,
      enabled: rule.enabled,
      status: ruleStates[rule.id]?.phase ?? "idle"
    }))
  };
}

/** Client-side connection guard; standby intentionally wins over disconnect. */
export function resolveOrbState(snapshot: WeatherUiSnapshot, sseConnected: boolean): OrbState {
  if (!snapshot.configured || snapshot.activeRules.length === 0) return "standby";
  if (!sseConnected || snapshot.stale) return "offline";
  return snapshot.condition.orbState;
}
