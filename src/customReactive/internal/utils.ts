import {} from "@vue/reactivity";
import type {
  CustomReactiveContext,
  TrapFn,
  PropType,
  CustomReactiveActionsOptions,
} from "./types";
import { Trap, Tracker, ReactiveOp, TrapOperations, ALL_KEYS } from "./types";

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

class TrackerRegistration<T extends object, H extends keyof ProxyHandler<T>> {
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
    const tracker = ctx.trackers[this.trackerKey];
    if (this.props) {
      for (const prop of this.props) {
        (tracker as Record<PropType<T> | typeof ALL_KEYS, void>)[prop] = undefined;
      }
    } else {
      (tracker as Record<PropType<T> | typeof ALL_KEYS, void>)[ALL_KEYS] = undefined;
    }
    ctx.traps[this.opType][this.trap] = this.trapFn.bind(this);
    ctx.handler[this.handlerKey] ??= this.buildHandler(ctx);
  }
}

function buildHandler<T extends object, TArgs extends unknown[], TReturn>(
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

function buildGetHandler<T extends object>(ctx: CustomReactiveContext<T>): ProxyHandler<T>["get"] {
  return buildHandler(
    ctx,
    ReactiveOp.GET,
    (_ctx, _target: T, prop: string | symbol) => (_target as any)[prop],
  );
}

export function createContext<T extends object>(): CustomReactiveContext<T> {
  const trackers = Array.from({ length: 6 }, () => ({})) as [
    Record<PropType<T> | typeof ALL_KEYS, void>,
    Record<PropType<T> | typeof ALL_KEYS, void>,
    Record<PropType<T> | typeof ALL_KEYS, void>,
    Record<PropType<T> | typeof ALL_KEYS, void>,
    Record<PropType<T> | typeof ALL_KEYS, void>,
    CustomReactiveActionsOptions<T> & { [ALL_KEYS]?: void },
  ];
  const traps = Array.from({ length: 5 }, () => ({})) as [
    Record<Trap, TrapFn<T>>,
    Record<Trap, TrapFn<T>>,
    Record<Trap, TrapFn<T>>,
    Record<Trap, TrapFn<T>>,
    Record<Trap, TrapFn<T>>,
  ];
  return {
    trackers,
    traps,
    proxyMethodsMap: new WeakMap(),
    handler: {},
  };
}

export {
  buildHandler,
  buildGetHandler,
  ALL_KEYS,
  Trap,
  Tracker,
  ReactiveOp,
  TrapOperations,
  TrackerRegistration,
};
export type { CustomReactiveContext, CustomReactiveTracker } from "./types";
