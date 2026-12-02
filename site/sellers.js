export const SELLERS = [
  {
    id: "splitbox",
    name: "SplitBox",
    link: "SPLITBOX_ORIGIN/splitbox_offers",
    product: { sku: "SBX-HALDEN-3S", name: "Halden three-seat sofa", seller: "SplitBox" },
    finishes: [
      { variant: "oat-linen", label: "Oat linen" },
      { variant: "charcoal-velvet", label: "Charcoal velvet" },
    ],
  },
  {
    id: "fernhouse",
    name: "Fernhouse",
    link: "FERNHOUSE_ORIGIN/fernhouse_offers",
    product: { sku: "FH-OSTRA-3", name: "Ostra 3-seater", seller: "Fernhouse" },
    finishes: [
      { variant: "sand", label: "Sand bouclé" },
      { variant: "moss", label: "Moss cord" },
    ],
  },
];

export function sellerFor(id) {
  return SELLERS.find((seller) => seller.id === id) ?? SELLERS[0];
}

export function productFor(seller, variant) {
  const finish = seller.finishes.find((f) => f.variant === variant) ?? seller.finishes[0];
  return { ...seller.product, variant: finish.variant, variantLabel: finish.label.toLowerCase() };
}
