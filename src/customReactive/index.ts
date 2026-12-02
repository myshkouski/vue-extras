import {
  ReactiveFlags,
  ITERATE_KEY,
  toRaw,
  track,
  TrackOpTypes,
  trigger,
  TriggerOpTypes,
} from "@vue/reactivity";
import { isArray, isFunction, isPromise } from "@vue/shared";
import type { AnyFn } from "@vueuse/core";
import { warn, onScopeDispose } from "vue";

/**
 * Creates a reactive proxy around `target` that tracks specified properties and triggers
 * reactivity for getters, setters, deletions, and key iteration.
 *
 * @typeParam T - The shape of the target object.
 * @typeParam TProps - The subset of keys on `T` eligible for reactivity tracking.
 * @param target - The raw object to make reactive. It is unwrapped via {@link toRaw}.
 * @param options - Configuration for reactivity tracking.
 * @returns A proxy of `target` with reactive tracking for configured properties.
 */
export function customReactive<T extends object, TProps extends PropType<T>>(
  target: T,
  options: CustomReactiveOptions<T, TProps>,
): T {
  target = toRaw(target);

  const gettersSet = new Set<string | symbol>(options?.getters ?? []);
  const settersSet = new Set<string | symbol>(options?.setters ?? []);
  const actions = options?.actions;

  const proxyHandler: ProxyHandler<T> = {};

  let proxyMethodsMap: WeakMap<AnyFn, AnyFn>;

  proxyHandler.has = (target, prop) => {
    const has = Reflect.has(target, prop);

    if (gettersSet.has(prop)) {
      track(target, TrackOpTypes.HAS, prop);
    }

    return has;
  };

  proxyHandler.deleteProperty = (target, prop) => {
    const existed = prop in target;

    if (gettersSet.has(prop)) {
      trigger(target, TriggerOpTypes.DELETE, prop);
    }

    const result = Reflect.deleteProperty(target, prop);

    if (existed && gettersSet.size > 0) {
      trigger(target, TriggerOpTypes.SET, ITERATE_KEY);
    }

    return result;
  };

  proxyHandler.get = (target, prop, receiver) => {
    switch (prop) {
      case ReactiveFlags.RAW:
        return target;
      case ReactiveFlags.SKIP:
        return true;
    }

    const trackedProp = trackProp(target, prop, gettersSet, TrackOpTypes.GET);

    let value: any = Reflect.get(target, prop, target);

    if (isFunction(value)) {
      proxyMethodsMap ||= new WeakMap();
      value = createProxyMethod(
        target,
        value as AnyFn,
        proxyMethodsMap,
        (
          actions as
            | { [name: string | symbol]: CustomReactiveDependencies<PropType<T>> }
            | undefined
        )?.[prop],
      );
    }

    return value;
  };

  proxyHandler.set = (target, prop, newValue, receiver) => {
    const existed = prop in target;
    const isSet = Reflect.set(target, prop, newValue, receiver);

    if (isSet && settersSet.has(prop)) {
      triggerSet(target, prop);
    }

    if (isSet && !existed && gettersSet.size > 0) {
      triggerSet(target, ITERATE_KEY);
    }

    return isSet;
  };

  proxyHandler.ownKeys = (target) => {
    if (gettersSet.size > 0) {
      track(target, TrackOpTypes.ITERATE, ITERATE_KEY);
    }

    return Reflect.ownKeys(target);
  };

  proxyHandler.getOwnPropertyDescriptor = (target, prop) => {
    if (gettersSet.has(prop)) {
      track(target, TrackOpTypes.GET, prop);
    }

    return Reflect.getOwnPropertyDescriptor(target, prop);
  };

  const proxy = new Proxy(target, proxyHandler);

  const hooks = options?.hooks;

  if (hooks && isEventTarget(target)) {
    for (const [eventType, dep] of Object.entries(hooks)) {
      if (dep) {
        const cb = () => {
          triggerDependencies(target, dep);
        };
        target.addEventListener(eventType, cb);
        onScopeDispose(() => {
          target.removeEventListener(eventType, cb);
        }, true);
      }
    }
  }

  return proxy;
}

function triggerSet(target: object, prop: string | symbol) {
  trigger(target, TriggerOpTypes.SET, prop);
}

