import { PHASE_TYPES, SCOPE } from "../const.mjs";

export const DEFAULT_BX_CHAIN = Object.freeze([
  {
    id: "declarations",
    type: PHASE_TYPES.DECLARATION,
    label: "OSRPHASE.Phase.Declarations",
    icon: "fa-solid fa-comment-dots",
    actions: [
      { id: "cast-spell", label: "OSRPHASE.Action.CastSpell", icon: "fa-solid fa-wand-sparkles", unlocksPhase: "magic" },
      { id: "charge",     label: "OSRPHASE.Action.Charge",    icon: "fa-solid fa-burst",         unlocksPhase: null }
    ]
  },
  {
    id: "initiative",
    type: PHASE_TYPES.INITIATIVE,
    label: "OSRPHASE.Phase.Initiative",
    icon: "fa-solid fa-dice-d6",
    formula: "1d6",
    perGroup: true,
    sortDesc: true,
    tieBreaker: "reroll"
  },
  {
    id: "per-side-actions",
    type: PHASE_TYPES.GROUP,
    label: "OSRPHASE.Group.SideActions",
    repeat: "per-initiative-group",
    iterationOrder: "initiative-desc",
    children: [
      {
        id: "movement",
        type: PHASE_TYPES.BASIC,
        label: "OSRPHASE.Phase.Movement",
        icon: "fa-solid fa-person-running",
        scopedTo: SCOPE.ACTIVE_GROUP
      },
      {
        id: "missile",
        type: PHASE_TYPES.BASIC,
        label: "OSRPHASE.Phase.Missile",
        icon: "fa-solid fa-bow-arrow",
        scopedTo: SCOPE.ACTIVE_GROUP
      },
      {
        id: "magic",
        type: PHASE_TYPES.SPECIAL,
        label: "OSRPHASE.Phase.Magic",
        icon: "fa-solid fa-wand-sparkles",
        scopedTo: SCOPE.ACTIVE_GROUP,
        requiresDeclaration: "cast-spell"
      },
      {
        id: "melee",
        type: PHASE_TYPES.BASIC,
        label: "OSRPHASE.Phase.Melee",
        icon: "fa-solid fa-swords",
        scopedTo: SCOPE.ACTIVE_GROUP
      }
    ]
  },
  {
    id: "morale",
    type: PHASE_TYPES.BASIC,
    label: "OSRPHASE.Phase.Morale",
    icon: "fa-solid fa-flag",
    scopedTo: SCOPE.ALL
  }
]);
