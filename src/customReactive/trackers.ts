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
) => TrapResult<any> | undefined;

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
  readonly props: {
    getters: Set<string | symbol>;
    setters: Set<string | symbol>;
    actions: CustomReactiveActionsOptions<T>;
    events: Record<string, CustomReactiveDependencies<string | symbol> | undefined>;
    proxyMethodsMap: WeakMap<AnyFn, AnyFn>;
  };
  // One Map per trap type, keyed by trap name (no trap kind in key)
  traps: {
    get: Map<string, TrapRegistration<T>>;
    has: Map<string, TrapRegistration<T>>;
    ownKeys: Map<string, TrapRegistration<T>>;
    getOwnPropertyDescriptor: Map<string, TrapRegistration<T>>;
    set: Map<string, TrapRegistration<T>>;
    deleteProperty: Map<string, TrapRegistration<T>>;
  };
  handler: Partial<ProxyHandler<T>>;
}

export type CustomReactiveTracker<T extends object> = (
  ctx: CustomReactiveContext<T>,
) => void;

// Predefined execution order independent of tracker registration order
export const GET_ORDER = ["reactiveFlags", "actionsWrap", "gettersTrack"] as const;
export const SET_ORDER = ["gettersTrack", "settersTrack"] as const;
export const HAS_ORDER = ["gettersTrack"] as const;
export const OWN_KEYS_ORDER = ["gettersTrack", "settersTrack"] as const;
export const GET_OWN_PROPERTY_DESCRIPTOR_ORDER = ["gettersTrack"] as const;
export const DELETE_PROPERTY_ORDER = ["gettersTrack"] as const;

const TRAP_ORDERS: Record<TrapName, readonly string[]> = {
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
    props: {
      getters: new Set(),
      setters: new Set(),
      actions: {},
      events: {},
      proxyMethodsMap: new WeakMap(),
    },
    traps: {
      get: new Map(),
      has: new Map(),
      ownKeys: new Map(),
      getOwnPropertyDescriptor: new Map(),
      set: new Map(),
      deleteProperty: new Map(),
    },
    handler: {},
  };
}

// ============================================================================
// Shared utilities
// ============================================================================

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
  return undefined;
}

/** Getters tracking - tracks GET for configured props */
function trapGettersTrack<T extends object>(
  ctx: CustomReactiveContext<T>,
  prop: string | symbol,
  _receiver: any,
): undefined {
  if (ctx.props.getters.has(prop)) {
    track(ctx.target, TrackOpTypes.GET, prop);
  }
}

/** Actions wrapping - wraps methods with dependency triggering */
function trapActionsWrap<T extends object>(
  ctx: CustomReactiveContext<T>,
  prop: string | symbol,
  _receiver: any,
): TrapResult<any> | undefined {
  if (Object.keys(ctx.props.actions).length === 0) return undefined;

  const value = Reflect.get(ctx.target, prop, ctx.target);
  if (!isFunction(value)) return undefined;

  const deps = ctx.props.actions[prop as keyof typeof ctx.props.actions] as
    | CustomReactiveDependencies<PropType<T>>
    | undefined;

  return { value: createProxyMethod(ctx.target, value as AnyFn, ctx.props.proxyMethodsMap, deps) };
}

/** HAS tracking - tracks HAS for configured props */
function trapHasTrack<T extends object>(
  ctx: CustomReactiveContext<T>,
  prop: string | symbol,
): undefined {
  if (ctx.props.getters.has(prop)) {
    track(ctx.target, TrackOpTypes.HAS, prop);
  }
}

/** ownKeys tracking - tracks ITERATE if getters or setters exist */
function trapOwnKeysTrack<T extends object>(
  ctx: CustomReactiveContext<T>,
): undefined {
  if (ctx.props.getters.size > 0 || ctx.props.setters.size > 0) {
    track(ctx.target, TrackOpTypes.ITERATE, ITERATE_KEY);
  }
}

