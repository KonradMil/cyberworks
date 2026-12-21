/**
 * Identity that survives several copies of one module.
 *
 * THE RULE (every module of the kit follows it; apps should too):
 *
 * 1. Never rely on bare `instanceof` for an object that may have been created by another copy of the module. In
 *    `next dev`, route handlers, server actions, instrumentation and the worker are separate module graphs: a class
 *    evaluated twice is two different constructors, and an error thrown by a client cached on `globalThis` fails
 *    `instanceof` against the importing copy. Every error class of the kit is branded with `brandClass`, which makes
 *    plain `instanceof` (and the static `is()` helpers) check a process-wide `Symbol.for` brand instead of the
 *    constructor.
 * 2. Process-wide state (async context stores, caches, clients) lives in `globalSingleton(key, create)` – anchored on
 *    `globalThis` under a `Symbol.for` key – never in a bare module-level `const`.
 * 3. Drizzle objects are compared with drizzle's `is()` (entity kinds), never with `instanceof`.
 *
 * Brands are namespaced `mikroapps.app-kit.*`; an app branding its own classes passes its own key.
 */

const BRAND_OF = Symbol.for("mikroapps.app-kit.brand");

/**
 * Brands a class: `instanceof` then checks the brand (inherited through the prototype chain, so subclass instances
 * pass the base check) instead of the constructor identity. Subclasses that are not branded themselves keep the
 * ordinary check.
 *
 *   export class LinkError extends Error { … }
 *   brandClass(LinkError, "myapp.LinkError");
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- any class constructor
export function brandClass<C extends abstract new (...args: any[]) => object>(cls: C, key: string): C {
  const brand = Symbol.for(`mikroapps.app-kit.class.${key}`);
  Object.defineProperty(cls.prototype, brand, { value: true });
  Object.defineProperty(cls, BRAND_OF, { value: brand });
  Object.defineProperty(cls, Symbol.hasInstance, {
    value: function (this: object, v: unknown): boolean {
      const own = Object.prototype.hasOwnProperty.call(this, BRAND_OF) ? (this as Record<symbol, symbol>)[BRAND_OF] : null;
      if (!own) return Function.prototype[Symbol.hasInstance].call(this, v);
      return typeof v === "object" && v !== null && (v as Record<symbol, unknown>)[own] === true;
    },
  });
  return cls;
}

/**
 * By-name check for errors of classes the app does not control (or plain objects that carry `name`). Prefer branded
 * classes; use this for third-party errors.
 */
export function isNamedError<T extends Error = Error>(e: unknown, name: string): e is T {
  return e instanceof Error ? e.name === name : typeof e === "object" && e !== null && (e as { name?: unknown }).name === name;
}

/** One instance per process, whatever the module graph: `globalThis[Symbol.for("mikroapps.app-kit.<key>")]`. */
export function globalSingleton<T>(key: string, create: () => T): T {
  const sym = Symbol.for(`mikroapps.app-kit.${key}`);
  const g = globalThis as unknown as Record<symbol, T | undefined>;
  let v = g[sym];
  if (v === undefined) {
    v = create();
    g[sym] = v;
  }
  return v;
}

/** Replaces (or with `undefined` drops) a `globalSingleton` – tests only. */
export function setGlobalSingleton<T>(key: string, value: T | undefined): void {
  (globalThis as unknown as Record<symbol, T | undefined>)[Symbol.for(`mikroapps.app-kit.${key}`)] = value;
}
