import { toRaw, ReactiveFlags } from "@vue/reactivity";
import type { CustomReactiveContext } from "./trackers";
import type { CustomReactiveTracker, TrapName } from "./trackers";
import { createContext } from "./trackers";

// Predefined execution order independent of tracker registration order
const GET_ORDER = ["actionsWrap", "gettersTrack"] as const;
const SET_ORDER = ["gettersTrack", "settersTrack"] as const;
const HAS_ORDER = ["gettersTrack"] as const;
const OWN_KEYS_ORDER = ["gettersTrack", "settersTrack"] as const;
const GET_OWN_PROPERTY_DESCRIPTOR_ORDER = ["gettersTrack"] as const;
const DELETE_PROPERTY_ORDER = ["gettersTrack"] as const;

const TRAP_ORDERS: Record<TrapName, readonly string[]> = {
  get: GET_ORDER,
  has: HAS_ORDER,
  ownKeys: OWN_KEYS_ORDER,
  getOwnPropertyDescriptor: GET_OWN_PROPERTY_DESCRIPTOR_ORDER,
  set: SET_ORDER,
  deleteProperty: DELETE_PROPERTY_ORDER,
};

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

  const { traps } = ctx;

  const handler = {} as any;

  // Build handlers generically from registered traps using predefined ORDER arrays.
  // Only installs traps that have registered implementations.
  for (const trapName of [
    "get",
    "has",
    "ownKeys",
    "getOwnPropertyDescriptor",
    "set",
    "deleteProperty",
  ] as TrapName[]) {
    const order = TRAP_ORDERS[trapName];
    let hasAny = false;

    for (const name of order) {
      if (traps.has(`${trapName}:${name}`)) {
        hasAny = true;
        break;
      }
    }

    if (!hasAny) continue;

    handler[trapName] = buildTrapHandler(ctx, trapName);
  }

  // Ensure get trap exists for ReactiveFlags even with no trackers
  if (!handler.get) {
    handler.get = function (t: T, prop: string | symbol, receiver: any) {
      switch (prop) {
        case ReactiveFlags.RAW:
          return ctx.target;
        case ReactiveFlags.SKIP:
          return true;
      }
      return (ctx.target as any)[prop];
    };
  }

  return new Proxy(target, handler as ProxyHandler<T>) as unknown as T;
}

function buildTrapHandler<T extends object>(
  ctx: CustomReactiveContext<T>,
  trapName: TrapName,
) {
  const traps = ctx.traps;
  const order = TRAP_ORDERS[trapName];

  switch (trapName) {
    case "get":
      return function (t: T, prop: string | symbol, receiver: any) {
        // ReactiveFlags always handled first
        switch (prop) {
          case ReactiveFlags.RAW:
            return ctx.target;
          case ReactiveFlags.SKIP:
            return true;
        }

        for (const name of order) {
          const registration = traps.get(`${trapName}:${name}`);
          if (!registration) continue;
          const result = registration.fn(ctx, prop, receiver);
          if (result !== undefined) return result.value;
        }

        return (ctx.target as any)[prop];
      };

    case "has":
      return function (t: T, prop: string | symbol) {
        for (const name of order) {
          const registration = traps.get(`${trapName}:${name}`);
          if (!registration) continue;
          const result = registration.fn(ctx, prop);
          if (result !== undefined) return result.value as boolean;
        }
        return prop in ctx.target;
      };

    case "ownKeys":
      return function (t: T) {
        for (const name of order) {
          const registration = traps.get(`${trapName}:${name}`);
          if (!registration) continue;
          const result = registration.fn(ctx);
          if (result !== undefined) return result.value;
        }
        return [...Object.getOwnPropertyNames(ctx.target), ...Object.getOwnPropertySymbols(ctx.target)];
      };

    case "getOwnPropertyDescriptor":
      return function (t: T, prop: string | symbol) {
        for (const name of order) {
          const registration = traps.get(`${trapName}:${name}`);
          if (!registration) continue;
          const result = registration.fn(ctx, prop);
          if (result !== undefined) return result.value;
        }
        return Object.getOwnPropertyDescriptor(ctx.target, prop);
      };

    case "set":
      return function (t: T, prop: string | symbol, value: any, receiver: any) {
        for (const name of order) {
          const registration = traps.get(`${trapName}:${name}`);
          if (!registration) continue;
          const result = registration.fn(ctx, prop, value, receiver);
          if (result !== undefined) return result.value;
        }
        (ctx.target as any)[prop] = value;
        return true;
      };

    case "deleteProperty":
      return function (t: T, prop: string | symbol) {
        for (const name of order) {
          const registration = traps.get(`${trapName}:${name}`);
          if (!registration) continue;
          const result = registration.fn(ctx, prop);
          if (result !== undefined) return result.value;
        }
        return delete (ctx.target as any)[prop];
      };
  }
}

export type { PropType } from "./types";
export type { CustomReactiveTracker, CustomReactiveContext, TrapResult, TrapName } from "./trackers";
export { trackGetters, trackSetters, trackActions, trackEvents } from "./trackers";
