// Installed with node --import in the child process. The daemon and MCP transport
// remain real; only the public weather API is replaced by a deterministic fixture.
globalThis.fetch = async (input) => {
  const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
  if (url.hostname !== "api.open-meteo.com") throw new Error(`Unexpected external request: ${url.href}`);
  const now = Math.floor(Date.now() / 3600) * 3600;
  return new Response(JSON.stringify({
    current: {
      interval: 900, temperature_2m: 26, apparent_temperature: 27, relative_humidity_2m: 50,
      precipitation: 0, weather_code: 0, surface_pressure: 1010, cloud_cover: 10,
      visibility: 10000, wind_speed_10m: 3, wind_direction_10m: 180, wind_gusts_10m: 5, is_day: 1
    },
    hourly: { time: [now, now + 3600, now + 7200], temperature_2m: [26, 26, 26], precipitation: [0, 0, 0] }
  }), { status: 200, headers: { "content-type": "application/json" } });
};
