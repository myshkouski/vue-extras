import { toRaw, ReactiveFlags } from "@vue/reactivity";
import type { CustomReactiveContext } from "./trackers";
import type { CustomReactiveTracker } from "./trackers";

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

  const context: CustomReactiveContext<T> = { target };

  const handler: Partial<ProxyHandler<T>> = {};

  // Default RAW/SKIP traps (innermost layer of the get trap chain)
  handler.get = (target, prop, _receiver) => {
    switch (prop) {
      case ReactiveFlags.RAW:
        return target;
      case ReactiveFlags.SKIP:
        return true;
    }
    return Reflect.get(target, prop, target);
  };

  for (const tracker of trackers) {
    tracker(context, handler);
  }

  return new Proxy(target, handler as ProxyHandler<T>);
}

export type { PropType } from "./types";
export type { CustomReactiveTracker, CustomReactiveContext } from "./trackers";
export { trackGetters, trackSetters, trackActions, trackEvents } from "./trackers";
