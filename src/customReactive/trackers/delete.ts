import { trigger, TriggerOpTypes, ITERATE_KEY } from "@vue/reactivity";
import type { PropType } from "../types";
import type { CustomReactiveContext, CustomReactiveTracker } from "../proxy";
import { TrackerRegistration, buildHandler, Tracker, ReactiveOp, Trap, ALL_KEYS } from "../proxy";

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
  return buildHandler(ctx, ReactiveOp.DELETE, (_ctx, target: T, prop: string | symbol) =>
    Reflect.deleteProperty(target, prop),
  );
}

export function trackDelete<T extends object>(
  ...props: readonly PropType<T>[]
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
