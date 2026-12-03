import { toRaw, ReactiveFlags } from "@vue/reactivity";
import { onScopeDispose } from "vue";
import type { CustomReactiveContext } from "./trackers";
import type { CustomReactiveTracker } from "./trackers";
import { createContext } from "./trackers";
import { triggerDependencies } from "./tracking";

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

  // Ensure get trap exists for ReactiveFlags
  if (!handler.get) {
    handler.get = function (t, prop, receiver) {
      switch (prop) {
        case ReactiveFlags.RAW:
          return target;
        case ReactiveFlags.SKIP:
          return true;
      }
      return Reflect.get(t, prop, target);
    };
  } else {
    // Wrap existing get to handle ReactiveFlags first
    const originalGet = handler.get;
    handler.get = function (t, prop, receiver) {
      switch (prop) {
        case ReactiveFlags.RAW:
          return target;
        case ReactiveFlags.SKIP:
          return true;
      }
      return originalGet!(t, prop, receiver);
    };
  }

  // Event listeners (no Proxy trap)
  const events = ctx.props.events;
  for (const [eventType, dep] of Object.entries(events)) {
    if (dep) {
      const cb = () => {
        triggerDependencies(target, dep);
      };
      const eventTarget = target as EventTarget;
      eventTarget.addEventListener(eventType, cb);
      onScopeDispose(() => {
        eventTarget.removeEventListener(eventType, cb);
      });
    }
  }

  return new Proxy(target, handler as ProxyHandler<T>) as unknown as T;
}

export type { PropType } from "./types";
export type { CustomReactiveTracker, CustomReactiveContext } from "./trackers";
export { trackGetters, trackSetters, trackActions, trackEvents } from "./trackers";