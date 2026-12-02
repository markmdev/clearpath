import { InputProblem, agreeingSize } from "./units.js";
import { buildScene, elementAt, pointToWorld, poseIn, readRoute, toWorld } from "./scene.js";
import { clearance, makeBox } from "./geometry.js";
import { certifyPath, firstContact } from "./verify.js";
import { chordCertificate, sliceCertificate } from "./certify.js";
import { latticeSearch, routeWaypoints, shortcut, turnLimit, unwrap } from "./plan.js";

export const VERDICT_LABELS = {
  fits: "Fits this measured route",
  blocked: "Blocked",
  unverified: "Fit not verified",
  unsupported: "Needs a 3D check",
};

const CARRY = {
  flat: { vertical: 2, footprint: [0, 1], words: "flat" },
  "on-side": { vertical: 1, footprint: [0, 2], words: "on its side" },
  "on-end": { vertical: 0, footprint: [1, 2], words: "on its end" },
};
const OUT_OF_PLANE_CARRY = new Set(["tilted", "tilt", "pivot", "angled", "upended", "stand-and-pivot"]);

export function solve(input) {
  let route;
  try {
    route = readRoute(input.route);
  } catch (problem) {
    return refusal(problem);
  }
  const packages = input.packages ?? [];
  if (!packages.length) return refusal(new InputProblem("There's no package to check."));
  let readied;
  try {
    readied = packages.map(readPackage);
  } catch (problem) {
    return refusal(problem);
  }
  const results = [];
  const parked = [];
  for (const pkg of readied) {
    const scene = buildScene(route, parked);
    const result = solvePackage(scene, pkg);
    results.push(result);
    if (result.verdict === "fits" && input.park !== false) parked.push(parkedHole(pkg, result.goalLocal));
  }
  const verdict = results.every((r) => r.verdict === "fits") ? "fits"
    : results.some((r) => r.verdict === "blocked") ? "blocked" : "unverified";
  return { verdict, label: VERDICT_LABELS[verdict], route: route.name, tolerance: route.tolerance, packages: results, scene: sceneSummary(buildScene(route, parked)) };
}

export function routePlan(input) {
  const scene = buildScene(readRoute(input));
  return { ...sceneSummary(scene), gates: scene.gates.map((g) => ({ label: g.label, kind: g.kind, open: g.open })) };
}

function refusal(problem) {
  if (!(problem instanceof InputProblem)) throw problem;
  return { verdict: problem.kind, label: VERDICT_LABELS[problem.kind], reasons: [problem.message], packages: [] };
}

function readPackage(pkg, index) {
  const name = pkg.label ?? pkg.id ?? `Package ${index + 1}`;
  const carryName = String(pkg.carry ?? "flat").toLowerCase();
  if (OUT_OF_PLANE_CARRY.has(carryName)) throw new InputProblem(`${name} would be ${carryName} on the way. Tilting needs a 3D check; this flat check keeps a package on one face the whole way.`, "unsupported");
  const carry = CARRY[carryName];
  if (!carry) throw new InputProblem(`${name}: “${pkg.carry}” isn't a way to carry a package this check knows.`);
  const size = agreeingSize(pkg.size, pkg.size_alt, name);
  const footprint = carry.footprint.map((k) => size.mm[k]);
  return { id: pkg.id ?? `package-${index + 1}`, label: name, size, carry: carryName, carryWords: carry.words, vertical: size.mm[carry.vertical], footprint, box: makeBox(...footprint), start: pkg.start ?? { element: 0 }, goal: pkg.goal, approach: pkg.approach };
}

function parkedHole(pkg, pose) {
  const c = Math.abs(Math.cos(pose.th));
  const s = Math.abs(Math.sin(pose.th));
  const hx = pkg.box.hl * c + pkg.box.hw * s;
  const hy = pkg.box.hl * s + pkg.box.hw * c;
  return { x0: pose.x - hx, y0: pose.y - hy, x1: pose.x + hx, y1: pose.y + hy, label: pkg.label };
}

