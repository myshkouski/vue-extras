import { track, TrackOpTypes } from "@vue/reactivity";
import type { PropType } from "../types";
import type { CustomReactiveContext, CustomReactiveTracker } from "../proxy";
import { TrackerRegistration, buildGetHandler, Tracker, ReactiveOp, Trap } from "../proxy";

function getTrapFn<T extends object>(
  ctx: CustomReactiveContext<T>,
  target: T,
  prop: string | symbol,
): void {
  if (prop in ctx.trackers[Tracker.GETTER]) {
    track(target, TrackOpTypes.GET, prop);
  }
}

export function trackGetters<T extends object>(
  ...props: readonly PropType<T>[]
): CustomReactiveTracker<T> {
  return (ctx: CustomReactiveContext<T>) => {
    new TrackerRegistration<T, "get">(
      Tracker.GETTER,
      ReactiveOp.GET,
      Trap.GETTER,
      "get",
      props,
      getTrapFn,
      buildGetHandler,
    ).register(ctx);
  };
}
