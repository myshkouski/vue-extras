import { track, trigger, TrackOpTypes, TriggerOpTypes, ITERATE_KEY, ReactiveFlags } from "@vue/reactivity";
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

export type TrapName =
  | "get"
  | "has"
  | "ownKeys"
  | "getOwnPropertyDescriptor"
  | "set"
  | "deleteProperty";

export interface TrapRegistration<T extends object> {
  fn: TrapFn<T>;
}

export interface CustomReactiveContext<T extends object> {
  readonly target: T;
  readonly trackers: {
    getters: Set<string | symbol>;
    setters: Set<string | symbol>;
    actions: CustomReactiveActionsOptions<T>;
    events: Record<string, CustomReactiveDependencies<string | symbol> | undefined>;
  };
  // One Map per trap type, keyed by trap name (no trap kind in key)
  traps: {
    get: Map<Trap, TrapFn<T>>;
    has: Map<Trap, TrapFn<T>>;
    ownKeys: Map<Trap, TrapFn<T>>;
    getOwnPropertyDescriptor: Map<Trap, TrapFn<T>>;
    set: Map<Trap, TrapFn<T>>;
    deleteProperty: Map<Trap, TrapFn<T>>;
  };
  proxyMethodsMap: WeakMap<AnyFn, AnyFn>;
  handler: Partial<ProxyHandler<T>>;
}

export type CustomReactiveTracker<T extends object> = (
  ctx: CustomReactiveContext<T>,
) => void;

export enum Trap {
  REACTIVE_FLAGS,
  ACTIONS_WRAP,
  GETTERS_TRACK,
  SETTERS_TRACK
}

// Predefined execution order independent of tracker registration order
export const GET_ORDER: Trap[] = [Trap.REACTIVE_FLAGS, Trap.ACTIONS_WRAP, Trap.GETTERS_TRACK];
export const SET_ORDER: Trap[] = [Trap.GETTERS_TRACK, Trap.SETTERS_TRACK];
export const HAS_ORDER: Trap[] = [Trap.GETTERS_TRACK];
export const OWN_KEYS_ORDER: Trap[] = [Trap.GETTERS_TRACK, Trap.SETTERS_TRACK];
export const GET_OWN_PROPERTY_DESCRIPTOR_ORDER: Trap[] = [Trap.GETTERS_TRACK];
export const DELETE_PROPERTY_ORDER: Trap[] = [Trap.GETTERS_TRACK];

const TRAP_ORDERS: Record<TrapName, readonly Trap[]> = {
  get: GET_ORDER,
  has: HAS_ORDER,
  ownKeys: OWN_KEYS_ORDER,
  getOwnPropertyDescriptor: GET_OWN_PROPERTY_DESCRIPTOR_ORDER,
  set: SET_ORDER,
  deleteProperty: DELETE_PROPERTY_ORDER,
};

// ============================================================================
// Context creation
// ============================================================================

