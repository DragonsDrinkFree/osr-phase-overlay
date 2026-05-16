import { PHASE_TYPES, SCOPE } from "../const.mjs";

/**
 * Expand an ordered phase-chain config into a flat list of runtime steps for one combat round.
 * Group nodes are unrolled once per resolution context (e.g. one repetition per initiative-ordered
 * group). Situational phases are emitted but flagged `skipped: true` when no declaration that
 * lists them via `unlocksPhase` was made by any combatant in the active group.
 *
 * @param {object[]} chain  The phase-chain configuration (array of node objects)
 * @param {Combat}   combat The active Foundry Combat document
 * @param {object}   state  Engine state snapshot — uses `initiativeOrder` and `declarations`
 * @returns {object[]}      Flat array of runtime step descriptors
 */
export function expandChain(chain, combat, state) {
  const steps = [];
  const initiativeOrder = Array.isArray(state?.initiativeOrder) ? state.initiativeOrder : [];
  const declarations = state?.declarations ?? {};

  // Build map of phaseId → [declaration actionIds that unlock it] from the declaration node.
  const unlocksMap = new Map();
  for ( const node of chain ?? [] ) {
    if ( node.type === PHASE_TYPES.DECLARATION ) {
      for ( const action of node.actions ?? [] ) {
        if ( action.unlocksPhase ) {
          const existing = unlocksMap.get(action.unlocksPhase) ?? [];
          existing.push(action.id);
          unlocksMap.set(action.unlocksPhase, existing);
        }
      }
    }
  }

  for ( const node of chain ?? [] ) {
    if ( node.type === PHASE_TYPES.GROUP ) {
      const groupIds = resolveGroupIteration(node, combat, initiativeOrder);
      if ( groupIds.length === 0 ) {
        // No groups yet — emit children once with no context so the chain remains visible
        for ( const child of node.children ?? [] ) {
          steps.push(makeStep(child, combat, declarations, unlocksMap, { contextGroupId: null, parentId: node.id }));
        }
        continue;
      }
      if ( node.repeat === "staggered" ) {
        // Phase-first, group-second: [C1:G1, C1:G2, C2:G1, C2:G2, ...]
        for ( const child of node.children ?? [] ) {
          for ( const groupId of groupIds ) {
            steps.push(makeStep(child, combat, declarations, unlocksMap, { contextGroupId: groupId, parentId: node.id }));
          }
        }
      } else {
        // Default per-initiative-group: [G1:C1, G1:C2, G2:C1, G2:C2, ...]
        for ( const groupId of groupIds ) {
          for ( const child of node.children ?? [] ) {
            steps.push(makeStep(child, combat, declarations, unlocksMap, { contextGroupId: groupId, parentId: node.id }));
          }
        }
      }
    } else {
      steps.push(makeStep(node, combat, declarations, unlocksMap, { contextGroupId: null, parentId: null }));
    }
  }

  return steps;
}

function resolveGroupIteration(node, combat, initiativeOrder) {
  // Guard on type, not repeat value — both per-group and staggered sections need the group list.
  if ( node.type !== PHASE_TYPES.GROUP ) return [];
  if ( initiativeOrder.length > 0 ) return [...initiativeOrder];
  // Fallback: use combat.groups in document order so the overlay still shows a structure
  return combat?.groups ? Array.from(combat.groups.keys()) : [];
}

function makeStep(node, combat, declarations, unlocksMap, { contextGroupId, parentId }) {
  const step = {
    nodeId: node.id,
    parentId,
    type: node.type,
    label: node.label,
    icon: node.icon ?? null,
    scopedTo: node.scopedTo ?? SCOPE.NONE,
    contextGroupId,
    skipped: false,
    reason: null
  };

  // Situational phases are skipped unless at least one declaration that lists this phase
  // via `unlocksPhase` was made by a combatant in the active group.
  if ( node.type === PHASE_TYPES.SPECIAL ) {
    const requiredActions = unlocksMap.get(node.id) ?? [];
    if ( requiredActions.length > 0 ) {
      const declared = requiredActions.some(actionId =>
        groupHasDeclaration(combat, contextGroupId, actionId, declarations)
      );
      if ( !declared ) { step.skipped = true; step.reason = "no-declaration"; }
    }
  }

  return step;
}

function groupHasDeclaration(combat, groupId, actionId, declarations) {
  if ( !combat || !actionId ) return false;
  // If no group context, check across all declarations
  if ( !groupId ) {
    return Object.values(declarations).some(arr => Array.isArray(arr) && arr.includes(actionId));
  }
  for ( const combatant of combat.combatants ?? [] ) {
    const cGroupId = combatant.group?.id ?? combatant.group ?? null;
    if ( cGroupId !== groupId ) continue;
    const declared = declarations[combatant.id];
    if ( Array.isArray(declared) && declared.includes(actionId) ) return true;
  }
  return false;
}
