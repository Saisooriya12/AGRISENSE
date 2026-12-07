const DEFAULT_CHANNEL_ID = "YOUR_THINGSPEAK_CHANNEL_ID";
const SETTINGS_KEY = "agrisense-dashboard-settings";
const DEFAULT_SETTINGS = {
  channelId: "",
  temperatureMax: 35,
  soilMoistureMin: 30,
  humidityMin: 50,
  phMin: 5.5,
  phMax: 7.5
};
const PAGE_DETAILS = {
  overview: ["Overview", "Current field conditions and farm health."],
  "live-monitoring": ["Live Monitoring", "Recent sensor readings received from ThingSpeak."],
  analytics: ["Analytics", "Explore historical sensor readings and their ranges."],
  irrigation: ["Irrigation Management", "Review soil moisture guidance and reported pump status."],
  "crop-recommendations": ["Crop Recommendations", "Rule-based guidance derived from current sensor readings."],
  alerts: ["Alerts & Notifications", "Current sensor conditions compared with your saved alert thresholds."],
  reports: ["Reports", "Filter loaded ThingSpeak samples and export them as CSV."],
  devices: ["Device Management", "Check the configured data channel and latest device communication."],
  settings: ["Settings", "Configure the ThingSpeak channel and browser-side alert thresholds."]
};
const SENSOR_FIELDS = [
  { key: "temperature", label: "Temperature", unit: "°C", field: "field1" },
  { key: "humidity", label: "Humidity", unit: "%", field: "field2" },
  { key: "soil", label: "Soil moisture", unit: "%", field: "field3" },
  { key: "ph", label: "Soil pH", unit: "", field: "field4" },
  { key: "light", label: "Light level", unit: "%", field: "field5" }
];

let preferences = readPreferences();
let latestReading = null;
let readings = [];
let latestRequestInFlight = false;

function readPreferences() {
  try {
    const stored = localStorage.getItem(SETTINGS_KEY);
    if (!stored) return { ...DEFAULT_SETTINGS };
    const parsed = JSON.parse(stored);
    return {
      ...DEFAULT_SETTINGS,
      ...parsed,
      channelId: typeof parsed.channelId === "string" ? parsed.channelId : ""
    };
  } catch (error) {
    console.error("Could not read saved dashboard settings:", error);
    return { ...DEFAULT_SETTINGS };
  }
}

function writePreferences(nextPreferences) {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(nextPreferences));
    return true;
  } catch (error) {
    console.error("Could not save dashboard settings:", error);
    return false;
  }
}

function configuredChannelId() {
  const savedId = preferences.channelId.trim();
  return savedId || (DEFAULT_CHANNEL_ID === "YOUR_THINGSPEAK_CHANNEL_ID" ? "" : DEFAULT_CHANNEL_ID);
}

function setConnectionState(state, message) {
  const indicator = document.getElementById("connection-indicator");
  indicator.className = `connection ${state}`;
  document.getElementById("connection-status").innerText = message;
}

