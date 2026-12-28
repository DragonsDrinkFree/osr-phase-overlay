import { MODULE_ID, SETTINGS, PHASE_TYPES, HOOKS, NETWORK } from "../const.mjs";
import { InitiativeRollDialog } from "../apps/initiative-roll-dialog.mjs";
import { getEngineState, setEngineState, clearEngineState } from "../lib/flags.mjs";
import { expandChain } from "./phase-chain.mjs";
import { usesIndividualInitiative } from "./chain-utils.mjs";
import { DEFAULT_BX_CHAIN } from "./default-chain.mjs";

export class PhaseEngine {
  /** @type {Combat|null} */
  #combat = null;

  /** True while we are inside a group initiative roll — suppresses onGroupChange rebuild. */
  #rollingInitiative = false;
  get isRollingInitiative() { return this.#rollingInitiative; }

  /** Memoized expansion — recomputed only when an expandChain input actually changes. */
  #expansionCache = { key: null, value: [] };

  /** Bumped when the phase-chain setting changes so the expansion memo invalidates. */
  #chainRev = 0;
  invalidateChain() { this.#chainRev++; }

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
   * The current round's flat step list, computed locally on every client from the
   * chain, initiative order, declarations, and group membership. Never persisted —
   * the memo key covers every input expandChain reads, so a stale value is impossible.
   */
  get expansion() { return this.#expansionFor(this.state); }

  #expansionFor(state) {
    if ( !this.#combat || !state ) return [];
    const key = this.#expansionKey(state);
    if ( this.#expansionCache.key !== key ) {
      this.#expansionCache = { key, value: expandChain(this.chain, this.#combat, state) };
    }
    return this.#expansionCache.value;
  }

  #expansionKey(state) {
    const combat = this.#combat;
    const groupsSig = combat.combatants.map(c => `${c.id}:${c._source.group ?? ""}`).join("|")
      + "§" + Array.from(combat.groups?.keys() ?? []).join("|");
    return [
      combat.id,
      this.#chainRev,
      JSON.stringify(state.initiativeOrder ?? []),
      JSON.stringify(state.individualInitiative ?? []),
      JSON.stringify(state.declarations ?? {}),
      groupsSig
    ].join("¤");
  }

  /**
   * Switch the engine to a different combat, initialising state if necessary.
   * Emits STATE_CHANGED so the overlay and any other listeners refresh.
   * Safe to call for both GMs and players; non-GMs skip the write path.
   */
  async switchCombat(combat) {
    this.bind(combat ?? null);
    if ( !combat ) { this.#emit(); return; }
    if ( !game.user.isGM ) { this.#emit(); return; }
    if ( !combat.started ) { this.#emit(); return; }
    await this.initializeForCombat(combat); // single write + emit
  }

  async initializeForCombat(combat) {
    this.bind(combat);
    // Initial state and step-index clamp are folded into one flag write so
    // combat start produces a single STATE_CHANGED instead of a double burst.
    const existing = getEngineState(combat);
    const state = existing ?? this.#makeInitialState(combat);
    const changed = this.#clampStepIndex(state);
    if ( !existing || changed ) await setEngineState(combat, state);
    this.#emit();
  }

  #makeInitialState(combat) {
    return {
      round: combat?.round ?? 1,
      stepIndex: 0,
      declarations: {},
      interrupts: {},
      completions: {},
      initiativeOrder: [],
      individualInitiative: [],
      lastInitiativeRollers: {}
    };
  }

  /** Move to a new step index and clear per-occurrence completion state in one place. */
  #setStep(state, idx) {
    state.stepIndex = idx;
    state.completions = {};
  }

  /**
   * Re-validate the step index against a freshly computed expansion.
   * The expansion itself is never persisted — a flag write only happens when
   * the step index actually had to move (e.g. a group edit shrank the round).
   */
  async rebuildExpansion() {
    if ( !this.#combat ) return;
    const state = this.state;
    if ( !state ) { await this.initializeForCombat(this.#combat); return; }
    const changed = this.#clampStepIndex(state);
    if ( changed ) await setEngineState(this.#combat, state);
    this.#emit();
  }

  /** Clamp/auto-advance the step index against the current expansion. Returns true if it moved. */
  #clampStepIndex(state) {
    const expansion = this.#expansionFor(state);
    const before = state.stepIndex;
    let idx = state.stepIndex;
    if ( idx >= expansion.length ) {
      idx = Math.max(0, expansion.length - 1);
    }
    // Auto-advance past skipped steps if we happened to land on one
    while ( expansion[idx]?.skipped && idx < expansion.length - 1 ) {
      idx++;
    }
    if ( idx !== before ) this.#setStep(state, idx);
    return idx !== before;
  }

  current() {
    const state = this.state;
    const expansion = this.#expansionFor(state);
    if ( !expansion.length ) return null;
    return expansion[state.stepIndex] ?? null;
  }

  peek(n) {
    const state = this.state;
    const expansion = this.#expansionFor(state);
    if ( !expansion.length ) return [];
    const from = state.stepIndex + 1;
    return expansion.slice(from, from + Math.max(0, n|0));
  }

  async advance() {
    if ( !game.user.isGM || !this.#combat ) return;
    const state = this.state;
    if ( !state ) return;
    let expansion = this.#expansionFor(state);
    let idx = state.stepIndex + 1;
    while ( idx < expansion.length && expansion[idx]?.skipped ) idx++;
    if ( idx >= expansion.length ) {
      if ( typeof this.#combat.nextRound === "function" ) await this.#combat.nextRound();
      return;
    }
    this.#setStep(state, idx);

    if ( expansion[idx]?.type === PHASE_TYPES.INITIATIVE ) {
      const mode = game.settings.get(MODULE_ID, SETTINGS.INITIATIVE_MODE);
      if ( mode === "random-pool" ) {
        // Starts async rolling; saves state + emits internally; may return before all rolls are in.
        await this.#initiateRandomPoolRolling(state);
        return;
      }
      // automatic (default): roll all groups immediately and advance
      await this.#rollInitiativeInto(state);
      expansion = this.#expansionFor(state); // initiativeOrder changed — recompute
      let nextIdx = idx + 1;
      while ( nextIdx < expansion.length && expansion[nextIdx]?.skipped ) nextIdx++;
      this.#setStep(state, nextIdx < expansion.length ? nextIdx : Math.max(0, expansion.length - 1));
    }

    await setEngineState(this.#combat, state);
    this.#emit();
  }

  async back() {
    if ( !game.user.isGM || !this.#combat ) return;
    const state = this.state;
    if ( !state ) return;
    const expansion = this.#expansionFor(state);
    let idx = state.stepIndex - 1;
    while ( idx >= 0 && expansion[idx]?.skipped ) idx--;
    if ( idx < 0 ) return;
    this.#setStep(state, idx);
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
    state.declarations[combatantId] = actionId != null ? [actionId] : [];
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
    await setEngineState(this.#combat, state);
    this.#emit();
  }

  async setInterrupted(combatantId, interrupted) {
    if ( !game.user.isGM || !this.#combat ) return;
    const state = this.state;
    if ( !state ) return;
    state.interrupts ??= {};
    if ( interrupted ) state.interrupts[combatantId] = true;
    else delete state.interrupts[combatantId];
    await setEngineState(this.#combat, state);
    this.#emit();
  }

  /**
   * Record that a player considers themselves done acting in the current group-phase.
   * Public entry-point for both the GM's local calls and the socket handler in module.mjs.
   */
  async recordCompletion(userId) {
    if ( !game.user.isGM || !this.#combat ) return;
    const state = this.state;
    if ( !state ) return;
    state.completions ??= {};
    state.completions[userId] = true;
    await setEngineState(this.#combat, state);
    this.#emit();
    await this.#maybeAutoAdvanceFromCompletion();
  }

  /**
   * Auto-advances the current group-phase once every active, non-GM player who owns a member
   * of the current occurrence's group has recorded completion — but only if every member of
   * that group has a player owner (a GM-controlled/NPC member always requires a manual Advance).
   */
  async #maybeAutoAdvanceFromCompletion() {
    const current = this.current();
    if ( !current ) return;
    let members;
    if ( current.contextCombatantId != null ) {
      const combatant = this.#combat.combatants.get(current.contextCombatantId);
      members = combatant ? [combatant] : [];
    } else if ( current.contextGroupId != null ) {
      const group = this.#combat.groups?.get(current.contextGroupId);
      members = group ? [...(group.members ?? [])] : [];
    } else return;
    if ( members.length === 0 ) return;
    if ( members.some(c => !c.actor?.hasPlayerOwner) ) return; // GM-controlled actor present

    const ownerIds = new Set();
    for ( const c of members ) {
      for ( const user of game.users ) {
        if ( user.isGM || !user.active ) continue;
        if ( c.actor?.testUserPermission(user, "OWNER") ) ownerIds.add(user.id);
      }
    }
    if ( ownerIds.size === 0 ) return;

    const completions = this.state?.completions ?? {};
    for ( const uid of ownerIds ) {
      if ( !completions[uid] ) return;
    }
    await this.advance();
  }

  async rollInitiative() {
    if ( !game.user.isGM || !this.#combat ) return;
    const state = this.state ?? this.#makeInitialState(this.#combat);
    await this.#rollInitiativeInto(state);
    await setEngineState(this.#combat, state);
    this.#emit();
  }

  /**
   * Public entry-point called by the socket handler when a player submits their initiative roll.
   */
  async receiveInitiativeResult({ groupId, combatantId, value, combatId, userId }) {
    if ( !game.user.isGM || this.#combat?.id !== combatId ) return;
    const state = this.state;
    if ( !state ) return;

    // Individual rolls carry a combatantId; group rolls carry a groupId.
    const sender = game.users.get(userId);
    const doc = combatantId
      ? this.#combat.combatants.get(combatantId)
      : this.#combat.groups?.get(groupId);
    if ( !doc || !sender ) return;
    const members = combatantId ? [doc] : [...(doc.members ?? [])];
    const valid = members.some(c => c.actor?.testUserPermission(sender, "OWNER"));
    if ( !valid ) return;
    const rollId = doc.id;

    state.initiativeRollBuffer ??= {};
    state.initiativeRollBuffer[rollId] = value;
    this.#rollingInitiative = true;
    try {
      await doc.update({ initiative: value });
    } finally {
      this.#rollingInitiative = false;
    }

    state.pendingInitiativeGroups = (state.pendingInitiativeGroups ?? []).filter(id => id !== rollId);
    if ( state.pendingInitiativeGroups.length === 0 ) {
      // Terminal roll — finalize writes and emits; skip the intermediate write.
      await this.#finalizeInitiativeOrder(state);
    } else {
      await setEngineState(this.#combat, state);
      this.#emit();
    }
  }

  /**
   * The documents initiative is rolled for this round: every non-defeated combatant when the
   * chain has an Individual section, otherwise every non-empty CombatantGroup. Both document
   * types carry a native `initiative` field, so the roll paths below treat them uniformly.
   * @returns {{ doc: Combatant|CombatantGroup, members: Combatant[] }[]}
   */
  #rollTargets() {
    if ( usesIndividualInitiative(this.chain) ) {
      return this.#combat.combatants.filter(c => !c.isDefeated).map(c => ({ doc: c, members: [c] }));
    }
    return Array.from(this.#combat.groups ?? [])
      .filter(g => (g.members?.size ?? 0) > 0)
      .map(g => ({ doc: g, members: [...g.members] }));
  }

  /**
   * Starts random-pool initiative rolling for all roll targets (groups, or combatants in individual
   * mode). `pendingInitiativeGroups` / `initiativeRollBuffer` are keyed by the target document's id —
   * a group id or a combatant id; the two never collide.
   */
  async #initiateRandomPoolRolling(state) {
    const node = this.chain.find(n => n.type === PHASE_TYPES.INITIATIVE);
    const formula = node?.formula ?? "1d6";
    const gmAutoRoll = game.settings.get(MODULE_ID, SETTINGS.GM_AUTO_ROLL);

    const targets = this.#rollTargets();
    if ( targets.length === 0 ) return;

    state.pendingInitiativeGroups = [];
    state.initiativeRollBuffer = {};

    for ( const { doc, members } of targets ) {
      const isCombatant = doc.documentName === "Combatant";
      const pcMembers = members.filter(c => c.actor?.hasPlayerOwner);
      const lastRoller = state.lastInitiativeRollers?.[doc.id] ?? null;
      const candidate = pcMembers.length > 0 ? this.#pickRandomPlayer(pcMembers, lastRoller) : null;

      if ( candidate ) {
        state.lastInitiativeRollers ??= {};
        state.lastInitiativeRollers[doc.id] = candidate.id;
        state.pendingInitiativeGroups.push(doc.id);
        game.socket.emit(NETWORK.CHANNEL, {
          type:         NETWORK.TYPES.INITIATIVE_REQUEST,
          targetUserId: candidate.id,
          combatId:     this.#combat.id,
          groupId:      isCombatant ? null : doc.id,
          combatantId:  isCombatant ? doc.id : null,
          groupName:    doc.name,
          formula
        });
      } else if ( gmAutoRoll ) {
        await this.#rollSingleTarget(doc, state.initiativeRollBuffer, formula);
      } else {
        // Add to pending BEFORE opening the dialog. If a player result arrives via socket
        // while the GM is being prompted, receiveInitiativeResult will see this target still
        // pending and won't call #finalizeInitiativeOrder prematurely.
        state.pendingInitiativeGroups.push(doc.id);
        const rollId = doc.id;
        this.#promptGMToRoll(doc, formula).then(async value => {
          // Read state fresh from the flag — it may have been updated by player rolls
          // that arrived while the GM was being prompted.
          const st = this.state;
          if ( !st || !this.#combat ) return;
          if ( value != null ) {
            st.initiativeRollBuffer ??= {};
            st.initiativeRollBuffer[rollId] = value;
            this.#rollingInitiative = true;
            try {
              await doc.update({ initiative: value });
            } finally {
              this.#rollingInitiative = false;
            }
          }
          // Remove from pending whether the GM rolled or dismissed the dialog.
          st.pendingInitiativeGroups = (st.pendingInitiativeGroups ?? []).filter(id => id !== rollId);
          if ( st.pendingInitiativeGroups.length === 0 ) {
            await this.#finalizeInitiativeOrder(st);
          } else {
            await setEngineState(this.#combat, st);
            this.#emit();
          }
        });
      }
    }

    if ( state.pendingInitiativeGroups.length === 0 ) {
      await this.#finalizeInitiativeOrder(state);
    } else {
      await setEngineState(this.#combat, state);
      this.#emit();
    }
  }

  /** Sorts the roll buffer and advances the engine past the initiative step. */
  async #finalizeInitiativeOrder(state) {
    const node = this.chain.find(n => n.type === PHASE_TYPES.INITIATIVE);
    const sortDesc = node?.sortDesc ?? true;
    const buffer = state.initiativeRollBuffer ?? {};

    const entries = Object.entries(buffer).map(([id, value]) => ({ id, value }));
    if ( usesIndividualInitiative(this.chain) ) {
      await this.#applyIndividualOrder(state, entries, sortDesc);
    } else {
      entries.sort((a, b) => sortDesc ? b.value - a.value : a.value - b.value);
      state.initiativeOrder = entries.map(r => r.id);
    }
    state.pendingInitiativeGroups = [];
    state.initiativeRollBuffer = {};

    const expansion = this.#expansionFor(state);
    let nextIdx = state.stepIndex + 1;
    while ( nextIdx < expansion.length && expansion[nextIdx]?.skipped ) nextIdx++;
    this.#setStep(state, nextIdx < expansion.length ? nextIdx : Math.max(0, expansion.length - 1));

    await setEngineState(this.#combat, state);
    this.#emit();
  }

  /**
   * Writes `state.individualInitiative` from per-combatant rolls (ties broken by combat tracker
   * order), then derives the group order for any group-based sections: each non-empty group ranks
   * by its best member, and that value is written to the group's native initiative field.
   * @param {{ id: string, value: number }[]} entries  Combatant id → rolled value
   */
  async #applyIndividualOrder(state, entries, sortDesc) {
    const combat = this.#combat;
    const turnIndex = new Map(combat.turns.map((c, i) => [c.id, i]));
    const byValue = (a, b) => sortDesc ? b.value - a.value : a.value - b.value;
    const sorted = entries
      .filter(e => combat.combatants.has(e.id))
      .sort((a, b) => byValue(a, b) || (turnIndex.get(a.id) ?? 0) - (turnIndex.get(b.id) ?? 0));
    state.individualInitiative = sorted.map(e => ({ combatantId: e.id, value: e.value }));

    // First occurrence of a group in the sorted list is its best member.
    const groupBest = new Map();
    for ( const e of sorted ) {
      const groupId = combat.combatants.get(e.id)?._source.group;
      if ( groupId && !groupBest.has(groupId) ) groupBest.set(groupId, e.value);
    }
    state.initiativeOrder = [...groupBest.keys()];
    if ( groupBest.size === 0 ) return;
    this.#rollingInitiative = true;
    try {
      await combat.updateEmbeddedDocuments("CombatantGroup",
        [...groupBest].map(([_id, initiative]) => ({ _id, initiative })));
    } finally {
      this.#rollingInitiative = false;
    }
  }

  /** Rolls a single group or combatant, posting to chat, using the `#rollingInitiative` guard. */
  async #rollSingleTarget(doc, rollBuffer, formula) {
    this.#rollingInitiative = true;
    try {
      const roll = await new Roll(formula).evaluate();
      rollBuffer[doc.id] = roll.total;
      await doc.update({ initiative: roll.total });
      await roll.toMessage({
        flavor: game.i18n.format("OSRPHASE.Tracker.InitiativeRoll", { name: doc.name })
      });
    } finally {
      this.#rollingInitiative = false;
    }
  }

  /** Opens the roll dialog on the GM's own screen; resolves with the roll total (or null if dismissed). */
  #promptGMToRoll(doc, formula) {
    const isCombatant = doc.documentName === "Combatant";
    return new Promise(resolve => {
      const dialog = new InitiativeRollDialog({
        groupId:     isCombatant ? null : doc.id,
        combatantId: isCombatant ? doc.id : null,
        groupName:   doc.name,
        formula,
        combatId:    this.#combat.id,
        isGM:        true,
        onRoll:      resolve
      });
      dialog.render(true);
    });
  }

  /** Returns a random active non-GM player who owns a combatant in the given list.
   *  Excludes the player who rolled last round when alternatives exist. */
  #pickRandomPlayer(pcMembers, excludeUserId = null) {
    const seen = new Set();
    const candidates = [];
    for ( const combatant of pcMembers ) {
      for ( const user of game.users ) {
        if ( user.isGM || !user.active || seen.has(user.id) ) continue;
        if ( combatant.actor?.testUserPermission(user, "OWNER") ) {
          seen.add(user.id);
          candidates.push(user);
        }
      }
    }
    if ( candidates.length === 0 ) return null;
    const pool = candidates.length > 1 && excludeUserId
      ? candidates.filter(u => u.id !== excludeUserId)
      : candidates;
    return pool[Math.floor(Math.random() * pool.length)];
  }

  /**
   * Rolls initiative dice per CombatantGroup (or per Combatant when the chain has an Individual
   * section) and writes results into `state.initiativeOrder` / `state.individualInitiative`.
   * Sets the native `initiative` field on each rolled document so Foundry stays in sync.
   * Guards `#rollingInitiative` so the onGroupChange hook skips its rebuild during the roll.
   */
  async #rollInitiativeInto(state) {
    const node = this.chain.find(n => n.type === PHASE_TYPES.INITIATIVE);
    const formula = node?.formula ?? "1d6";
    const sortDesc = node?.sortDesc ?? true;

    const individual = usesIndividualInitiative(this.chain);
    const targets = this.#rollTargets();
    if ( targets.length === 0 ) {
      ui.notifications?.warn(individual
        ? `${MODULE_ID}: No active combatants — skipping initiative roll.`
        : `${MODULE_ID}: No combatant groups with members — skipping initiative roll.`);
      return;
    }

    // Evaluate all rolls first, then persist in one batched document update and one
    // batched chat-message create — 2 server round-trips instead of 2 per target.
    const rolls = [];
    const messages = [];
    for ( const { doc } of targets ) {
      const roll = await new Roll(formula).evaluate();
      rolls.push({ id: doc.id, value: roll.total });
      messages.push(await roll.toMessage({
        flavor: game.i18n.format("OSRPHASE.Tracker.InitiativeRoll", { name: doc.name })
      }, { create: false }));
    }

    this.#rollingInitiative = true;
    try {
      await this.#combat.updateEmbeddedDocuments(individual ? "Combatant" : "CombatantGroup",
        rolls.map(r => ({ _id: r.id, initiative: r.value })));
    } finally {
      this.#rollingInitiative = false;
    }
    await ChatMessage.implementation.create(messages);

    if ( individual ) {
      await this.#applyIndividualOrder(state, rolls, sortDesc);
      return;
    }
    rolls.sort((a, b) => sortDesc ? b.value - a.value : a.value - b.value);
    state.initiativeOrder = rolls.map(r => r.id);
  }

  async onCombatRound(newRound) {
    if ( !game.user.isGM || !this.#combat ) return;
    const state = this.state ?? this.#makeInitialState(this.#combat);
    state.round = newRound ?? this.#combat.round ?? state.round + 1;
    state.stepIndex = 0;
    state.declarations = {};
    state.interrupts = {};
    state.completions = {};
    state.initiativeOrder = [];
    state.individualInitiative = [];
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
