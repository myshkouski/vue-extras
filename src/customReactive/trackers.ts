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
import type { CustomReactiveMethodsOptions, CustomReactiveDependencies, PropType } from "./types";
import {
  buildGetHandler,
  Tracker,
  ReactiveOp,
  Trap,
  TrackerRegistration,
  buildHandler,
  ALL_KEYS,
  type CustomReactiveContext,
  type CustomReactiveTracker,
} from "./internal/utils";
import { triggerDependencies } from "./tracking";

export {
  buildGetHandler,
  Tracker,
  ReactiveOp,
  Trap,
  TrackerRegistration,
  type CustomReactiveContext,
  type CustomReactiveTracker,
} from "./internal/utils";

export type { TrapResult, TrapFn, TrapOperations } from "./internal/types";

function getTrapFn<T extends object>(
  ctx: CustomReactiveContext<T>,
  target: T,
  prop: string | symbol,
): void {
  if (prop in ctx.trackers[Tracker.GETTER]) {
    track(target, TrackOpTypes.GET, prop);
  }
}

function getBuildHandler<T extends object>(ctx: CustomReactiveContext<T>): ProxyHandler<T>["get"] {
  return buildGetHandler(ctx);
}

function hasTrapFn<T extends object>(
  ctx: CustomReactiveContext<T>,
  target: T,
  prop: string | symbol,
): void {
  const tracker = ctx.trackers[Tracker.HAS];
  if (ALL_KEYS in tracker || prop in tracker) {
    track(target, TrackOpTypes.HAS, prop);
  }
}

function hasBuildHandler<T extends object>(ctx: CustomReactiveContext<T>): ProxyHandler<T>["has"] {
  return buildHandler(
    ctx,
    ReactiveOp.HAS,
    (_ctx, _target: T, prop: string | symbol) => prop in _target,
  );
}

function ownKeysTrapFn<T extends object>(ctx: CustomReactiveContext<T>, target: T): void {
  if (Reflect.ownKeys(ctx.trackers[Tracker.ITERATE]).length > 0) {
    track(target, TrackOpTypes.ITERATE, ITERATE_KEY);
  }
}

function ownKeysBuildHandler<T extends object>(
  ctx: CustomReactiveContext<T>,
): ProxyHandler<T>["ownKeys"] {
  return buildHandler(ctx, ReactiveOp.ITERATE, (_ctx, _target: T) => [
    ...Object.getOwnPropertyNames(_target),
    ...Object.getOwnPropertySymbols(_target),
  ]);
}

function setTrapFn<T extends object>(
  ctx: CustomReactiveContext<T>,
  target: T,
  prop: string | symbol,
  value: any,
  _receiver: any,
): { value: boolean } {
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

function setBuildHandler<T extends object>(ctx: CustomReactiveContext<T>): ProxyHandler<T>["set"] {
  return buildHandler(
    ctx,
    ReactiveOp.SET,
    (_ctx, _target: T, prop: string | symbol, value: any) => {
      (_target as any)[prop] = value;
      return true;
    },
  );
}

function deleteTrapFn<T extends object>(
  ctx: CustomReactiveContext<T>,
  target: T,
  prop: string | symbol,
): { value: boolean } {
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

function deleteBuildHandler<T extends object>(
  ctx: CustomReactiveContext<T>,
): ProxyHandler<T>["deleteProperty"] {
  return buildHandler(
    ctx,
    ReactiveOp.DELETE,
    (_ctx, _target: T, prop: string | symbol) => delete (_target as any)[prop],
  );
}

export function trackGetters<T extends object>(
  props: readonly PropType<T>[],
): CustomReactiveTracker<T> {
  return (ctx: CustomReactiveContext<T>) => {
    new TrackerRegistration<T, "get">(
      Tracker.GETTER,
      ReactiveOp.GET,
      Trap.GETTER,
      "get",
      props,
      getTrapFn,
      getBuildHandler,
    ).register(ctx);
  };
}

export function trackHas<T extends object>(
  props?: readonly PropType<T>[],
): CustomReactiveTracker<T> {
  return (ctx: CustomReactiveContext<T>) => {
    new TrackerRegistration<T, "has">(
      Tracker.HAS,
      ReactiveOp.HAS,
      Trap.HAS,
      "has",
      props,
      hasTrapFn,
      hasBuildHandler,
    ).register(ctx);
  };
}

export function trackOwnKeys<T extends object>(
  props?: readonly PropType<T>[],
): CustomReactiveTracker<T> {
  return (ctx: CustomReactiveContext<T>) => {
    new TrackerRegistration<T, "ownKeys">(
      Tracker.ITERATE,
      ReactiveOp.ITERATE,
      Trap.ITERATE,
      "ownKeys",
      props,
      ownKeysTrapFn,
      ownKeysBuildHandler,
    ).register(ctx);
  };
}

export function trackSetters<T extends object>(
  props: readonly PropType<T>[],
): CustomReactiveTracker<T> {
  return (ctx: CustomReactiveContext<T>) => {
    new TrackerRegistration<T, "set">(
      Tracker.SETTER,
      ReactiveOp.SET,
      Trap.SETTER,
      "set",
      props,
      setTrapFn,
      setBuildHandler,
    ).register(ctx);
  };
}

export function trackDelete<T extends object>(
  props?: readonly PropType<T>[],
): CustomReactiveTracker<T> {
  return (ctx: CustomReactiveContext<T>) => {
    new TrackerRegistration<T, "deleteProperty">(
      Tracker.DELETE,
      ReactiveOp.DELETE,
      Trap.DELETE,
      "deleteProperty",
      props,
      deleteTrapFn,
      deleteBuildHandler,
    ).register(ctx);
  };
}

export function trackMethods<T extends object>(
  methods: CustomReactiveMethodsOptions<T>,
): CustomReactiveTracker<T> {
  return (ctx: CustomReactiveContext<T>) => {
    const { handler } = ctx;

    Object.assign(ctx.trackers[Tracker.METHOD_WRAPPER], methods);

    ctx.traps[ReactiveOp.GET][Trap.METHOD_WRAP] = (
      ctx: CustomReactiveContext<T>,
      target: T,
      prop: PropType<T>,
    ) => {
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

    handler.get ??= buildGetHandler(ctx);
  };
}

export function trackEvents<
  T extends EventTarget,
>(
  events: TrackEventsOptions<T, PropType<T>>,
): CustomReactiveTracker<T> {
  return (_ctx: CustomReactiveContext<T>, target: T) => {
    for (const eventType in events) {
      const dep = events[eventType];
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

export type TrackEventsOptions<
  T extends object,
  TProps extends PropType<T>,
> = T extends EventTarget
  ? { [K in EventType<T>]?: CustomReactiveDependencies<TProps> }
  : never;

export type EventType<T extends EventTarget> = T extends {
  addEventListener: (type: infer E extends string, ...other: any) => any;
}
  ? E
  : never;

export function trackReactiveFlags<T extends object>(ctx: CustomReactiveContext<T>): void {
  const { handler } = ctx;

  ctx.traps[ReactiveOp.GET][Trap.REACTIVE_FLAGS] = (
    _ctx: CustomReactiveContext<T>,
    target: T,
    prop: PropType<T>,
  ) => {
    switch (prop) {
      case ReactiveFlags.RAW:
        return { value: target };
      case ReactiveFlags.SKIP:
        return { value: true };
    }
  };

  handler.get ??= buildGetHandler(ctx);
}
