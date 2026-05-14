import { MODULE_ID, SETTINGS, NETWORK } from "./const.mjs";
import { phaseEngine } from "./engine/phase-engine.mjs";
import { DEFAULT_BX_CHAIN } from "./engine/default-chain.mjs";
import { DEFAULT_GROUP_DEFINITIONS } from "./engine/default-groups.mjs";
import { PhaseOverlay } from "./apps/phase-overlay.mjs";
import { PhaseConfigMenu } from "./apps/phase-config-menu.mjs";
import { DefaultGroupsMenu } from "./apps/default-groups-menu.mjs";
import { OSRCombatTracker } from "./apps/osr-combat-tracker.mjs";
import { GMDeclarationDialog } from "./apps/gm-declaration-dialog.mjs";
import { registerCombatHooks } from "./hooks/combat-hooks.mjs";
import { registerDeclarationFlow } from "./player/declarations-flow.mjs";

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

  const combat = game.combat;
  if ( combat?.started ) {
    if ( game.user.isGM ) await phaseEngine.initializeForCombat(combat);
    else phaseEngine.bind(combat);
    overlay?.render(true);
  }
});

/**
 * Validates incoming player → GM messages and applies them. Runs on every client;
 * we gate on `activeGM` so exactly one GM processes each message (avoids duplicate
 * recordDeclaration calls when multiple GMs are connected).
 */
function handleSocket(data) {
  if ( !game.user.isGM ) return;
  if ( game.users.activeGM?.id !== game.user.id ) return;
  if ( !data || data.type !== NETWORK.TYPES.DECLARATION ) return;

  const combat = game.combats.get(data.combatId);
  const combatant = combat?.combatants.get(data.combatantId);
  if ( !combatant ) return;

  const sender = game.users.get(data.userId);
  if ( !sender || !combatant.actor?.testUserPermission(sender, "OWNER") ) {
    console.warn(`${MODULE_ID} | Rejected declaration from ${sender?.name ?? data.userId} for ${combatant.name} (not owner)`);
    return;
  }

  phaseEngine.recordDeclaration(data.combatantId, data.actionId);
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

  game.settings.registerMenu(MODULE_ID, SETTINGS.DEFAULT_GROUPS_MENU, {
    name:       "OSRPHASE.Settings.DefaultGroupsMenu.Name",
    label:      "OSRPHASE.Settings.DefaultGroupsMenu.Label",
    hint:       "OSRPHASE.Settings.DefaultGroupsMenu.Hint",
    icon:       "fa-solid fa-users-gear",
    type:       DefaultGroupsMenu,
    restricted: true
  });
}
