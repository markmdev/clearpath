export const SAMPLE_PRODUCT = {
  sku: "SBX-HALDEN-3S",
  name: "Halden three-seat sofa",
  variant: "oat-linen",
  variantLabel: "oat linen",
  seller: "SplitBox",
};

export const SAMPLE_DIMENSIONS = {
  door: 800,
  leaf: 45,
  entryHall: 1000,
  innerHall: 950,
};

export const DIMENSION_LIMITS = {
  door: { min: 500, max: 1400, label: "Entry door, clear width" },
  leaf: { min: 0, max: 150, label: "Open door leaf takes" },
  entryHall: { min: 700, max: 2000, label: "Entry hall width" },
  innerHall: { min: 700, max: 2000, label: "Inner hall width" },
};

export function dimensionProblem(dimensions) {
  for (const [name, limit] of Object.entries(DIMENSION_LIMITS)) {
    const value = dimensions[name];
    if (!Number.isFinite(value)) return { name, message: `${limit.label} needs a number.` };
    if (value < limit.min || value > limit.max) return { name, message: `${limit.label} must be between ${limit.min} and ${limit.max} mm.` };
  }
  return null;
}

const hall = (leafRemoved, d) => ({
  name: "Sample third-floor walk-up",
  tolerance: "10 mm",
  elements: [
    { kind: "straight", label: "Stair landing", width: "1100 mm", length: "2600 mm" },
    { kind: "door", label: "Flat door", clear: `${d.door} mm`, wall: "120 mm", height: "2030 mm", leaf: { side: "left", intrusion: `${d.leaf} mm`, depth: "820 mm", removed: leafRemoved } },
    { kind: "straight", label: "Entry hall", width: `${d.entryHall} mm`, length: "2400 mm" },
    { kind: "turn", label: "Hall corner", dir: "left", width: `${d.innerHall} mm` },
    { kind: "straight", label: "Inner hall", width: `${d.innerHall} mm`, length: "2700 mm" },
    { kind: "room", label: "Living room", width: "3400 mm", length: "3000 mm" },
  ],
});

export function sampleHome({ leafRemoved = false, dimensions = SAMPLE_DIMENSIONS } = {}) {
  return {
    label: "Sample flat",
    route: hall(leafRemoved, dimensions),
    spots: {
      1: [{ element: 5, along: "1700 mm" }],
      2: [{ element: 5, along: "2620 mm", across: "540 mm", turn: 90 }, { element: 5, along: "2620 mm", across: "-540 mm", turn: 90 }],
      3: [{ element: 5, along: "2620 mm", across: "1080 mm", turn: 90 }, { element: 5, along: "2620 mm", across: "-1080 mm", turn: 90 }, { element: 5, along: "2620 mm", across: "0 mm", turn: 90 }],
    },
    approach: { along: "2000 mm" },
  };
}

export const SAMPLE_ONE_BOX = [
  { id: "sample-sofa", label: "One big box", size: "2240 × 960 × 700 mm", carry: ["on-side"] },
];

export const SAMPLE_SWAP = [
  { id: "sample-left", label: "Left arm section", size: "1020 × 965 × 660 mm", carry: ["on-side"] },
  { id: "sample-right", label: "Right arm section", size: "1020 × 965 × 660 mm", carry: ["on-side"] },
  { id: "sample-middle", label: "Middle section", size: "1020 × 965 × 660 mm", carry: ["on-side"] },
];
