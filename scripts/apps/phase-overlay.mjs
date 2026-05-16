import { MODULE_ID, HOOKS, SETTINGS, PHASE_TYPES, FLAGS } from "../const.mjs";
import { phaseEngine } from "../engine/phase-engine.mjs";
import { toggleDeclarationsForCurrentUser } from "../player/declarations-flow.mjs";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

/**
 * Top-of-screen banner showing the current combat phase and a peek of upcoming phases.
 * Frameless, non-modal, GM-controlled. Modeled on Foundry's SceneNavigation.
 */
export class PhaseOverlay extends HandlebarsApplicationMixin(ApplicationV2) {

  static DEFAULT_OPTIONS = {
    id: "osr-phase-overlay",
    classes: ["osr-phase-overlay"],
    tag: "nav",
    window: { frame: false, positioned: false },
    actions: {
      advance:              PhaseOverlay.#onAdvance,
      back:                 PhaseOverlay.#onBack,
      declare:              PhaseOverlay.#onDeclare,
      prevRound:            PhaseOverlay.#onPrevRound,
      nextRound:            PhaseOverlay.#onNextRound,
      toggleDeclarations:   PhaseOverlay.#onToggleDeclarations,
      startCombat:          PhaseOverlay.#onStartCombat
    }
  };

  static PARTS = {
    banner: {
      root: true,
      template: `modules/${MODULE_ID}/templates/overlay.hbs`
    }
  };

  /** @type {number|null} Hook id for engine state changes */
  #stateChangedHookId = null;

  /** @override */
  async _prepareContext(_options) {
    const combat = phaseEngine.combat;
    const state = phaseEngine.state;
    const expansion = state?.expansion ?? [];
    const stepIndex = state?.stepIndex ?? 0;
    const declarations = state?.declarations ?? {};
    const initiativeOrder = state?.initiativeOrder ?? [];

    const items = this.#buildWindowedView(expansion, stepIndex, initiativeOrder, state, combat, declarations);

    const allCombats = game.combats?.contents ?? [];
    const combats = allCombats.map(c => ({
      id: c.id,
      name: c.name || game.i18n.localize("OSRPHASE.Overlay.UnnamedCombat"),
      isCurrent: c === combat
    }));

    return {
      isGM: game.user.isGM,
      hasCombat: !!combat,
      combatStarted: !!combat?.started,
      hasSteps: items.length > 0,
      steps: items,
      canGoBack:   expansion.length > 0 && stepIndex > 0,
      canAdvance:  expansion.length > 0,
      canPrevRound: !!combat && (combat.round ?? 1) > 1,
      canNextRound: !!combat,
      combats,
      hasMultipleCombats: combats.length > 1
    };
  }

  /**
   * Build the visible step list for the overlay strip.
   *
   * Rules:
   *  - Before initiative is rolled (initiativeOrder empty): show only pre-group steps
   *    (Declarations, Initiative) so the chain doesn't look overwhelming.
   *  - During a group's turn: show that group's non-skipped steps + a pill for the
   *    next group (or post-group steps if this is the last group).
   *  - Past groups are compressed to a single separator pill.
   *  - Skipped future steps are hidden entirely.
   */
  #buildWindowedView(expansion, stepIndex, initiativeOrder, state, combat, declarations) {
    const items = [];

    // Exclude empty groups from display — they appear in the assign dropdown but nowhere else.
    const visibleOrder = initiativeOrder.filter(id =>
      (combat?.groups?.get(id)?.members?.size ?? 0) > 0
    );

    const pushStep = (step, i) => {
      const status = i < stepIndex ? "past" : i === stepIndex ? "current" : "future";
      const groupRank = step.contextGroupId
        ? visibleOrder.indexOf(step.contextGroupId)
        : -1;
      const hasGroup = groupRank >= 0;
      const groupColor = step.contextGroupId
        ? (combat?.groups?.get(step.contextGroupId)?.getFlag(MODULE_ID, FLAGS.GROUP_COLOR) ?? null)
        : null;
      items.push({
        ...step,
        isGroupSeparator: false,
        status,
        contextGroupName: step.contextGroupId
          ? (combat?.groups?.get(step.contextGroupId)?.name ?? null)
          : null,
        hasGroup,
        groupIndex: hasGroup ? groupRank : null,
        groupColor,
        declarationsStatus: step.type === PHASE_TYPES.DECLARATION
          ? this.#computeDeclarationStatus(combat, declarations) : null,
        initiativeResults: step.type === PHASE_TYPES.INITIATIVE
          ? this.#computeInitiativeResults(combat, state) : null,
        isDeclarationInteractive: step.type === PHASE_TYPES.DECLARATION && status === "current"
      });
    };

