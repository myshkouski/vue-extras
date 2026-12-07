import { isFunction, isPromise } from "@vue/shared";
import type { AnyFn } from "@vueuse/core";
import type { CustomReactiveDependencies, PropType } from "../types";
import type { CustomReactiveContext, CustomReactiveTracker } from "../proxy";
import { Tracker, ReactiveOp, Trap, buildGetHandler } from "../proxy";
import { triggerDependencies } from "../reactivity";

/**
 * Maps method names on `T` to their reactivity dependencies.
 * Only methods on `T` are eligible as method keys.
 *
 * @typeParam T - The object type.
 */
export type CustomReactiveMethodsOptions<T extends object> = {
  [
    K in PropType<T> as T[K] extends (...args: any[]) => any ? K : never
  ]?: CustomReactiveDependencies<PropType<T>>;
};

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
