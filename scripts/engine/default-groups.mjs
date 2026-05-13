export const DEFAULT_GROUP_DEFINITIONS = [
  { id: "g_friendly", name: "Friendly", color: "#4aa864",
    rules: [{ type: "disposition", values: [1] }], ruleMode: "or" },
  { id: "g_neutral",  name: "Neutral",  color: "#c8902a",
    rules: [{ type: "disposition", values: [0] }], ruleMode: "or" },
  { id: "g_hostile",  name: "Hostile",  color: "#d64040",
    rules: [{ type: "disposition", values: [-1] }], ruleMode: "or" }
];

/**
 * Returns true if `combatant` satisfies the rules of `groupDef`.
 * Groups with no rules never auto-match (they are manual-assignment only).
 */
export function matchesCombatant(combatant, groupDef) {
  if ( !groupDef.rules?.length ) return false;
  const checks = groupDef.rules.map(rule => {
    if ( rule.type === "disposition" ) return rule.values.includes(combatant.token?.disposition);
    if ( rule.type === "ownership" )   return rule.values.includes("player") && !!combatant.actor?.hasPlayerOwner;
    return false;
  });
  return groupDef.ruleMode === "and" ? checks.every(Boolean) : checks.some(Boolean);
}