    const pushSeparator = (groupId, rank, status) => {
      const group = combat?.groups?.get(groupId);
      items.push({
        isGroupSeparator: true,
        groupId,
        label: group?.name ?? groupId,
        status,
        hasGroup: true,
        groupIndex: rank,
        groupColor: group?.getFlag(MODULE_ID, FLAGS.GROUP_COLOR) ?? null
      });
    };

    // Locate group block boundaries in expansion
    const firstGroupIdx = expansion.findIndex(s => s.contextGroupId);
    let lastGroupIdx = -1;
    for (let i = expansion.length - 1; i >= 0; i--) {
      if (expansion[i].contextGroupId) { lastGroupIdx = i; break; }
    }

    // No group steps in chain — show everything (filtering future-skipped)
    if (firstGroupIdx === -1) {
      for (let i = 0; i < expansion.length; i++) {
        const step = expansion[i];
        const status = i < stepIndex ? "past" : i === stepIndex ? "current" : "future";
        if (status === "future" && step.skipped) continue;
        pushStep(step, i);
      }
      return items;
    }

    // A. Pre-group steps (Declarations, Initiative, etc.) — always shown
    for (let i = 0; i < firstGroupIdx; i++) {
      const step = expansion[i];
      const status = i < stepIndex ? "past" : i === stepIndex ? "current" : "future";
      if (status === "future" && step.skipped) continue;
      pushStep(step, i);
    }

    // B. Initiative not yet rolled — stop here; don't reveal group phases
    if (initiativeOrder.length === 0) return items;

    const currentStep = expansion[stepIndex];
    const currentGroupId = currentStep?.contextGroupId ?? null;
    const currentParentId = currentStep?.parentId ?? null;
    const currentGroupRank = currentGroupId ? visibleOrder.indexOf(currentGroupId) : -1;
    const inPostGroup = stepIndex > lastGroupIdx;

    // C. Past group separators (compress each completed group to a single pill)
    const pastCount = inPostGroup ? visibleOrder.length : Math.max(0, currentGroupRank);
    for (let rank = 0; rank < pastCount; rank++) {
      pushSeparator(visibleOrder[rank], rank, "past");
    }

    // D. Current group's non-skipped steps — scoped to the current phase GROUP block (parentId)
    //    so that steps from a second GROUP node sharing the same initiative group aren't shown.
    if (currentGroupId) {
      for (let i = 0; i < expansion.length; i++) {
        const step = expansion[i];
        if (step.contextGroupId !== currentGroupId) continue;
        if (step.parentId !== currentParentId) continue;
        if (step.skipped) continue;
        pushStep(step, i);
      }

      // E. Next group separator, or steps following the current phase GROUP block
      const nextRank = currentGroupRank + 1;
      if (nextRank < visibleOrder.length) {
        pushSeparator(visibleOrder[nextRank], nextRank, "future");
      } else {
        // Last initiative group in this block — find this block's last step index
        let lastIdxInCurrentBlock = lastGroupIdx;
        if (currentParentId) {
          for (let i = expansion.length - 1; i >= 0; i--) {
            if (expansion[i].parentId === currentParentId) { lastIdxInCurrentBlock = i; break; }
          }
        }
        for (let i = lastIdxInCurrentBlock + 1; i < expansion.length; i++) {
          const step = expansion[i];
          const status = i < stepIndex ? "past" : i === stepIndex ? "current" : "future";
          if (status === "future" && step.skipped) continue;
          pushStep(step, i);
        }
      }
    } else if (inPostGroup) {
      // F. Already past all groups — show post-group steps
      for (let i = lastGroupIdx + 1; i < expansion.length; i++) {
        const step = expansion[i];
        const status = i < stepIndex ? "past" : i === stepIndex ? "current" : "future";
        if (status === "future" && step.skipped) continue;
        pushStep(step, i);
      }
    }

