import { MODULE_ID, HOOKS, SETTINGS, FLAGS } from "../const.mjs";
import { phaseEngine } from "../engine/phase-engine.mjs";
import { DEFAULT_GROUP_DEFINITIONS, matchesCombatant } from "../engine/default-groups.mjs";
import { clearAllHighlights } from "../canvas/token-highlights.mjs";

async function createDefaultGroups(combat) {
  if ( !combat.combatants.size || combat.groups.size > 0 ) return;

  let defs;
  try { defs = game.settings.get(MODULE_ID, SETTINGS.DEFAULT_GROUPS); }
  catch ( _err ) { defs = DEFAULT_GROUP_DEFINITIONS; }
  if ( !defs?.length ) return;

  // Create groups one-at-a-time so the def→group mapping is unambiguous.
  // Batching via createEmbeddedDocuments does not guarantee the return array
  // preserves input order (Foundry may sort by _id), which would silently
  // assign combatants to the wrong groups.
  const defToGroup = new Map();
  for ( const def of defs ) {
    const [group] = await combat.createEmbeddedDocuments("CombatantGroup", [{
      name: def.name.startsWith("OSRPHASE.") ? game.i18n.localize(def.name) : def.name,
      flags: { [MODULE_ID]: { [FLAGS.GROUP_COLOR]: def.color } }
    }]);
    defToGroup.set(def.id, group);
  }

  // Auto-assign combatants — first matching group wins (groups ordered by priority)
  const assignments = new Map(); // combatantId → groupId
  for ( const def of defs ) {
    if ( !def.rules?.length ) continue;
    const group = defToGroup.get(def.id);
    if ( !group ) continue;
    for ( const combatant of combat.combatants ) {
      if ( !assignments.has(combatant.id) && matchesCombatant(combatant, def) ) {
        assignments.set(combatant.id, group.id);
      }
    }
  }
  const updates = [...assignments.entries()].map(([_id, group]) => ({ _id, group }));
  if ( updates.length ) await combat.updateEmbeddedDocuments("Combatant", updates);
}

async function assignCombatantToGroup(combatant, combat) {
  if ( combatant._source.group ) return;
  let defs;
  try { defs = game.settings.get(MODULE_ID, SETTINGS.DEFAULT_GROUPS); }
  catch ( _err ) { defs = DEFAULT_GROUP_DEFINITIONS; }
  if ( !defs?.length ) return;

  for ( const def of defs ) {
    if ( !def.rules?.length ) continue;
    if ( !matchesCombatant(combatant, def) ) continue;
    const defName = def.name.startsWith("OSRPHASE.") ? game.i18n.localize(def.name) : def.name;
    const group = [...combat.groups].find(g => g.name === defName);
    if ( group ) {
      await combatant.update({ group: group.id });
      return;
    }
  }
}

// Serializes concurrent createCombatant hooks for the same combat so createDefaultGroups
// is only called once even when multiple tokens are added in a single batch.
const _groupInitPromises = new Map();

/**
 * Wire Foundry Combat hooks to the phase engine and overlay.
 *
 * @param {() => PhaseOverlay} getOverlay Lazy accessor — the overlay singleton is constructed in init
 *   but should not be referenced before that has run.
 */
/** Bind the engine to `combat` unless it is already the bound combat. */
function ensureBound(combat) {
  if ( phaseEngine.combat !== combat ) phaseEngine.bind(combat);
}

export function registerCombatHooks(getOverlay) {

  Hooks.on("createCombatant", async (combatant, _options, _userId) => {
    if ( !game.user.isGM ) return;
    if ( game.users.activeGM?.id !== game.user.id ) return;
    const combat = combatant.parent;
    if ( !combat || combat.started ) return;

    if ( _groupInitPromises.has(combat.id) ) {
      // Another hook is creating default groups — wait, then assign this combatant.
      await _groupInitPromises.get(combat.id);
      await assignCombatantToGroup(combatant, combat);
      return;
    }

    if ( combat.groups.size === 0 ) {
      // Set the promise synchronously (before any await) so concurrent hooks see it immediately.
      const p = createDefaultGroups(combat).finally(() => _groupInitPromises.delete(combat.id));
      _groupInitPromises.set(combat.id, p);
      await p;
    } else {
      await assignCombatantToGroup(combatant, combat);
    }
  });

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
    ensureBound(combat);
    if ( game.user.isGM ) await phaseEngine.onCombatRound(updateData?.round ?? combat.round);
    getOverlay().refresh();
  });

  Hooks.on("combatTurn", (combat, _updateData, _options) => {
    ensureBound(combat);
    getOverlay().refresh();
  });

  Hooks.on("combatTurnChange", (combat, _prior, _current) => {
    ensureBound(combat);
    getOverlay().refresh();
  });

  Hooks.on("createCombat", (combat) => {
    // Bind the engine to the first available combat so the overlay shows controls.
    if ( !phaseEngine.combat ) phaseEngine.bind(combat);
    getOverlay().refresh(); // update dropdown when a new combat is added
  });

  Hooks.on("updateCombat", (combat, changes, _options, _userId) => {
    // Don't let a different combat's update hijack the engine binding —
    // the user may be deliberately viewing a specific combat.
    if ( phaseEngine.combat && phaseEngine.combat !== combat ) return;
    if ( !phaseEngine.combat ) phaseEngine.bind(combat);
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
      clearAllHighlights();
    }
    getOverlay().refresh(); // always refresh — dropdown must remove the deleted entry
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
