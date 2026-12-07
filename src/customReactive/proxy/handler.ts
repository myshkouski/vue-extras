import {} from "@vue/reactivity";
import type { PropType } from "../types";
import { Trap, Tracker, ReactiveOp, TrapOperations, ALL_KEYS } from "./traps";
import type { CustomReactiveContext } from "./traps";

interface TrapResult<T> {
  value: T;
}

type TrapHandler<T extends object> = (
  ctx: CustomReactiveContext<T>,
  target: T,
  ...args: any[]
) => TrapResult<any> | void;

type BuildHandlerFn<T extends object, H extends keyof ProxyHandler<T>> = (
  ctx: CustomReactiveContext<T>,
) => ProxyHandler<T>[H];

export class TrackerRegistration<T extends object, H extends keyof ProxyHandler<T>> {
  constructor(
    protected readonly trackerKey: Tracker,
    protected readonly opType: ReactiveOp,
    protected readonly trap: Trap,
    protected readonly handlerKey: H,
    protected readonly props: readonly PropType<T>[] | undefined,
    protected readonly trapFn: TrapHandler<T>,
    protected readonly buildHandler: BuildHandlerFn<T, H>,
  ) {}

  register(ctx: CustomReactiveContext<T>): void {
    const tracker = ctx.trackers[this.trackerKey] as Record<PropType<T> | typeof ALL_KEYS, void>;
    if (this.props?.length) {
      for (const prop of this.props) {
        tracker[prop] = undefined;
      }
    } else {
      tracker[ALL_KEYS] = undefined;
    }
    ctx.traps[this.opType][this.trap] = this.trapFn.bind(this);
    ctx.handler[this.handlerKey] ??= this.buildHandler(ctx);
  }
}

export function buildHandler<T extends object, TArgs extends unknown[], TReturn>(
  ctx: CustomReactiveContext<T>,
  opType: ReactiveOp,
  fallback: (ctx: CustomReactiveContext<T>, target: T, ...args: TArgs) => TReturn,
): (target: T, ...args: TArgs) => TReturn {
  return function (target: T, ...args: TArgs): TReturn {
    for (const name of TrapOperations[opType]) {
      const result = ctx.traps[opType][name]?.(ctx, target, ...args);
      if (result) return result.value;
    }
    return fallback(ctx, target, ...args);
  };
}

export function buildGetHandler<T extends object>(
  ctx: CustomReactiveContext<T>,
): ProxyHandler<T>["get"] {
  return buildHandler(ctx, ReactiveOp.GET, (_ctx, target: T, prop: PropType<T>) =>
    Reflect.get(target, prop),
  );
}
