import { HOOKS } from "./const.mjs";

/**
 * Subscribe an application to engine STATE_CHANGED events, re-rendering it on each change.
 * Renders are debounced so bursts of state changes collapse into a single re-render.
 *
 * @param {Application} app The application to re-render.
 * @returns {number} The hook id, to be passed to {@link unsubscribeRender} on close.
 */
export function subscribeRender(app) {
  const render = foundry.utils.debounce(() => app.render(), 50);
  return Hooks.on(HOOKS.STATE_CHANGED, render);
}

/**
 * Tear down a STATE_CHANGED subscription created by {@link subscribeRender}.
 *
 * @param {number|null} hookId The hook id returned by subscribeRender (no-op if null/undefined).
 */
export function unsubscribeRender(hookId) {
  if ( hookId != null ) Hooks.off(HOOKS.STATE_CHANGED, hookId);
}
