import { MODULE_ID, SETTINGS } from "../const.mjs";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

/* --------------------------------------------------- */
/*  Macro Picker Dialog                                */
/* --------------------------------------------------- */

class MacroPickerDialog extends HandlebarsApplicationMixin(ApplicationV2) {

  static DEFAULT_OPTIONS = {
    id: "osr-macro-picker",
    classes: ["osr-macro-picker"],
    tag: "form",
    window: {
      title: "OSRPHASE.MacroPicker.Title",
      icon: "fa-solid fa-wand-sparkles",
      resizable: true
    },
    position: { width: 420, height: 520 },
    form: { closeOnSubmit: false },
    actions: {
      newMacro:  MacroPickerDialog.#onNewMacro,
      editMacro: MacroPickerDialog.#onEditMacro,
      assign:    MacroPickerDialog.#onAssign
    }
  };

  static PARTS = {
    body: { root: true, template: `modules/${MODULE_ID}/templates/macro-picker-dialog.hbs` }
  };

  #selectedMacroId;
  #currentPhaseId;
  #phaseNodes;
  #onConfirm;
  #createHookId = null;

  constructor(options, { phaseNodes, onConfirm, selectedMacroId = null, selectedPhaseId = null }) {
    super(options);
    this.#selectedMacroId = selectedMacroId;
    this.#currentPhaseId  = selectedPhaseId;
    this.#phaseNodes      = phaseNodes;
    this.#onConfirm       = onConfirm;
  }

  /** @override */
  async _prepareContext(_options) {
    const macros = (game.macros?.contents ?? [])
      .slice()
      .sort((a, b) => a.name.localeCompare(b.name))
      .map(m => ({ id: m.id, name: m.name, img: m.img, isSelected: m.id === this.#selectedMacroId }));

    return {
      macros,
      hasSelected:      !!this.#selectedMacroId,
      phaseOptions:     [
        { id: "", name: game.i18n.localize("OSRPHASE.MacroList.Global"), selected: !this.#currentPhaseId },
        ...this.#phaseNodes.map(n => ({
          id: n.id, name: game.i18n.localize(n.label), selected: n.id === this.#currentPhaseId
        }))
      ]
    };
  }

  /** Snapshot phase selection before template replacement so it survives re-renders. */
  async _preRender(_context, _options) {
    const phase = this.element?.querySelector(".macro-picker__phase")?.value;
    if ( phase !== undefined ) this.#currentPhaseId = phase || null;
  }

  /** @override */
  _onRender(context, options) {
    super._onRender?.(context, options);

    // Register once — refreshes list when a new macro is created in Foundry.
    if ( this.#createHookId === null ) {
      this.#createHookId = Hooks.on("createMacro", () => this.render());
    }

    this.#wireFilter();
    this.#wireMacroItems();

    // Scroll selected item into view.
    this.element?.querySelector(".macro-picker__item.is-selected")
      ?.scrollIntoView({ block: "nearest" });
  }

  #wireFilter() {
    const search = this.element?.querySelector(".macro-picker__search");
    const list   = this.element?.querySelector(".macro-picker__list");
    if ( !search || !list ) return;
    search.addEventListener("input", () => {
      const q = search.value.toLowerCase();
      for ( const item of list.querySelectorAll(".macro-picker__item") ) {
        item.hidden = q.length > 0 && !item.dataset.name.toLowerCase().includes(q);
      }
    });
  }

  #wireMacroItems() {
    const editBtn   = this.element?.querySelector("[data-action='editMacro']");
    const assignBtn = this.element?.querySelector("[data-action='assign']");

    for ( const item of this.element?.querySelectorAll(".macro-picker__item") ?? [] ) {
      item.addEventListener("click", () => {
        this.#selectedMacroId = item.dataset.macroId;
        for ( const i of this.element.querySelectorAll(".macro-picker__item") ) {
          i.classList.toggle("is-selected", i === item);
        }
        if ( editBtn   ) editBtn.disabled   = false;
        if ( assignBtn ) assignBtn.disabled = false;
      });
    }
  }

  /** @override */
  _onClose(options) {
    if ( this.#createHookId !== null ) {
      Hooks.off("createMacro", this.#createHookId);
      this.#createHookId = null;
    }
    super._onClose?.(options);
  }

  static async #onNewMacro() {
    await Macro.implementation.createDialog();
  }

  static #onEditMacro() {
    if ( !this.#selectedMacroId ) return;
    game.macros?.get(this.#selectedMacroId)?.sheet?.render(true);
  }

  static async #onAssign() {
    if ( !this.#selectedMacroId ) return;
    const phaseId = this.element?.querySelector(".macro-picker__phase")?.value || null;
    this.#onConfirm(this.#selectedMacroId, phaseId);
    await this.close();
  }
}

