import { toRaw } from "@vue/reactivity";
import type { CustomReactiveTracker } from "./trackers";
import { createContext, trackReactiveFlags, buildEventListenerHandler } from "./trackers";

/**
 * Creates a reactive proxy around `target` using tracker functions that each
 * configure part of the proxy's reactivity. Trackers are standalone, composable
 * functions: `trackGetters`, `trackHas`, `trackOwnKeys`, `trackDelete`, `trackSetters`, `trackActions`, `trackEvents`.
 *
 * @example
 * ```ts
 * import { customReactive, trackGetters, trackHas, trackOwnKeys, trackDelete, trackSetters, trackActions } from "customReactive"
 *
 * const proxy = customReactive(rawTarget, [
 *   trackGetters(["prop"]),
 *   trackHas(["prop"]),
 *   trackOwnKeys(),
 *   trackDelete(["prop"]),
 *   trackSetters(["prop"]),
 *   trackActions({ increment: ["value"] }),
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
    tracker(ctx);
  }

  // Set up event listeners registered via trackEvents. target is no longer
  // stored on the context, so it is passed explicitly here.
  buildEventListenerHandler(ctx, target);

  return new Proxy(target, ctx.handler);
}

export type { PropType } from "./types";
export type { CustomReactiveTracker, CustomReactiveContext } from "./trackers";
export {
  trackGetters,
  trackHas,
  trackOwnKeys,
  trackDelete,
  trackSetters,
  trackActions,
  trackEvents,
} from "./trackers";
