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
