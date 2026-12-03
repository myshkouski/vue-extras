import { toRaw, ReactiveFlags } from "@vue/reactivity";
import type { CustomReactiveContext } from "./trackers";
import type { CustomReactiveTracker } from "./trackers";
import { createContext } from "./trackers";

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

  const { handler } = ctx;

  // Ensure get trap exists for ReactiveFlags (RAW/SKIP).
  // If trackers already registered get, wrap it to handle ReactiveFlags first.
  if (!handler.get) {
    handler.get = function (t, prop, receiver) {
      switch (prop) {
        case ReactiveFlags.RAW:
          return ctx.target;
        case ReactiveFlags.SKIP:
          return true;
      }
      return Reflect.get(t, prop, ctx.target);
    };
  } else {
    const originalGet = handler.get;
    handler.get = function (t, prop, receiver) {
      switch (prop) {
        case ReactiveFlags.RAW:
          return ctx.target;
        case ReactiveFlags.SKIP:
          return true;
      }
      return originalGet!(t, prop, receiver);
    };
  }

  return new Proxy(target, handler as ProxyHandler<T>) as unknown as T;
}

export type { PropType } from "./types";
export type { CustomReactiveTracker, CustomReactiveContext, TrapResult } from "./trackers";
export { trackGetters, trackSetters, trackActions, trackEvents, trackReactiveFlags } from "./trackers";
