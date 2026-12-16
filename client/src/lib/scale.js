// Small chart helpers: nice ticks and the sequential colour ramp for intensity.

export function niceMax(max, ticks = 4) {
  if (!(max > 0)) return 100;
  const raw = max / ticks;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * pow).find((s) => s >= raw);
  return { max: step * Math.ceil(max / step), step };
}

export function ticks(max, count = 4) {
  const { max: top, step } = niceMax(max, count);
  const out = [];
  for (let v = 0; v <= top + step / 2; v += step) out.push(Math.round(v * 100) / 100);
  return { top, ticks: out };
}

// One hue (amber), light → dark for more carbon on the light theme; the dark theme flips the
// anchor so low values recede into the dark surface. Domain is fixed at 0-400 gCO2/kWh so the
// same colour means the same intensity on every page.
const RAMPS = {
  light: ['#feeadb', '#f9d2b4', '#f0b788', '#e29858', '#cf7b26', '#b15f00', '#8d4a00', '#6a3500'],
  dark: ['#352211', '#522e0b', '#733d00', '#965200', '#bb6802', '#d98432', '#efa464', '#ffc798'],
};
export const RAMP_MAX = 400;

const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const lum = ([r, g, b]) => {
  const f = (c) => ((c /= 255) <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
};

export function rampColor(value, theme = 'dark') {
  const stops = RAMPS[theme] ?? RAMPS.dark;
  const t = Math.max(0, Math.min(1, value / RAMP_MAX)) * (stops.length - 1);
  const i = Math.min(stops.length - 2, Math.floor(t));
  const f = t - i;
  const a = hex(stops[i]);
  const b = hex(stops[i + 1]);
  const rgb = a.map((c, k) => Math.round(c + (b[k] - c) * f));
  return { fill: `rgb(${rgb.join(',')})`, ink: lum(rgb) > 0.32 ? '#0b0b0b' : '#ffffff' };
}

export const rampStops = (theme) => RAMPS[theme] ?? RAMPS.dark;
