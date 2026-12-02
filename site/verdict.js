const spareOf = (fit) => Math.min(...fit.packages.map((p) => p.clearance));

export function blockedAt(pkg) {
  const where = pkg.certificate?.gate ?? pkg.contact?.part ?? "the route";
  if (pkg.certificate?.kind === "opening") return `Too wide for the ${where.toLowerCase()}`;
  if (pkg.certificate?.kind === "headroom") return `Too tall for the ${where.toLowerCase()}`;
  return "Jams at the hall corner";
}

export function present(fit, { who = null, invalid = null } = {}) {
  if (invalid) {
    return {
      tone: "invalid",
      headline: "Check that measurement",
      detail: invalid.message,
      status: "Waiting for a valid measurement",
      aria: "Floor plan: waiting for a valid measurement. No verdict is shown.",
    };
  }
  const many = (fit.packages?.length ?? 1) > 1;
  const subject = who ? `${who}'s ${many ? "boxes" : "box"}` : many ? "These boxes" : "This box";
  if (fit.verdict === "fits") {
    const spare = spareOf(fit);
    return {
      tone: "fit",
      headline: `${subject} ${many ? "fit" : "fits"} this measured route`,
      status: `Fits this measured route · ${spare} mm to spare`,
      aria: `Floor plan: ${subject.replace(/^Th/, "th")} ${many ? "fit" : "fits"} this measured route, with ${spare} mm to spare on the whole way in.`,
    };
  }
  if (fit.verdict === "blocked") {
    const reason = blockedAt(fit.packages?.find((p) => p.verdict === "blocked") ?? fit);
    return {
      tone: "jam",
      headline: `${subject} ${many ? "jam" : "jams"}`,
      status: reason,
      aria: `Floor plan: ${subject.replace(/^Th/, "th")} ${many ? "jam" : "jams"}. ${reason}.`,
    };
  }
  const reason = fit.packages?.find((p) => p.verdict !== "fits")?.reasons?.[0] ?? fit.reasons?.[0] ?? "No checked path was found, and no proof that none exists.";
  return {
    tone: "unknown",
    headline: "Fit not verified",
    detail: reason,
    status: "Fit not verified",
    aria: `Floor plan: fit not verified. ${reason}`,
  };
}
