import { MODULE_ID, SETTINGS, NETWORK, HOOKS, DEFAULT_DOCK_STATE } from "./const.mjs";
import { InitiativeRollDialog } from "./apps/initiative-roll-dialog.mjs";
import { phaseEngine } from "./engine/phase-engine.mjs";
import { DEFAULT_BX_CHAIN } from "./engine/default-chain.mjs";
import { DEFAULT_GROUP_DEFINITIONS } from "./engine/default-groups.mjs";
import { PhaseOverlay } from "./apps/phase-overlay.mjs";
import { PhaseConfigMenu } from "./apps/phase-config-menu.mjs";
import { DefaultGroupsMenu } from "./apps/default-groups-menu.mjs";
import { OSRCombatTracker } from "./apps/osr-combat-tracker.mjs";
import { GMDeclarationDialog } from "./apps/gm-declaration-dialog.mjs";
import { CombatMacroListMenu } from "./apps/combat-macro-list-menu.mjs";
import { ResetDockPositionMenu } from "./apps/reset-dock-position-menu.mjs";
import { registerCombatHooks } from "./hooks/combat-hooks.mjs";
import { registerDeclarationFlow } from "./player/declarations-flow.mjs";
import { refreshHighlights, clearAllHighlights } from "./canvas/token-highlights.mjs";

/** @type {PhaseOverlay|null} */
let overlay = null;

Hooks.once("init", () => {
  // Replace the native combat tracker before Foundry instantiates UI singletons.
  CONFIG.ui.combat = OSRCombatTracker;

  registerSettings();
  overlay = new PhaseOverlay();

  // Public API
  const moduleData = game.modules.get(MODULE_ID);
  const api = {
    engine: phaseEngine,
    overlay: () => overlay,
    DEFAULT_BX_CHAIN
  };
  if ( moduleData ) moduleData.api = api;
  game.osrPhaseOverlay = api;

  registerCombatHooks(() => overlay);
  registerDeclarationFlow();
});

Hooks.once("ready", async () => {
  game.socket.on(NETWORK.CHANNEL, handleSocket);

  // Debounced, and reads the engine fresh at fire time so a burst of state
  // changes results in one recompute against the latest state.
  const debouncedHighlights = foundry.utils.debounce(
    () => refreshHighlights(phaseEngine.chain, phaseEngine.state, phaseEngine.combat, phaseEngine.expansion), 50);
  Hooks.on(HOOKS.STATE_CHANGED, debouncedHighlights);

  Hooks.on("canvasReady", () => {
    if ( phaseEngine.state ) refreshHighlights(phaseEngine.chain, phaseEngine.state, phaseEngine.combat, phaseEngine.expansion);
  });

  const combat = game.combat;
  if ( combat ) {
    if ( combat.started ) {
      if ( game.user.isGM ) await phaseEngine.initializeForCombat(combat);
      else phaseEngine.bind(combat);
    } else {
      phaseEngine.bind(combat);
    }
    overlay?.render(true);
  }
});

/**
 * Routes incoming socket messages. Runs on every client:
 * - GM-bound messages (player → GM) are processed only by the active GM.
 * - Player-bound messages (GM → player) are processed only by the targeted player.
 */
async function handleSocket(data) {
  if ( !data ) return;

  if ( game.user.isGM ) {
    if ( game.users.activeGM?.id !== game.user.id ) return;

    if ( data.type === NETWORK.TYPES.DECLARATION ) {
      const combat = game.combats.get(data.combatId);
      const combatant = combat?.combatants.get(data.combatantId);
      if ( !combatant ) return;
      const sender = game.users.get(data.userId);
      if ( !sender || !combatant.actor?.testUserPermission(sender, "OWNER") ) {
        console.warn(`${MODULE_ID} | Rejected declaration from ${sender?.name ?? data.userId} for ${combatant.name} (not owner)`);
        return;
      }
      await phaseEngine.recordDeclaration(data.combatantId, data.actionId);
    }

    if ( data.type === NETWORK.TYPES.INITIATIVE_RESULT ) {
      await phaseEngine.receiveInitiativeResult(data);
    }

    if ( data.type === NETWORK.TYPES.PHASE_COMPLETE ) {
      const combat = game.combats.get(data.combatId);
      if ( !combat || phaseEngine.combat?.id !== combat.id ) return;
      const current = phaseEngine.current();
      // Individual-section steps belong to one combatant; group-section steps to a whole group.
      const members = current?.contextCombatantId
        ? [combat.combatants.get(current.contextCombatantId)].filter(Boolean)
        : [...(current?.contextGroupId ? combat.groups?.get(current.contextGroupId)?.members ?? [] : [])];
      const sender = game.users.get(data.userId);
      if ( !sender || !members.length ) return;
      const owns = members.some(c => c.actor?.testUserPermission(sender, "OWNER"));
      if ( !owns ) return;
      await phaseEngine.recordCompletion(data.userId);
    }
    return;
  }

  // Player-bound messages
  if ( data.type === NETWORK.TYPES.INITIATIVE_REQUEST ) {
    if ( data.targetUserId !== game.user.id ) return;
    const dialog = new InitiativeRollDialog({
      groupId:     data.groupId,
      combatantId: data.combatantId ?? null,
      groupName:   data.groupName,
      formula:     data.formula,
      combatId:    data.combatId,
      isGM:        false
    });
    dialog.render(true);
  }
}

