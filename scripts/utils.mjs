import { HOOKS } from "./const.mjs";

/**
 * Subscribe an application to engine STATE_CHANGED events, re-rendering it on each change.
 *
 * @param {Application} app The application to re-render.
 * @returns {number} The hook id, to be passed to {@link unsubscribeRender} on close.
 */
export function subscribeRender(app) {
  return Hooks.on(HOOKS.STATE_CHANGED, () => app.render());
}

/**
 * Tear down a STATE_CHANGED subscription created by {@link subscribeRender}.
 *
 * @param {number|null} hookId The hook id returned by subscribeRender (no-op if null/undefined).
 */
export function unsubscribeRender(hookId) {
  if ( hookId != null ) Hooks.off(HOOKS.STATE_CHANGED, hookId);
}
