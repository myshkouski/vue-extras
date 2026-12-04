import type {
  CustomReactiveContext,
  TrapFn,
  PropType,
  CustomReactiveActionsOptions,
} from "./types";
import {
  Trap,
  Tracker,
  ReactiveOp,
  TrapOperations,
  ALL_KEYS,
} from "./types";

function registerTracker<T extends object, H extends keyof ProxyHandler<T>>(
  ctx: CustomReactiveContext<T>,
  opts: {
    tracker: Tracker;
    opType: ReactiveOp;
    trap: Trap;
    trapFn: TrapFn<T>;
    handlerKey: H;
    buildHandler: (ctx: CustomReactiveContext<T>) => ProxyHandler<T>[H];
    props?: readonly PropType<T>[];
  },
): void {
  const tracker = ctx.trackers[opts.tracker];
  if (opts.props) {
    for (const prop of opts.props) {
      (tracker as Record<PropType<T> | typeof ALL_KEYS, void>)[prop] = undefined;
    }
  } else {
    (tracker as Record<PropType<T> | typeof ALL_KEYS, void>)[ALL_KEYS] = undefined;
  }
  ctx.traps[opts.opType][opts.trap] = opts.trapFn;
  ctx.handler[opts.handlerKey] ??= opts.buildHandler(ctx);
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
  registerTracker,
  buildHandler,
  buildGetHandler,
  ALL_KEYS,
  Trap,
  Tracker,
  ReactiveOp,
  TrapOperations,
};
export type { CustomReactiveContext, CustomReactiveTracker } from "./types";