function parseOptionalNumber(value) {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function parseOptionalBoolean(value) {
  if (value === true || value === 1 || value === "1" || value === "true") return true;
  if (value === false || value === 0 || value === "0" || value === "false") return false;
  return null;
}

function parseFeed(feed) {
  const createdAt = feed.created_at ? new Date(feed.created_at) : null;
  return {
    id: feed.entry_id === undefined ? null : String(feed.entry_id),
    createdAt: createdAt && !Number.isNaN(createdAt.getTime()) ? createdAt : null,
    temperature: parseOptionalNumber(feed.field1),
    humidity: parseOptionalNumber(feed.field2),
    soil: parseOptionalNumber(feed.field3),
    ph: parseOptionalNumber(feed.field4),
    light: parseOptionalNumber(feed.field5),
    irrigationActive: parseOptionalBoolean(feed.field6)
  };
}

function hasReportedValue(reading) {
  return reading && [
    reading.temperature,
    reading.humidity,
    reading.soil,
    reading.ph,
    reading.light,
    reading.irrigationActive
  ].some(value => value !== null);
}

function upsertReading(reading) {
  if (!hasReportedValue(reading)) return;
  const existingIndex = reading.id
    ? readings.findIndex(item => item.id === reading.id)
    : readings.findIndex(item => item.createdAt && reading.createdAt &&
      item.createdAt.getTime() === reading.createdAt.getTime());

  if (existingIndex >= 0) readings[existingIndex] = reading;
  else readings.push(reading);

  readings.sort((a, b) => {
    const first = a.createdAt ? a.createdAt.getTime() : 0;
    const second = b.createdAt ? b.createdAt.getTime() : 0;
    return first - second;
  });
  if (readings.length > 800) readings = readings.slice(-800);
}

async function getData() {
  if (latestRequestInFlight) return;

  const channelId = configuredChannelId();
  if (!channelId) {
    showSetupState();
    return;
  }

  latestRequestInFlight = true;
  setConnectionState("is-loading", "Updating");

  try {
    const response = await fetch(
      `https://api.thingspeak.com/channels/${encodeURIComponent(channelId)}/feeds/last.json`
    );
    if (!response.ok) throw new Error(`ThingSpeak returned HTTP ${response.status}`);

    const feed = await response.json();
    const reading = parseFeed(feed);
    if (!hasReportedValue(reading)) {
      throw new Error("ThingSpeak returned no sensor readings");
    }

    latestReading = reading;
    upsertReading(reading);
    updateDashboard();
    updateConnectionFromTimestamp(reading.createdAt);
  } catch (error) {
    console.error("Error fetching the latest ThingSpeak reading:", error);
    setConnectionState("is-error", "Connection issue");
    document.getElementById("alert").innerText = "Unable to load the latest sensor feed.";
    document.getElementById("device-connectivity").innerText = "Feed unavailable";
  } finally {
    latestRequestInFlight = false;
  }
}

async function loadHistory() {
  const channelId = configuredChannelId();
  if (!channelId) {
    renderAllPages();
    return;
  }

  const button = document.getElementById("refresh-history");
  if (button) {
    button.disabled = true;
    button.innerText = "Loading history...";
  }

  try {
    const response = await fetch(
      `https://api.thingspeak.com/channels/${encodeURIComponent(channelId)}/feeds.json?results=800`
    );
    if (!response.ok) throw new Error(`ThingSpeak returned HTTP ${response.status}`);

    const data = await response.json();
    if (!Array.isArray(data.feeds)) throw new Error("ThingSpeak history response has no feeds array");

    readings = data.feeds.map(parseFeed).filter(hasReportedValue);
    readings.sort((a, b) => (a.createdAt?.getTime() || 0) - (b.createdAt?.getTime() || 0));
    if (latestReading) upsertReading(latestReading);
    renderAllPages();
  } catch (error) {
    console.error("Error loading ThingSpeak history:", error);
    const message = readings.length
      ? "History refresh failed; showing previously loaded samples."
      : "Historical data could not be loaded.";
    renderAllPages();
    document.getElementById("monitor-summary").innerText = message;
  } finally {
    if (button) {
      button.disabled = false;
      button.innerText = "Refresh history";
    }
  }
}

function showSetupState() {
  setConnectionState("is-error", "Setup required");
  latestReading = null;
  for (const id of ["temp", "hum", "soil", "ph"]) {
    document.getElementById(id).innerText = "Unavailable";
  }
  document.getElementById("alert").innerText = "Add a ThingSpeak channel ID in Settings to begin.";
  document.getElementById("status").innerText = "Waiting for sensor data";
  document.getElementById("crop").innerText = "Waiting for sensor data";
  document.getElementById("prediction").innerText = "Waiting for sensor data";
  document.getElementById("last-updated").innerText = "Not yet";
  document.getElementById("device-connectivity").innerText = "Not configured";
  document.getElementById("device-channel").innerText = "Not configured";
  document.getElementById("device-age").innerText = "Not available";
  updateDashboard();
}

function updateConnectionFromTimestamp(createdAt) {
  if (!createdAt) {
    setConnectionState("is-connected", "Feed received");
    document.getElementById("device-connectivity").innerText = "Feed received; timestamp missing";
    return;
  }

  const ageMilliseconds = Date.now() - createdAt.getTime();
  const stale = ageMilliseconds > 5 * 60 * 1000;
  setConnectionState(stale ? "is-error" : "is-connected", stale ? "Data is stale" : "Connected");
}

function formatValue(value, unit = "") {
  return value === null || value === undefined ? "Unavailable" : `${value}${unit ? ` ${unit}` : ""}`;
}

function formatDate(date) {
  if (!date) return "Timestamp unavailable";
  return date.toLocaleString([], {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit"
  });
}

function updateSensor(id, value, unit) {
  const element = document.getElementById(id);
  element.innerText = formatValue(value, unit);
  element.style.transform = "scale(1.03)";
  window.setTimeout(() => {
    element.style.transform = "scale(1)";
  }, 180);
}

function updateDashboard() {
  if (!latestReading) {
    renderAllPages();
    return;
  }

  updateSensor("temp", latestReading.temperature, "°C");
  updateSensor("hum", latestReading.humidity, "%");
  updateSensor("soil", latestReading.soil, "%");
  updateSensor("ph", latestReading.ph, "");
  decisionSystem(latestReading.soil, latestReading.temperature, latestReading.humidity);
  cropRecommendation(latestReading.soil, latestReading.temperature, latestReading.ph);
  farmHealth(latestReading.soil, latestReading.temperature, latestReading.ph);
  predictionSystem(latestReading.soil, latestReading.temperature, latestReading.humidity);

  const updatedAt = document.getElementById("last-updated");
  if (latestReading.createdAt) {
    updatedAt.dateTime = latestReading.createdAt.toISOString();
    updatedAt.innerText = formatDate(latestReading.createdAt);
  } else {
    updatedAt.removeAttribute("datetime");
    updatedAt.innerText = "Timestamp unavailable";
  }
  renderAllPages();
}

function decisionSystem(soil, temperature, humidity) {
  let message;
  if (soil === null || temperature === null || humidity === null) {
    message = "Waiting for complete temperature, humidity, and soil moisture readings.";
  } else if (
    soil < preferences.soilMoistureMin &&
    temperature > preferences.temperatureMax &&
    humidity < preferences.humidityMin
  ) {
    message = "Critical: low soil moisture, high temperature, and low humidity.";
  } else if (soil < preferences.soilMoistureMin) {
    message = "Low soil moisture; irrigation may be required.";
  } else if (temperature > preferences.temperatureMax) {
    message = "Temperature is above the configured alert threshold.";
  } else {
    message = "No configured temperature or soil moisture alert is active.";
  }
  document.getElementById("alert").innerText = message;
}

function cropRecommendation(soil, temperature, ph) {
  let recommendation;
  if (soil === null || temperature === null || ph === null) {
    recommendation = "Unavailable: temperature, soil moisture, and pH readings are required.";
  } else if (ph >= 6 && ph <= 7 && soil > 50) {
    recommendation = "Rice (rule-based suggestion)";
  } else if (ph >= 5 && ph < 6) {
    recommendation = "Potato (rule-based suggestion)";
  } else if (ph >= 6 && ph <= 7.5 && temperature < 30) {
    recommendation = "Wheat (rule-based suggestion)";
  } else if (temperature > 35 && soil < 30) {
    recommendation = "Millet (rule-based suggestion)";
  } else {
    recommendation = "No specific crop recommendation for these readings.";
  }
  document.getElementById("crop").innerText = recommendation;
}

function farmHealth(soil, temperature, ph) {
  if (soil === null || temperature === null || ph === null) {
    document.getElementById("status").innerText = "Unavailable: required sensor data is missing.";
    return;
  }
  let score = 0;
  if (soil > 40) score++;
  if (temperature >= 20 && temperature <= 30) score++;
  if (ph >= 6 && ph <= 7) score++;
  document.getElementById("status").innerText =
    score === 3 ? "Excellent conditions by configured rules." :
      score === 2 ? "Moderate conditions by configured rules." :
        "Several readings are outside the simple health ranges.";
}

function predictionSystem(soil, temperature, humidity) {
  if (soil === null || temperature === null || humidity === null) {
    document.getElementById("prediction").innerText = "Unavailable: required sensor data is missing.";
  } else if (temperature > preferences.temperatureMax && humidity < preferences.humidityMin) {
    document.getElementById("prediction").innerText = "Higher soil-drying risk based on current temperature and humidity.";
  } else if (soil < preferences.soilMoistureMin) {
    document.getElementById("prediction").innerText = "Soil moisture is below your configured irrigation advisory threshold.";
  } else {
    document.getElementById("prediction").innerText = "No configured drying-risk condition is active.";
  }
}

function getDateRange(fromId, toId) {
  const fromValue = document.getElementById(fromId).value;
  const toValue = document.getElementById(toId).value;
  const start = fromValue ? new Date(`${fromValue}T00:00:00`) : null;
  const end = toValue ? new Date(`${toValue}T23:59:59.999`) : null;
  return { start, end };
}

function filterByDates(data, fromId, toId) {
  const { start, end } = getDateRange(fromId, toId);
  return data.filter(item => {
    if (!item.createdAt) return !start && !end;
    return (!start || item.createdAt >= start) && (!end || item.createdAt <= end);
  });
}

function recentReadings(days) {
  const startTime = Date.now() - days * 24 * 60 * 60 * 1000;
  return readings.filter(item => item.createdAt && item.createdAt.getTime() >= startTime);
}

function createSvgElement(name, attributes = {}) {
  const element = document.createElementNS("http://www.w3.org/2000/svg", name);
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, value);
  return element;
}

