import { toRaw } from "@vue/reactivity";
import { createContext } from "./proxy";
import { trackReactiveFlags } from "./trackers";
import type { CustomReactiveTracker } from "./proxy";

/**
 * Creates a reactive proxy around `target` using tracker functions that each
 * configure part of the proxy's reactivity. Trackers are standalone, composable
 * functions: `trackGetters`, `trackHas`, `trackOwnKeys`, `trackDelete`, `trackSetters`, `trackMethods`, `trackEvents`.
 *
 * @example
 * ```ts
 * import { customReactive, trackGetters, trackHas, trackOwnKeys, trackDelete, trackSetters, trackMethods } from "customReactive"
 *
 * const proxy = customReactive(rawTarget, [
 *   trackGetters(["prop"]),
 *   trackHas(["prop"]),
 *   trackOwnKeys(),
 *   trackDelete(["prop"]),
 *   trackSetters(["prop"]),
 *   trackMethods({ increment: ["value"] }),
 * ])
 * ```
 *
 * @typeParam T - The shape of the target object.
 * @param target - The raw object to make reactive. It is unwrapped via {@link toRaw}.
 * @param trackers - Composable tracker functions that configure the proxy's reactivity.
 * @returns A proxy of `target` with reactive tracking for configured properties.
 */
export function customReactive<T extends object>(
  target: T,
  trackers: readonly CustomReactiveTracker<T>[],
): T {
  target = toRaw(target);

  const ctx = createContext<T>();

  // Ensure ReactiveFlags trap is registered if no tracker added it
  trackReactiveFlags<T>(ctx);

  for (const tracker of trackers) {
    tracker(ctx, target);
  }

  return new Proxy(target, ctx.handler);
}
