import { ReactiveFlags } from "@vue/reactivity";
import type { PropType } from "../types";
import type { CustomReactiveContext } from "../proxy";
import { ReactiveOp, Trap, buildGetHandler } from "../proxy";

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