function renderLineChart(container, data, key, label, unit) {
  container.replaceChildren();
  const points = data
    .filter(item => item.createdAt && Number.isFinite(item[key]))
    .map(item => ({ date: item.createdAt, value: item[key] }));

  if (!points.length) {
    const empty = document.createElement("p");
    empty.className = "empty-state";
    empty.innerText = "No reported readings for this sensor in the selected range.";
    container.appendChild(empty);
    return;
  }

  const width = 720;
  const height = 220;
  const margin = { top: 16, right: 18, bottom: 32, left: 48 };
  const plotWidth = width - margin.left - margin.right;
  const plotHeight = height - margin.top - margin.bottom;
  const values = points.map(point => point.value);
  const minValue = Math.min(...values);
  const maxValue = Math.max(...values);
  const padding = maxValue === minValue ? Math.max(Math.abs(maxValue) * 0.08, 1) : (maxValue - minValue) * 0.12;
  const minScale = minValue - padding;
  const maxScale = maxValue + padding;
  const firstTime = points[0].date.getTime();
  const lastTime = points[points.length - 1].date.getTime();
  const timeRange = Math.max(lastTime - firstTime, 1);
  const coordinates = points.map(point => ({
    x: margin.left + ((point.date.getTime() - firstTime) / timeRange) * plotWidth,
    y: margin.top + (1 - (point.value - minScale) / (maxScale - minScale)) * plotHeight,
    ...point
  }));
  const svg = createSvgElement("svg", {
    viewBox: `0 0 ${width} ${height}`,
    role: "img",
    "aria-label": `${label} chart with ${points.length} reported samples`
  });
  const defs = createSvgElement("defs");
  const gradient = createSvgElement("linearGradient", { id: `fill-${container.id}`, x1: "0", x2: "0", y1: "0", y2: "1" });
  gradient.append(
    createSvgElement("stop", { offset: "0%", "stop-color": "#78a984", "stop-opacity": "0.24" }),
    createSvgElement("stop", { offset: "100%", "stop-color": "#78a984", "stop-opacity": "0.01" })
  );
  defs.appendChild(gradient);
  svg.appendChild(defs);

  for (let index = 0; index <= 3; index++) {
    const y = margin.top + (plotHeight / 3) * index;
    const value = maxScale - ((maxScale - minScale) / 3) * index;
    svg.appendChild(createSvgElement("line", {
      x1: margin.left, y1: y, x2: width - margin.right, y2: y, class: "chart-grid-line"
    }));
    const tick = createSvgElement("text", {
      x: margin.left - 8, y: y + 4, "text-anchor": "end", class: "chart-axis-label"
    });
    tick.textContent = `${value.toFixed(1)}${unit}`;
    svg.appendChild(tick);
  }

  const pathData = coordinates.map((point, index) =>
    `${index === 0 ? "M" : "L"}${point.x.toFixed(2)},${point.y.toFixed(2)}`
  ).join(" ");
  const baseY = height - margin.bottom;
  const areaPath = `${pathData} L${coordinates[coordinates.length - 1].x},${baseY} L${coordinates[0].x},${baseY} Z`;
  svg.appendChild(createSvgElement("path", { d: areaPath, fill: `url(#fill-${container.id})` }));
  svg.appendChild(createSvgElement("path", { d: pathData, class: "chart-line" }));

  if (coordinates.length <= 60) {
    for (const point of coordinates) {
      svg.appendChild(createSvgElement("circle", {
        cx: point.x, cy: point.y, r: coordinates.length > 25 ? 2 : 3.5, class: "chart-point"
      }));
    }
  }

  const firstLabel = createSvgElement("text", {
    x: margin.left, y: height - 7, "text-anchor": "start", class: "chart-axis-label"
  });
  firstLabel.textContent = formatChartDate(points[0].date);
  svg.appendChild(firstLabel);
  const lastLabel = createSvgElement("text", {
    x: width - margin.right, y: height - 7, "text-anchor": "end", class: "chart-axis-label"
  });
  lastLabel.textContent = formatChartDate(points[points.length - 1].date);
  svg.appendChild(lastLabel);
  container.appendChild(svg);
}

