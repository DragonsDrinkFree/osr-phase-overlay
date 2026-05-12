import { MODULE_ID, HOOKS } from "../const.mjs";
import { phaseEngine } from "../engine/phase-engine.mjs";

/**
 * Wire Foundry Combat hooks to the phase engine and overlay.
 *
 * @param {() => PhaseOverlay} getOverlay Lazy accessor — the overlay singleton is constructed in init
 *   but should not be referenced before that has run.
 */
export function registerCombatHooks(getOverlay) {

  Hooks.on("combatStart", async (combat, _updateData) => {
    if ( game.user.isGM ) await phaseEngine.initializeForCombat(combat);
    else phaseEngine.bind(combat);
    getOverlay().refresh();
  });

  Hooks.on("combatRound", async (combat, updateData, _updateOptions) => {
    if ( phaseEngine.combat !== combat ) phaseEngine.bind(combat);
    if ( game.user.isGM ) await phaseEngine.onCombatRound(updateData?.round ?? combat.round);
    getOverlay().refresh();
  });

  Hooks.on("combatTurn", (combat, _updateData, _options) => {
    if ( phaseEngine.combat !== combat ) phaseEngine.bind(combat);
    getOverlay().refresh();
  });

  Hooks.on("combatTurnChange", (combat, _prior, _current) => {
    if ( phaseEngine.combat !== combat ) phaseEngine.bind(combat);
    getOverlay().refresh();
  });

  Hooks.on("updateCombat", (combat, changes, _options, _userId) => {
    if ( phaseEngine.combat !== combat ) phaseEngine.bind(combat);
    const ourFlagChanged = foundry.utils.hasProperty(changes, `flags.${MODULE_ID}`);
    if ( ourFlagChanged ) {
      getOverlay().refresh();
      // Bridge cross-client state changes into the local STATE_CHANGED hook so
      // listeners (declarations flow, etc.) react on player clients too. The engine
      // itself only emits STATE_CHANGED on whichever client mutated the flag.
      Hooks.callAll(HOOKS.STATE_CHANGED, phaseEngine);
    }
  });

  Hooks.on("deleteCombat", async (combat, _options, _userId) => {
    if ( phaseEngine.combat === combat ) {
      await phaseEngine.teardown();
      getOverlay().refresh();
    }
  });

  // Re-expand on group membership/initiative changes.
  // Suppressed while the engine is rolling initiative (it rebuilds expansion itself).
  const onGroupChange = async (group) => {
    if ( phaseEngine.isRollingInitiative ) return;
    if ( phaseEngine.combat && group?.parent === phaseEngine.combat ) {
      if ( game.user.isGM ) await phaseEngine.rebuildExpansion();
      getOverlay().refresh();
    }
  };
  Hooks.on("createCombatantGroup", onGroupChange);
  Hooks.on("updateCombatantGroup", onGroupChange);
  Hooks.on("deleteCombatantGroup", onGroupChange);
}
