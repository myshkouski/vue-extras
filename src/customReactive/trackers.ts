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

enum TrapName {
  GET,
  HAS,
  OWN_KEYS,
  SET,
  DELETE_PROPERTY,
}

enum Tracker {
  GETTER,
  SETTER,
  HAS,
  ITERATE,
  DELETE,
  METHOD_WRAPPER,
  EVENT_HANDLER,
}

export interface CustomReactiveContext<T extends object> {
  readonly trackers: {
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
    [K in TrapName]: Record<Trap, TrapFn<T>>;
  };
  proxyMethodsMap: WeakMap<AnyFn, AnyFn>;
  handler: Partial<ProxyHandler<T>>;
}

export type CustomReactiveTracker<T extends object> = (ctx: CustomReactiveContext<T>) => void;

export enum Trap {
  REACTIVE_FLAGS,
  METHOD_WRAP,
  EVENT_HANDLER,
  GETTER,
  SETTER,
  HAS,
  ITERATE,
  DELETE,
}

// Sentinel key meaning "track all keys" (used when a tracker is called
// without an explicit props list).
const ALL_KEYS: unique symbol = Symbol("allKeys");

// Predefined execution order independent of tracker registration order
const GET_ORDER: Trap[] = [Trap.REACTIVE_FLAGS, Trap.METHOD_WRAP, Trap.EVENT_HANDLER, Trap.GETTER];
const SET_ORDER: Trap[] = [Trap.GETTER, Trap.SETTER];
const HAS_ORDER: Trap[] = [Trap.HAS];
const OWN_KEYS_ORDER: Trap[] = [Trap.ITERATE];
const DELETE_PROPERTY_ORDER: Trap[] = [Trap.DELETE];

// ============================================================================
// Context creation
// ============================================================================

function objectArray(length: number): {}[] {
  return Array.from({ length }, () => ({}));
}

export function createContext<T extends object>(): CustomReactiveContext<T> {
  return {
    // @ts-expect-error
    trackers: objectArray(Object.keys(Tracker).filter(isNaN).length),
    // @ts-expect-error
    traps: objectArray(Object.keys(TrapName).filter(isNaN).length),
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
    trackerIndex: Tracker;
    trapKind: TrapName;
    trap: Trap;
    trapFn: TrapFn<T>;
    handlerKey: H;
    buildHandler: (
      ctx: CustomReactiveContext<T>,
      order: readonly Trap[],
    ) => ProxyHandler<T>[H];
    order: readonly Trap[];
    props?: readonly PropType<T>[];
    useAllKeys?: boolean;
  },
): void {
  const tracker = ctx.trackers[opts.trackerIndex] as Record<string | symbol, void>;
  if (opts.useAllKeys) {
    tracker[ALL_KEYS] = undefined;
  } else if (opts.props) {
    for (const prop of opts.props) tracker[prop] = undefined;
  }
  ctx.traps[opts.trapKind][opts.trap] = opts.trapFn;
  ctx.handler[opts.handlerKey] ??= opts.buildHandler(
    ctx,
    opts.order,
  );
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
  trapKind: TrapName,
  order: readonly Trap[],
  fallback: (ctx: CustomReactiveContext<T>, ...args: Args) => Return,
): (...args: Args) => Return {
  return function (...args: Args): Return {
    // ProxyHandler passes target as first arg; traps receive (ctx, target, ...rest)
    const [target, ...rest] = args as unknown as [T, ...unknown[]];
    for (const name of order) {
      const result = ctx.traps[trapKind][name]?.(ctx, target, ...rest);
      if (result) return result.value;
    }
    return fallback(ctx, ...args);
  };
}

