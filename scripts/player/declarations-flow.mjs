import { HOOKS, NETWORK, PHASE_TYPES, NO_DECLARATION } from "../const.mjs";
import { phaseEngine } from "../engine/phase-engine.mjs";

const { DialogV2 } = foundry.applications.api;

/** combatantId → open DialogV2 instance, so we don't spawn duplicates. */
const openDialogs = new Map();

export function registerDeclarationFlow() {
  Hooks.on(HOOKS.STATE_CHANGED, () => maybeOpenDialogs());

  // Force-clear leftover dialog references at every round transition. The engine
  // already wipes state.declarations in onCombatRound, but defensively dropping any
  // openDialogs entries here guarantees fresh dialogs reopen on the next STATE_CHANGED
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
  if ( game.user.isGM ) return;           // GMs use console / manual controls for v1
  const combat = phaseEngine.combat;
  const current = phaseEngine.current();
  if ( !combat || !current || current.type !== PHASE_TYPES.DECLARATION ) {
    closeAllDialogs();
    return;
  }
  const declarations = phaseEngine.state?.declarations ?? {};
  for ( const combatant of combat.combatants ) {
    if ( !isOwnedByMe(combatant) ) continue;
    if ( combatant.id in declarations ) {
      // Already declared — close any open dialog for this combatant
      openDialogs.get(combatant.id)?.close();
      continue;
    }
    if ( openDialogs.has(combatant.id) ) continue;
    openDialogForCombatant(combatant, current);
  }
}

function closeAllDialogs() {
  for ( const d of openDialogs.values() ) d.close();
  openDialogs.clear();
}

function isOwnedByMe(combatant) {
  return !!combatant.actor?.isOwner;
}

function openDialogForCombatant(combatant, phaseStep) {
  const actions = declarableActionsFor(phaseStep.nodeId);
  const buttons = [
    ...actions.map(a => ({
      action: a.id,
      label: game.i18n.localize(a.label),
      icon: a.icon ?? null,
      callback: () => submitDeclaration(combatant, a.id)
    })),
    {
      action: "none",
      label: game.i18n.localize("OSRPHASE.Declaration.None"),
      icon: "fa-solid fa-circle-minus",
      default: true,
      callback: () => submitDeclaration(combatant, NO_DECLARATION)
    }
  ];

  const title = `${game.i18n.localize("OSRPHASE.Declaration.DialogTitle")}: ${combatant.name}`;
  const prompt = game.i18n.format("OSRPHASE.Declaration.DialogPrompt", { name: combatant.name });

  const dialog = new DialogV2({
    window: { title },
    content: `<p>${prompt}</p>`,
    buttons,
    rejectClose: false,
    close: () => { openDialogs.delete(combatant.id); }
  });
  openDialogs.set(combatant.id, dialog);
  dialog.render(true);
}

/**
 * Resolve the phase node's declarable actions from the chain config. The runtime step in the
 * expansion array carries only the rendered fields; the full action list lives on the chain node.
 */
function declarableActionsFor(nodeId) {
  for ( const node of phaseEngine.chain ?? [] ) {
    if ( node.id === nodeId ) return node.actions ?? [];
  }
  return [];
}

function submitDeclaration(combatant, actionId) {
  if ( game.user.isGM ) {
    phaseEngine.recordDeclaration(combatant.id, actionId);
    return;
  }
  game.socket.emit(NETWORK.CHANNEL, {
    type: NETWORK.TYPES.DECLARATION,
    combatId: combatant.parent.id,
    combatantId: combatant.id,
    actionId,
    userId: game.user.id
  });
}