/** getOwnPropertyDescriptor tracking - tracks GET for configured props */
function trapGetOwnPropertyDescriptorTrack<T extends object>(
  ctx: CustomReactiveContext<T>,
  prop: string | symbol,
): undefined {
  if (ctx.props.getters.has(prop)) {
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
    if (!existed && ctx.props.getters.size > 0) {
      trigger(ctx.target, TriggerOpTypes.SET, ITERATE_KEY);
    }
    if (ctx.props.setters.has(prop)) {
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
  if (ctx.props.getters.has(prop)) {
    trigger(ctx.target, TriggerOpTypes.DELETE, prop);
  }
  const result = Reflect.deleteProperty(ctx.target, prop);
  if (existed && ctx.props.getters.size > 0) {
    trigger(ctx.target, TriggerOpTypes.SET, ITERATE_KEY);
  }
  return { value: result };
}

// ============================================================================
// Handler builders - each builds one ProxyHandler trap field
// Iterates ORDER array, looks up traps from ctx.traps Map
// ============================================================================

function buildGetHandler<T extends object>(
  ctx: CustomReactiveContext<T>,
  order: readonly string[],
): ProxyHandler<T>["get"] {
  return function (t, prop, receiver) {
    for (const name of order) {
      const registration = ctx.traps.get.get(name);
      if (!registration) continue;
      const result = registration.fn(ctx, prop, receiver);
      if (result !== undefined) return result.value;
    }
    return (ctx.target as any)[prop];
  };
}

function buildHasHandler<T extends object>(
  ctx: CustomReactiveContext<T>,
  order: readonly string[],
): ProxyHandler<T>["has"] {
  return function (t, prop) {
    for (const name of order) {
      const registration = ctx.traps.has.get(name);
      if (!registration) continue;
      const result = registration.fn(ctx, prop);
      if (result !== undefined) return result.value as boolean;
    }
    return prop in ctx.target;
  };
}

function buildOwnKeysHandler<T extends object>(
  ctx: CustomReactiveContext<T>,
  order: readonly string[],
): ProxyHandler<T>["ownKeys"] {
  return function (t) {
    for (const name of order) {
      const registration = ctx.traps.ownKeys.get(name);
      if (!registration) continue;
      const result = registration.fn(ctx);
      if (result !== undefined) return result.value;
    }
    return [...Object.getOwnPropertyNames(ctx.target), ...Object.getOwnPropertySymbols(ctx.target)];
  };
}

function buildGetOwnPropertyDescriptorHandler<T extends object>(
  ctx: CustomReactiveContext<T>,
  order: readonly string[],
): ProxyHandler<T>["getOwnPropertyDescriptor"] {
  return function (t, prop) {
    for (const name of order) {
      const registration = ctx.traps.getOwnPropertyDescriptor.get(name);
      if (!registration) continue;
      const result = registration.fn(ctx, prop);
      if (result !== undefined) return result.value;
    }
    return Object.getOwnPropertyDescriptor(ctx.target, prop);
  };
}

function buildSetHandler<T extends object>(
  ctx: CustomReactiveContext<T>,
  order: readonly string[],
): ProxyHandler<T>["set"] {
  return function (t, prop, value, receiver) {
    for (const name of order) {
      const registration = ctx.traps.set.get(name);
      if (!registration) continue;
      const result = registration.fn(ctx, prop, value, receiver);
      if (result !== undefined) return result.value;
    }
    (ctx.target as any)[prop] = value;
    return true;
  };
}

function buildDeletePropertyHandler<T extends object>(
  ctx: CustomReactiveContext<T>,
  order: readonly string[],
): ProxyHandler<T>["deleteProperty"] {
  return function (t, prop) {
    for (const name of order) {
      const registration = ctx.traps.deleteProperty.get(name);
      if (!registration) continue;
      const result = registration.fn(ctx, prop);
      if (result !== undefined) return result.value;
    }
    return delete (ctx.target as any)[prop];
  };
}

// ============================================================================
// Trackers - register traps into per-trap-type Maps AND assign handler fields
// ============================================================================

function registerTrap<T extends object>(
  ctx: CustomReactiveContext<T>,
  trap: TrapName,
  name: string,
  fn: TrapFn<T>,
) {
  ctx.traps[trap].set(name, { fn });
}

export function trackGetters<T extends object>(
  props: readonly (string | symbol)[],
): CustomReactiveTracker<T> {
  return (ctx) => {
    const { handler } = ctx;

    for (const prop of props) ctx.props.getters.add(prop);

    registerTrap(ctx, "get", "gettersTrack", trapGettersTrack as TrapFn<T>);
    registerTrap(ctx, "has", "gettersTrack", trapHasTrack as TrapFn<T>);
    registerTrap(ctx, "ownKeys", "gettersTrack", trapOwnKeysTrack as TrapFn<T>);
    registerTrap(
      ctx,
      "getOwnPropertyDescriptor",
      "gettersTrack",
      trapGetOwnPropertyDescriptorTrack as TrapFn<T>,
    );
    registerTrap(ctx, "set", "gettersTrack", trapSetTrack as TrapFn<T>);
    registerTrap(ctx, "deleteProperty", "gettersTrack", trapDeleteTrack as TrapFn<T>);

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

    for (const prop of props) ctx.props.setters.add(prop);

    registerTrap(ctx, "set", "settersTrack", trapSetTrack as TrapFn<T>);
    registerTrap(ctx, "ownKeys", "settersTrack", trapOwnKeysTrack as TrapFn<T>);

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

    Object.assign(ctx.props.actions, actions);

    registerTrap(ctx, "get", "actionsWrap", trapActionsWrap as TrapFn<T>);

    // get handler already built by trackGetters if present
    if (!handler.get) {
      handler.get = buildGetHandler(ctx, GET_ORDER);
    }
  };
}

export function trackEvents<T extends EventTarget>(
  events: Record<string, CustomReactiveDependencies<string | symbol> | undefined>,
): CustomReactiveTracker<T> {
  return (ctx) => {
    Object.assign(ctx.props.events, events);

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

  ctx.traps.get.set("reactiveFlags", { fn: trapReactiveFlags as TrapFn<T> });

  // Ensure get handler exists to dispatch traps
  if (!handler.get) {
    handler.get = buildGetHandler(ctx, GET_ORDER);
  }
}
