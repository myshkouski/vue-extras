import {
  track,
  trigger,
  TrackOpTypes,
  TriggerOpTypes,
  ITERATE_KEY,
  ReactiveFlags,
} from "@vue/reactivity";
import { isFunction, isPromise } from "@vue/shared";
import { onScopeDispose } from "vue";
import type { AnyFn } from "@vueuse/core";
import type { CustomReactiveActionsOptions, CustomReactiveDependencies, PropType } from "./types";
import { triggerDependencies } from "./tracking";

export interface TrapResult<T> {
  value: T;
}

export type TrapFn<T extends object> = (
  ctx: CustomReactiveContext<T>,
  target: T,
  ...args: any[]
) => TrapResult<any> | void;

export const enum Trap {
  REACTIVE_FLAGS,
  METHOD_WRAP,
  GETTER,
  SETTER,
  HAS,
  ITERATE,
  DELETE,
}

const enum ReactiveOp {
  GET,
  HAS,
  ITERATE,
  SET,
  DELETE,
}

const TrapOperations = {
  [ReactiveOp.GET]: [Trap.REACTIVE_FLAGS, Trap.METHOD_WRAP, Trap.GETTER],
  [ReactiveOp.SET]: [Trap.GETTER, Trap.SETTER],
  [ReactiveOp.HAS]: [Trap.HAS],
  [ReactiveOp.ITERATE]: [Trap.ITERATE],
  [ReactiveOp.DELETE]: [Trap.DELETE],
} as const satisfies Record<ReactiveOp, readonly Trap[]>;

const enum Tracker {
  GETTER,
  SETTER,
  HAS,
  ITERATE,
  DELETE,
  METHOD_WRAPPER,
  EVENT_HANDLER,
}

export interface CustomReactiveContext<T extends object> {
  trackers: {
    [Tracker.SETTER]: Record<string | symbol, void>;
    [Tracker.GETTER]: Record<string | symbol, void>;
    [Tracker.HAS]: Record<string | symbol, void>;
    [Tracker.ITERATE]: Record<string | symbol, void>;
    [Tracker.DELETE]: Record<string | symbol, void>;
    [Tracker.METHOD_WRAPPER]: CustomReactiveActionsOptions<T>;
    [Tracker.EVENT_HANDLER]: Record<
      string,
      CustomReactiveDependencies<string | symbol> | undefined
    >;
  };
  // One plain object per trap type, keyed by trap name (no trap kind in key)
  traps: {
    [K in ReactiveOp]: Record<Trap, TrapFn<T>>;
  };
  proxyMethodsMap: WeakMap<AnyFn, AnyFn>;
  handler: Partial<ProxyHandler<T>>;
}

export type CustomReactiveTracker<T extends object> = (
  ctx: CustomReactiveContext<T>,
  target: T,
) => void;

// Sentinel key meaning "track all keys" (used when a tracker is called
// without an explicit props list).
const ALL_KEYS: unique symbol = Symbol("allKeys");

// ============================================================================
// Context creation
// ============================================================================

export function createContext<T extends object>(): CustomReactiveContext<T> {
  return {
    // @ts-expect-error
    trackers: Array.from({ length: 7 }, () => ({})),
    // @ts-expect-error
    traps: Array.from({ length: 5 }, () => ({})),
    proxyMethodsMap: new WeakMap(),
    handler: {},
  };
}

/**
 * Registers a tracker's trap + handler in one place. Every `track*` util that
 * configures a single proxy trap follows the same shape:
 *  1. mark props in the tracker record (or ALL_KEYS when no props given)
 *  2. store the trap fn in ctx.traps[trapKind][trap]
 *  3. build the proxy handler field once (first tracker wins)
 */
function registerTracker<T extends object, H extends keyof ProxyHandler<T>>(
  ctx: CustomReactiveContext<T>,
  opts: {
    tracker: Tracker;
    opType: ReactiveOp;
    trap: Trap;
    trapFn: TrapFn<T>;
    handlerKey: H;
    buildHandler: (ctx: CustomReactiveContext<T>) => ProxyHandler<T>[H];
    props?: readonly PropType<T>[];
    useAllKeys?: boolean;
  },
): void {
  const tracker = ctx.trackers[opts.tracker] as Record<string | symbol, void>;
  if (opts.useAllKeys) {
    tracker[ALL_KEYS] = undefined;
  } else if (opts.props) {
    for (const prop of opts.props) tracker[prop] = undefined;
  }
  ctx.traps[opts.opType][opts.trap] = opts.trapFn;
  ctx.handler[opts.handlerKey] ??= opts.buildHandler(ctx);
}

