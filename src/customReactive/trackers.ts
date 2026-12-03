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
  readonly target: T;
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
const GET_ORDER: Trap[] = [Trap.REACTIVE_FLAGS, Trap.METHOD_WRAP, Trap.GETTER];
const SET_ORDER: Trap[] = [Trap.GETTER, Trap.SETTER];
const HAS_ORDER: Trap[] = [Trap.HAS];
const OWN_KEYS_ORDER: Trap[] = [Trap.ITERATE];
const DELETE_PROPERTY_ORDER: Trap[] = [Trap.DELETE];

// ============================================================================
// Context creation
// ============================================================================


function objectArray(length: number): {}[] {
  return Array.from({ length }, () => ({}))
}

export function createContext<T extends object>(target: T): CustomReactiveContext<T> {
  return {
    target,
    // @ts-expect-error
    trackers: objectArray(7),
    // @ts-expect-error
    traps: objectArray(6),
    proxyMethodsMap: new WeakMap(),
    handler: {},
  };
}

// ============================================================================
// Shared utilities
// ============================================================================

/**
 * Generic handler builder that iterates through ordered traps,
 * executes each trap, and returns the first non-undefined result.
 * Falls back to `fallback` if no trap handles the operation.
 *
 * Note: ProxyHandler passes `target` as the first argument, but trap functions
 * expect arguments without the target (e.g., `(ctx, prop, receiver)` for get).
 * So we slice off the first argument when calling traps.
 */
