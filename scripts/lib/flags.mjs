import { MODULE_ID, FLAGS } from "../const.mjs";

export function getEngineState(combat) {
  if ( !combat ) return null;
  return combat.getFlag(MODULE_ID, FLAGS.ENGINE_STATE) ?? null;
}

/**
 * Force-replace the engineState flag atomically.
 *
 * Why not `combat.setFlag(...)`? Foundry's v14 ObjectField._updateDiff calls diffObject()
 * before writing. diffObject has an early-exit at line ~394: if the *new* nested value is
 * an empty plain object {}, it returns "no difference" — so clearing `declarations: {}` is
 * silently dropped and old combatant entries survive into the next round.
 *
 * ForcedReplacement bypasses ObjectField's diffObject path entirely. DataField._updateDiff
 * handles it by setting state.source[key] = unwrappedValue directly, then _updateCommit
 * does Object.assign(existing, newState) which correctly overwrites every field.
 */
export async function setEngineState(combat, state) {
  if ( !combat ) return;
  // Never persist derived data — the expansion is recomputed locally on every
  // client (phaseEngine.expansion). Also strips both fields from pre-0.9 flags.
  delete state.expansion;
  delete state.history;
  await combat.update({
    flags: {
      [MODULE_ID]: {
        [FLAGS.ENGINE_STATE]: foundry.data.operators.ForcedReplacement.create(state)
      }
    }
  });
}

export async function clearEngineState(combat) {
  if ( !combat ) return;
  await combat.unsetFlag(MODULE_ID, FLAGS.ENGINE_STATE);
}