    return items;
  }

  #computeInitiativeResults(combat, state) {
    if ( !combat?.groups ) return null;
    const order = state?.initiativeOrder ?? [];
    if ( order.length === 0 ) return null;
    return order
      .filter(groupId => (combat.groups.get(groupId)?.members?.size ?? 0) > 0)
      .map(groupId => {
        const group = combat.groups.get(groupId);
        return { id: groupId, name: group?.name ?? groupId, initiative: group?.initiative ?? "?" };
      });
  }

  #computeDeclarationStatus(combat, declarations) {
    if ( !combat ) return null;
    const pcs = [];
    let hasGM = false;
    let allNPCsDeclared = true;
    for ( const c of combat.combatants ) {
      if ( c.actor?.hasPlayerOwner ) {
        pcs.push({ id: c.id, name: c.name, isPC: true, isGMRow: false, declared: c.id in declarations });
      } else {
        hasGM = true;
        if ( !(c.id in declarations) ) allNPCsDeclared = false;
      }
    }
    const list = [...pcs];
    if ( hasGM ) list.push({ id: "__gm__", name: game.i18n.localize("OSRPHASE.Overlay.GMCombatants"), isPC: false, isGMRow: true, declared: allNPCsDeclared });
    return list;
  }

  /** @override */
  _onRender(context, options) {
    super._onRender?.(context, options);
    if ( this.#stateChangedHookId === null ) {
      this.#stateChangedHookId = Hooks.on(HOOKS.STATE_CHANGED, () => this.render());
    }
    this.#applyVisibility();
    this.#wireCombatPicker();
  }

  #wireCombatPicker() {
    const picker = this.element?.querySelector(".osr-phase-overlay__combat-picker");
    if ( !picker ) return;
    picker.addEventListener("change", async e => {
      const combat = game.combats.get(e.target.value);
      if ( !combat ) return;
      await phaseEngine.switchCombat(combat);
      ui.combat?.viewCombat?.(combat);
    });
  }

  /** @override */
  _onClose(options) {
    if ( this.#stateChangedHookId !== null ) {
      Hooks.off(HOOKS.STATE_CHANGED, this.#stateChangedHookId);
      this.#stateChangedHookId = null;
    }
    super._onClose?.(options);
  }

  #applyVisibility() {
    if ( !this.element ) return;
    const showForPlayers = (() => {
      try { return game.settings.get(MODULE_ID, SETTINGS.SHOW_FOR_PLAYERS) ?? true; }
      catch ( _err ) { return true; }
    })();
    const started = !!phaseEngine.combat?.started;
    const visible = !!phaseEngine.combat && (game.user.isGM || (showForPlayers && started));
    this.element.hidden = !visible;
  }

  /**
   * Re-render and refresh visibility. Safe to call when the application has never rendered.
   */
  refresh() {
    if ( this.rendered ) {
      this.render();
    } else if ( phaseEngine.combat ) {
      this.render(true);
    }
  }

  /* --------------------------------------------------- */
  /*  Action Handlers                                    */
  /* --------------------------------------------------- */

  static async #onAdvance(_event, _target) {
    await phaseEngine.advance();
  }

  static async #onBack(_event, _target) {
    await phaseEngine.back();
  }

  static async #onDeclare(_event, _target) {
    ui.notifications?.info(`${MODULE_ID}: Declaration UI is not implemented yet. Use the console to call game.osrPhaseOverlay.engine.recordDeclaration(combatantId, actionId).`);
  }

  static async #onPrevRound(_event, _target) {
    const combat = phaseEngine.combat;
    if ( combat ) await combat.previousRound();
  }

  static async #onNextRound(_event, _target) {
    const combat = phaseEngine.combat;
    if ( combat ) await combat.nextRound();
  }

  static #onToggleDeclarations(_event, _target) {
    toggleDeclarationsForCurrentUser();
  }

  static async #onStartCombat() {
    await phaseEngine.combat?.startCombat();
  }
}