function buildHandler<T extends object, Args extends unknown[], Return>(
  ctx: CustomReactiveContext<T>,
  trapKind: TrapName,
  order: readonly Trap[],
  fallback: (ctx: CustomReactiveContext<T>, ...args: Args) => Return,
): (...args: Args) => Return {
  return function (...args: Args): Return {
    // ProxyHandler passes target as first arg; traps don't expect it
    const trapArgs = args.slice(1) as unknown[];
    for (const name of order) {
      const result = ctx.traps[trapKind][name]?.(ctx, ...trapArgs);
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
  prop: string | symbol,
  _receiver: any,
): TrapResult<any> | undefined {
  const { target } = ctx;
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
  prop: string | symbol,
  _receiver: any,
) {
  if (prop in ctx.trackers[Tracker.GETTER]) {
    track(ctx.target, TrackOpTypes.GET, prop);
  }
}

/** Actions wrapping - wraps methods with dependency triggering */
function trapActionsWrap<T extends object>(
  ctx: CustomReactiveContext<T>,
  prop: string | symbol,
  _receiver: any,
): TrapResult<any> | undefined {
  if (Object.keys(ctx.trackers[Tracker.METHOD_WRAPPER]).length === 0) return;

  const value = Reflect.get(ctx.target, prop, ctx.target);
  if (!isFunction(value)) return;

  const deps = ctx.trackers[Tracker.METHOD_WRAPPER][
    prop as keyof (typeof ctx.trackers)[Tracker.METHOD_WRAPPER]
  ] as CustomReactiveDependencies<PropType<T>> | undefined;

  return { value: createProxyMethod(ctx.target, value as AnyFn, ctx.proxyMethodsMap, deps) };
}

/** HAS tracking - tracks HAS for configured props (or all when ALL_KEYS set) */
function trapHasTrack<T extends object>(ctx: CustomReactiveContext<T>, prop: string | symbol) {
  const tracker = ctx.trackers[Tracker.HAS];
  if (ALL_KEYS in tracker || prop in tracker) {
    track(ctx.target, TrackOpTypes.HAS, prop);
  }
}

/** ownKeys tracking - tracks ITERATE if any ITERATE subscriber exists */
function trapOwnKeysTrack<T extends object>(ctx: CustomReactiveContext<T>) {
  if (Reflect.ownKeys(ctx.trackers[Tracker.ITERATE]).length > 0) {
    track(ctx.target, TrackOpTypes.ITERATE, ITERATE_KEY);
  }
}

/** SET - handles Reflect.set + new prop ITERATE + setter triggers */
function trapSetTrack<T extends object>(
  ctx: CustomReactiveContext<T>,
  prop: string | symbol,
  value: any,
  _receiver: any,
): TrapResult<boolean> {
  const existed = prop in ctx.target;
  const result = Reflect.set(ctx.target, prop, value, _receiver);

  if (result === true) {
    if (!existed && Reflect.ownKeys(ctx.trackers[Tracker.ITERATE]).length > 0) {
      trigger(ctx.target, TriggerOpTypes.SET, ITERATE_KEY);
    }
    if (prop in ctx.trackers[Tracker.SETTER]) {
      trigger(ctx.target, TriggerOpTypes.SET, prop);
    }
  }

  return { value: result };
}

/** DELETE - triggers DELETE for tracked props + ITERATE if iterated */
function trapDeleteTrack<T extends object>(
  ctx: CustomReactiveContext<T>,
  prop: string | symbol,
): TrapResult<boolean> {
  const existed = prop in ctx.target;
  const tracker = ctx.trackers[Tracker.DELETE];
  if (existed && (ALL_KEYS in tracker || prop in tracker)) {
    trigger(ctx.target, TriggerOpTypes.DELETE, prop);
  }
  const result = Reflect.deleteProperty(ctx.target, prop);
  if (existed && Reflect.ownKeys(ctx.trackers[Tracker.ITERATE]).length > 0) {
    trigger(ctx.target, TriggerOpTypes.SET, ITERATE_KEY);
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
    (_ctx, _target: T, prop: string | symbol) => (_ctx.target as any)[prop],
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
    (_ctx, _target: T, prop: string | symbol) => prop in _ctx.target,
  );
}

function buildOwnKeysHandler<T extends object>(
  ctx: CustomReactiveContext<T>,
  order: readonly Trap[],
): ProxyHandler<T>["ownKeys"] {
  return buildHandler(ctx, TrapName.OWN_KEYS, order, (_ctx, _target: T) => [
    ...Object.getOwnPropertyNames(_ctx.target),
    ...Object.getOwnPropertySymbols(_ctx.target),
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
      (_ctx.target as any)[prop] = value;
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
    (_ctx, _target: T, prop: string | symbol) => delete (_ctx.target as any)[prop],
  );
}

export function trackGetters<T extends object>(
  props: readonly PropType<T>[],
): CustomReactiveTracker<T> {
  return (ctx) => {
    const { handler } = ctx;

    for (const prop of props) ctx.trackers[Tracker.GETTER][prop] = undefined;

    ctx.traps[TrapName.GET][Trap.GETTER] = trapGettersTrack;

    handler.get ??= buildGetHandler(ctx, GET_ORDER);
  };
}

export function trackHas<T extends object>(
  props?: readonly PropType<T>[],
): CustomReactiveTracker<T> {
  return (ctx) => {
    const { handler } = ctx;
    const tracker = ctx.trackers[Tracker.HAS];

    if (props) {
      for (const prop of props) tracker[prop] = undefined;
    } else {
      tracker[ALL_KEYS] = undefined;
    }

    ctx.traps[TrapName.HAS][Trap.HAS] = trapHasTrack;

    handler.has ??= buildHasHandler(ctx, HAS_ORDER);
  };
}

export function trackOwnKeys<T extends object>(
  props?: readonly PropType<T>[],
): CustomReactiveTracker<T> {
  return (ctx) => {
    const { handler } = ctx;
    const tracker = ctx.trackers[Tracker.ITERATE];

    if (props) {
      for (const prop of props) tracker[prop] = undefined;
    } else {
      tracker[ALL_KEYS] = undefined;
    }

    ctx.traps[TrapName.OWN_KEYS][Trap.ITERATE] = trapOwnKeysTrack;

    handler.ownKeys ??= buildOwnKeysHandler(ctx, OWN_KEYS_ORDER);
  };
}

export function trackSetters<T extends object>(
  props: readonly PropType<T>[],
): CustomReactiveTracker<T> {
  return (ctx) => {
    const { handler } = ctx;

    for (const prop of props) ctx.trackers[Tracker.SETTER][prop] = undefined;

    ctx.traps[TrapName.SET][Trap.SETTER] = trapSetTrack;

    // Assign handler fields if not already assigned
    handler.set ??= buildSetHandler(ctx, SET_ORDER);
  };
}

export function trackDelete<T extends object>(
  props?: readonly PropType<T>[],
): CustomReactiveTracker<T> {
  return (ctx) => {
    const { handler } = ctx;
    const tracker = ctx.trackers[Tracker.DELETE];

    if (props) {
      for (const prop of props) tracker[prop] = undefined;
    } else {
      tracker[ALL_KEYS] = undefined;
    }

    ctx.traps[TrapName.DELETE_PROPERTY][Trap.DELETE] = trapDeleteTrack;

    handler.deleteProperty ??= buildDeletePropertyHandler(ctx, DELETE_PROPERTY_ORDER);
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

    const target = ctx.target;
    for (const [eventType, dep] of Object.entries(events)) {
      if (dep) {
        const cb = () => {
          triggerDependencies(target, dep as CustomReactiveDependencies<string | symbol>);
        };
        target.addEventListener(eventType, cb);
        onScopeDispose(() => {
          target.removeEventListener(eventType, cb);
        });
      }
    }
  };
}

export function trackReactiveFlags<T extends object>(ctx: CustomReactiveContext<T>): void {
  const { handler } = ctx;

  ctx.traps[TrapName.GET][Trap.REACTIVE_FLAGS] = trapReactiveFlags;

  // Ensure get handler exists to dispatch traps
  handler.get ??= buildGetHandler(ctx, GET_ORDER);
}
