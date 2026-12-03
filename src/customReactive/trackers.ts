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
  trap: TrapName;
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
  // Single unified Map: key is unique per trap registration (e.g. "get:gettersTrack"),
  // value includes trap kind and the trap function.
  traps: Map<string, TrapRegistration<T>>;
}

export type CustomReactiveTracker<T extends object> = (
  ctx: CustomReactiveContext<T>,
) => void;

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
    traps: new Map(),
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

/** Getters tracking - tracks GET for configured props */
function trapGettersTrack<T extends object>(
  ctx: CustomReactiveContext<T>,
  prop: string | symbol,
  _receiver: any,
): undefined {
  if (ctx.props.getters.has(prop)) {
    track(ctx.target, TrackOpTypes.GET, prop);
  }
  return undefined;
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
  return undefined;
}

/** ownKeys tracking - tracks ITERATE if getters or setters exist */
function trapOwnKeysTrack<T extends object>(
  ctx: CustomReactiveContext<T>,
): undefined {
  if (ctx.props.getters.size > 0 || ctx.props.setters.size > 0) {
    track(ctx.target, TrackOpTypes.ITERATE, ITERATE_KEY);
  }
  return undefined;
}

/** getOwnPropertyDescriptor tracking - tracks GET for configured props */
function trapGetOwnPropertyDescriptorTrack<T extends object>(
  ctx: CustomReactiveContext<T>,
  prop: string | symbol,
): undefined {
  if (ctx.props.getters.has(prop)) {
    track(ctx.target, TrackOpTypes.GET, prop);
  }
  return undefined;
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

/** Internal utility: wraps get trap to intercept ReactiveFlags (RAW/SKIP) first */
export function interceptReactiveFlags<T extends object>(
  target: T,
  getTrap: ((t: T, prop: string | symbol, receiver: any) => any) | undefined,
): (t: T, prop: string | symbol, receiver: any) => any {
  return function (t: T, prop: string | symbol, receiver: any) {
    switch (prop) {
      case ReactiveFlags.RAW:
        return target;
      case ReactiveFlags.SKIP:
        return true;
    }
    return getTrap ? getTrap(t, prop, receiver) : Reflect.get(t, prop, target);
  };
}

// ============================================================================
// Trackers - register traps by NAME into unified Map
// Key format: `${trapKind}:${trapName}` (unique per registration)
// ============================================================================

function registerTrap<T extends object>(
  ctx: CustomReactiveContext<T>,
  trap: TrapName,
  name: string,
  fn: TrapFn<T>,
) {
  ctx.traps.set(`${trap}:${name}`, { trap, fn });
}

export function trackGetters<T extends object>(
  props: readonly (string | symbol)[],
): CustomReactiveTracker<T> {
  return (ctx) => {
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
  };
}

export function trackSetters<T extends object>(
  props: readonly (string | symbol)[],
): CustomReactiveTracker<T> {
  return (ctx) => {
    for (const prop of props) ctx.props.setters.add(prop);

    registerTrap(ctx, "set", "settersTrack", trapSetTrack as TrapFn<T>);
    registerTrap(ctx, "ownKeys", "settersTrack", trapOwnKeysTrack as TrapFn<T>);
  };
}

export function trackActions<T extends object>(
  actions: CustomReactiveActionsOptions<T>,
): CustomReactiveTracker<T> {
  return (ctx) => {
    Object.assign(ctx.props.actions, actions);
    registerTrap(ctx, "get", "actionsWrap", trapActionsWrap as TrapFn<T>);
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
