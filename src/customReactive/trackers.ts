import { track, trigger, TrackOpTypes, TriggerOpTypes, ITERATE_KEY } from "@vue/reactivity";
import { isFunction, isPromise } from "@vue/shared";
import { onScopeDispose } from "vue";
import type { AnyFn } from "@vueuse/core";
import type { CustomReactiveActionsOptions, CustomReactiveDependencies, PropType } from "./types";
import { triggerDependencies } from "./tracking";

export interface CustomReactiveContext<T extends object> {
  readonly target: T;
  getters?: Set<string | symbol>;
  setters?: Set<string | symbol>;
  actions?: CustomReactiveActionsOptions<T>;
  events?: Record<string, unknown>;
  proxyMethodsMap?: WeakMap<AnyFn, AnyFn>;
}

export type CustomReactiveTracker<T extends object> = (
  ctx: CustomReactiveContext<T>,
  handler: Partial<ProxyHandler<T>>,
) => void;

function addProps<T extends object>(
  ctx: CustomReactiveContext<T>,
  field: "getters" | "setters",
  props: readonly (string | symbol)[],
): Set<string | symbol> {
  let set = ctx[field];
  if (!set) {
    set = new Set();
    ctx[field] = set;
  }
  for (const prop of props) set.add(prop);
  return set;
}

export function trackGetters<T extends object>(
  props: readonly (string | symbol)[],
): CustomReactiveTracker<T> {
  return (ctx, handler) => {
    const getters = addProps(ctx, "getters", props);

    const prevGet = handler.get;
    handler.get = (target, prop, receiver) => {
      if (getters.has(prop)) track(target, TrackOpTypes.GET, prop);
      return prevGet ? prevGet(target, prop, receiver) : Reflect.get(target, prop, target);
    };

    const _prevHas = handler.has;
    handler.has = (target, prop) => {
      const has = Reflect.has(target, prop);
      if (getters.has(prop)) track(target, TrackOpTypes.HAS, prop);
      return has;
    };

    const _prevDeleteProperty = handler.deleteProperty;
    handler.deleteProperty = (target, prop) => {
      const existed = prop in target;
      if (getters.has(prop)) trigger(target, TriggerOpTypes.DELETE, prop);
      const result = Reflect.deleteProperty(target, prop);
      if (existed && getters.size > 0) trigger(target, TriggerOpTypes.SET, ITERATE_KEY);
      return result;
    };

    const prevOwnKeys = handler.ownKeys;
    handler.ownKeys = (target) => {
      if (getters.size > 0) track(target, TrackOpTypes.ITERATE, ITERATE_KEY);
      return prevOwnKeys ? prevOwnKeys(target) : Reflect.ownKeys(target);
    };

    const prevGetOwnPropertyDescriptor = handler.getOwnPropertyDescriptor;
    handler.getOwnPropertyDescriptor = (target, prop) => {
      if (getters.has(prop)) track(target, TrackOpTypes.GET, prop);
      return prevGetOwnPropertyDescriptor
        ? prevGetOwnPropertyDescriptor(target, prop)
        : Reflect.getOwnPropertyDescriptor(target, prop);
    };

    const _prevSet = handler.set;
    handler.set = (target, prop, newValue, receiver) => {
      const existed = prop in target;
      const isSet = Reflect.set(target, prop, newValue, receiver);
      if (isSet && !existed && getters.size > 0) trigger(target, TriggerOpTypes.SET, ITERATE_KEY);
      return isSet;
    };
  };
}

export function trackSetters<T extends object>(
  props: readonly (string | symbol)[],
): CustomReactiveTracker<T> {
  return (ctx, handler) => {
    const setters = addProps(ctx, "setters", props);

    const prevSet = handler.set;
    handler.set = (target, prop, newValue, receiver) => {
      const result = prevSet
        ? prevSet(target, prop, newValue, receiver)
        : Reflect.set(target, prop, newValue, receiver);

      if (result === true && setters.has(prop)) {
        trigger(target, TriggerOpTypes.SET, prop);
      }

      return result;
    };

    if (!handler.ownKeys) {
      handler.ownKeys = (target) => {
        if ((ctx.getters?.size ?? 0) > 0) {
          track(target, TrackOpTypes.ITERATE, ITERATE_KEY);
        }
        return Reflect.ownKeys(target);
      };
    }
  };
}

export function trackActions<T extends object>(
  actions: CustomReactiveActionsOptions<T>,
): CustomReactiveTracker<T> {
  return (ctx, handler) => {
    ctx.actions ??= {};
    Object.assign(ctx.actions, actions);
    ctx.proxyMethodsMap ??= new WeakMap();

    const prevGet = handler.get;
    handler.get = (target, prop, receiver) => {
      const value = prevGet ? prevGet(target, prop, receiver) : Reflect.get(target, prop, target);

      if (isFunction(value)) {
        const key = prop;
        const deps = (
          actions as Record<
            string | symbol,
            CustomReactiveDependencies<string | symbol> | undefined
          >
        )[key];
        return createProxyMethod(
          target,
          value as AnyFn,
          ctx.proxyMethodsMap!,
          deps as CustomReactiveDependencies<PropType<T>> | undefined,
        );
      }

      return value;
    };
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

export function trackEvents<T extends EventTarget>(
  events: Record<string, CustomReactiveDependencies<string | symbol> | undefined>,
): CustomReactiveTracker<T> {
  return (ctx) => {
    ctx.events ??= {};
    Object.assign(ctx.events, events);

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

export function isEventTarget(value: any): value is EventTarget {
  return (
    isFunction(value?.addEventListener) &&
    isFunction(value?.removeEventListener) &&
    isFunction(value?.dispatchEvent)
  );
}

export type { PropType } from "./types";
