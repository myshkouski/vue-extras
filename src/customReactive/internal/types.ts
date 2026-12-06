import type { PropType } from "../types";
import type { CustomReactiveMethodsOptions } from "../types";

export type { PropType } from "../types";
export type { CustomReactiveMethodsOptions as CustomReactiveActionsOptions } from "../types";

export type TrapResult<T> = {
  value: T;
};

export type TrapFn<T extends object> = (
  ctx: CustomReactiveContext<T>,
  target: T,
  ...args: any[]
) => TrapResult<any> | void;

export const enum Trap {
  REACTIVE_FLAGS,
  METHOD_WRAP,
  GETTER,
  SETTER,
  HAS,
  ITERATE,
  DELETE,
}

export const enum ReactiveOp {
  GET,
  HAS,
  ITERATE,
  SET,
  DELETE,
}

export const TrapOperations: Record<ReactiveOp, readonly Trap[]> = {
  [ReactiveOp.GET]: [Trap.REACTIVE_FLAGS, Trap.METHOD_WRAP, Trap.GETTER],
  [ReactiveOp.SET]: [Trap.GETTER, Trap.SETTER],
  [ReactiveOp.HAS]: [Trap.HAS],
  [ReactiveOp.ITERATE]: [Trap.ITERATE],
  [ReactiveOp.DELETE]: [Trap.DELETE],
};

export const enum Tracker {
  GETTER,
  SETTER,
  HAS,
  ITERATE,
  DELETE,
  METHOD_WRAPPER,
}

export interface CustomReactiveContext<T extends object> {
  trackers: {
    [Tracker.SETTER]: Record<PropType<T> | typeof ALL_KEYS, void>;
    [Tracker.GETTER]: Record<PropType<T> | typeof ALL_KEYS, void>;
    [Tracker.HAS]: Record<PropType<T> | typeof ALL_KEYS, void>;
    [Tracker.ITERATE]: Record<PropType<T> | typeof ALL_KEYS, void>;
    [Tracker.DELETE]: Record<PropType<T> | typeof ALL_KEYS, void>;
    [Tracker.METHOD_WRAPPER]: CustomReactiveMethodsOptions<T> & { [ALL_KEYS]?: void };
  };
  traps: {
    [K in ReactiveOp]: Record<Trap, TrapFn<T>>;
  };
  proxyMethodsMap: WeakMap<AnyFn, AnyFn>;
  handler: Partial<ProxyHandler<T>>;
}

export type CustomReactiveTracker<T extends object> = (
  ctx: CustomReactiveContext<T>,
  target: T,
) => void;

export const ALL_KEYS: unique symbol = Symbol("allKeys");

type AnyFn = (...args: any[]) => any;
