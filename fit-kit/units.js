export const MM_PER = { mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 };

const UNIT_NAMES = {
  mm: "mm", millimetre: "mm", millimetres: "mm", millimeter: "mm", millimeters: "mm",
  cm: "cm", centimetre: "cm", centimetres: "cm", centimeter: "cm", centimeters: "cm",
  m: "m", metre: "m", metres: "m", meter: "m", meters: "m",
  in: "in", inch: "in", inches: "in", '"': "in", "″": "in",
  ft: "ft", foot: "ft", feet: "ft", "'": "ft", "′": "ft",
};

export class InputProblem extends Error {
  constructor(message, kind = "unverified") {
    super(message);
    this.kind = kind;
  }
}

export function unitOf(text) {
  return UNIT_NAMES[String(text).trim().toLowerCase()] ?? null;
}

export function parseLength(value, what) {
  if (value === undefined || value === null || value === "") throw new InputProblem(`${what} is missing.`);
  if (typeof value === "number") throw new InputProblem(`${what} has no unit (${value}).`);
  const match = /^\s*(-?\d+(?:\.\d+)?)\s*([a-zA-Z"″'′]+)\s*$/.exec(String(value));
  if (!match) throw new InputProblem(`${what} isn't a length: “${value}”.`);
  const unit = unitOf(match[2]);
  if (!unit) throw new InputProblem(`${what} uses an unknown unit: “${match[2]}”.`);
  return Number(match[1]) * MM_PER[unit];
}

export function parseOptionalLength(value, what, fallback) {
  return value === undefined ? fallback : parseLength(value, what);
}

const SIZE_NAMES = ["length", "width", "height"];

export function parseSize(text, what) {
  if (text === undefined || text === null || text === "") throw new InputProblem(`${what} has no package size.`);
  const match = /^\s*([\d.\s×xX*]+?)\s*([a-zA-Z"″]+)\s*$/.exec(String(text));
  if (!match) throw new InputProblem(`${what} size isn't readable: “${text}”.`);
  const unit = unitOf(match[2]);
  if (!unit) throw new InputProblem(`${what} size uses an unknown unit: “${match[2]}”.`);
  const parts = match[1].split(/[×xX*]/).map((part) => part.trim()).filter(Boolean);
  if (parts.some((part) => !/^\d+(?:\.\d+)?$/.test(part))) throw new InputProblem(`${what} size isn't readable: “${text}”.`);
  if (parts.length < 3) throw new InputProblem(`${what} is missing its package ${SIZE_NAMES[parts.length]}.`);
  if (parts.length > 3) throw new InputProblem(`${what} lists more than three package sizes.`);
  return { mm: parts.map((part) => Number(part) * MM_PER[unit]), unit, text: String(text).trim() };
}

export function agreeingSize(primary, alternate, what) {
  const main = parseSize(primary, what);
  if (alternate === undefined) return main;
  const other = parseSize(alternate, what);
  for (let i = 0; i < 3; i++) {
    const gap = Math.abs(main.mm[i] - other.mm[i]);
    if (gap > Math.max(5, 0.01 * main.mm[i])) {
      throw new InputProblem(`${what}'s two size labels disagree on its ${SIZE_NAMES[i]}: ${formatMm(main.mm[i], main.unit)} against ${formatMm(other.mm[i], other.unit)}.`);
    }
  }
  return main;
}

export function formatMm(mm, unit = "mm") {
  const value = mm / MM_PER[unit];
  const rounded = unit === "mm" ? Math.round(value) : Math.round(value * 10) / 10;
  return `${rounded} ${unit}`;
}

export function formatClearance(mm, unit = "mm") {
  if (unit === "in") return `${(Math.floor((mm / 25.4) * 8) / 8).toFixed(2).replace(/\.?0+$/, "")} in`;
  return `${Math.floor(mm)} mm`;
}