function createProxyMethod<T extends object, Fn extends AnyFn>(
  target: T,
  originalMethod: Fn,
  proxyMethodsMap: WeakMap<AnyFn, AnyFn>,
  deps: CustomReactiveDependencies<PropType<T>> | undefined,
): AnyFn {
  let proxyMethod: AnyFn;

  if (proxyMethodsMap.has(originalMethod)) {
    proxyMethod = proxyMethodsMap.get(originalMethod)!;
  } else {
    if (deps) {
      proxyMethod = (...args: Parameters<Fn>) => {
        const result = originalMethod.apply(target, args);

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
      proxyMethod = originalMethod.bind(target);
    }

    proxyMethodsMap.set(originalMethod, proxyMethod);
  }

  return proxyMethod;
}

// ============================================================================
// Individual trap implementations - each does ONE thing
// Returns undefined to skip (try next trap),
// or TrapResult with value to handle (value can be undefined)
// ============================================================================

/** ReactiveFlags handling - intercepts RAW/SKIP first */
export function trapReactiveFlags<T extends object>(
  ctx: CustomReactiveContext<T>,
  target: T,
  prop: string | symbol,
  _receiver: any,
): TrapResult<any> | undefined {
  switch (prop) {
    case ReactiveFlags.RAW:
      return { value: target };
    case ReactiveFlags.SKIP:
      return { value: true };
  }
}

/** Getters tracking - tracks GET for configured props */
function trapGettersTrack<T extends object>(
  ctx: CustomReactiveContext<T>,
  target: T,
  prop: string | symbol,
  _receiver: any,
) {
  if (prop in ctx.trackers[Tracker.GETTER]) {
    track(target, TrackOpTypes.GET, prop);
  }
}

/** Actions wrapping - wraps methods with dependency triggering */
function trapActionsWrap<T extends object>(
  ctx: CustomReactiveContext<T>,
  target: T,
  prop: string | symbol,
  _receiver: any,
): TrapResult<any> | undefined {
  if (Object.keys(ctx.trackers[Tracker.METHOD_WRAPPER]).length === 0) return;

  const value = Reflect.get(target, prop, target);
  if (!isFunction(value)) return;

  const deps = ctx.trackers[Tracker.METHOD_WRAPPER][
    prop as keyof (typeof ctx.trackers)[Tracker.METHOD_WRAPPER]
  ] as CustomReactiveDependencies<PropType<T>> | undefined;

  return { value: createProxyMethod(target, value as AnyFn, ctx.proxyMethodsMap, deps) };
}

/** HAS tracking - tracks HAS for configured props (or all when ALL_KEYS set) */
function trapHasTrack<T extends object>(
  ctx: CustomReactiveContext<T>,
  target: T,
  prop: string | symbol,
) {
  const tracker = ctx.trackers[Tracker.HAS];
  if (ALL_KEYS in tracker || prop in tracker) {
    track(target, TrackOpTypes.HAS, prop);
  }
}

/** ownKeys tracking - tracks ITERATE if any ITERATE subscriber exists */
function trapOwnKeysTrack<T extends object>(ctx: CustomReactiveContext<T>, target: T) {
  if (Reflect.ownKeys(ctx.trackers[Tracker.ITERATE]).length > 0) {
    track(target, TrackOpTypes.ITERATE, ITERATE_KEY);
  }
}

/** SET - handles Reflect.set + new prop ITERATE + setter triggers */
function trapSetTrack<T extends object>(
  ctx: CustomReactiveContext<T>,
  target: T,
  prop: string | symbol,
  value: any,
  _receiver: any,
): TrapResult<boolean> {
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
}

/** DELETE - triggers DELETE for tracked props + ITERATE if iterated */
function trapDeleteTrack<T extends object>(
  ctx: CustomReactiveContext<T>,
  target: T,
  prop: string | symbol,
): TrapResult<boolean> {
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
}

// ============================================================================
// Handler builders - each builds one ProxyHandler trap field
// Delegates to the shared buildHandler utility
// ============================================================================

function buildGetHandler<T extends object>(
  ctx: CustomReactiveContext<T>,
  order: readonly Trap[],
): ProxyHandler<T>["get"] {
  return buildHandler(
    ctx,
    TrapName.GET,
    order,
    (_ctx, _target: T, prop: string | symbol) => (_target as any)[prop],
  );
}

function buildHasHandler<T extends object>(
  ctx: CustomReactiveContext<T>,
  order: readonly Trap[],
): ProxyHandler<T>["has"] {
  return buildHandler(
    ctx,
    TrapName.HAS,
    order,
    (_ctx, _target: T, prop: string | symbol) => prop in _target,
  );
}

function buildOwnKeysHandler<T extends object>(
  ctx: CustomReactiveContext<T>,
  order: readonly Trap[],
): ProxyHandler<T>["ownKeys"] {
  return buildHandler(ctx, TrapName.OWN_KEYS, order, (_ctx, _target: T) => [
    ...Object.getOwnPropertyNames(_target),
    ...Object.getOwnPropertySymbols(_target),
  ]);
}

function buildSetHandler<T extends object>(
  ctx: CustomReactiveContext<T>,
  order: readonly Trap[],
): ProxyHandler<T>["set"] {
  return buildHandler(
    ctx,
    TrapName.SET,
    order,
    (_ctx, _target: T, prop: string | symbol, value: any) => {
      (_target as any)[prop] = value;
      return true;
    },
  );
}

function buildDeletePropertyHandler<T extends object>(
  ctx: CustomReactiveContext<T>,
  order: readonly Trap[],
): ProxyHandler<T>["deleteProperty"] {
  return buildHandler(
    ctx,
    TrapName.DELETE_PROPERTY,
    order,
    (_ctx, _target: T, prop: string | symbol) => delete (_target as any)[prop],
  );
}

export function trackGetters<T extends object>(
  props: readonly PropType<T>[],
): CustomReactiveTracker<T> {
  return (ctx) => {
    registerTracker(ctx, {
      trackerIndex: Tracker.GETTER,
      trapKind: TrapName.GET,
      trap: Trap.GETTER,
      trapFn: trapGettersTrack,
      handlerKey: "get",
      buildHandler: buildGetHandler,
      order: GET_ORDER,
      props,
    });
  };
}

export function trackHas<T extends object>(
  props?: readonly PropType<T>[],
): CustomReactiveTracker<T> {
  return (ctx) => {
    registerTracker(ctx, {
      trackerIndex: Tracker.HAS,
      trapKind: TrapName.HAS,
      trap: Trap.HAS,
      trapFn: trapHasTrack,
      handlerKey: "has",
      buildHandler: buildHasHandler,
      order: HAS_ORDER,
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
      trackerIndex: Tracker.ITERATE,
      trapKind: TrapName.OWN_KEYS,
      trap: Trap.ITERATE,
      trapFn: trapOwnKeysTrack,
      handlerKey: "ownKeys",
      buildHandler: buildOwnKeysHandler,
      order: OWN_KEYS_ORDER,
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
      trackerIndex: Tracker.SETTER,
      trapKind: TrapName.SET,
      trap: Trap.SETTER,
      trapFn: trapSetTrack,
      handlerKey: "set",
      buildHandler: buildSetHandler,
      order: SET_ORDER,
      props,
    });
  };
}

export function trackDelete<T extends object>(
  props?: readonly PropType<T>[],
): CustomReactiveTracker<T> {
  return (ctx) => {
    registerTracker(ctx, {
      trackerIndex: Tracker.DELETE,
      trapKind: TrapName.DELETE_PROPERTY,
      trap: Trap.DELETE,
      trapFn: trapDeleteTrack,
      handlerKey: "deleteProperty",
      buildHandler: buildDeletePropertyHandler,
      order: DELETE_PROPERTY_ORDER,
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

    ctx.traps[TrapName.GET][Trap.METHOD_WRAP] = trapActionsWrap;

    // get handler already built by trackGetters if present
    handler.get ??= buildGetHandler(ctx, GET_ORDER);
  };
}

export function trackEvents<T extends EventTarget>(
  events: Record<string, CustomReactiveDependencies<string | symbol> | undefined>,
): CustomReactiveTracker<T> {
  return (ctx) => {
    Object.assign(ctx.trackers[Tracker.EVENT_HANDLER], events);
  };
}

/**
 * Builds event listeners for all events registered via {@link trackEvents}.
 * Called by {@link customReactive} after all trackers have run, since `target`
 * is no longer stored on the context.
 */
export function buildEventListenerHandler<T extends object>(
  ctx: CustomReactiveContext<T>,
  target: T,
): void {
  const eventTarget = target as unknown as EventTarget;
  for (const [eventType, dep] of Object.entries(ctx.trackers[Tracker.EVENT_HANDLER])) {
    if (!dep) continue;
    const cb = () => {
      triggerDependencies(target, dep as CustomReactiveDependencies<string | symbol>);
    };
    eventTarget.addEventListener(eventType, cb);
    onScopeDispose(() => {
      eventTarget.removeEventListener(eventType, cb);
    });
  }
}

export function trackReactiveFlags<T extends object>(ctx: CustomReactiveContext<T>): void {
  const { handler } = ctx;

  ctx.traps[TrapName.GET][Trap.REACTIVE_FLAGS] = trapReactiveFlags;

  // Ensure get handler exists to dispatch traps
  handler.get ??= buildGetHandler(ctx, GET_ORDER);
}
