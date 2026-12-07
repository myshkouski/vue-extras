import { track, TrackOpTypes } from "@vue/reactivity";
import type { PropType } from "../types";
import type { CustomReactiveContext, CustomReactiveTracker } from "../proxy";
import { TrackerRegistration, buildHandler, Tracker, ReactiveOp, Trap, ALL_KEYS } from "../proxy";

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
  return buildHandler(ctx, ReactiveOp.HAS, (_ctx, target: T, prop: string | symbol) =>
    Reflect.has(target, prop),
  );
}

export function trackHas<T extends object>(
  ...props: readonly PropType<T>[]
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
