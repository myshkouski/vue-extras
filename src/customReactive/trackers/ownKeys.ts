import { track, TrackOpTypes, ITERATE_KEY } from "@vue/reactivity";
import type { PropType } from "../types";
import type { CustomReactiveContext, CustomReactiveTracker } from "../proxy";
import { TrackerRegistration, buildHandler, Tracker, ReactiveOp, Trap } from "../proxy";

function ownKeysTrapFn<T extends object>(ctx: CustomReactiveContext<T>, target: T): void {
  if (Reflect.ownKeys(ctx.trackers[Tracker.ITERATE]).length > 0) {
    track(target, TrackOpTypes.ITERATE, ITERATE_KEY);
  }
}

function ownKeysBuildHandler<T extends object>(
  ctx: CustomReactiveContext<T>,
): ProxyHandler<T>["ownKeys"] {
  return buildHandler(ctx, ReactiveOp.ITERATE, (_ctx, target: T) => Reflect.ownKeys(target));
}

export function trackOwnKeys<T extends object>(
  ...props: readonly PropType<T>[]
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
