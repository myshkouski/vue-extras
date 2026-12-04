/**
 * Extracts all non-numeric keys from `T` suitable for property tracking.
 *
 * @typeParam T - The object type to derive property keys from.
 */
export type PropType<T extends object = { [key: string | number | symbol]: any }> = Exclude<
  keyof T,
  number
>;

/**
 * Maps action method names on `T` to their reactivity dependencies.
 * Only methods on `T` are eligible as action keys.
 *
 * @typeParam T - The object type whose methods become action keys.
 */
export type CustomReactiveActionsOptions<T extends object> = {
  [
    K in PropType<T> as T[K] extends (...args: any[]) => any ? K : never
  ]?: CustomReactiveDependencies<PropType<T>>;
};

/**
 * Maps event types on an `EventTarget` to their reactivity dependencies.
 * Only valid if `T` extends `EventTarget`; otherwise resolves to `never`.
 *
 * @typeParam T - The target object type.
 * @typeParam TProps - The property type used for dependency keys.
 */
export type CustomReactiveHooksOptions<
  T extends object,
  TProps extends PropType<T>,
> = T extends EventTarget
  ? { [K in EventTargetEventType<T>]?: CustomReactiveDependencies<TProps> }
  : never;

/**
 * Configuration options for {@link customReactive}.
 *
 * @typeParam T - The object type being made reactive.
 * @typeParam TProps - The property type eligible for tracking.
 */
export interface CustomReactiveOptions<T extends object, TProps extends PropType<T>> {
  /**
   * Property keys to track for read access (GET). Reading a tracked property
   * registers the current effect as a dependency.
   */
  getters?: readonly TProps[];
  /**
   * Property keys to track for write access (SET). Setting a tracked property
   * triggers its dependents.
   */
  setters?: readonly TProps[];
  /**
   * Maps action method names to their dependency arrays. When an action method
   * is invoked, its dependencies are triggered after execution.
   */
  actions?: CustomReactiveActionsOptions<T>;
  /**
   * Maps `EventTarget` event types to their dependency arrays. When the event
   * fires on `target`, its dependencies are triggered.
   */
  hooks?: CustomReactiveHooksOptions<T, TProps>;
}

type EventTargetEventType<T extends EventTarget> = T extends {
  addEventListener: (type: infer E extends string, ...other: any) => any;
}
  ? E
  : never;

/**
 * A reactivity dependency: either a trigger callback or an array of
 * effects/properties to trigger.
 *
 * @typeParam TProps - The property type used for dependency keys.
 */
export type CustomReactiveDependencies<TProps extends PropType> =
  | CustomReactiveEffect<TProps>
  | readonly CustomReactiveEffectOrProp<TProps>[];

/**
 * A callback that receives a `trigger` function used to notify dependents
 * that tracked properties have changed.
 *
 * @typeParam TProps - The property type used for dependency keys.
 * @param trigger - Call with one or more property keys to trigger their dependents.
 */
export type CustomReactiveEffect<TProps extends PropType> = (
  trigger: (props: TProps) => void,
) => void;

/**
 * Either a reactivity effect callback or a property key to trigger directly.
 *
 * @typeParam TProps - The property type used for dependency keys.
 */
export type CustomReactiveEffectOrProp<TProps extends PropType> =
  | CustomReactiveEffect<TProps>
  | TProps;
