declare module "react-dom" {
  export function createPortal(children: unknown, container: Element): any
  export function flushSync<R>(fn: () => R): R
}