function formatChartDate(date) {
  return date.toLocaleDateString([], { month: "short", day: "numeric" });
}

function renderOverview() {
  renderLineChart(
    document.getElementById("overview-chart"),
    recentReadings(7),
    "soil",
    "Soil moisture",
    "%"
  );
  document.getElementById("overview-chart-meta").innerText = readings.length
    ? `Showing reported soil moisture samples from the ${readings.length} loaded feed records.`
    : "ThingSpeak history will appear when configured.";
}

function renderMonitoring() {
  const days = Number(document.getElementById("monitor-range").value);
  const sensor = document.getElementById("monitor-sensor").value;
  const sensorInfo = SENSOR_FIELDS.find(field => field.key === sensor);
  const data = recentReadings(days);
  renderLineChart(document.getElementById("monitor-chart"), data, sensor, sensorInfo.label, sensorInfo.unit);
  document.getElementById("monitor-summary").innerText =
    `${data.filter(item => Number.isFinite(item[sensor])).length} reported samples in the selected window`;

  const tbody = document.getElementById("readings-table-body");
  tbody.replaceChildren();
  const visible = [...data].reverse().slice(0, 15);
  if (!visible.length) {
    appendEmptyRow(tbody, 6, "No readings in this time window.");
    return;
  }
  for (const reading of visible) {
    const row = document.createElement("tr");
    const cells = [
      formatDate(reading.createdAt),
      formatValue(reading.temperature, "°C"),
      formatValue(reading.humidity, "%"),
      formatValue(reading.soil, "%"),
      formatValue(reading.ph),
      formatValue(reading.light, "%")
    ];
    for (const value of cells) appendTextCell(row, value);
    tbody.appendChild(row);
  }
}