function solvePackage(scene, pkg) {
  const { box } = pkg;
  const base = { id: pkg.id, label: pkg.label, size: pkg.size.text, carry: pkg.carry, footprint: pkg.footprint.map(Math.round), vertical: Math.round(pkg.vertical) };
  let start;
  let goal;
  let approach = null;
  try {
    start = poseIn(scene, pkg.start);
    const goalSpec = pkg.goal ?? { element: scene.elements.length - 1 };
    goal = poseIn(scene, goalSpec);
    if (pkg.approach) approach = poseIn(scene, { ...goalSpec, ...pkg.approach });
  } catch (problem) {
    return { ...base, ...refusal(problem) };
  }
  const startElement = pkg.start.element;
  const goalElement = (pkg.goal ?? { element: scene.elements.length - 1 }).element;
  const tol = scene.tolerance;
  const notes = [];
  for (const [name, pose] of [["start", start], ["finish", goal]]) {
    const c = clearance(scene, box, pose.x, pose.y, pose.th);
    if (c <= tol) return { ...base, verdict: "unverified", verdictLabel: VERDICT_LABELS.unverified, reasons: [`The ${name} position isn't clear of the walls by ${tol} mm.`] };
  }
  const doors = scene.elements.slice(startElement, goalElement + 1).filter((e) => e.kind === "door");
  const low = doors.find((door) => door.height && pkg.vertical >= door.height);
  const attempt = unwrap(routeWaypoints(scene, box, start, goal, { startElement, goalElement, approach }));
  const world = (poses) => poses.map((pose) => toWorld(scene, pose));
  const blocked = (certificate) => {
    const contact = firstContact(scene, box, attempt);
    return {
      ...base, verdict: "blocked", verdictLabel: VERDICT_LABELS.blocked, certificate, reasons: [certificate.reason],
      attempt: world(attempt),
      contact: contact ? { pose: toWorld(scene, contact.pose), point: contact.point ? pointToWorld(scene, contact.point) : null, segment: contact.segment, t: contact.t, along: contact.along, part: elementAt(scene, contact.pose.x, contact.pose.y)?.label ?? null } : null,
    };
  };
  if (low) return blocked({ kind: "headroom", gate: low.label, reason: `Carried ${pkg.carryWords}, the package stands ${Math.round(pkg.vertical)} mm tall; ${low.label} is ${Math.round(low.height)} mm high.` });
  if (doors.length && doors.some((door) => !door.height)) notes.push("Door height wasn't measured, so headroom isn't checked.");
  const chord = chordCertificate(scene, box, start, goal);
  if (chord) return blocked(chord);
  const hints = turnHints(scene, box, startElement, goalElement);
  if (hints.length) {
    const slice = sliceCertificate(scene, box, start, goal, { hints });
    if (slice) return blocked(slice);
  }
  let path = attempt;
  let check = certifyPath(scene, box, path);
  let evaluations = check.evaluations;
  if (!check.certified) {
    const search = latticeSearch(scene, box, start, goal, { step: latticeStep(scene, box), turns: latticeTurns(box, latticeStep(scene, box)) });
    evaluations += search.evaluations;
    if (search.path) {
      path = shortcut(scene, box, search.path);
      check = certifyPath(scene, box, path);
      evaluations += check.evaluations;
    }
  }
  if (check.certified) {
    const tight = certifyPath(scene, box, path, { tighten: 3 });
    evaluations += tight.evaluations;
    check = tight;
    const where = elementAt(scene, check.limit.pose.x, check.limit.pose.y);
    return {
      ...base, verdict: "fits", verdictLabel: VERDICT_LABELS.fits, notes,
      path: world(path), goalLocal: goal,
      clearance: Math.floor(check.clearance), limitingPart: where?.label ?? null, limitingPose: toWorld(scene, check.limit.pose),
      evaluations,
    };
  }
  const slice = sliceCertificate(scene, box, start, goal, { tries: 11 });
  if (slice) return blocked(slice);
  return { ...base, verdict: "unverified", verdictLabel: VERDICT_LABELS.unverified, reasons: ["No checked path was found, and no proof that none exists. This isn't a no."], attempt: world(attempt), notes };
}

function turnHints(scene, box, from, to) {
  const hints = [];
  for (const element of scene.elements.slice(from, to + 1)) {
    if (element.kind !== "turn") continue;
    const limit = turnLimit(element.a, element.b, box.width);
    if (box.length <= limit.length) continue;
    const heading = Math.atan2(element.dir[1], element.dir[0]);
    hints.push(heading + element.sign * limit.phi, heading - element.sign * (Math.PI / 4));
  }
  return hints;
}

function latticeStep(scene, box) {
  const slack = Math.min(...scene.gates.filter((g) => g.free && g.open > box.width).map((g) => (g.open - box.width) / 2 - scene.tolerance), 120);
  return Math.max(15, Math.min(100, slack));
}

function latticeTurns(box, step) {
  return Math.max(18, Math.min(180, Math.round((Math.PI * box.r) / step)));
}

function sceneSummary(scene) {
  return {
    segments: Array.from({ length: scene.segments.length / 4 }, (_, k) => [pointToWorld(scene, [scene.segments[4 * k], scene.segments[4 * k + 1]]), pointToWorld(scene, [scene.segments[4 * k + 2], scene.segments[4 * k + 3]])]),
    holes: scene.holes.map((h) => ({ label: h.label, corners: [[h.x0, h.y0], [h.x1, h.y0], [h.x1, h.y1], [h.x0, h.y1]].map((p) => pointToWorld(scene, p)) })),
    rects: scene.rects.map((r) => [[r.x0, r.y0], [r.x1, r.y0], [r.x1, r.y1], [r.x0, r.y1]].map((p) => pointToWorld(scene, p))),
    elements: scene.elements.map((e) => ({ label: e.label, kind: e.kind, origin: pointToWorld(scene, e.origin), end: pointToWorld(scene, e.end), inner: e.innerCorner ? pointToWorld(scene, e.innerCorner) : null })),
  };
}

