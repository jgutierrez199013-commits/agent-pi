/**
 * Desktop settings and theme.
 *
 * Purple, red and black, generated from two hue knobs rather than
 * hard-coded hex, so "adjustable" means the whole palette moves
 * coherently instead of one button changing colour. Everything derives
 * from `accentHue` (the red) and `purpleHue`.
 *
 * `contrastRatio` exists so the palette can be *tested* rather than
 * eyeballed: dark themes with coloured text are where readability quietly
 * fails, and a slider the user can drag makes that a reachable state
 * rather than a hypothetical one. The suite asserts WCAG AA across the
 * full range of both hues, so the sliders cannot be dragged into an
 * unreadable UI.
 *
 * Plain JavaScript with JSDoc, for the same reason as protocol.mjs:
 * Electron's main process loads it directly, with no build step.
 *
 * @typedef {"compact"|"comfortable"|"roomy"} Density
 * @typedef {"none"|"own"|"all"} Autonomy
 * @typedef {{r:number,g:number,b:number}} Rgb
 * @typedef {{accentHue:number,purpleHue:number,intensity:number,density:Density,
 *            fontSize:number,autonomy:Autonomy,closeToTray:boolean,
 *            startMinimized:boolean,launchAtLogin:boolean,autoUpdate:boolean,
 *            piCommand:string,piArgs:string[],agentRoot:string}} Settings
 */

/** @type {Settings} */
export const DEFAULTS = {
  accentHue: 345,
  purpleHue: 272,
  intensity: 72,
  density: "comfortable",
  fontSize: 14,
  autonomy: "own",
  closeToTray: true,
  startMinimized: false,
  launchAtLogin: false,
  autoUpdate: true,
  piCommand: "pi",
  // Per Pi's RPC docs: `pi --mode rpc --no-session`. `--rpc` is not a flag,
  // and getting it wrong looks like a hang rather than an error.
  piArgs: ["--mode", "rpc", "--no-session"],
  // Where the agent's own git checkout lives. Empty means "work it out at
  // runtime". It must be writable: the agent commits its own soul files,
  // which cannot happen inside an installed app directory under Program
  // Files. The exe is the UI and the updater; this is the thing it edits.
  agentRoot: "",
};

const DENSITIES = ["compact", "comfortable", "roomy"];
const AUTONOMIES = ["none", "own", "all"];

function clamp(n, lo, hi, dflt) {
  const v = typeof n === "number" ? n : Number(n);
  if (!Number.isFinite(v)) return dflt;
  return Math.min(hi, Math.max(lo, v));
}

function wrapHue(n, dflt) {
  const v = typeof n === "number" ? n : Number(n);
  if (!Number.isFinite(v)) return dflt;
  return ((v % 360) + 360) % 360;
}

/**
 * Accept anything from disk and return something usable.
 * A corrupt or hand-edited settings file must never escalate autonomy,
 * so an unrecognised value falls back to the default rather than being
 * coerced.
 * @param {unknown} raw
 * @returns {Settings}
 */
export function normalizeSettings(raw) {
  const r = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const args = Array.isArray(r.piArgs) ? r.piArgs.filter((a) => typeof a === "string") : DEFAULTS.piArgs;
  const cmd = typeof r.piCommand === "string" && r.piCommand.trim() ? r.piCommand.trim() : DEFAULTS.piCommand;
  return {
    accentHue: wrapHue(r.accentHue, DEFAULTS.accentHue),
    purpleHue: wrapHue(r.purpleHue, DEFAULTS.purpleHue),
    intensity: clamp(r.intensity, 20, 100, DEFAULTS.intensity),
    density: DENSITIES.includes(r.density) ? r.density : DEFAULTS.density,
    fontSize: Math.round(clamp(r.fontSize, 11, 22, DEFAULTS.fontSize)),
    autonomy: AUTONOMIES.includes(r.autonomy) ? r.autonomy : DEFAULTS.autonomy,
    closeToTray: typeof r.closeToTray === "boolean" ? r.closeToTray : DEFAULTS.closeToTray,
    startMinimized: typeof r.startMinimized === "boolean" ? r.startMinimized : DEFAULTS.startMinimized,
    launchAtLogin: typeof r.launchAtLogin === "boolean" ? r.launchAtLogin : DEFAULTS.launchAtLogin,
    autoUpdate: typeof r.autoUpdate === "boolean" ? r.autoUpdate : DEFAULTS.autoUpdate,
    piCommand: cmd,
    piArgs: args,
    agentRoot: typeof r.agentRoot === "string" ? r.agentRoot : DEFAULTS.agentRoot,
  };
}