function renderAnalytics() {
  const data = filterByDates(readings, "analytics-from", "analytics-to");
  const metrics = [
    { key: "temperature", label: "Temperature", unit: "°C" },
    { key: "humidity", label: "Humidity", unit: "%" },
    { key: "soil", label: "Soil moisture", unit: "%" },
    { key: "ph", label: "Soil pH", unit: "" }
  ];
  const summaryContainer = document.getElementById("analytics-summaries");
  const chartContainer = document.getElementById("analytics-charts");
  summaryContainer.replaceChildren();
  chartContainer.replaceChildren();

  for (const metric of metrics) {
    const values = data.map(item => item[metric.key]).filter(Number.isFinite);
    const summary = document.createElement("article");
    summary.className = "summary-card";
    const heading = document.createElement("span");
    heading.innerText = `${metric.label} · ${values.length} samples`;
    const value = document.createElement("strong");
    value.innerText = values.length
      ? `${Math.min(...values).toFixed(1)} – ${Math.max(...values).toFixed(1)}${metric.unit}`
      : "Unavailable";
    summary.append(heading, value);
    summaryContainer.appendChild(summary);

    const chart = document.createElement("article");
    chart.className = "panel analytics-chart";
    const chartHeading = document.createElement("div");
    chartHeading.className = "panel-heading";
    const title = document.createElement("h2");
    title.innerText = metric.label;
    chartHeading.appendChild(title);
    const frame = document.createElement("div");
    frame.className = "chart-frame";
    frame.id = `analytics-chart-${metric.key}`;
    chart.append(chartHeading, frame);
    chartContainer.appendChild(chart);
    renderLineChart(frame, data, metric.key, metric.label, metric.unit);
  }

  document.getElementById("analytics-meta").innerText =
    `Loaded history contains ${data.length} feed records in the selected date range. ThingSpeak history is limited to the latest 800 records requested.`;
}

function renderIrrigation() {
  const status = document.getElementById("irrigation-status");
  const detail = document.getElementById("irrigation-status-detail");
  const recommendation = document.getElementById("irrigation-recommendation");
  const threshold = preferences.soilMoistureMin;
  document.getElementById("irrigation-threshold-value").innerText = `${threshold}%`;

  if (!latestReading || latestReading.irrigationActive === null) {
    status.innerText = "Unavailable";
    status.className = "";
    detail.innerText = "No pump state is published in the latest ThingSpeak feed. The ESP32 firmware must send field 6.";
  } else if (latestReading.irrigationActive) {
    status.innerText = "Pump reported ON";
    status.className = "status-on";
    detail.innerText = "This state is reported by the ESP32 feed; it is not a remote control.";
  } else {
    status.innerText = "Pump reported OFF";
    status.className = "status-off";
    detail.innerText = "This state is reported by the ESP32 feed; it is not a remote control.";
  }

  if (!latestReading || latestReading.soil === null) {
    recommendation.innerText = "Unavailable: soil moisture data has not been reported.";
  } else if (latestReading.soil < threshold) {
    recommendation.innerText = `Soil moisture is ${latestReading.soil}%—below your ${threshold}% advisory threshold.`;
  } else {
    recommendation.innerText = `Soil moisture is ${latestReading.soil}%—at or above your ${threshold}% advisory threshold.`;
  }
}

