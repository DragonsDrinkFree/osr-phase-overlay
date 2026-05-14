import { HOOKS, NETWORK, PHASE_TYPES, NO_DECLARATION } from "../const.mjs";
import { phaseEngine } from "../engine/phase-engine.mjs";
import { GMDeclarationDialog } from "../apps/gm-declaration-dialog.mjs";

const { DialogV2 } = foundry.applications.api;

/** combatantId → open DialogV2 instance, so we don't spawn duplicates. */
const openDialogs = new Map();

/** The single GM declaration dialog instance, or null when closed. */
let gmDialog = null;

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
  const declarations = phaseEngine.state?.declarations ?? {};
  for ( const combatant of combat.combatants ) {
    if ( !isOwnedByMe(combatant) ) continue;
    if ( combatant.id in declarations ) continue;
    if ( openDialogs.has(combatant.id) ) continue;
    openDialogForCombatant(combatant, current);
  }
}

function maybeManageGMDialog(combat, inDeclaration) {
  if ( !inDeclaration ) {
    gmDialog?.close();
    gmDialog = null;
    return;
  }
  // If the dialog is already open (auto or manual), leave it alone until the phase ends.
  if ( gmDialog?.rendered ) return;
  const declarations = phaseEngine.state?.declarations ?? {};
  const npcs = [...(combat?.combatants ?? [])].filter(c => !c.actor?.hasPlayerOwner);
  if ( npcs.length === 0 ) return;
  // Auto-open only when there are NPCs that still need to declare
  if ( npcs.every(c => c.id in declarations) ) return;
  gmDialog = new GMDeclarationDialog();
  gmDialog.render(true);
}

function closeAllDialogs() {
  for ( const d of openDialogs.values() ) d.close();
  openDialogs.clear();
  gmDialog?.close();
  gmDialog = null;
}

function isOwnedByMe(combatant) {
  return !!combatant.actor?.isOwner;
}

function openDialogForCombatant(combatant, phaseStep) {
  const actionDefs = declarableActionsFor(phaseStep.nodeId);

  // Map action id → description text for the hover pane
  const descriptions = new Map(actionDefs.map(a => [a.id, a.description ?? ""]));

  const buttons = [
    ...actionDefs.map(a => ({
      action: a.id,
      label: game.i18n.localize(a.label),
      icon: a.icon ?? null,
      callback: () => { openDialogs.delete(combatant.id); submitDeclaration(combatant, a.id); }
    })),
    {
      action: "none",
      label: game.i18n.localize("OSRPHASE.Declaration.None"),
      icon: "fa-solid fa-circle-minus",
      default: true,
      callback: () => { openDialogs.delete(combatant.id); submitDeclaration(combatant, NO_DECLARATION); }
    }
  ];

  const title = `${game.i18n.localize("OSRPHASE.Declaration.DialogTitle")}: ${combatant.name}`;
  const prompt = game.i18n.format("OSRPHASE.Declaration.DialogPrompt", { name: combatant.name });

  // Body-mounted tooltip — created in the render hook, removed on close.
  let descTooltip = null;

  const dialog = new DialogV2({
    window: { title },
    content: `<p>${prompt}</p>`,
    buttons,
    rejectClose: false,
    close: () => {
      openDialogs.delete(combatant.id);
      descTooltip?.remove();
      descTooltip = null;
    }
  });

  // DialogV2 constructor doesn't process a render callback — use the standard hook instead.
  const hookId = Hooks.on("renderDialogV2", (app, html) => {
    if ( app !== dialog ) return;
    Hooks.off("renderDialogV2", hookId);

    descTooltip = document.createElement("div");
    descTooltip.className = "decl-desc-tooltip";
    descTooltip.hidden = true;
    document.body.appendChild(descTooltip);

    for ( const btn of html.querySelectorAll("button[data-action]") ) {
      const desc = descriptions.get(btn.dataset.action) ?? "";
      btn.addEventListener("mouseenter", () => {
        if ( !desc ) return;
        const rect = html.getBoundingClientRect();
        descTooltip.innerHTML = descToHtml(desc);
        descTooltip.style.top   = `${rect.bottom + 6}px`;
        descTooltip.style.left  = `${rect.left}px`;
        descTooltip.style.width = `${rect.width}px`;
        descTooltip.hidden = false;
      });
      btn.addEventListener("mouseleave", () => { descTooltip.hidden = true; });
    }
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

/**
 * Called by the overlay's toggleDeclarations action. Opens the appropriate declaration
 * dialog if it's closed; closes it if already open. No-op outside the Declaration phase.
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

  // Player: if any dialog is open → close all (toggle off); else force-open for all owned combatants.
  if ( openDialogs.size > 0 ) {
    closeAllDialogs();
    return;
  }
  for ( const combatant of combat.combatants ) {
    if ( !isOwnedByMe(combatant) ) continue;
    if ( openDialogs.has(combatant.id) ) continue;
    openDialogForCombatant(combatant, current);
  }
}

/**
 * Converts stored description HTML (which may contain <div>/<p> block wrappers
 * from contenteditable) into <br>-separated HTML safe to inject anywhere.
 */
function descToHtml(html) {
  if ( !html ) return "";
  const tmp = document.createElement("div");
  tmp.innerHTML = html;
  for ( const el of [...tmp.querySelectorAll("p, div")] ) {
    if ( el.previousSibling ) el.before(document.createElement("br"));
    el.replaceWith(...el.childNodes);
  }
  // Strip leading/trailing <br> artefacts
  while ( tmp.firstChild?.nodeName === "BR" ) tmp.firstChild.remove();
  while ( tmp.lastChild?.nodeName === "BR" )  tmp.lastChild.remove();
  return tmp.innerHTML;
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
