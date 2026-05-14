import { MODULE_ID, SETTINGS, PHASE_TYPES, HOOKS } from "../const.mjs";
import { getEngineState, setEngineState, clearEngineState } from "../lib/flags.mjs";
import { expandChain } from "./phase-chain.mjs";
import { DEFAULT_BX_CHAIN } from "./default-chain.mjs";

export class PhaseEngine {
  /** @type {Combat|null} */
  #combat = null;

  /** True while we are inside a group initiative roll — suppresses onGroupChange rebuild. */
  #rollingInitiative = false;
  get isRollingInitiative() { return this.#rollingInitiative; }

  bind(combat) { this.#combat = combat ?? null; }
  unbind()     { this.#combat = null; }

  get combat() { return this.#combat; }

  get chain() {
    try {
      const stored = game.settings.get(MODULE_ID, SETTINGS.PHASE_CHAIN);
      if ( Array.isArray(stored) && stored.length ) return stored;
    } catch ( _err ) { /* settings not registered yet */ }
    return foundry.utils.deepClone(DEFAULT_BX_CHAIN);
  }

  get state() { return getEngineState(this.#combat); }

  /**
   * Switch the engine to a different combat, initialising state if necessary.
   * Emits STATE_CHANGED so the overlay and any other listeners refresh.
   * Safe to call for both GMs and players; non-GMs skip the write path.
   */
  async switchCombat(combat) {
    this.bind(combat ?? null);
    if ( !combat ) { this.#emit(); return; }
    if ( !game.user.isGM ) { this.#emit(); return; }
    if ( !this.state ) {
      await setEngineState(combat, this.#makeInitialState(combat));
    }
    await this.rebuildExpansion(); // emits STATE_CHANGED at the end
  }

  async initializeForCombat(combat) {
    this.bind(combat);
    if ( !getEngineState(combat) ) {
      await setEngineState(combat, this.#makeInitialState(combat));
    }
    await this.rebuildExpansion();
  }

  #makeInitialState(combat) {
    return {
      round: combat?.round ?? 1,
      stepIndex: 0,
      expansion: [],
      declarations: {},
      initiativeOrder: [],
      history: []
    };
  }

  async rebuildExpansion() {
    if ( !this.#combat ) return;
    const state = this.state ?? this.#makeInitialState(this.#combat);
    state.expansion = expandChain(this.chain, this.#combat, state);
    if ( state.stepIndex >= state.expansion.length ) {
      state.stepIndex = Math.max(0, state.expansion.length - 1);
    }
    // Auto-advance past skipped steps if we happened to land on one
    while ( state.expansion[state.stepIndex]?.skipped && state.stepIndex < state.expansion.length - 1 ) {
      state.stepIndex++;
    }
    await setEngineState(this.#combat, state);
    this.#emit();
  }

  current() {
    const state = this.state;
    if ( !state || !state.expansion?.length ) return null;
    return state.expansion[state.stepIndex] ?? null;
  }

  peek(n) {
    const state = this.state;
    if ( !state || !state.expansion?.length ) return [];
    const from = state.stepIndex + 1;
    return state.expansion.slice(from, from + Math.max(0, n|0));
  }

  async advance() {
    if ( !game.user.isGM || !this.#combat ) return;
    const state = this.state;
    if ( !state ) return;
    let idx = state.stepIndex + 1;
    while ( idx < state.expansion.length && state.expansion[idx]?.skipped ) idx++;
    if ( idx >= state.expansion.length ) {
      if ( typeof this.#combat.nextRound === "function" ) await this.#combat.nextRound();
      return;
    }
    state.stepIndex = idx;

    // Auto-roll initiative and immediately advance past that step.
    if ( state.expansion[idx]?.type === PHASE_TYPES.INITIATIVE ) {
      await this.#rollInitiativeInto(state);
      state.expansion = expandChain(this.chain, this.#combat, state);
      // Step past the initiative node (skip any skipped steps after it)
      let nextIdx = idx + 1;
      while ( nextIdx < state.expansion.length && state.expansion[nextIdx]?.skipped ) nextIdx++;
      state.stepIndex = nextIdx < state.expansion.length ? nextIdx
        : Math.max(0, state.expansion.length - 1);
    }

    await setEngineState(this.#combat, state);
    this.#emit();
  }

  async back() {
    if ( !game.user.isGM || !this.#combat ) return;
    const state = this.state;
    if ( !state ) return;
    let idx = state.stepIndex - 1;
    while ( idx >= 0 && state.expansion[idx]?.skipped ) idx--;
    if ( idx < 0 ) return;
    state.stepIndex = idx;
    await setEngineState(this.#combat, state);
    this.#emit();
  }

  /**
   * Record a declaration for a combatant. Passing actionId `null`/`undefined` marks the
   * combatant as having declared with no actions (the "No Declaration" baseline) — the
   * map entry is still created, which is what gates auto-advance.
   */
  async recordDeclaration(combatantId, actionId) {
    if ( !game.user.isGM || !this.#combat ) return;
    const state = this.state ?? this.#makeInitialState(this.#combat);
    const existing = state.declarations[combatantId] ?? [];
    if ( actionId != null && !existing.includes(actionId) ) existing.push(actionId);
    state.declarations[combatantId] = existing;
    state.expansion = expandChain(this.chain, this.#combat, state);
    await setEngineState(this.#combat, state);
    this.#emit();
    Hooks.callAll(HOOKS.DECLARATION, { combatantId, actionId, engine: this });
    await this.#maybeAutoAdvanceFromDeclaration();
  }

  async clearDeclaration(combatantId, actionId) {
    if ( !game.user.isGM || !this.#combat ) return;
    const state = this.state;
    if ( !state ) return;
    const arr = state.declarations[combatantId];
    if ( !Array.isArray(arr) ) return;
    state.declarations[combatantId] = arr.filter(a => a !== actionId);
    state.expansion = expandChain(this.chain, this.#combat, state);
    await setEngineState(this.#combat, state);
    this.#emit();
  }

  async rollInitiative() {
    if ( !game.user.isGM || !this.#combat ) return;
    const state = this.state ?? this.#makeInitialState(this.#combat);
    await this.#rollInitiativeInto(state);
    state.expansion = expandChain(this.chain, this.#combat, state);
    await setEngineState(this.#combat, state);
    this.#emit();
  }

  /**
   * Rolls initiative dice per CombatantGroup and writes results into `state.initiativeOrder`.
   * Sets `CombatantGroup.initiative` on each group so Foundry's native field stays in sync.
   * Guards `#rollingInitiative` so the onGroupChange hook skips its rebuild during the roll.
   */
  async #rollInitiativeInto(state) {
    const node = this.chain.find(n => n.type === PHASE_TYPES.INITIATIVE);
    const formula = node?.formula ?? "1d6";
    const sortDesc = node?.sortDesc ?? true;

    const allGroups = this.#combat.groups ? Array.from(this.#combat.groups) : [];
    const groups = allGroups.filter(g => (g.members?.size ?? 0) > 0);
    if ( groups.length === 0 ) {
      ui.notifications?.warn(`${MODULE_ID}: No combatant groups with members — skipping initiative roll.`);
      return;
    }

    const rolls = [];
    this.#rollingInitiative = true;
    try {
      for ( const g of groups ) {
        const roll = await new Roll(formula).evaluate();
        rolls.push({ groupId: g.id, value: roll.total });
        await g.update({ initiative: roll.total });
        await roll.toMessage({
          flavor: game.i18n.format("OSRPHASE.Tracker.InitiativeRoll", { name: g.name })
        });
      }
    } finally {
      this.#rollingInitiative = false;
    }

    rolls.sort((a, b) => sortDesc ? b.value - a.value : a.value - b.value);
    state.initiativeOrder = rolls.map(r => r.groupId);
  }

  async onCombatRound(newRound) {
    if ( !game.user.isGM || !this.#combat ) return;
    const state = this.state ?? this.#makeInitialState(this.#combat);
    state.history.push({ round: state.round, declarations: state.declarations });
    if ( state.history.length > 10 ) state.history.shift();
    state.round = newRound ?? this.#combat.round ?? state.round + 1;
    state.stepIndex = 0;
    state.declarations = {};
    state.initiativeOrder = [];
    state.expansion = expandChain(this.chain, this.#combat, state);
    await setEngineState(this.#combat, state);
    this.#emit();
  }

  async teardown() {
    const combat = this.#combat;
    this.unbind();
    if ( combat && game.user.isGM ) {
      try {
        await clearEngineState(combat);
      } catch (_err) {
        // combat may already be deleted; flag clear is best-effort
      }
    }
    this.#emit();
  }

  /**
   * Forward-compat shim: libWrapper around Combat#nextTurn will branch on this in a later pass.
   * Returns true only when the current step is initiative-scoped and should consume a real turn.
   */
  handlesForFoundryNextTurn() {
    const step = this.current();
    return step?.type === PHASE_TYPES.INITIATIVE;
  }

  /**
   * True if at least one player-owned combatant exists and every one has a declaration entry
   * (including the empty-array "No Declaration" baseline).
   */
  allPlayerCombatantsDeclared() {
    const combat = this.#combat;
    const state = this.state;
    if ( !combat || !state ) return false;
    let hasAnyPlayer = false;
    for ( const c of combat.combatants ) {
      if ( !c.actor?.hasPlayerOwner ) continue;
      hasAnyPlayer = true;
      if ( !(c.id in state.declarations) ) return false;
    }
    return hasAnyPlayer;
  }

  /** True if every non-player combatant has a declaration entry, or there are none. */
  allNPCsDeclared() {
    const combat = this.#combat;
    const state = this.state;
    if ( !combat || !state ) return true;
    for ( const c of combat.combatants ) {
      if ( c.actor?.hasPlayerOwner ) continue;
      if ( !(c.id in state.declarations) ) return false;
    }
    return true;
  }

  async #maybeAutoAdvanceFromDeclaration() {
    const current = this.current();
    if ( current?.type !== PHASE_TYPES.DECLARATION ) return;
    if ( !this.allPlayerCombatantsDeclared() ) return;
    if ( !this.allNPCsDeclared() ) return;
    await this.advance();
  }

  #emit() {
    Hooks.callAll(HOOKS.STATE_CHANGED, this);
  }
}

export const phaseEngine = new PhaseEngine();