function renderCropRecommendations() {
  const result = document.getElementById("crop-page-result");
  const detail = document.getElementById("crop-page-detail");
  if (!latestReading) {
    result.innerText = "Unavailable";
    detail.innerText = "Connect a ThingSpeak channel to receive current readings.";
  } else {
    const recommendation = document.getElementById("crop").innerText;
    result.innerText = recommendation;
    detail.innerText = latestReading.ph === null
      ? "No crop suggestion is generated because the configured feed does not include soil pH (field 4)."
      : "Rule-based suggestion calculated from reported temperature, soil moisture, and soil pH.";
  }
  document.getElementById("crop-soil").innerText = formatValue(latestReading?.soil, "%");
  document.getElementById("crop-temperature").innerText = formatValue(latestReading?.temperature, "°C");
  document.getElementById("crop-ph").innerText = formatValue(latestReading?.ph);
}

function renderAlerts() {
  const list = document.getElementById("alerts-list");
  const summary = document.getElementById("alert-summary");
  list.replaceChildren();

  if (!latestReading) {
    summary.className = "alert-summary";
    summary.innerText = "No sensor feed is available. Configure a ThingSpeak channel to evaluate alerts.";
    list.appendChild(createEmptyMessage("No sensor readings have been received."));
    document.getElementById("alerts-last-check").innerText = "Last evaluated: not yet.";
    return;
  }

  const checks = [
    {
      label: "Temperature",
      value: latestReading.temperature,
      unit: "°C",
      unavailable: "No temperature reading reported.",
      warning: latestReading.temperature !== null && latestReading.temperature > preferences.temperatureMax,
      warningText: `Above ${preferences.temperatureMax}°C threshold`
    },
    {
      label: "Soil moisture",
      value: latestReading.soil,
      unit: "%",
      unavailable: "No soil moisture reading reported.",
      warning: latestReading.soil !== null && latestReading.soil < preferences.soilMoistureMin,
      warningText: `Below ${preferences.soilMoistureMin}% threshold`
    },
    {
      label: "Humidity",
      value: latestReading.humidity,
      unit: "%",
      unavailable: "No humidity reading reported.",
      warning: latestReading.humidity !== null && latestReading.humidity < preferences.humidityMin,
      warningText: `Below ${preferences.humidityMin}% threshold`
    },
    {
      label: "Soil pH",
      value: latestReading.ph,
      unit: "",
      unavailable: "No soil pH reading reported; no pH alert can be evaluated.",
      warning: latestReading.ph !== null &&
        (latestReading.ph < preferences.phMin || latestReading.ph > preferences.phMax),
      warningText: `Outside ${preferences.phMin}–${preferences.phMax} pH range`
    }
  ];
  let activeAlerts = 0;
  let unavailable = 0;
  for (const check of checks) {
    const item = document.createElement("article");
    item.className = `alert-item ${check.value === null ? "unavailable" : check.warning ? "warning" : ""}`;
    const indicator = document.createElement("span");
    indicator.className = "alert-indicator";
    indicator.setAttribute("aria-hidden", "true");
    const label = document.createElement("strong");
    label.innerText = check.label;
    const state = document.createElement("span");
    if (check.value === null) {
      state.innerText = check.unavailable;
      unavailable++;
    } else if (check.warning) {
      state.innerText = `${check.warningText} · current ${formatValue(check.value, check.unit)}`;
      activeAlerts++;
    } else {
      state.innerText = `${formatValue(check.value, check.unit)} · within configured threshold`;
    }
    item.append(indicator, label, state);
    list.appendChild(item);
  }

  summary.className = `alert-summary ${activeAlerts ? "has-alert" : ""}`;
  summary.innerText = activeAlerts
    ? `${activeAlerts} configured alert${activeAlerts === 1 ? "" : "s"} active.`
    : unavailable === checks.length
      ? "No available sensor readings to evaluate."
      : `No configured threshold alerts active. ${unavailable ? `${unavailable} reading${unavailable === 1 ? " is" : "s are"} unavailable.` : ""}`;
  document.getElementById("alerts-last-check").innerText =
    `Evaluated in this browser at ${new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}.`;
}

function appendTextCell(row, text) {
  const cell = document.createElement("td");
  cell.innerText = text;
  row.appendChild(cell);
}

function appendEmptyRow(tbody, columnCount, message) {
  const row = document.createElement("tr");
  const cell = document.createElement("td");
  cell.colSpan = columnCount;
  cell.className = "empty-cell";
  cell.innerText = message;
  row.appendChild(cell);
  tbody.appendChild(row);
}