// ============================================================================
// Shared utilities
// ============================================================================

/**
 * Generic handler builder that iterates through ordered traps,
 * executes each trap, and returns the first non-undefined result.
 * Falls back to `fallback` if no trap handles the operation.
 *
 * Note: ProxyHandler passes `target` as the first argument. Traps receive it
 * as their second parameter after `ctx`, so traps use the proxy handler's
 * target instead of `ctx.target`.
 */
function buildHandler<T extends object, Args extends unknown[], Return>(
  ctx: CustomReactiveContext<T>,
  opType: ReactiveOp,
  fallback: (ctx: CustomReactiveContext<T>, ...args: Args) => Return,
): (...args: Args) => Return {
  return function (...args: Args): Return {
    // ProxyHandler passes target as first arg; traps receive (ctx, target, ...rest)
    const [target, ...rest] = args as unknown as [T, ...unknown[]];
    for (const name of TrapOperations[opType]) {
      const result = ctx.traps[opType][name]?.(ctx, target, ...rest);
      if (result) return result.value;
    }
    return fallback(ctx, ...args);
  };
}

function buildGetHandler<T extends object>(ctx: CustomReactiveContext<T>): ProxyHandler<T>["get"] {
  return buildHandler(
    ctx,
    ReactiveOp.GET,
    (_ctx, _target: T, prop: string | symbol) => (_target as any)[prop],
  );
}

// ============================================================================
// Trackers
// ============================================================================

export function trackGetters<T extends object>(
  props: readonly PropType<T>[],
): CustomReactiveTracker<T> {
  return (ctx) => {
    registerTracker(ctx, {
      tracker: Tracker.GETTER,
      opType: ReactiveOp.GET,
      trap: Trap.GETTER,
      trapFn: (ctx, target, prop) => {
        if (prop in ctx.trackers[Tracker.GETTER]) {
          track(target, TrackOpTypes.GET, prop);
        }
      },
      handlerKey: "get",
      buildHandler: buildGetHandler,
      props,
    });
  };
}

export function trackHas<T extends object>(
  props?: readonly PropType<T>[],
): CustomReactiveTracker<T> {
  return (ctx) => {
    registerTracker(ctx, {
      tracker: Tracker.HAS,
      opType: ReactiveOp.HAS,
      trap: Trap.HAS,
      trapFn: (ctx, target, prop) => {
        const tracker = ctx.trackers[Tracker.HAS];
        if (ALL_KEYS in tracker || prop in tracker) {
          track(target, TrackOpTypes.HAS, prop);
        }
      },
      handlerKey: "has",
      buildHandler: (ctx) =>
        buildHandler(
          ctx,
          ReactiveOp.HAS,
          (_ctx, _target: T, prop: string | symbol) => prop in _target,
        ),
      props,
      useAllKeys: !props,
    });
  };
}

export function trackOwnKeys<T extends object>(
  props?: readonly PropType<T>[],
): CustomReactiveTracker<T> {
  return (ctx) => {
    registerTracker(ctx, {
      tracker: Tracker.ITERATE,
      opType: ReactiveOp.ITERATE,
      trap: Trap.ITERATE,
      trapFn: (ctx, target) => {
        if (Reflect.ownKeys(ctx.trackers[Tracker.ITERATE]).length > 0) {
          track(target, TrackOpTypes.ITERATE, ITERATE_KEY);
        }
      },
      handlerKey: "ownKeys",
      buildHandler: (ctx) =>
        buildHandler(ctx, ReactiveOp.ITERATE, (_ctx, _target: T) => [
          ...Object.getOwnPropertyNames(_target),
          ...Object.getOwnPropertySymbols(_target),
        ]),
      props,
      useAllKeys: !props,
    });
  };
}

