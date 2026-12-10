const WMO = {
  0: 'ясно', 1: 'преимущественно ясно', 2: 'переменная облачность', 3: 'пасмурно',
  45: 'туман', 48: 'изморозь', 51: 'слабая морось', 53: 'морось', 55: 'сильная морось',
  61: 'небольшой дождь', 63: 'дождь', 65: 'сильный дождь', 71: 'небольшой снег',
  73: 'снег', 75: 'сильный снег', 80: 'ливень', 81: 'сильный ливень', 82: 'очень сильный ливень',
  95: 'гроза', 96: 'гроза с градом', 99: 'сильная гроза с градом'
};

export class WeatherClient {
  constructor(settings) {
    this.settings = settings;
    this.cached = null;
    this.cachedAt = 0;
    this.pending = null;
    this.retryAfter = 0;
    this.place = null;
    this.lastLoggedAt = 0;
  }

  getCached() { return this.cached; }

  async get() {
    if (!this.settings.city) return null;
    if (this.cached && Date.now() - this.cachedAt < this.settings.cacheSeconds * 1000) return this.cached;
    if (this.pending) return this.pending;
    if (Date.now() < this.retryAfter) return this.cached;

    this.pending = this.fetchWeather();
    try {
      const value = await this.pending;
      this.retryAfter = 0;
      return value;
    } catch (error) {
      // Weather is optional; don't retry continuously or block DJ speech.
      this.retryAfter = Date.now() + 3 * 60 * 1000;
      if (Date.now() - this.lastLoggedAt > 3 * 60 * 1000) {
        console.warn('[weather] temporarily unavailable:', error.message);
        this.lastLoggedAt = Date.now();
      }
      return this.cached;
    } finally {
      this.pending = null;
    }
  }

  async fetchJson(url, timeoutMs) {
    const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) throw new Error(`HTTP ${response.status} from ${new URL(url).hostname}`);
    return response.json();
  }

  async fetchWeather() {
    const timeout = Math.max(5000, Number(this.settings.timeoutMs) || 12000);
    if (!this.place) {
      const geoUrl = new URL('https://geocoding-api.open-meteo.com/v1/search');
      geoUrl.searchParams.set('name', this.settings.city);
      geoUrl.searchParams.set('count', '10');
      geoUrl.searchParams.set('language', this.settings.language || 'ru');
      geoUrl.searchParams.set('format', 'json');
      const geo = await this.fetchJson(geoUrl, timeout);
      const matches = geo.results || [];
      const wantedCountry = String(this.settings.country || '').trim().toLowerCase();
      this.place = (wantedCountry
        ? matches.find((item) => String(item.country || '').trim().toLowerCase() === wantedCountry)
        : null) || matches[0] || null;
      if (!this.place) throw new Error(`Не удалось найти город: ${this.settings.city}`);
    }

    const forecastUrl = new URL('https://api.open-meteo.com/v1/forecast');
    forecastUrl.searchParams.set('latitude', this.place.latitude);
    forecastUrl.searchParams.set('longitude', this.place.longitude);
    forecastUrl.searchParams.set('current', 'temperature_2m,relative_humidity_2m,apparent_temperature,is_day,precipitation,weather_code,wind_speed_10m');
    forecastUrl.searchParams.set('timezone', 'auto');
    const weather = await this.fetchJson(forecastUrl, timeout);
    const current = weather.current || {};
    this.cached = {
      city: this.place.name,
      country: this.place.country || this.settings.country || '',
      temperature: Math.round(current.temperature_2m ?? 0),
      feelsLike: Math.round(current.apparent_temperature ?? current.temperature_2m ?? 0),
      description: WMO[current.weather_code] || 'погодные условия',
      wind: Math.round(current.wind_speed_10m ?? 0),
      humidity: Math.round(current.relative_humidity_2m ?? 0),
      isDay: Boolean(current.is_day),
      updatedAt: new Date().toISOString()
    };
    this.cachedAt = Date.now();
    return this.cached;
  }
}