// ------------------------------------------------------------------ colour

/** @returns {Rgb} */
export function hslToRgb(h, s, l) {
  const S = s / 100;
  const L = l / 100;
  const c = (1 - Math.abs(2 * L - 1)) * S;
  const hp = (((h % 360) + 360) % 360) / 60;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  let rgb;
  if (hp < 1) rgb = [c, x, 0];
  else if (hp < 2) rgb = [x, c, 0];
  else if (hp < 3) rgb = [0, c, x];
  else if (hp < 4) rgb = [0, x, c];
  else if (hp < 5) rgb = [x, 0, c];
  else rgb = [c, 0, x];
  const m = L - c / 2;
  return {
    r: Math.round((rgb[0] + m) * 255),
    g: Math.round((rgb[1] + m) * 255),
    b: Math.round((rgb[2] + m) * 255),
  };
}

/** @param {Rgb} c */
export function hex(c) {
  const h = (n) => n.toString(16).padStart(2, "0");
  return `#${h(c.r)}${h(c.g)}${h(c.b)}`;
}

/** @param {string} h */
export function parseHex(h) {
  return {
    r: parseInt(h.slice(1, 3), 16),
    g: parseInt(h.slice(3, 5), 16),
    b: parseInt(h.slice(5, 7), 16),
  };
}

function channelLuminance(v) {
  const s = v / 255;
  return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

/** @param {Rgb} c */
export function relativeLuminance(c) {
  return 0.2126 * channelLuminance(c.r) + 0.7152 * channelLuminance(c.g) + 0.0722 * channelLuminance(c.b);
}

/** WCAG contrast ratio, 1..21. @param {Rgb} a @param {Rgb} b */
export function contrastRatio(a, b) {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/**
 * CSS custom properties for the whole UI.
 *
 * Black base with a purple cast, purple surfaces, red accent. Text
 * lightness is held high enough that AA contrast holds at every hue.
 *
 * @param {Settings} s
 * @returns {Record<string,string>}
 */
export function themeTokens(s) {
  const { accentHue: a, purpleHue: p, intensity } = s;
  const sat = (base) => Math.round((base * intensity) / 72);

  const pad = s.density === "compact" ? 8 : s.density === "roomy" ? 20 : 13;

  return {
    "--bg": hex(hslToRgb(p, sat(38), 4)),
    "--bg-elev": hex(hslToRgb(p, sat(32), 7)),
    "--surface": hex(hslToRgb(p, sat(28), 10)),
    "--surface-hi": hex(hslToRgb(p, sat(26), 14)),
    "--border": hex(hslToRgb(p, sat(30), 22)),
    "--accent": hex(hslToRgb(a, sat(78), 46)),
    "--accent-hi": hex(hslToRgb(a, sat(82), 56)),
    "--purple": hex(hslToRgb(p, sat(70), 62)),
    "--text": hex(hslToRgb(p, 18, 94)),
    "--text-dim": hex(hslToRgb(p, 14, 68)),
    "--text-faint": hex(hslToRgb(p, 12, 50)),
    "--ok": hex(hslToRgb(152, sat(55), 52)),
    "--warn": hex(hslToRgb(38, sat(80), 56)),
    "--pad": `${pad}px`,
    "--gap": `${Math.round(pad * 0.7)}px`,
    "--radius": s.density === "compact" ? "6px" : "10px",
    "--font-size": `${s.fontSize}px`,
    "--line": s.density === "roomy" ? "1.75" : "1.6",
  };
}

/** The colours the theme must keep readable. @param {Settings} s */
export function themeContrast(s) {
  const t = themeTokens(s);
  return {
    text: contrastRatio(parseHex(t["--text"]), parseHex(t["--bg"])),
    dim: contrastRatio(parseHex(t["--text-dim"]), parseHex(t["--bg"])),
    accentOnBg: contrastRatio(parseHex(t["--accent-hi"]), parseHex(t["--bg"])),
  };
}

/** @param {Record<string,string>} theme */
export function toCss(theme) {
  return `:root{${Object.entries(theme)
    .map(([k, v]) => `${k}:${v}`)
    .join(";")}}`;
}