function triggerDependencies<T extends object, TProps extends PropType<T>>(
  target: T,
  dependencies: CustomReactiveDependencies<TProps>,
) {
  const deps: CustomReactiveEffectOrProp<TProps>[] = isArray(dependencies)
    ? dependencies
    : [dependencies];

  const trigger = triggerSet.bind(void 0, target);

  for (const effectOrProp of deps) {
    if (isFunction(effectOrProp)) {
      try {
        effectOrProp(trigger);
      } catch (e) {
        warn("Unable to call reactivity hook", e, target);
      }
    } else {
      trigger(effectOrProp);
    }
  }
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

function trackProp<T extends object>(
  target: T,
  prop: string | symbol,
  trackedSet: Set<string | symbol>,
  op: TrackOpTypes,
) {
  if (trackedSet.has(prop)) {
    track(target, op, prop);
    return true;
  }
  return false;
}

/**
 * Extracts all non-numeric keys from `T` suitable for property tracking.
 *
 * @typeParam T - The object type to derive property keys from.
 */
export type PropType<T extends object = { [key: string | number | symbol]: any }> = Exclude<
  keyof T,
  number
>;

/**
 * Maps action method names on `T` to their reactivity dependencies.
 * Only methods on `T` are eligible as action keys.
 *
 * @typeParam T - The object type whose methods become action keys.
 */
export type CustomReactiveActionsOptions<T extends object> = {
  [
    K in PropType<T> as T[K] extends (...args: any[]) => any ? K : never
  ]?: CustomReactiveDependencies<PropType<T>>;
};

/**
 * Maps event types on an `EventTarget` to their reactivity dependencies.
 * Only valid if `T` extends `EventTarget`; otherwise resolves to `never`.
 *
 * @typeParam T - The target object type.
 * @typeParam TProps - The property type used for dependency keys.
 */
export type CustomReactiveHooksOptions<
  T extends object,
  TProps extends PropType<T>,
> = T extends EventTarget
  ? { [K in EventTargetEventType<T>]?: CustomReactiveDependencies<TProps> }
  : never;

/**
 * Configuration options for {@link customReactive}.
 *
 * @typeParam T - The object type being made reactive.
 * @typeParam TProps - The property type eligible for tracking.
 */
export interface CustomReactiveOptions<T extends object, TProps extends PropType<T>> {
  /**
   * Property keys to track for read access (GET). Reading a tracked property
   * registers the current effect as a dependency.
   */
  getters?: readonly TProps[];
  /**
   * Property keys to track for write access (SET). Setting a tracked property
   * triggers its dependents.
   */
  setters?: readonly TProps[];
  /**
   * Maps action method names to their dependency arrays. When an action method
   * is invoked, its dependencies are triggered after execution.
   */
  actions?: CustomReactiveActionsOptions<T>;
  /**
   * Maps `EventTarget` event types to their dependency arrays. When the event
   * fires on `target`, its dependencies are triggered.
   */
  hooks?: CustomReactiveHooksOptions<T, TProps>;
}

type EventTargetEventType<T extends EventTarget> = T extends {
  addEventListener: (type: infer E extends string, ...other: any) => any;
}
  ? E
  : never;

/**
 * A reactivity dependency: either a trigger callback or an array of
 * effects/properties to trigger.
 *
 * @typeParam TProps - The property type used for dependency keys.
 */
export type CustomReactiveDependencies<TProps extends PropType> =
  | CustomReactiveEffect<TProps>
  | readonly CustomReactiveEffectOrProp<TProps>[];

/**
 * A callback that receives a `trigger` function used to notify dependents
 * that tracked properties have changed.
 *
 * @typeParam TProps - The property type used for dependency keys.
 * @param trigger - Call with one or more property keys to trigger their dependents.
 */
export type CustomReactiveEffect<TProps extends PropType> = (
  trigger: (props: TProps) => void,
) => void;

/**
 * Either a reactivity effect callback or a property key to trigger directly.
 *
 * @typeParam TProps - The property type used for dependency keys.
 */
export type CustomReactiveEffectOrProp<TProps extends PropType> =
  | CustomReactiveEffect<TProps>
  | TProps;

function isEventTarget(value: any): value is EventTarget {
  return isFunction(value?.addEventListener) && isFunction(value?.removeEventListener) && isFunction(value?.dispatchEvent)
}