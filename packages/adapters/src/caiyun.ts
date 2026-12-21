import { dateFromEpoch, parseSourcePayload } from "@weatherping/core";
import type { Alert, SourceConfig, SourcePayload, SourceRequest, TimelineSample, WeatherSource, WeatherValues } from "@weatherping/core";
import { fetchJson } from "./http.js";
import type { FetchImplementation } from "./http.js";

const ALERT_TYPES: Readonly<Record<string, string>> = {
  "01": "台风", "02": "暴雨", "03": "暴雪", "04": "寒潮", "05": "大风", "06": "沙尘暴",
  "07": "高温", "08": "干旱", "09": "雷电", "10": "冰雹", "11": "霜冻", "12": "大雾",
  "13": "霾", "14": "道路结冰", "15": "森林火险", "16": "雷雨大风", "17": "春季沙尘趋势", "18": "沙尘"
};

const SKYCON_WMO: Readonly<Record<string, number>> = {
  CLEAR_DAY: 0, CLEAR_NIGHT: 0, PARTLY_CLOUDY_DAY: 2, PARTLY_CLOUDY_NIGHT: 2, CLOUDY: 3,
  LIGHT_HAZE: 45, MODERATE_HAZE: 45, HEAVY_HAZE: 45, FOG: 45,
  LIGHT_RAIN: 61, MODERATE_RAIN: 63, HEAVY_RAIN: 65, STORM_RAIN: 95,
  LIGHT_SNOW: 71, MODERATE_SNOW: 73, HEAVY_SNOW: 75, STORM_SNOW: 75,
  DUST: 45, SAND: 45, WIND: 0
};

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function number(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function put(values: WeatherValues, key: keyof WeatherValues, raw: unknown, scale = 1): void {
  const value = number(raw);
  if (value !== undefined) values[key] = Math.round(value * scale * 1e9) / 1e9;
}

/** Parse metric:v2 only; other units have incompatible radar intensity semantics. */
export function parseCaiyunResponse(input: unknown, config: SourceConfig, now: Date): SourcePayload {
  const root = record(input);
  if (root.status === "failed") throw new Error(`caiyun: ${String(root.error ?? "upstream failure")}`);
  if (root.unit !== "metric:v2") throw new Error("caiyun response must use unit=metric:v2");
  const result = record(root.result);
  const realtime = record(result.realtime);
  const precipitation = record(record(realtime.precipitation).local);
  const wind = record(realtime.wind);
  const air = record(realtime.air_quality);
  const aqi = record(air.aqi);
  const ultraviolet = record(record(realtime.life_index).ultraviolet);
  const values: WeatherValues = {};
  put(values, "temperature", realtime.temperature);
  put(values, "apparent_temperature", realtime.apparent_temperature);
  put(values, "humidity", realtime.humidity, 100);
  put(values, "cloud_cover", realtime.cloudrate, 100);
  put(values, "precipitation_rate", precipitation.intensity);
  put(values, "wind_speed", wind.speed, 1 / 3.6);
  put(values, "wind_direction", wind.direction);
  put(values, "pressure", realtime.pressure, 0.01);
  put(values, "visibility", realtime.visibility);
  put(values, "uv_index", ultraviolet.index);
  put(values, "pm2_5", air.pm25);
  put(values, "pm10", air.pm10);
  put(values, "o3", air.o3);
  put(values, "no2", air.no2);
  put(values, "so2", air.so2);
  put(values, "co", air.co, 1000);
  put(values, "aqi_cn", aqi.chn);
  put(values, "aqi_us", aqi.usa);
  if (typeof realtime.skycon === "string") put(values, "weather_code", SKYCON_WMO[realtime.skycon]);

  const serverSeconds = number(root.server_time) ?? Math.floor(now.getTime() / 1000);
  const anchor = dateFromEpoch(serverSeconds * 1000);
  const minutely = record(result.minutely);
  const rates = Array.isArray(minutely.precipitation_2h) ? minutely.precipitation_2h : [];
  const samples: TimelineSample[] = rates.flatMap((rate, index) => typeof rate !== "number" ? [] : [{
    start: dateFromEpoch(anchor.getTime() + index * 60_000),
    end: dateFromEpoch(anchor.getTime() + (index + 1) * 60_000),
    values: { precipitation_rate: rate }
  }]);
  const probabilities = Array.isArray(minutely.probability) ? minutely.probability : [];
  probabilities.forEach((probability, index) => {
    if (typeof probability !== "number") return;
    samples.push({
      start: dateFromEpoch(anchor.getTime() + index * 30 * 60_000),
      end: dateFromEpoch(anchor.getTime() + (index + 1) * 30 * 60_000),
      values: { precipitation_probability: probability }
    });
  });
  const alertContent = record(result.alert).content;
  const alerts: Alert[] = Array.isArray(alertContent)
    ? alertContent.flatMap((entry: unknown, index: number): Alert[] => {
        const alert = record(entry);
        const code = typeof alert.code === "string" ? alert.code : "";
        const level = Number(code.slice(2));
        if (!/^\d{4}$/.test(code) || level < 1 || level > 4) return [];
        return [{
          id: typeof alert.alertId === "string" ? alert.alertId : `caiyun-${index}-${code}`,
          type: ALERT_TYPES[code.slice(0, 2)] ?? code.slice(0, 2),
          level: level as 1 | 2 | 3 | 4,
          ...(typeof alert.title === "string" ? { title: alert.title } : {}),
          ...(typeof alert.description === "string" ? { description: alert.description } : {}),
          source: config.id,
          ...(number(alert.pubtimestamp) !== undefined ? { start: dateFromEpoch(number(alert.pubtimestamp)! * 1000) } : {})
        }];
      })
    : [];
  return parseSourcePayload({
    contractVersion: 1,
    sourceId: config.id,
    kind: "api",
    at: anchor,
    stepMinutes: 1,
    values,
    samples,
    alerts
  }, { sourceId: config.id, kind: "api", allowEmpty: true }).payload;
}

export class CaiyunSource implements WeatherSource {
  readonly config: SourceConfig;
  private latest?: SourcePayload;

  constructor(config: SourceConfig, private readonly token: string, private readonly fetcher: FetchImplementation = fetch) {
    this.config = config;
  }

  peek(): SourcePayload | undefined { return this.latest; }

  async fetch(request: SourceRequest): Promise<SourcePayload> {
    if (!this.token) throw new Error(`${this.config.id}: API token is not configured`);
    const base = typeof this.config.options?.baseUrl === "string" ? this.config.options.baseUrl : "https://api.caiyunapp.com/v2.6";
    const url = new URL(`${base}/${encodeURIComponent(this.token)}/${request.location.longitude},${request.location.latitude}/weather`);
    url.searchParams.set("unit", "metric:v2");
    url.searchParams.set("alert", "true");
    const timeout = typeof this.config.options?.timeoutMs === "number" ? this.config.options.timeoutMs : 8000;
    const json = await fetchJson(this.fetcher, url, timeout);
    this.latest = parseCaiyunResponse(json, this.config, request.now);
    return this.latest;
  }
}
