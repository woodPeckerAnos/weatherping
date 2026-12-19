export const VARIABLE_IDS = [
  "temperature", "apparent_temperature", "dew_point", "humidity",
  "precipitation_rate", "precipitation_probability", "precipitation_amount_1h",
  "snowfall_rate", "is_precipitating", "cloud_cover", "wind_speed", "wind_gust",
  "wind_direction", "pressure", "visibility", "uv_index", "aqi_cn", "aqi_us",
  "aqi_eu", "pm2_5", "pm10", "o3", "no2", "so2", "co", "is_day",
  "weather_code", "alert_level"
] as const;

export type VariableId = (typeof VARIABLE_IDS)[number];
export type WeatherValues = Partial<Record<VariableId, number>>;

interface VariableDefinition {
  readonly min: number;
  readonly max: number;
  readonly integer?: boolean;
}

const definition = (min: number, max: number, integer = false): VariableDefinition =>
  integer ? { min, max, integer: true } : { min, max };

/** Ranges reject malformed frames instead of silently turning them into safe weather. */
export const VARIABLE_DEFINITIONS: Readonly<Record<VariableId, VariableDefinition>> = {
  temperature: definition(-100, 70),
  apparent_temperature: definition(-120, 80),
  dew_point: definition(-120, 50),
  humidity: definition(0, 100),
  precipitation_rate: definition(0, 2000),
  precipitation_probability: definition(0, 1),
  precipitation_amount_1h: definition(0, 2000),
  snowfall_rate: definition(0, 500),
  is_precipitating: definition(0, 1, true),
  cloud_cover: definition(0, 100),
  wind_speed: definition(0, 150),
  wind_gust: definition(0, 200),
  wind_direction: definition(0, 360),
  pressure: definition(800, 1200),
  visibility: definition(0, 500),
  uv_index: definition(0, 30),
  aqi_cn: definition(0, 1000),
  aqi_us: definition(0, 1000),
  aqi_eu: definition(0, 500),
  pm2_5: definition(0, 5000),
  pm10: definition(0, 10000),
  o3: definition(0, 5000),
  no2: definition(0, 5000),
  so2: definition(0, 5000),
  co: definition(0, 100000),
  is_day: definition(0, 1, true),
  weather_code: definition(0, 99, true),
  alert_level: definition(0, 4, true)
};

export interface NormalizationResult {
  readonly values: WeatherValues;
  readonly unknownFields: readonly string[];
}

/** Unknown fields are extensible; known malformed fields make the complete frame invalid. */
export function normalizeValues(input: unknown): NormalizationResult {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new TypeError("values must be an object");
  }
  const values: WeatherValues = {};
  const unknownFields: string[] = [];
  for (const [key, raw] of Object.entries(input)) {
    if (!VARIABLE_IDS.includes(key as VariableId)) {
      unknownFields.push(key);
      continue;
    }
    const id = key as VariableId;
    const range = VARIABLE_DEFINITIONS[id];
    if (typeof raw !== "number" || !Number.isFinite(raw) || raw < range.min || raw > range.max ||
        (range.integer === true && !Number.isInteger(raw))) {
      throw new RangeError(`${id} has an invalid value: ${String(raw)}`);
    }
    values[id] = raw;
  }
  return { values, unknownFields };
}

