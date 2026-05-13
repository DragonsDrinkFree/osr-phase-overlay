import { MODULE_ID, HOOKS, SETTINGS, FLAGS } from "../const.mjs";
import { phaseEngine } from "../engine/phase-engine.mjs";
import { DEFAULT_GROUP_DEFINITIONS, matchesCombatant } from "../engine/default-groups.mjs";

async function createDefaultGroups(combat) {
  if ( !combat.combatants.size || combat.groups.size > 0 ) return;

  let defs;
  try { defs = game.settings.get(MODULE_ID, SETTINGS.DEFAULT_GROUPS); }
  catch ( _err ) { defs = DEFAULT_GROUP_DEFINITIONS; }
  if ( !defs?.length ) return;

  // Create ALL configured groups (including no-rule ones for manual assignment)
  const created = await combat.createEmbeddedDocuments(
    "CombatantGroup",
    defs.map(g => ({
      name: g.name.startsWith("OSRPHASE.") ? game.i18n.localize(g.name) : g.name,
      flags: { [MODULE_ID]: { [FLAGS.GROUP_COLOR]: g.color } }
    }))
  );

  // Auto-assign combatants — first matching group wins (groups ordered by priority)
  const assignments = new Map(); // combatantId → groupId
  for ( const [i, def] of defs.entries() ) {
    if ( !def.rules?.length ) continue;
    for ( const combatant of combat.combatants ) {
      if ( !assignments.has(combatant.id) && matchesCombatant(combatant, def) ) {
        assignments.set(combatant.id, created[i].id);
      }
    }
  }
  const updates = [...assignments.entries()].map(([_id, group]) => ({ _id, group }));
  if ( updates.length ) await combat.updateEmbeddedDocuments("Combatant", updates);
}

/**
 * Wire Foundry Combat hooks to the phase engine and overlay.
 *
 * @param {() => PhaseOverlay} getOverlay Lazy accessor — the overlay singleton is constructed in init
 *   but should not be referenced before that has run.
 */
export function registerCombatHooks(getOverlay) {

  Hooks.on("combatStart", async (combat, _updateData) => {
    if ( game.user.isGM ) {
      await createDefaultGroups(combat);
      await phaseEngine.initializeForCombat(combat);
    } else {
      phaseEngine.bind(combat);
    }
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
