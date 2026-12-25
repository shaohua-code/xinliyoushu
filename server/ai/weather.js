'use strict'

// 天气来自免密钥的 Open-Meteo。接口不可用或查不到时返回空字符串，不影响生成草稿。
const geocoding = 'https://geocoding-api.open-meteo.com/v1/search'
const forecast = 'https://api.open-meteo.com/v1/forecast'
const names = {
  0: '晴', 1: '晴间多云', 2: '多云', 3: '阴', 45: '雾', 48: '雾',
  51: '小毛毛雨', 53: '毛毛雨', 55: '大毛毛雨', 56: '冻雨', 57: '冻雨',
  61: '小雨', 63: '中雨', 65: '大雨', 66: '冻雨', 67: '冻雨',
  71: '小雪', 73: '中雪', 75: '大雪', 77: '米雪',
  80: '小阵雨', 81: '阵雨', 82: '强阵雨', 85: '阵雪', 86: '强阵雪',
  95: '雷暴', 96: '雷暴伴冰雹', 99: '雷暴伴冰雹',
}

function createWeatherLookup(fetchImpl = fetch) {
  // 按城市名和日期范围返回逐日天气预报的文字摘要
  return async ({ city, from, to }, dispatcher) => {
    const options = { signal: AbortSignal.timeout(8000), ...(dispatcher && { dispatcher }) }
    // 查询参数统一编码，城市名只作为参数使用，请求地址固定
    const query = (base, params) => base + '?' + new URLSearchParams(params)
    const read = async (url) => {
      const response = await fetchImpl(url, options)
      if (!response.ok) throw Error('天气接口返回 ' + response.status)
      return response.json()
    }
    // 按城市名查询坐标；带省份的地点（如「湖南衡山」）查不到时去掉前两个字再试一次
    const locate = async (name) => (await read(query(geocoding, { name, count: '1', language: 'zh' }))).results?.[0]
    try {
      const place = (await locate(city)) || (city.length > 2 ? await locate(city.slice(2)) : null)
      if (!place) return ''
      const { daily } = await read(query(forecast, {
        latitude: place.latitude,
        longitude: place.longitude,
        daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,wind_speed_10m_max',
        timezone: 'auto',
        start_date: from,
        end_date: to,
      }))
      if (!Array.isArray(daily?.time)) return ''
      return daily.time.flatMap((time, index) => {
        const max = daily.temperature_2m_max?.[index]
        const min = daily.temperature_2m_min?.[index]
        // 缺少气温的日期直接跳过
        if (max == null || min == null) return []
        const rain = daily.precipitation_probability_max?.[index]
        const wind = daily.wind_speed_10m_max?.[index]
        return [time.slice(5).replace('-', '月') + '日 ' + (names[daily.weather_code?.[index]] || '未知') +
          ' ' + Math.round(min) + '~' + Math.round(max) + '℃' +
          (rain == null ? '' : '，降水概率 ' + Math.round(rain) + '%') +
          (wind == null ? '' : '，最大风速 ' + Math.round(wind) + 'km/h')]
      }).join('；')
    } catch (error) {
      console.warn('weather lookup failed', error.cause?.code || error.name)
      return ''
    }
  }
}

module.exports = { createWeatherLookup }
