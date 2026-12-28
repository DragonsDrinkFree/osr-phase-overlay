import { PHASE_TYPES } from "../const.mjs";

/**
 * Flatten a phase chain into its non-group phase nodes, in chain order.
 * Group nodes are replaced by their children (which are themselves phase nodes);
 * all other nodes are emitted as-is.
 *
 * @param {Array} chain The phase chain (top-level nodes, some of which are groups with children).
 * @returns {Array} Non-group phase nodes.
 */
export function flattenPhaseNodes(chain) {
  const out = [];
  for ( const node of chain ?? [] ) {
    if ( node.type === PHASE_TYPES.GROUP ) {
      for ( const child of node.children ?? [] ) out.push(child);
    } else {
      out.push(node);
    }
  }
  return out;
}

/**
 * Collect every declaration action definition across all declaration nodes in the chain
 * (top-level or nested inside a group/section).
 *
 * @param {Array} chain The phase chain.
 * @returns {Array} Action definition objects.
 */
export function collectDeclarationActions(chain) {
  const actions = [];
  for ( const node of flattenPhaseNodes(chain) ) {
    if ( node.type === PHASE_TYPES.DECLARATION ) {
      for ( const a of node.actions ?? [] ) actions.push(a);
    }
  }
  return actions;
}

/** True for section repeat modes that iterate per combatant rather than per group. */
export function isIndividualRepeat(repeat) {
  return repeat === "individual" || repeat === "individual-staggered";
}

/**
 * True when any section in the chain iterates per combatant — initiative is then rolled
 * per combatant instead of per group.
 */
export function usesIndividualInitiative(chain) {
  return (chain ?? []).some(n => n.type === PHASE_TYPES.GROUP && isIndividualRepeat(n.repeat));
}

/**
 * Whether an expansion step belongs to the given combatant: combatant-scoped steps match by id,
 * group-scoped steps match by the combatant's group, and global steps match everyone.
 */
export function stepAppliesTo(step, combatant) {
  if ( step.contextCombatantId != null ) return step.contextCombatantId === combatant?.id;
  if ( step.contextGroupId != null ) {
    const groupId = combatant?.group?.id ?? combatant?.group ?? null;
    return step.contextGroupId === groupId;
  }
  return true;
}
