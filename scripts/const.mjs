export const MODULE_ID = "osr-phase-overlay";

export const SETTINGS = Object.freeze({
  PHASE_CHAIN:          "phaseChain",
  PHASE_CHAIN_MENU:     "phaseChainMenu",
  SHOW_FOR_PLAYERS:     "showForPlayers",
  DEFAULT_GROUPS:       "defaultGroups",
  DEFAULT_GROUPS_MENU:  "defaultGroupsMenu",
  INITIATIVE_MODE:      "initiativeMode",
  GM_AUTO_ROLL:         "gmAutoRoll",
  COMBAT_MACROS:        "combatMacros",
  COMBAT_MACROS_MENU:   "combatMacrosMenu",
  DOCK_STATE:           "dockState",
  RESET_DOCK_MENU:      "resetDockMenu"
});

export const FLAGS = Object.freeze({
  ENGINE_STATE: "engineState",
  GROUP_COLOR:  "groupColor"
});

export const PHASE_TYPES = Object.freeze({
  DECLARATION: "declaration",
  INITIATIVE: "initiative",
  BASIC: "basic",
  SPECIAL: "situational",
  GROUP: "group"
});

export const SCOPE = Object.freeze({
  ACTIVE_GROUP: "active-group",
  ALL: "all",
  NONE: null
});

export const HOOKS = Object.freeze({
  STATE_CHANGED: `${MODULE_ID}.stateChanged`,
  DECLARATION: `${MODULE_ID}.declaration`
});

export const NETWORK = Object.freeze({
  CHANNEL: `module.${MODULE_ID}`,
  TYPES: Object.freeze({
    DECLARATION:        "declaration",
    INITIATIVE_REQUEST: "initiativeRequest",
    INITIATIVE_RESULT:  "initiativeResult",
    PHASE_COMPLETE:     "phaseComplete"
  })
});

export const NO_DECLARATION = null;

export const DEFAULT_DOCK_STATE = Object.freeze({
  docked: true,
  x: null,
  y: null,
  orientation: "horizontal",   // "horizontal" | "vertical"
  locked: false
});
