import { dateFromEpoch, parseSourcePayload } from "@weatherping/core";
import type { SourceConfig, SourcePayload, SourceRequest, TimelineSample, WeatherSource, WeatherValues } from "@weatherping/core";
import { fetchJson } from "./http.js";
import type { FetchImplementation } from "./http.js";

const WEATHER_CURRENT = ["temperature_2m", "apparent_temperature", "relative_humidity_2m", "precipitation", "weather_code", "surface_pressure", "cloud_cover", "visibility", "wind_speed_10m", "wind_direction_10m", "wind_gusts_10m", "is_day"];
const WEATHER_HOURLY = [...WEATHER_CURRENT, "precipitation_probability", "snowfall", "uv_index"];
const AIR_FIELDS = ["pm10", "pm2_5", "carbon_monoxide", "nitrogen_dioxide", "sulphur_dioxide", "ozone", "european_aqi", "us_aqi"];
const AIR_VARIABLES = new Set(["pm10", "pm2_5", "co", "no2", "so2", "o3", "aqi_eu", "aqi_us"]);

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function num(value: unknown): number | undefined { return typeof value === "number" && Number.isFinite(value) ? value : undefined; }
function assign(target: WeatherValues, key: keyof WeatherValues, value: number | undefined, scale = 1): void {
  if (value !== undefined) target[key] = value * scale;
}

function weatherValues(input: Record<string, unknown>, intervalSeconds: number, hourly: boolean): WeatherValues {
  const values: WeatherValues = {};
  assign(values, "temperature", num(input.temperature_2m));
  assign(values, "apparent_temperature", num(input.apparent_temperature));
  assign(values, "humidity", num(input.relative_humidity_2m));
  assign(values, "cloud_cover", num(input.cloud_cover));
  assign(values, "wind_speed", num(input.wind_speed_10m));
  assign(values, "wind_direction", num(input.wind_direction_10m));
  assign(values, "wind_gust", num(input.wind_gusts_10m));
  assign(values, "pressure", num(input.surface_pressure));
  assign(values, "visibility", num(input.visibility), 0.001);
  assign(values, "weather_code", num(input.weather_code));
  assign(values, "is_day", num(input.is_day));
  assign(values, "uv_index", num(input.uv_index));
  assign(values, "precipitation_probability", num(input.precipitation_probability), 0.01);
  const precipitation = num(input.precipitation);
  if (precipitation !== undefined && intervalSeconds > 0) {
    values.precipitation_rate = precipitation * 3600 / intervalSeconds;
    if (hourly) values.precipitation_amount_1h = precipitation;
  }
  const snowfall = num(input.snowfall);
  if (snowfall !== undefined && intervalSeconds > 0) values.snowfall_rate = snowfall * 3600 / intervalSeconds;
  return values;
}

function airValues(input: Record<string, unknown>): WeatherValues {
  const values: WeatherValues = {};
  assign(values, "pm10", num(input.pm10));
  assign(values, "pm2_5", num(input.pm2_5));
  assign(values, "co", num(input.carbon_monoxide));
  assign(values, "no2", num(input.nitrogen_dioxide));
  assign(values, "so2", num(input.sulphur_dioxide));
  assign(values, "o3", num(input.ozone));
  assign(values, "aqi_eu", num(input.european_aqi));
  assign(values, "aqi_us", num(input.us_aqi));
  return values;
}

function samples(blockInput: unknown, map: (value: Record<string, unknown>, interval: number) => WeatherValues, interval: number): TimelineSample[] {
  const block = record(blockInput);
  const times = Array.isArray(block.time) ? block.time : [];
  return times.flatMap((time, index) => {
    if (typeof time !== "number") return [];
    const row = Object.fromEntries(Object.entries(block).map(([key, value]) => [key, Array.isArray(value) ? value[index] : value]));
    const start = dateFromEpoch(time * 1000);
    return [{ start, end: dateFromEpoch(start.getTime() + interval * 1000), values: map(row, interval) }];
  });
}

export function parseOpenMeteoResponses(weatherInput: unknown, airInput: unknown, config: SourceConfig, now: Date): SourcePayload {
  const weather = record(weatherInput);
  const air = record(airInput);
  if (weather.error === true) throw new Error(`open-meteo weather: ${String(weather.reason)}`);
  if (air.error === true) throw new Error(`open-meteo air: ${String(air.reason)}`);
  const currentWeather = record(weather.current);
  const currentAir = record(air.current);
  const values = { ...weatherValues(currentWeather, num(currentWeather.interval) ?? 900, false), ...airValues(currentAir) };
  const timeline = [
    ...samples(weather.hourly, (row, interval) => weatherValues(row, interval, true), 3600),
    ...samples(air.hourly, (row) => airValues(row), 3600)
  ];
  return parseSourcePayload({
    contractVersion: 1, sourceId: config.id, kind: "api", at: now, stepMinutes: 60, values, samples: timeline
  }, { sourceId: config.id, kind: "api", allowEmpty: true }).payload;
}

export class OpenMeteoSource implements WeatherSource {
  readonly config: SourceConfig;
  private latest?: SourcePayload;
  constructor(config: SourceConfig, private readonly fetcher: FetchImplementation = fetch) { this.config = config; }
  peek(): SourcePayload | undefined { return this.latest; }

  async fetch(request: SourceRequest): Promise<SourcePayload> {
    const weatherBase = typeof this.config.options?.forecastUrl === "string" ? this.config.options.forecastUrl : "https://api.open-meteo.com/v1/forecast";
    const airBase = typeof this.config.options?.airQualityUrl === "string" ? this.config.options.airQualityUrl : "https://air-quality-api.open-meteo.com/v1/air-quality";
    const weatherUrl = new URL(weatherBase);
    const airUrl = new URL(airBase);
    for (const url of [weatherUrl, airUrl]) {
      url.searchParams.set("latitude", String(request.location.latitude));
      url.searchParams.set("longitude", String(request.location.longitude));
      url.searchParams.set("timezone", "UTC");
      url.searchParams.set("timeformat", "unixtime");
    }
    weatherUrl.searchParams.set("current", WEATHER_CURRENT.join(","));
    weatherUrl.searchParams.set("hourly", WEATHER_HOURLY.join(","));
    weatherUrl.searchParams.set("wind_speed_unit", "ms");
    weatherUrl.searchParams.set("forecast_days", "2");
    airUrl.searchParams.set("current", AIR_FIELDS.join(","));
    airUrl.searchParams.set("hourly", AIR_FIELDS.join(","));
    airUrl.searchParams.set("forecast_days", "2");
    const timeout = typeof this.config.options?.timeoutMs === "number" ? this.config.options.timeoutMs : 8000;
    const needsAir = request.variables.some((variable) => AIR_VARIABLES.has(variable));
    const [weather, air] = await Promise.all([
      fetchJson(this.fetcher, weatherUrl, timeout),
      needsAir ? fetchJson(this.fetcher, airUrl, timeout) : Promise.resolve({})
    ]);
    this.latest = parseOpenMeteoResponses(weather, air, this.config, request.now);
    return this.latest;
  }
}
