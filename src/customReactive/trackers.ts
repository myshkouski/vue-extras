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
import type {
  CustomReactiveActionsOptions,
  CustomReactiveDependencies,
  PropType,
} from "./types";
import {
  registerTracker,
  buildHandler,
  buildGetHandler,
  ALL_KEYS,
  Tracker,
  ReactiveOp,
  Trap,
  type CustomReactiveContext,
  type CustomReactiveTracker,
} from "./internal/utils";
import { triggerDependencies } from "./tracking";

export {
  registerTracker,
  buildHandler,
  buildGetHandler,
  ALL_KEYS,
  Tracker,
  ReactiveOp,
  Trap,
  type CustomReactiveContext,
  type CustomReactiveTracker,
} from "./internal/utils";

export type { TrapResult, TrapFn, TrapOperations } from "./internal/types";

export function trackGetters<T extends object>(
  props: readonly PropType<T>[],
): CustomReactiveTracker<T> {
  return (ctx: CustomReactiveContext<T>) => {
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
  return (ctx: CustomReactiveContext<T>) => {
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
        buildHandler<T, [string | symbol], boolean>(
          ctx,
          ReactiveOp.HAS,
          (_ctx, _target: T, prop: string | symbol) => prop in _target,
        ),
      props,
    });
  };
}

export function trackOwnKeys<T extends object>(
  props?: readonly PropType<T>[],
): CustomReactiveTracker<T> {
  return (ctx: CustomReactiveContext<T>) => {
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
        buildHandler<T, [], (string | symbol)[]>(
          ctx,
          ReactiveOp.ITERATE,
          (_ctx, _target: T) => [
            ...Object.getOwnPropertyNames(_target),
            ...Object.getOwnPropertySymbols(_target),
          ],
        ),
      props,
    });
  };
}

export function trackSetters<T extends object>(
  props: readonly PropType<T>[],
): CustomReactiveTracker<T> {
  return (ctx: CustomReactiveContext<T>) => {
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
        buildHandler<T, [string | symbol, any], boolean>(
          ctx,
          ReactiveOp.SET,
          (_ctx, _target: T, prop: string | symbol, value: any) => {
            (_target as any)[prop] = value;
            return true;
          },
        ),
      props,
    });
  };
}

export function trackDelete<T extends object>(
  props?: readonly PropType<T>[],
): CustomReactiveTracker<T> {
  return (ctx: CustomReactiveContext<T>) => {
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
        buildHandler<T, [string | symbol], boolean>(
          ctx,
          ReactiveOp.DELETE,
          (_ctx, _target: T, prop: string | symbol) => delete (_target as any)[prop],
        ),
      props,
    });
  };
}

export function trackActions<T extends object>(
  actions: CustomReactiveActionsOptions<T>,
): CustomReactiveTracker<T> {
  return (ctx: CustomReactiveContext<T>) => {
    const { handler } = ctx;

    Object.assign(ctx.trackers[Tracker.METHOD_WRAPPER], actions);

    ctx.traps[ReactiveOp.GET][Trap.METHOD_WRAP] = (ctx: CustomReactiveContext<T>, target: T, prop: string | symbol) => {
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

export function trackEvents<T extends EventTarget>(
  events: Record<string, CustomReactiveDependencies<string | symbol> | undefined>,
): CustomReactiveTracker<T> {
  return (_ctx: CustomReactiveContext<T>, target: T) => {
    for (const [eventType, dep] of Object.entries(events)) {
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

  ctx.traps[ReactiveOp.GET][Trap.REACTIVE_FLAGS] = (_ctx: CustomReactiveContext<T>, target: T, prop: string | symbol) => {
    switch (prop) {
      case ReactiveFlags.RAW:
        return { value: target };
      case ReactiveFlags.SKIP:
        return { value: true };
    }
  };

  handler.get ??= buildGetHandler(ctx);
}