function registerSettings() {
  game.settings.register(MODULE_ID, SETTINGS.PHASE_CHAIN, {
    name: "OSRPHASE.Settings.PhaseChain.Name",
    hint: "OSRPHASE.Settings.PhaseChain.Hint",
    scope: "world",
    config: false,
    type: Array,
    default: foundry.utils.deepClone(DEFAULT_BX_CHAIN),
    onChange: async () => {
      phaseEngine.invalidateChain();
      if ( phaseEngine.combat && game.user.isGM ) await phaseEngine.rebuildExpansion();
      overlay?.refresh();
    }
  });

  game.settings.register(MODULE_ID, SETTINGS.SHOW_FOR_PLAYERS, {
    name: "OSRPHASE.Settings.ShowForPlayers.Name",
    hint: "OSRPHASE.Settings.ShowForPlayers.Hint",
    scope: "world",
    config: true,
    type: Boolean,
    default: true,
    onChange: () => overlay?.refresh()
  });

  game.settings.registerMenu(MODULE_ID, SETTINGS.PHASE_CHAIN_MENU, {
    name: "OSRPHASE.Settings.PhaseChainMenu.Name",
    label: "OSRPHASE.Settings.PhaseChainMenu.Label",
    hint: "OSRPHASE.Settings.PhaseChainMenu.Hint",
    icon: "fa-solid fa-sliders",
    type: PhaseConfigMenu,
    restricted: true
  });

  game.settings.register(MODULE_ID, SETTINGS.DEFAULT_GROUPS, {
    scope: "world",
    config: false,
    type: Array,
    default: foundry.utils.deepClone(DEFAULT_GROUP_DEFINITIONS)
  });

  game.settings.register(MODULE_ID, SETTINGS.INITIATIVE_MODE, {
    name: "OSRPHASE.Settings.InitiativeMode.Name",
    hint: "OSRPHASE.Settings.InitiativeMode.Hint",
    scope: "world",
    config: true,
    type: String,
    choices: {
      "automatic":   "OSRPHASE.Settings.InitiativeMode.Automatic",
      "random-pool": "OSRPHASE.Settings.InitiativeMode.RandomPool"
    },
    default: "automatic"
  });

  game.settings.register(MODULE_ID, SETTINGS.GM_AUTO_ROLL, {
    name: "OSRPHASE.Settings.GMAutoRoll.Name",
    hint: "OSRPHASE.Settings.GMAutoRoll.Hint",
    scope: "world",
    config: true,
    type: Boolean,
    default: true
  });

  Hooks.on("renderSettingsConfig", (_app, html) => {
    const modeSelect  = html.querySelector(`select[name="${MODULE_ID}.${SETTINGS.INITIATIVE_MODE}"]`);
    const autoRollRow = html.querySelector(`[data-setting-id="${MODULE_ID}.${SETTINGS.GM_AUTO_ROLL}"]`);
    if (!modeSelect || !autoRollRow) return;
    const sync = () => { autoRollRow.hidden = modeSelect.value !== "random-pool"; };
    sync();
    modeSelect.addEventListener("change", sync);
  });

  game.settings.registerMenu(MODULE_ID, SETTINGS.DEFAULT_GROUPS_MENU, {
    name:       "OSRPHASE.Settings.DefaultGroupsMenu.Name",
    label:      "OSRPHASE.Settings.DefaultGroupsMenu.Label",
    hint:       "OSRPHASE.Settings.DefaultGroupsMenu.Hint",
    icon:       "fa-solid fa-users-gear",
    type:       DefaultGroupsMenu,
    restricted: true
  });

  game.settings.register(MODULE_ID, SETTINGS.COMBAT_MACROS, {
    scope:   "world",
    config:  false,
    type:    Array,
    default: []
  });

  game.settings.registerMenu(MODULE_ID, SETTINGS.COMBAT_MACROS_MENU, {
    name:       "OSRPHASE.MacroList.MenuTitle",
    label:      "OSRPHASE.MacroList.MenuLabel",
    hint:       "OSRPHASE.MacroList.MenuHint",
    icon:       "fa-solid fa-book-open",
    type:       CombatMacroListMenu,
    restricted: true
  });

  game.settings.register(MODULE_ID, SETTINGS.DOCK_STATE, {
    scope:   "client",          // first client-scoped setting in this module — per-user, not synced
    config:  false,
    type:    Object,
    default: foundry.utils.deepClone(DEFAULT_DOCK_STATE),
    onChange: () => overlay?.refresh()
  });

  game.settings.registerMenu(MODULE_ID, SETTINGS.RESET_DOCK_MENU, {
    name:       "OSRPHASE.Settings.ResetDockMenu.Name",
    label:      "OSRPHASE.Settings.ResetDockMenu.Label",
    hint:       "OSRPHASE.Settings.ResetDockMenu.Hint",
    icon:       "fa-solid fa-anchor",
    type:       ResetDockPositionMenu,
    restricted: false
  });
}
