import { trigger, TriggerOpTypes, ITERATE_KEY } from "@vue/reactivity";
import type { PropType } from "../types";
import type { CustomReactiveContext, CustomReactiveTracker } from "../proxy";
import { TrackerRegistration, buildHandler, Tracker, ReactiveOp, Trap } from "../proxy";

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
  return buildHandler(ctx, ReactiveOp.SET, (_ctx, target: T, prop: string | symbol, value: any) =>
    Reflect.set(target, prop, value),
  );
}

export function trackSetters<T extends object>(
  ...props: readonly PropType<T>[]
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
