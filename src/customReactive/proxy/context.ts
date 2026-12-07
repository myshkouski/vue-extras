// eslint-disable-next-line no-unused-vars
import type { PropType } from "../types";
// eslint-disable-next-line no-unused-vars
import type { CustomReactiveMethodsOptions } from "../trackers";
// eslint-disable-next-line no-unused-vars
import { Trap, Tracker, ALL_KEYS } from "./traps";
// eslint-disable-next-line no-unused-vars
import { buildHandler, buildGetHandler, TrackerRegistration } from "./handler";
// eslint-disable-next-line no-unused-vars
import type { CustomReactiveContext, CustomReactiveTracker } from "./traps";

export function createContext<T extends object>(): CustomReactiveContext<T> {
  const trackers = Array.from({ length: 6 }, () => ({})) as [
    Record<PropType<T> | typeof ALL_KEYS, void>,
    Record<PropType<T> | typeof ALL_KEYS, void>,
    Record<PropType<T> | typeof ALL_KEYS, void>,
    Record<PropType<T> | typeof ALL_KEYS, void>,
    Record<PropType<T> | typeof ALL_KEYS, void>,
    CustomReactiveMethodsOptions<T> & { [ALL_KEYS]?: void },
  ];
  const traps = Array.from({ length: 5 }, () => ({})) as [
    Record<Trap, CustomReactiveTracker<T>>,
    Record<Trap, CustomReactiveTracker<T>>,
    Record<Trap, CustomReactiveTracker<T>>,
    Record<Trap, CustomReactiveTracker<T>>,
    Record<Trap, CustomReactiveTracker<T>>,
  ];
  return {
    trackers,
    traps,
    proxyMethodsMap: new WeakMap(),
    handler: {},
  };
}

export { buildHandler, buildGetHandler, TrackerRegistration } from "./handler";
export { Trap, Tracker, ReactiveOp, TrapOperations, ALL_KEYS } from "./traps";
export type { CustomReactiveContext, CustomReactiveTracker } from "./traps";