export function createContext<T extends object>(target: T): CustomReactiveContext<T> {
  return {
    target,
    trackers: {
      getters: new Set(),
      setters: new Set(),
      actions: {},
      events: {},
    },
    traps: {
      get: new Map(),
      has: new Map(),
      ownKeys: new Map(),
      getOwnPropertyDescriptor: new Map(),
      set: new Map(),
      deleteProperty: new Map(),
    },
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
      const trapFn = ctx.traps[trapKind].get(name);
      if (!trapFn) continue;
      const result = trapFn(ctx, ...trapArgs);
      if (result !== undefined) return result.value;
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
  if (ctx.trackers.getters.has(prop)) {
    track(ctx.target, TrackOpTypes.GET, prop);
  }
}

/** Actions wrapping - wraps methods with dependency triggering */
function trapActionsWrap<T extends object>(
  ctx: CustomReactiveContext<T>,
  prop: string | symbol,
  _receiver: any,
): TrapResult<any> | undefined {
  if (Object.keys(ctx.trackers.actions).length === 0) return;

  const value = Reflect.get(ctx.target, prop, ctx.target);
  if (!isFunction(value)) return;

  const deps = ctx.trackers.actions[prop as keyof typeof ctx.trackers.actions] as
    | CustomReactiveDependencies<PropType<T>>
    | undefined;

  return { value: createProxyMethod(ctx.target, value as AnyFn, ctx.proxyMethodsMap, deps) };
}

/** HAS tracking - tracks HAS for configured props */
function trapHasTrack<T extends object>(
  ctx: CustomReactiveContext<T>,
  prop: string | symbol,
) {
  if (ctx.trackers.getters.has(prop)) {
    track(ctx.target, TrackOpTypes.HAS, prop);
  }
}

/** ownKeys tracking - tracks ITERATE if getters or setters exist */
function trapOwnKeysTrack<T extends object>(
  ctx: CustomReactiveContext<T>,
) {
  if (ctx.trackers.getters.size > 0 || ctx.trackers.setters.size > 0) {
    track(ctx.target, TrackOpTypes.ITERATE, ITERATE_KEY);
  }
}

/** getOwnPropertyDescriptor tracking - tracks GET for configured props */
function trapGetOwnPropertyDescriptorTrack<T extends object>(
  ctx: CustomReactiveContext<T>,
  prop: string | symbol,
) {
  if (ctx.trackers.getters.has(prop)) {
    track(ctx.target, TrackOpTypes.GET, prop);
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
    if (!existed && ctx.trackers.getters.size > 0) {
      trigger(ctx.target, TriggerOpTypes.SET, ITERATE_KEY);
    }
    if (ctx.trackers.setters.has(prop)) {
      trigger(ctx.target, TriggerOpTypes.SET, prop);
    }
  }

  return { value: result };
}

/** DELETE - tracks DELETE + ITERATE for gettersed props */
function trapDeleteTrack<T extends object>(
  ctx: CustomReactiveContext<T>,
  prop: string | symbol,
): TrapResult<boolean> {
  const existed = prop in ctx.target;
  if (ctx.trackers.getters.has(prop)) {
    trigger(ctx.target, TriggerOpTypes.DELETE, prop);
  }
  const result = Reflect.deleteProperty(ctx.target, prop);
  if (existed && ctx.trackers.getters.size > 0) {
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
    "get",
    order,
    (_ctx, _target: T, prop: string | symbol, receiver: any) => (_ctx.target as any)[prop],
  );
}

function buildHasHandler<T extends object>(
  ctx: CustomReactiveContext<T>,
  order: readonly Trap[],
): ProxyHandler<T>["has"] {
  return buildHandler(
    ctx,
    "has",
    order,
    (_ctx, _target: T, prop: string | symbol) => prop in _ctx.target,
  );
}

function buildOwnKeysHandler<T extends object>(
  ctx: CustomReactiveContext<T>,
  order: readonly Trap[],
): ProxyHandler<T>["ownKeys"] {
  return buildHandler(
    ctx,
    "ownKeys",
    order,
    (_ctx, _target: T) => [...Object.getOwnPropertyNames(_ctx.target), ...Object.getOwnPropertySymbols(_ctx.target)],
  );
}

function buildGetOwnPropertyDescriptorHandler<T extends object>(
  ctx: CustomReactiveContext<T>,
  order: readonly Trap[],
): ProxyHandler<T>["getOwnPropertyDescriptor"] {
  return buildHandler(
    ctx,
    "getOwnPropertyDescriptor",
    order,
    (_ctx, _target: T, prop: string | symbol) => Object.getOwnPropertyDescriptor(_ctx.target, prop),
  );
}

function buildSetHandler<T extends object>(
  ctx: CustomReactiveContext<T>,
  order: readonly Trap[],
): ProxyHandler<T>["set"] {
  return buildHandler(
    ctx,
    "set",
    order,
    (_ctx, _target: T, prop: string | symbol, value: any, receiver: any) => {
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
    "deleteProperty",
    order,
    (_ctx, _target: T, prop: string | symbol) => delete (_ctx.target as any)[prop],
  );
}

export function trackGetters<T extends object>(
  props: readonly (string | symbol)[],
): CustomReactiveTracker<T> {
  return (ctx) => {
    const { handler } = ctx;

    for (const prop of props) ctx.trackers.getters.add(prop);

    ctx.traps.get.set(Trap.GETTERS_TRACK, trapGettersTrack);
    ctx.traps.has.set(Trap.GETTERS_TRACK, trapHasTrack);
    ctx.traps.ownKeys.set(Trap.GETTERS_TRACK, trapOwnKeysTrack);
    ctx.traps.getOwnPropertyDescriptor.set(Trap.GETTERS_TRACK, trapGetOwnPropertyDescriptorTrack);
    ctx.traps.set.set(Trap.GETTERS_TRACK, trapSetTrack);
    ctx.traps.deleteProperty.set(Trap.GETTERS_TRACK, trapDeleteTrack);

    // Assign handler fields using ORDER arrays (first tracker wins)
    handler.get ??= buildGetHandler(ctx, GET_ORDER);
    handler.has ??= buildHasHandler(ctx, HAS_ORDER);
    handler.ownKeys ??= buildOwnKeysHandler(ctx, OWN_KEYS_ORDER);
    handler.getOwnPropertyDescriptor ??= buildGetOwnPropertyDescriptorHandler(ctx, GET_OWN_PROPERTY_DESCRIPTOR_ORDER);
    handler.set ??= buildSetHandler(ctx, SET_ORDER);
    handler.deleteProperty ??= buildDeletePropertyHandler(ctx, DELETE_PROPERTY_ORDER);
  };
}

export function trackSetters<T extends object>(
  props: readonly (string | symbol)[],
): CustomReactiveTracker<T> {
  return (ctx) => {
    const { handler } = ctx;

    for (const prop of props) ctx.trackers.setters.add(prop);

    ctx.traps.set.set(Trap.SETTERS_TRACK, trapSetTrack);
    ctx.traps.ownKeys.set(Trap.SETTERS_TRACK, trapOwnKeysTrack);

    // Assign handler fields if not already assigned
    handler.set ??= buildSetHandler(ctx, SET_ORDER);
    handler.ownKeys ??= buildOwnKeysHandler(ctx, OWN_KEYS_ORDER);
  };
}

export function trackActions<T extends object>(
  actions: CustomReactiveActionsOptions<T>,
): CustomReactiveTracker<T> {
  return (ctx) => {
    const { handler } = ctx;

    Object.assign(ctx.trackers.actions, actions);

    ctx.traps.get.set(Trap.ACTIONS_WRAP, trapActionsWrap);

    // get handler already built by trackGetters if present
    handler.get ??= buildGetHandler(ctx, GET_ORDER);
  };
}

export function trackEvents<T extends EventTarget>(
  events: Record<string, CustomReactiveDependencies<string | symbol> | undefined>,
): CustomReactiveTracker<T> {
  return (ctx) => {
    Object.assign(ctx.trackers.events, events);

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

  ctx.traps.get.set(Trap.REACTIVE_FLAGS, trapReactiveFlags);

  // Ensure get handler exists to dispatch traps
  handler.get ??= buildGetHandler(ctx, GET_ORDER);
}
