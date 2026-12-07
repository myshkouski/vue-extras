import { onScopeDispose } from "vue";
import type { CustomReactiveDependencies, PropType } from "../types";
import type { CustomReactiveContext, CustomReactiveTracker } from "../proxy";
import type { EventTargetEventType } from "../types";
import { triggerDependencies } from "../reactivity";

export function trackEvents<T extends EventTarget>(
  events: TrackEventsOptions<T, PropType<T>>,
): CustomReactiveTracker<T> {
  return (_ctx: CustomReactiveContext<T>, target: T) => {
    for (const eventType in events) {
      const dep = events[eventType];
      if (!dep) continue;
      const cb = () => {
        triggerDependencies(target, dep);
      };
      target.addEventListener(eventType, cb);
      onScopeDispose(() => {
        target.removeEventListener(eventType, cb);
      });
    }
  };
}

export type TrackEventsOptions<T extends object, TProps extends PropType<T>> = T extends EventTarget
  ? { [K in EventTargetEventType<T>]?: CustomReactiveDependencies<TProps> }
  : never;
