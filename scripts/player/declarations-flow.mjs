import { HOOKS, NETWORK, PHASE_TYPES, NO_DECLARATION } from "../const.mjs";
import { phaseEngine } from "../engine/phase-engine.mjs";
import { GMDeclarationDialog } from "../apps/gm-declaration-dialog.mjs";
import { PlayerDeclarationDialog } from "../apps/player-declaration-dialog.mjs";

/** The single player declaration dialog instance (all owned combatants merged). */
let playerDialog = null;

/** The single GM declaration dialog instance, or null when closed. */
let gmDialog = null;

export function registerDeclarationFlow() {
  // Debounced — maybeOpenDialogs is idempotent and reads fresh state at call time,
  // so a burst of state changes collapses into a single dialog-management pass.
  Hooks.on(HOOKS.STATE_CHANGED, foundry.utils.debounce(() => maybeOpenDialogs(), 50));

  // Force-clear leftover dialog references at every round transition. The engine
  // already wipes state.declarations in onCombatRound, but defensively dropping any
  // dialog references here guarantees fresh dialogs reopen on the next STATE_CHANGED
  // even if a previous round's button callback threw before its close lifecycle ran.
  Hooks.on("combatRound", () => closeAllDialogs());
  Hooks.on("combatStart", () => closeAllDialogs());
  Hooks.on("deleteCombat", () => closeAllDialogs());

  // Catch the case where a player refreshes mid-declaration: no STATE_CHANGED has
  // fired yet on their client, but a declaration may already be due.
  Hooks.once("ready", () => maybeOpenDialogs());
}

/**
 * Called on every engine state change. Decides which dialogs need to open or close
 * for the current user based on the active phase and existing declarations.
 */
function maybeOpenDialogs() {
  const combat = phaseEngine.combat;
  const current = phaseEngine.current();
  const inDeclaration = !!combat && !!current && current.type === PHASE_TYPES.DECLARATION;

  if ( !combat?.started ) {
    closeAllDialogs();
    return;
  }

  if ( game.user.isGM ) {
    maybeManageGMDialog(combat, inDeclaration);
    return;
  }

  if ( !inDeclaration ) {
    closeAllDialogs();
    return;
  }

  const myCombatants = combat.combatants.filter(c => isOwnedByMe(c));
  if ( myCombatants.length === 0 ) return;

  // Close automatically once every owned combatant has declared. The player can reopen
  // via the overlay's declaration toggle if they want to revise a choice.
  const declarations = phaseEngine.state?.declarations ?? {};
  if ( myCombatants.every(c => c.id in declarations) ) {
    playerDialog?.close();
    playerDialog = null;
    return;
  }

  if ( playerDialog ) {
    // Refresh existing dialog — updates checkboxes and re-highlights active declaration.
    // Use a bare truthy check (not `?.rendered`) so we don't double-create while a
    // prior render(true) is still in flight from a rapid-fire STATE_CHANGED burst.
    if ( playerDialog.rendered ) playerDialog.render();
    return;
  }

  playerDialog = new PlayerDeclarationDialog(submitDeclaration);
  playerDialog.render(true);
}

function maybeManageGMDialog(combat, inDeclaration) {
  if ( !inDeclaration ) {
    gmDialog?.close();
    gmDialog = null;
    return;
  }
  // Bare existence check (not `?.rendered`) — startCombat fires two STATE_CHANGED bursts
  // in quick succession (initial-state write + rebuildExpansion write), and a second
  // GMDeclarationDialog with the same singleton id would yank the first's element from
  // the DOM mid-render, crashing _updatePosition on null offsetWidth.
  if ( gmDialog ) return;
  const declarations = phaseEngine.state?.declarations ?? {};
  const npcs = [...(combat?.combatants ?? [])].filter(c => !c.actor?.hasPlayerOwner);
  if ( npcs.length === 0 ) return;
  // Auto-open only when there are NPCs that still need to declare
  if ( npcs.every(c => c.id in declarations) ) return;
  gmDialog = new GMDeclarationDialog();
  gmDialog.render(true);
}

function closeAllDialogs() {
  playerDialog?.close();
  playerDialog = null;
  gmDialog?.close();
  gmDialog = null;
}

function isOwnedByMe(combatant) {
  return !!combatant.actor?.isOwner;
}

/**
 * Called by the overlay's toggleDeclarations action. Opens the declaration
 * dialog if closed; closes it if open. No-op outside the Declaration phase.
 */
export function toggleDeclarationsForCurrentUser() {
  const combat = phaseEngine.combat;
  const current = phaseEngine.current();
  if ( !combat || !current || current.type !== PHASE_TYPES.DECLARATION ) return;

  if ( game.user.isGM ) {
    if ( gmDialog?.rendered ) {
      gmDialog.close();
      gmDialog = null;
    } else {
      gmDialog = new GMDeclarationDialog();
      gmDialog.render(true);
    }
    return;
  }

  // Player: toggle the merged dialog.
  if ( playerDialog?.rendered ) {
    playerDialog.close();
    playerDialog = null;
    return;
  }
  playerDialog = new PlayerDeclarationDialog(submitDeclaration);
  playerDialog.render(true);
}

function submitDeclaration(combatant, actionId) {
  if ( game.user.isGM ) {
    phaseEngine.recordDeclaration(combatant.id, actionId);
    return;
  }
  game.socket.emit(NETWORK.CHANNEL, {
    type: NETWORK.TYPES.DECLARATION,
    combatId:    combatant.parent.id,
    combatantId: combatant.id,
    actionId,
    userId:      game.user.id
  });
}
