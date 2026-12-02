import { routePlan } from "../fit-kit/solver.js";
import { checkFit } from "./offer.js";

self.onmessage = ({ data }) => {
  const started = performance.now();
  const fit = checkFit(data.home, data.packages);
  const ms = performance.now() - started;
  self.postMessage({ id: data.id, fit, ms, plan: routePlan(data.home.route) });
};
