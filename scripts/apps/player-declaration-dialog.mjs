import { MODULE_ID, PHASE_TYPES } from "../const.mjs";
import { phaseEngine } from "../engine/phase-engine.mjs";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

/**
 * Merged declaration dialog for players who own one or more combatants.
 * Shows a roster sidebar (with per-character checkmarks) and a declaration
 * panel for the currently selected character.  Stays open until every owned
 * combatant has a declaration.
 */
export class PlayerDeclarationDialog extends HandlebarsApplicationMixin(ApplicationV2) {

  /** @type {string|null} Currently selected combatant id */
  #selectedId = null;

  /** @type {Map<string,string>} actionId → description HTML, for hover tooltip */
  #descriptions = new Map();

  /** @type {HTMLElement|null} Body-mounted tooltip element */
  #tooltipEl = null;

  /** @type {AbortController|null} Aborts listeners on re-render */
  #abortCtrl = null;

  /** @type {Function} submitDeclaration callback injected by the flow module */
  #submit;

  static DEFAULT_OPTIONS = {
    id: "osr-player-declaration-dialog",
    window: {
      title: "OSRPHASE.Declaration.DialogTitle",
      icon: "fa-solid fa-scroll"
    },
    position: { width: 500, height: 300 },
    actions: {
      selectCombatant: PlayerDeclarationDialog.#onSelectCombatant,
      declare:         PlayerDeclarationDialog.#onDeclare
    }
  };

  static PARTS = {
    body: { root: true, template: `modules/${MODULE_ID}/templates/player-declaration-dialog.hbs` }
  };

  constructor(submitFn) {
    super({});
    this.#submit = submitFn;
    // Pre-select first undeclared combatant
    const declarations = phaseEngine.state?.declarations ?? {};
    const mine = this.#myCombatants();
    this.#selectedId =
      mine.find(c => !(c.id in declarations))?.id ?? mine[0]?.id ?? null;
  }

  // ------------------------------------------ //
  //  Internal helpers                           //
  // ------------------------------------------ //

