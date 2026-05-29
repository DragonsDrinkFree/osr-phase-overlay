import { collectDeclarationActions } from "../engine/chain-utils.mjs";

const HIGHLIGHT_NAME = "__osr_hl__";

/**
 * Recompute which tokens should be highlighted based on current engine state,
 * then apply or remove PIXI ring graphics on each canvas token.
 * Safe to call when canvas is not ready — exits immediately.
 */
export function refreshHighlights(chain, state, combat) {
  if ( !canvas?.tokens?.placeables ) return;
  if ( !state || !combat ) {
    clearAllHighlights();
    return;
  }

  const map = computeHighlightMap(chain, state, combat);

  for ( const token of canvas.tokens.placeables ) {
    const combatantId = token.document?.combatant?.id;
    const entry = combatantId ? map.get(combatantId) : null;
    if ( entry ) applyHighlight(token, entry.color);
    else removeHighlight(token);
  }
}

/** Remove all module-applied highlight rings from every canvas token. */
export function clearAllHighlights() {
  for ( const token of canvas?.tokens?.placeables ?? [] ) removeHighlight(token);
}

/* -------------------------------------------- */
/*  Internal helpers                            */
/* -------------------------------------------- */

/**
 * Build a Map of combatantId → { color: string } for tokens that should
 * currently be highlighted, based on the declared actions' highlight settings.
 *
 * "Before" wins over "after" when both apply to the same combatant.
 */
function computeHighlightMap(chain, state, combat) {
  const map = new Map();
  if ( !state?.declarations || !state?.expansion ) return map;

  const stepIndex = state.stepIndex ?? 0;

  // Collect all action definitions from the chain's declaration node(s).
  const actionDefs = collectDeclarationActions(chain);

  if ( !actionDefs.length ) return map;

  const initiativeRolled = (state.initiativeOrder?.length ?? 0) > 0;

  // A combatant's group id (matches the grouping used when expanding the chain).
  const groupIdOf = combatantId => {
    const c = combat.combatants?.get(combatantId);
    return c?.group?.id ?? c?.group ?? null;
  };

  // Index of the expansion step that resolves `phaseId` for the combatant's group.
  // Group-scoped phases appear once per group (matched via contextGroupId); global
  // phases appear once with contextGroupId === null. This is what keeps a hostile
  // caster's highlight tied to the hostile group's magic phase rather than the first
  // group's, regardless of initiative order.
  const resolvingIndexFor = (phaseId, groupId) => {
    for ( let i = 0; i < state.expansion.length; i++ ) {
      const step = state.expansion[i];
      if ( step.nodeId !== phaseId ) continue;
      if ( step.contextGroupId == null || step.contextGroupId === groupId ) return i;
    }
    return -1;
  };

  for ( const [combatantId, actionIds] of Object.entries(state.declarations) ) {
    if ( !Array.isArray(actionIds) ) continue;
    const groupId = groupIdOf(combatantId);
    for ( const actionId of actionIds ) {
      const action = actionDefs.find(a => a.id === actionId);
      if ( !action || !action.unlocksPhase ) continue;

      const resolvingStepIdx = resolvingIndexFor(action.unlocksPhase, groupId);
      if ( resolvingStepIdx < 0 ) continue;

      // "Before" — active from when initiative is rolled until the resolving phase passes.
      // Clears immediately if the combatant has been marked as interrupted.
      if ( action.highlightBefore && initiativeRolled && resolvingStepIdx >= stepIndex
           && !state.interrupts?.[combatantId] ) {
        map.set(combatantId, { color: action.highlightBeforeColor ?? "#ffffff" });
        continue; // before takes priority over after
      }

      // "After" — resolving phase has already passed.
      if ( action.highlightAfter && resolvingStepIdx < stepIndex ) {
        if ( !map.has(combatantId) ) {
          map.set(combatantId, { color: action.highlightAfterColor ?? "#ffffff" });
        }
      }
    }
  }

  return map;
}

function applyHighlight(token, hexColor) {
  removeHighlight(token);
  const g = new PIXI.Graphics();
  const color = foundry.utils.Color.from(hexColor).valueOf();
  g.lineStyle(3, color, 0.85);
  const r = Math.max(token.w, token.h) / 2 + 6;
  g.drawCircle(token.w / 2, token.h / 2, r);
  g.name = HIGHLIGHT_NAME;
  token.addChild(g);
}

function removeHighlight(token) {
  const g = token.getChildByName?.(HIGHLIGHT_NAME);
  if ( g ) { token.removeChild(g); g.destroy(); }
}