/* --------------------------------------------------- */
/*  Combat Macro List Menu                            */
/* --------------------------------------------------- */

export class CombatMacroListMenu extends HandlebarsApplicationMixin(ApplicationV2) {

  static DEFAULT_OPTIONS = {
    id: "osr-combat-macro-list-menu",
    classes: ["osr-combat-macro-list-menu"],
    tag: "form",
    window: {
      title: "OSRPHASE.MacroList.MenuTitle",
      contentClasses: ["standard-form"],
      icon: "fa-solid fa-book-open"
    },
    position: { width: 480, height: "auto" },
    actions: {
      assignMacro: CombatMacroListMenu._onAssignMacro,
      editEntry:   CombatMacroListMenu._onEditEntry,
      removeEntry: CombatMacroListMenu._onRemoveEntry,
      save:        CombatMacroListMenu._onSave
    }
  };

  static PARTS = {
    body: { root: true, template: `modules/${MODULE_ID}/templates/combat-macro-list-menu.hbs` }
  };

  /** @type {Array|null} In-memory draft; null until first _prepareContext call. */
  #draft = null;

  #getDraft() {
    if ( this.#draft ) return this.#draft;
    try { this.#draft = foundry.utils.deepClone(game.settings.get(MODULE_ID, SETTINGS.COMBAT_MACROS)); }
    catch ( _err ) { this.#draft = []; }
    return this.#draft;
  }

  #getPhaseNodes() {
    try {
      const chain = game.settings.get(MODULE_ID, SETTINGS.PHASE_CHAIN);
      const nodes = [];
      for ( const node of chain ?? [] ) {
        if ( node.type !== "group" ) nodes.push({ id: node.id, label: node.label });
        for ( const child of node.children ?? [] ) {
          if ( child.type !== "group" ) nodes.push({ id: child.id, label: child.label });
        }
      }
      return nodes;
    } catch ( _err ) { return []; }
  }

  /** @override */
  async _prepareContext(_options) {
    const draft = this.#getDraft();
    const phaseNodes = this.#getPhaseNodes();

    return {
      entries: draft.map((entry, idx) => {
        const macro = game.macros?.get(entry.macroId);
        const phase = phaseNodes.find(n => n.id === entry.phaseId);
        return {
          index:     idx,
          macroName: macro?.name ?? game.i18n.localize("OSRPHASE.MacroList.UnknownMacro"),
          macroImg:  macro?.img ?? null,
          phaseName: phase
            ? game.i18n.localize(phase.label)
            : game.i18n.localize("OSRPHASE.MacroList.Global")
        };
      })
    };
  }

  #openPicker({ selectedMacroId = null, selectedPhaseId = null, onConfirm } = {}) {
    new MacroPickerDialog({}, {
      phaseNodes:      this.#getPhaseNodes(),
      selectedMacroId, selectedPhaseId,
      onConfirm
    }).render(true);
  }

  static _onAssignMacro() {
    this.#openPicker({
      onConfirm: (macroId, phaseId) => {
        const draft = this.#getDraft();
        if ( !draft.some(e => e.macroId === macroId && (e.phaseId ?? null) === phaseId) ) {
          draft.push({ macroId, phaseId });
        }
        this.render();
      }
    });
  }

  static _onEditEntry(_event, target) {
    const idx = parseInt(target.closest("[data-entry-index]")?.dataset.entryIndex);
    if ( isNaN(idx) ) return;
    const entry = this.#getDraft()[idx];
    if ( !entry ) return;
    this.#openPicker({
      selectedMacroId: entry.macroId,
      selectedPhaseId: entry.phaseId ?? null,
      onConfirm: (macroId, phaseId) => {
        this.#getDraft()[idx] = { macroId, phaseId };
        this.render();
      }
    });
  }

  static _onRemoveEntry(_event, target) {
    const idx = parseInt(target.closest("[data-entry-index]")?.dataset.entryIndex);
    if ( isNaN(idx) ) return;
    this.#getDraft().splice(idx, 1);
    this.render();
  }

  static async _onSave() {
    await game.settings.set(MODULE_ID, SETTINGS.COMBAT_MACROS, foundry.utils.deepClone(this.#getDraft()));
    ui.notifications.info(game.i18n.localize("OSRPHASE.MacroList.Saved"));
    await this.close();
  }
}
