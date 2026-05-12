import { MODULE_ID, HOOKS, SETTINGS, PHASE_TYPES } from "../const.mjs";
import { phaseEngine } from "../engine/phase-engine.mjs";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

/**
 * Top-of-screen banner showing the current combat phase and a peek of upcoming phases.
 * Frameless, non-modal, GM-controlled. Modeled on Foundry's SceneNavigation.
 */
export class PhaseOverlay extends HandlebarsApplicationMixin(ApplicationV2) {

  static DEFAULT_OPTIONS = {
    id: "osr-phase-overlay",
    classes: ["osr-phase-overlay", "faded-ui"],
    tag: "nav",
    window: { frame: false, positioned: false },
    actions: {
      advance: PhaseOverlay.#onAdvance,
      back:    PhaseOverlay.#onBack,
      declare: PhaseOverlay.#onDeclare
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

    const steps = expansion.map((step, idx) => {
      const decorated = this.#decorateStep(step, combat);
      const status = idx < stepIndex ? "past" : (idx === stepIndex ? "current" : "future");
      const declarationsStatus = step.type === PHASE_TYPES.DECLARATION
        ? this.#computeDeclarationStatus(combat, declarations)
        : null;
      const initiativeResults = step.type === PHASE_TYPES.INITIATIVE
        ? this.#computeInitiativeResults(combat, state)
        : null;
      return { ...decorated, status, declarationsStatus, initiativeResults };
    });

    return {
      isGM: game.user.isGM,
      hasCombat: !!combat,
      hasSteps: steps.length > 0,
      steps,
      canGoBack: steps.length > 0 && stepIndex > 0,
      canAdvance: steps.length > 0
    };
  }

  #decorateStep(step, combat) {
    if ( !step ) return null;
    let contextGroupName = null;
    if ( step.contextGroupId && combat?.groups ) {
      contextGroupName = combat.groups.get(step.contextGroupId)?.name ?? null;
    }
    return { ...step, contextGroupName };
  }

  #computeInitiativeResults(combat, state) {
    if ( !combat?.groups ) return null;
    const order = state?.initiativeOrder ?? [];
    if ( order.length === 0 ) return null;
    return order.map(groupId => {
      const group = combat.groups.get(groupId);
      return { id: groupId, name: group?.name ?? groupId, initiative: group?.initiative ?? "?" };
    });
  }

  #computeDeclarationStatus(combat, declarations) {
    if ( !combat ) return null;
    const list = [];
    for ( const c of combat.combatants ) {
      list.push({
        id: c.id,
        name: c.name,
        isPC: !!c.actor?.hasPlayerOwner,
        declared: c.id in declarations
      });
    }
    return list;
  }

  /** @override */
  _onRender(context, options) {
    super._onRender?.(context, options);
    if ( this.#stateChangedHookId === null ) {
      this.#stateChangedHookId = Hooks.on(HOOKS.STATE_CHANGED, () => this.render());
    }
    this.#applyVisibility();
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
    const visible = !!phaseEngine.combat && (game.user.isGM || showForPlayers);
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
    // Stub for v1 — full declaration UI is a deferred follow-up.
    ui.notifications?.info(`${MODULE_ID}: Declaration UI is not implemented yet. Use the console to call game.osrPhaseOverlay.engine.recordDeclaration(combatantId, actionId).`);
  }
}