  #myCombatants() {
    const combat = phaseEngine.combat;
    if ( !combat ) return [];
    return combat.combatants.filter(c => c.actor?.isOwner);
  }

  #declarableActionsFor(nodeId) {
    for ( const node of phaseEngine.chain ?? [] ) {
      if ( node.id === nodeId ) return node.actions ?? [];
    }
    return [];
  }

  // ------------------------------------------ //
  //  ApplicationV2 lifecycle                   //
  // ------------------------------------------ //

  /** @override */
  async _prepareContext(_options) {
    const declarations = phaseEngine.state?.declarations ?? {};
    const combatants  = this.#myCombatants();

    // Only validate that selectedId is still a valid combatant — don't auto-advance
    // away from already-declared combatants so the player can freely click back to change.
    if ( !this.#selectedId || !combatants.find(c => c.id === this.#selectedId) ) {
      this.#selectedId = combatants.find(c => !(c.id in declarations))?.id ?? combatants[0]?.id ?? null;
    }

    const current    = phaseEngine.current();
    const actionDefs = this.#declarableActionsFor(current?.nodeId);

    // Cache descriptions for the tooltip wired in _onRender (keeps HTML out of attributes)
    this.#descriptions = new Map(actionDefs.map(a => [a.id, a.description ?? ""]));

    const selected   = combatants.find(c => c.id === this.#selectedId);
    const currentDecl = selected ? (declarations[selected.id] ?? null) : null;
    // declarations stores [] for NO_DECLARATION, [actionId] for a real choice
    const currentActionId = Array.isArray(currentDecl) ? (currentDecl[0] ?? null) : null;
    const isDeclaredNone  = Array.isArray(currentDecl) && currentDecl.length === 0;

    const roster = combatants.map(c => ({
      id:         c.id,
      name:       c.name,
      img:        c.img,
      declared:   c.id in declarations,
      isSelected: c.id === this.#selectedId
    }));

    const actions = [
      {
        id:        "__none__",
        label:     game.i18n.localize("OSRPHASE.Declaration.None"),
        icon:      "fa-solid fa-circle-minus",
        isCurrent: isDeclaredNone,
        isNone:    true
      },
      ...actionDefs.map(a => ({
        id:        a.id,
        label:     game.i18n.localize(a.label),
        icon:      a.icon ?? null,
        isCurrent: currentActionId === a.id,
        isNone:    false
      }))
    ];

    const prompt = selected
      ? game.i18n.format("OSRPHASE.Declaration.DialogPrompt", { name: `<strong>${selected.name}</strong>` })
      : "";

    return { roster, selectedId: this.#selectedId, prompt, actions };
  }

  /** @override */
  _onRender(context, options) {
    super._onRender?.(context, options);

    this.#abortCtrl?.abort();
    this.#abortCtrl = new AbortController();
    const { signal } = this.#abortCtrl;

    // Body-mounted description tooltip
    this.#tooltipEl?.remove();
    this.#tooltipEl = document.createElement("div");
    this.#tooltipEl.className = "decl-desc-tooltip";
    this.#tooltipEl.hidden = true;
    document.body.appendChild(this.#tooltipEl);

    const panel = this.element.querySelector(".player-decl__panel");

    for ( const btn of this.element.querySelectorAll(".player-decl__action-btn") ) {
      const desc = this.#descriptions.get(btn.dataset.declId) ?? "";
      if ( !desc ) continue;
      btn.addEventListener("mouseenter", () => {
        const rect = (panel ?? btn).getBoundingClientRect();
        this.#tooltipEl.innerHTML = descToHtml(desc);
        this.#tooltipEl.style.top   = `${rect.bottom + 6}px`;
        this.#tooltipEl.style.left  = `${rect.left}px`;
        this.#tooltipEl.style.width = `${rect.width}px`;
        this.#tooltipEl.hidden = false;
      }, { signal });
      btn.addEventListener("mouseleave", () => { this.#tooltipEl.hidden = true; }, { signal });
    }
  }

  /** @override */
  _onClose(options) {
    this.#abortCtrl?.abort();
    this.#abortCtrl = null;
    this.#tooltipEl?.remove();
    this.#tooltipEl = null;
    super._onClose?.(options);
  }

  // ------------------------------------------ //
  //  Action handlers                           //
  // ------------------------------------------ //

  static #onSelectCombatant(_event, target) {
    this.#selectedId = target.dataset.combatantId;
    this.render();
  }

  static #onDeclare(_event, target) {
    const declId    = target.dataset.declId;
    const actionId  = declId === "__none__" ? null : declId;
    const combatant = phaseEngine.combat?.combatants.get(this.#selectedId);
    if ( !combatant ) return;

    this.#submit(combatant, actionId);

    // Optimistically advance to the next undeclared combatant so the panel
    // is immediately ready without waiting for the socket round-trip.
    const declarations = phaseEngine.state?.declarations ?? {};
    const next = this.#myCombatants()
      .find(c => c.id !== this.#selectedId && !(c.id in declarations));
    if ( next ) {
      this.#selectedId = next.id;
      this.render();
    }
  }
}

// -------------------------------------------- //
//  Utility (mirrors declarations-flow version)  //
// -------------------------------------------- //

function descToHtml(html) {
  if ( !html ) return "";
  const tmp = document.createElement("div");
  tmp.innerHTML = html;
  for ( const el of [...tmp.querySelectorAll("p, div")] ) {
    if ( el.previousSibling ) el.before(document.createElement("br"));
    el.replaceWith(...el.childNodes);
  }
  while ( tmp.firstChild?.nodeName === "BR" ) tmp.firstChild.remove();
  while ( tmp.lastChild?.nodeName === "BR" )  tmp.lastChild.remove();
  return tmp.innerHTML;
}
