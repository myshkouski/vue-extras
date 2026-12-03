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

export interface CustomReactiveContext<T extends object> {
  readonly target: T;
  readonly props: {
    getters: Set<string | symbol>;
    setters: Set<string | symbol>;
    actions: CustomReactiveActionsOptions<T>;
    events: Record<string, CustomReactiveDependencies<string | symbol> | undefined>;
    proxyMethodsMap: WeakMap<AnyFn, AnyFn>;
  };
  handler: Partial<ProxyHandler<T>>;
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
    handler: {},
  };
}

/** Handle ReactiveFlags (RAW/SKIP) on the get trap.
 * Returns the flag value if matched, or undefined to continue. */
function handleReactiveFlags<T extends object>(
  prop: string | symbol,
  target: T,
): any {
  switch (prop) {
    case ReactiveFlags.RAW:
      return target;
    case ReactiveFlags.SKIP:
      return true;
  }
  return undefined;
}

// ============================================================================
// Singleton trap utilities - each reads from context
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

/** GET trap - handles getter tracking, actions wrapping */
export function createGetTrap<T extends object>(ctx: CustomReactiveContext<T>): ProxyHandler<T>["get"] {
  const { target } = ctx;
  return function (t, prop, receiver) {
    // ReactiveFlags first
    const flagResult = handleReactiveFlags(prop, target);
    if (flagResult !== undefined) return flagResult;

    const value = Reflect.get(t, prop, t);

    // Getter tracking
    if (ctx.props.getters.has(prop)) {
      track(t, TrackOpTypes.GET, prop);
    }

    // Actions wrapping
    if (Object.keys(ctx.props.actions).length > 0 && isFunction(value)) {
      const deps = ctx.props.actions[prop as keyof typeof ctx.props.actions] as
        | CustomReactiveDependencies<PropType<T>>
        | undefined;
      return createProxyMethod(t, value as AnyFn, ctx.props.proxyMethodsMap, deps);
    }

    return value;
  };
}

/** HAS trap - tracks HAS for configured props */
export function createHasTrap<T extends object>(ctx: CustomReactiveContext<T>): ProxyHandler<T>["has"] {
  return function (t, prop) {
    if (ctx.props.getters.has(prop)) {
      track(t, TrackOpTypes.HAS, prop);
    }
    return Reflect.has(t, prop);
  };
}

/** ownKeys trap - tracks ITERATE if getters or setters exist */
export function createOwnKeysTrap<T extends object>(ctx: CustomReactiveContext<T>): ProxyHandler<T>["ownKeys"] {
  return function (t) {
    if (ctx.props.getters.size > 0 || ctx.props.setters.size > 0) {
      track(t, TrackOpTypes.ITERATE, ITERATE_KEY);
    }
    return Reflect.ownKeys(t);
  };
}

/** getOwnPropertyDescriptor trap - tracks GET for configured props */
export function createGetOwnPropertyDescriptorTrap<T extends object>(
  ctx: CustomReactiveContext<T>,
): ProxyHandler<T>["getOwnPropertyDescriptor"] {
  return function (t, prop) {
    if (ctx.props.getters.has(prop)) {
      track(t, TrackOpTypes.GET, prop);
    }
    return Reflect.getOwnPropertyDescriptor(t, prop);
  };
}

/** SET trap - handles new prop ITERATE + setter triggers */
export function createSetTrap<T extends object>(ctx: CustomReactiveContext<T>): ProxyHandler<T>["set"] {
  return function (t, prop, value, receiver) {
    const existed = prop in t;
    const result = Reflect.set(t, prop, value, receiver);

    if (result === true) {
      if (!existed && ctx.props.getters.size > 0) {
        trigger(t, TriggerOpTypes.SET, ITERATE_KEY);
      }
      if (ctx.props.setters.has(prop)) {
        trigger(t, TriggerOpTypes.SET, prop);
      }
    }

    return result;
  };
}

/** DELETE trap - tracks DELETE + ITERATE for gettersed props */
export function createDeletePropertyTrap<T extends object>(
  ctx: CustomReactiveContext<T>,
): ProxyHandler<T>["deleteProperty"] {
  return function (t, prop) {
    const existed = prop in t;
    if (ctx.props.getters.has(prop)) {
      trigger(t, TriggerOpTypes.DELETE, prop);
    }
    const result = Reflect.deleteProperty(t, prop);
    if (existed && ctx.props.getters.size > 0) {
      trigger(t, TriggerOpTypes.SET, ITERATE_KEY);
    }
    return result;
  };
}

// ============================================================================
// trackReactiveFlags - handles RAW/SKIP on the get trap
// ============================================================================

/** ReactiveFlags handling - registers a get trap that intercepts RAW/SKIP */
export function trackReactiveFlags<T extends object>(): CustomReactiveTracker<T> {
  return (ctx) => {
    const { target, handler } = ctx;

    handler.get ??= function (t, prop, receiver) {
      const flagResult = handleReactiveFlags(prop, target);
      if (flagResult !== undefined) return flagResult;
      return Reflect.get(t, prop, target);
    };
  };
}

// ============================================================================
// Trackers - register singleton trap utilities on ctx.handler
// ============================================================================

export function trackGetters<T extends object>(
  props: readonly (string | symbol)[],
): CustomReactiveTracker<T> {
  return (ctx) => {
    const { handler } = ctx;

    for (const prop of props) ctx.props.getters.add(prop);

    // Register singleton traps (first tracker wins)
    handler.get ??= createGetTrap(ctx);
    handler.has ??= createHasTrap(ctx);
    handler.ownKeys ??= createOwnKeysTrap(ctx);
    handler.getOwnPropertyDescriptor ??= createGetOwnPropertyDescriptorTrap(ctx);
    handler.set ??= createSetTrap(ctx);
    handler.deleteProperty ??= createDeletePropertyTrap(ctx);
  };
}

export function trackSetters<T extends object>(
  props: readonly (string | symbol)[],
): CustomReactiveTracker<T> {
  return (ctx) => {
    const { handler } = ctx;

    for (const prop of props) ctx.props.setters.add(prop);

    // Register singleton traps if not already registered
    handler.set ??= createSetTrap(ctx);
    handler.ownKeys ??= createOwnKeysTrap(ctx);
  };
}

export function trackActions<T extends object>(
  actions: CustomReactiveActionsOptions<T>,
): CustomReactiveTracker<T> {
  return (ctx) => {
    Object.assign(ctx.props.actions, actions);

    // get trap already registered by trackGetters if present
    // If not, register a get trap that only does actions wrapping
    if (!ctx.handler.get) {
      ctx.handler.get = function (t, prop, receiver) {
        const value = Reflect.get(t, prop, t);

        if (Object.keys(ctx.props.actions).length > 0 && isFunction(value)) {
          const deps = ctx.props.actions[prop as keyof typeof ctx.props.actions] as
            | CustomReactiveDependencies<PropType<T>>
            | undefined;
          return createProxyMethod(t, value as AnyFn, ctx.props.proxyMethodsMap, deps);
        }

        return value;
      };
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