export function trackSetters<T extends object>(
  props: readonly PropType<T>[],
): CustomReactiveTracker<T> {
  return (ctx) => {
    registerTracker(ctx, {
      tracker: Tracker.SETTER,
      opType: ReactiveOp.SET,
      trap: Trap.SETTER,
      trapFn: (ctx, target, prop, value, _receiver) => {
        const existed = prop in target;
        const result = Reflect.set(target, prop, value, _receiver);
        if (result === true) {
          if (!existed && Reflect.ownKeys(ctx.trackers[Tracker.ITERATE]).length > 0) {
            trigger(target, TriggerOpTypes.SET, ITERATE_KEY);
          }
          if (prop in ctx.trackers[Tracker.SETTER]) {
            trigger(target, TriggerOpTypes.SET, prop);
          }
        }
        return { value: result };
      },
      handlerKey: "set",
      buildHandler: (ctx) =>
        buildHandler(ctx, ReactiveOp.SET, (_ctx, _target: T, prop: string | symbol, value: any) => {
          (_target as any)[prop] = value;
          return true;
        }),
      props,
    });
  };
}

export function trackDelete<T extends object>(
  props?: readonly PropType<T>[],
): CustomReactiveTracker<T> {
  return (ctx) => {
    registerTracker(ctx, {
      tracker: Tracker.DELETE,
      opType: ReactiveOp.DELETE,
      trap: Trap.DELETE,
      trapFn: (ctx, target, prop) => {
        const existed = prop in target;
        const tracker = ctx.trackers[Tracker.DELETE];
        if (existed && (ALL_KEYS in tracker || prop in tracker)) {
          trigger(target, TriggerOpTypes.DELETE, prop);
        }
        const result = Reflect.deleteProperty(target, prop);
        if (existed && Reflect.ownKeys(ctx.trackers[Tracker.ITERATE]).length > 0) {
          trigger(target, TriggerOpTypes.SET, ITERATE_KEY);
        }
        return { value: result };
      },
      handlerKey: "deleteProperty",
      buildHandler: (ctx) =>
        buildHandler(
          ctx,
          ReactiveOp.DELETE,
          (_ctx, _target: T, prop: string | symbol) => delete (_target as any)[prop],
        ),
      props,
      useAllKeys: !props,
    });
  };
}

export function trackActions<T extends object>(
  actions: CustomReactiveActionsOptions<T>,
): CustomReactiveTracker<T> {
  return (ctx) => {
    const { handler } = ctx;

    Object.assign(ctx.trackers[Tracker.METHOD_WRAPPER], actions);

    ctx.traps[ReactiveOp.GET][Trap.METHOD_WRAP] = (ctx, target, prop) => {
      if (Object.keys(ctx.trackers[Tracker.METHOD_WRAPPER]).length === 0) return;

      const value = Reflect.get(target, prop, target) as AnyFn;
      if (!isFunction(value)) return;

      const deps = ctx.trackers[Tracker.METHOD_WRAPPER][
        prop as keyof (typeof ctx.trackers)[Tracker.METHOD_WRAPPER]
      ] as CustomReactiveDependencies<PropType<T>> | undefined;

      let proxyMethod = ctx.proxyMethodsMap.get(value);
      if (!proxyMethod) {
        if (deps) {
          proxyMethod = (...args: Parameters<typeof value>) => {
            const result = value.apply(target, args);

            if (isPromise(result)) {
              return result.then((result) => {
                triggerDependencies(target, deps);
                return result;
              });
            }

            triggerDependencies(target, deps);

            return result;
          };
        } else {
          proxyMethod = value.bind(target);
        }

        ctx.proxyMethodsMap.set(value, proxyMethod);
      }

      return { value: proxyMethod };
    };

    // get handler already built by trackGetters if present
    handler.get ??= buildGetHandler(ctx);
  };
}

export function trackEvents<T extends EventTarget>(
  events: Record<string, CustomReactiveDependencies<string | symbol> | undefined>,
): CustomReactiveTracker<T> {
  return (ctx, target) => {
    Object.assign(ctx.trackers[Tracker.EVENT_HANDLER], events);

    for (const [eventType, dep] of Object.entries(ctx.trackers[Tracker.EVENT_HANDLER])) {
      if (!dep) continue;
      const cb = () => {
        triggerDependencies(target, dep);
      };
      target.addEventListener(eventType, cb);
      onScopeDispose(() => {
        target.removeEventListener(eventType, cb);
      });
    }
  };
}

export function trackReactiveFlags<T extends object>(ctx: CustomReactiveContext<T>): void {
  const { handler } = ctx;

  ctx.traps[ReactiveOp.GET][Trap.REACTIVE_FLAGS] = (ctx, target, prop) => {
    switch (prop) {
      case ReactiveFlags.RAW:
        return { value: target };
      case ReactiveFlags.SKIP:
        return { value: true };
    }
  };

  // Ensure get handler exists to dispatch traps
  handler.get ??= buildGetHandler(ctx);
}
