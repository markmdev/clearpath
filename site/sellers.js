export const SELLERS = [
  {
    id: "splitbox",
    name: "SplitBox",
    link: "SPLITBOX_ORIGIN/splitbox_offers",
    product: { sku: "SBX-HALDEN-3S", name: "Halden three-seat sofa", variant: "oat-linen", variantLabel: "oat linen", seller: "SplitBox" },
  },
  {
    id: "fernhouse",
    name: "Fernhouse",
    link: "FERNHOUSE_ORIGIN/fernhouse_offers",
    product: { sku: "FH-OSTRA-3", name: "Ostra 3-seater", variant: "sand", variantLabel: "sand bouclé", seller: "Fernhouse" },
  },
];

export function sellerFor(id) {
  return SELLERS.find((seller) => seller.id === id) ?? SELLERS[0];
}
