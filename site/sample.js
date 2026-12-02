export const SAMPLE_PRODUCT = {
  sku: "SBX-HALDEN-3S",
  name: "Halden three-seat sofa",
  variant: "oat-linen",
  variantLabel: "oat linen",
  seller: "SplitBox",
};

const hall = (leafRemoved) => ({
  name: "Sample third-floor walk-up",
  tolerance: "10 mm",
  elements: [
    { kind: "straight", label: "Stair landing", width: "1100 mm", length: "2600 mm" },
    { kind: "door", label: "Flat door", clear: "800 mm", wall: "120 mm", height: "2030 mm", leaf: { side: "left", intrusion: "45 mm", depth: "820 mm", removed: leafRemoved } },
    { kind: "straight", label: "Entry hall", width: "1000 mm", length: "2400 mm" },
    { kind: "turn", label: "Hall corner", dir: "left", width: "950 mm" },
    { kind: "straight", label: "Inner hall", width: "950 mm", length: "2700 mm" },
    { kind: "room", label: "Living room", width: "3400 mm", length: "3000 mm" },
  ],
});

export function sampleHome({ leafRemoved = false } = {}) {
  return {
    label: "Sample flat",
    route: hall(leafRemoved),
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
