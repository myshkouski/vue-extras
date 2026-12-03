import { toRaw } from "@vue/reactivity";
import type { CustomReactiveContext } from "./trackers";
import type { CustomReactiveTracker } from "./trackers";
import { createContext, trackReactiveFlags } from "./trackers";

/**
 * Creates a reactive proxy around `target` using tracker functions that each
 * configure part of the proxy's reactivity. Trackers are standalone, composable
 * functions: `trackGetters`, `trackSetters`, `trackActions`, `trackEvents`.
 *
 * @example
 * ```ts
 * import { customReactive, trackGetters, trackSetters, trackActions } from "customReactive"
 *
 * const proxy = customReactive(rawTarget, [
 *   trackGetters(["prop"]),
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

  const ctx = createContext(target);

  for (const tracker of trackers) {
    tracker(ctx);
  }

  // Ensure ReactiveFlags trap is registered if no tracker added it
  trackReactiveFlags<T>(ctx);

  return new Proxy(target, ctx.handler) as T;
}

export type { PropType } from "./types";
export type { CustomReactiveTracker, CustomReactiveContext, TrapResult, TrapName } from "./trackers";
export { trackGetters, trackSetters, trackActions, trackEvents, trackReactiveFlags, GET_ORDER, SET_ORDER, HAS_ORDER, OWN_KEYS_ORDER, GET_OWN_PROPERTY_DESCRIPTOR_ORDER, DELETE_PROPERTY_ORDER } from "./trackers";