function createEmptyMessage(message) {
  const empty = document.createElement("p");
  empty.className = "empty-state";
  empty.innerText = message;
  return empty;
}

function renderReports() {
  const data = filterByDates(readings, "report-from", "report-to").filter(item => item.createdAt);
  const tbody = document.getElementById("report-table-body");
  tbody.replaceChildren();
  document.getElementById("report-status").innerText =
    `${data.length} timestamped feed record${data.length === 1 ? "" : "s"} available for export.`;

  const visible = [...data].reverse().slice(0, 30);
  if (!visible.length) {
    appendEmptyRow(tbody, 7, "No timestamped readings in this date range.");
    return;
  }
  for (const reading of visible) {
    const row = document.createElement("tr");
    [
      formatDate(reading.createdAt),
      formatValue(reading.temperature, "°C"),
      formatValue(reading.humidity, "%"),
      formatValue(reading.soil, "%"),
      formatValue(reading.ph),
      formatValue(reading.light, "%"),
      reading.irrigationActive === null ? "Unavailable" : reading.irrigationActive ? "ON" : "OFF"
    ].forEach(value => appendTextCell(row, value));
    tbody.appendChild(row);
  }
}

function downloadReport() {
  const data = filterByDates(readings, "report-from", "report-to")
    .filter(item => item.createdAt)
    .sort((a, b) => a.createdAt - b.createdAt);
  const status = document.getElementById("report-status");
  if (!data.length) {
    status.innerText = "There are no timestamped readings in this date range to download.";
    return;
  }

  const headers = [
    "created_at", "temperature_c", "humidity_percent", "soil_moisture_percent",
    "soil_ph", "light_percent", "irrigation_active"
  ];
  const rows = data.map(item => [
    item.createdAt.toISOString(),
    item.temperature ?? "",
    item.humidity ?? "",
    item.soil ?? "",
    item.ph ?? "",
    item.light ?? "",
    item.irrigationActive === null ? "" : item.irrigationActive
  ]);
  const csv = [headers, ...rows]
    .map(row => row.map(value => `"${String(value).replace(/"/g, '""')}"`).join(","))
    .join("\r\n");
  const blobUrl = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = blobUrl;
  link.download = `agrisense-report-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
  status.innerText = `Downloaded ${data.length} actual ThingSpeak feed record${data.length === 1 ? "" : "s"}.`;
}

function renderDeviceManagement() {
  const channelId = configuredChannelId();
  document.getElementById("device-channel").innerText = channelId || "Not configured";
  if (!latestReading) {
    if (channelId) document.getElementById("device-connectivity").innerText = "Waiting for feed";
    document.getElementById("device-age").innerText = "Not available";
  } else {
    const age = latestReading.createdAt ? Date.now() - latestReading.createdAt.getTime() : null;
    const stale = age !== null && age > 5 * 60 * 1000;
    document.getElementById("device-connectivity").innerText =
      stale ? "Stale feed (> 5 minutes)" : "Feed recently received";
    document.getElementById("device-age").innerText = age === null
      ? "Feed timestamp unavailable"
      : formatAge(age);
  }

  const container = document.getElementById("device-fields");
  container.replaceChildren();
  const fieldRows = SENSOR_FIELDS.map(field => ({
    label: field.label,
    value: latestReading ? latestReading[field.key] : null,
    unit: field.unit
  }));
  fieldRows.push({
    label: "Irrigation state",
    value: latestReading ? latestReading.irrigationActive : null,
    state: true
  });
  for (const field of fieldRows) {
    const row = document.createElement("div");
    row.className = "field-status";
    const label = document.createElement("span");
    label.innerText = field.label;
    const value = document.createElement("strong");
    value.innerText = field.state
      ? field.value === null ? "Not reported" : field.value ? "Reported ON" : "Reported OFF"
      : field.value === null ? "Not reported" : formatValue(field.value, field.unit);
    row.append(label, value);
    container.appendChild(row);
  }
}

function formatAge(milliseconds) {
  const totalMinutes = Math.max(0, Math.floor(milliseconds / 60000));
  if (totalMinutes < 1) return "Less than a minute ago";
  if (totalMinutes < 60) return `${totalMinutes} minute${totalMinutes === 1 ? "" : "s"} ago`;
  const hours = Math.floor(totalMinutes / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  const days = Math.floor(hours / 24);
  return `${days} day${days === 1 ? "" : "s"} ago`;
}

function renderAllPages() {
  renderOverview();
  renderMonitoring();
  renderAnalytics();
  renderIrrigation();
  renderCropRecommendations();
  renderAlerts();
  renderReports();
  renderDeviceManagement();
}

function navigateToPage() {
  const requestedPage = window.location.hash.slice(1);
  const pageId = Object.hasOwn(PAGE_DETAILS, requestedPage) ? requestedPage : "overview";
  for (const page of document.querySelectorAll(".page-view")) {
    page.hidden = page.id !== pageId;
  }
  for (const link of document.querySelectorAll("[data-page-link]")) {
    if (link.dataset.pageLink === pageId) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  document.getElementById("page-title").innerText = PAGE_DETAILS[pageId][0];
  document.getElementById("page-description").innerText = PAGE_DETAILS[pageId][1];
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function setDefaultDateFilters() {
  const today = new Date();
  const from = new Date(today);
  from.setDate(from.getDate() - 7);
  const toInput = formatLocalDateInput(today);
  const fromInput = formatLocalDateInput(from);
  for (const id of ["analytics-from", "report-from"]) document.getElementById(id).value = fromInput;
  for (const id of ["analytics-to", "report-to"]) document.getElementById(id).value = toInput;
}

function formatLocalDateInput(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function populateSettingsForm() {
  document.getElementById("channel-id").value = preferences.channelId || "";
  document.getElementById("setting-temp-max").value = preferences.temperatureMax;
  document.getElementById("setting-soil-min").value = preferences.soilMoistureMin;
  document.getElementById("setting-humidity-max").value = preferences.humidityMin;
  document.getElementById("setting-ph-min").value = preferences.phMin;
  document.getElementById("setting-ph-max").value = preferences.phMax;
}

function saveSettings(event) {
  event.preventDefault();
  const form = event.currentTarget;
  if (!form.reportValidity()) return;

  const nextPreferences = {
    channelId: document.getElementById("channel-id").value.trim(),
    temperatureMax: Number(document.getElementById("setting-temp-max").value),
    soilMoistureMin: Number(document.getElementById("setting-soil-min").value),
    humidityMin: Number(document.getElementById("setting-humidity-max").value),
    phMin: Number(document.getElementById("setting-ph-min").value),
    phMax: Number(document.getElementById("setting-ph-max").value)
  };
  const message = document.getElementById("settings-message");
  if (nextPreferences.phMin >= nextPreferences.phMax) {
    message.className = "form-message is-error";
    message.innerText = "The minimum pH must be lower than the maximum pH.";
    return;
  }
  if (!writePreferences(nextPreferences)) {
    message.className = "form-message is-error";
    message.innerText = "Settings could not be saved in this browser.";
    return;
  }

  preferences = nextPreferences;
  message.className = "form-message";
  message.innerText = "Settings saved.";
  readings = [];
  latestReading = null;
  getData();
  loadHistory();
}

function resetAlertThresholds() {
  preferences = {
    ...preferences,
    temperatureMax: DEFAULT_SETTINGS.temperatureMax,
    soilMoistureMin: DEFAULT_SETTINGS.soilMoistureMin,
    humidityMin: DEFAULT_SETTINGS.humidityMin,
    phMin: DEFAULT_SETTINGS.phMin,
    phMax: DEFAULT_SETTINGS.phMax
  };
  if (!writePreferences(preferences)) {
    const message = document.getElementById("settings-message");
    message.className = "form-message is-error";
    message.innerText = "Thresholds could not be saved in this browser.";
    return;
  }
  populateSettingsForm();
  const message = document.getElementById("settings-message");
  message.className = "form-message";
  message.innerText = "Default thresholds restored.";
  updateDashboard();
}

function initializeDashboard() {
  populateSettingsForm();
  setDefaultDateFilters();
  navigateToPage();
  document.getElementById("settings-form").addEventListener("submit", saveSettings);
  document.getElementById("reset-settings").addEventListener("click", resetAlertThresholds);
  document.getElementById("refresh-history").addEventListener("click", loadHistory);
  document.getElementById("monitor-sensor").addEventListener("change", renderMonitoring);
  document.getElementById("monitor-range").addEventListener("change", renderMonitoring);
  for (const id of ["analytics-from", "analytics-to"]) {
    document.getElementById(id).addEventListener("change", renderAnalytics);
  }
  for (const id of ["report-from", "report-to"]) {
    document.getElementById(id).addEventListener("change", renderReports);
  }
  document.getElementById("download-report").addEventListener("click", downloadReport);
  window.addEventListener("hashchange", navigateToPage);

  if (!configuredChannelId()) showSetupState();
  else {
    getData();
    loadHistory();
  }
  window.setInterval(getData, 10000);
}

initializeDashboard();
