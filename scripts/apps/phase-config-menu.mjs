import { MODULE_ID, SETTINGS, PHASE_TYPES } from "../const.mjs";
import { DEFAULT_BX_CHAIN } from "../engine/default-chain.mjs";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

const ICON_OPTIONS = [
  { cls: "fa-solid fa-comment-dots",   label: "Speech" },
  { cls: "fa-solid fa-dice-d6",        label: "Dice" },
  { cls: "fa-solid fa-person-running", label: "Running" },
  { cls: "fa-solid fa-bow-arrow",      label: "Bow" },
  { cls: "fa-solid fa-wand-sparkles",  label: "Magic" },
  { cls: "fa-solid fa-swords",         label: "Swords" },
  { cls: "fa-solid fa-flag",           label: "Flag" },
  { cls: "fa-solid fa-burst",          label: "Burst" },
  { cls: "fa-solid fa-shield-halved",  label: "Shield" },
  { cls: "fa-solid fa-skull",          label: "Skull" },
  { cls: "fa-solid fa-horse",          label: "Horse" },
  { cls: "fa-solid fa-fire",           label: "Fire" },
  { cls: "fa-solid fa-bolt",           label: "Lightning" },
  { cls: "fa-solid fa-moon",           label: "Moon" },
  { cls: "fa-solid fa-dragon",         label: "Dragon" },
  { cls: "fa-solid fa-eye",            label: "Eye" },
];

/* --------------------------------------------------- */
/*  Shared icon-picker utilities                       */
/* --------------------------------------------------- */

function wireIconPickers(element, mountedPickers, signal) {
  for ( const btn of element.querySelectorAll(".phase-cfg__icon-btn") ) {
    const panel = btn.nextElementSibling;
    if ( !panel?.classList.contains("phase-cfg__icon-picker") ) continue;

    document.body.appendChild(panel);
    mountedPickers.push(panel);

    btn.addEventListener("click", e => {
      e.stopPropagation();
      const wasOpen = panel.classList.contains("is-open");
      closePickers(mountedPickers);
      if ( !wasOpen ) {
        const rect = btn.getBoundingClientRect();
        panel.style.top  = `${rect.bottom + 4}px`;
        panel.style.left = `${rect.left}px`;
        panel.classList.add("is-open");
      }
    }, { signal });

    for ( const opt of panel.querySelectorAll(".phase-cfg__icon-opt") ) {
      opt.addEventListener("click", () => {
        const cls = opt.dataset.icon;
        btn.querySelector("i").className = cls;
        // Walk up to the nearest card or form, then find the hidden icon input
        ( btn.closest("[data-phase-id]") ?? btn.closest("form") )
          ?.querySelector("input[data-icon-input]")
          ?.setAttribute("value", cls);
        closePickers(mountedPickers);
      }, { signal });
    }
  }
  document.addEventListener("click", () => closePickers(mountedPickers), { signal });
}

function closePickers(mountedPickers) {
  for ( const p of mountedPickers ) p.classList.remove("is-open");
}

/* --------------------------------------------------- */
/*  Declaration Editor Dialog                          */
/* --------------------------------------------------- */

class DeclarationEditorDialog extends HandlebarsApplicationMixin(ApplicationV2) {

  static DEFAULT_OPTIONS = {
    tag: "form",
    classes: ["decl-editor-dialog"],
    window: {
      title: "OSRPHASE.DeclEditor.Title",
      icon: "fa-solid fa-pen",
      resizable: true
    },
    position: { width: 500, height: "auto" },
    form: { closeOnSubmit: false },
    actions: { save: DeclarationEditorDialog.#onSave }
  };

  static PARTS = {
    body: { root: true, template: `modules/${MODULE_ID}/templates/declaration-editor.hbs` }
  };

  #declaration;
  #availablePhases;
  #onSaved;
  #pickerAbort = null;
  #mountedPickers = [];

  constructor(declaration, availablePhases, onSaved) {
    super({});
    this.#declaration   = foundry.utils.deepClone(declaration);
    this.#availablePhases = availablePhases;
    this.#onSaved       = onSaved;
  }

  /** @override */
  async _prepareContext(_options) {
    return {
      decl: {
        ...this.#declaration,
        label: game.i18n.localize(this.#declaration.label)
      },
      availablePhases: this.#availablePhases,
      iconOptions: ICON_OPTIONS
    };
  }

  /** @override */
  _onRender(context, options) {
    super._onRender?.(context, options);
    this.#pickerAbort?.abort();
    this.#pickerAbort = new AbortController();
    for ( const p of this.#mountedPickers ) p.remove();
    this.#mountedPickers = [];
    wireIconPickers(this.element, this.#mountedPickers, this.#pickerAbort.signal);
  }

  /** @override */
  _onClose(options) {
    this.#pickerAbort?.abort();
    this.#pickerAbort = null;
    for ( const p of this.#mountedPickers ) p.remove();
    this.#mountedPickers = [];
    super._onClose?.(options);
  }

  static async #onSave(_event, _target) {
    const el    = this.element;
    const label = el.querySelector('[name="label"]')?.value?.trim()
                  || this.#declaration.label;
    const icon  = el.querySelector('input[data-icon-input]')?.value
                  || this.#declaration.icon;
    const unlocksPhase = el.querySelector('[name="unlocksPhase"]')?.value || null;

    // Read the ProseMirror editor value (try the custom element's .value first)
    const pmEl = el.querySelector("prose-mirror");
    const description = pmEl?.value
      ?? el.querySelector(".editor-content")?.innerHTML
      ?? el.querySelector('[name="description"]')?.value
      ?? "";

    this.#onSaved({ ...this.#declaration, label, icon, description, unlocksPhase });
    await this.close();
  }
}

/* --------------------------------------------------- */
/*  Phase Config Menu                                  */
/* --------------------------------------------------- */

export class PhaseConfigMenu extends HandlebarsApplicationMixin(ApplicationV2) {

  static DEFAULT_OPTIONS = {
    id: "osr-phase-config-menu",
    classes: ["osr-phase-config-menu"],
    tag: "form",
    window: {
      title: "OSRPHASE.ConfigMenu.Title",
      contentClasses: ["standard-form"],
      icon: "fa-solid fa-sliders"
    },
    position: { width: 700, height: "auto" },
    actions: {
      reset:             PhaseConfigMenu.#onReset,
      save:              PhaseConfigMenu.#onSave,
      addDeclaration:    PhaseConfigMenu.#onAddDeclaration,
      editDeclaration:   PhaseConfigMenu.#onEditDeclaration,
      removeDeclaration: PhaseConfigMenu.#onRemoveDeclaration
    }
  };

  static PARTS = {
    body: { root: true, template: `modules/${MODULE_ID}/templates/phase-config-menu.hbs` }
  };

  #draft = null;
  #pickerAbort = null;
  #mountedPickers = [];

  /** @override */
  async _prepareContext(_options) {
    if ( !this.#draft ) {
      let chain;
      try { chain = game.settings.get(MODULE_ID, SETTINGS.PHASE_CHAIN); }
      catch ( _err ) { chain = DEFAULT_BX_CHAIN; }
      this.#draft = foundry.utils.deepClone(chain ?? DEFAULT_BX_CHAIN);
    }
    return this.#buildContext(this.#draft);
  }

  #buildContext(draft) {
    const sections = [];
    const availablePhases = [];
    let preGroup = { phases: [] };
    let postGroup = { phases: [] };
    let pastGroup = false;

    for ( const node of draft ) {
      if ( node.type === PHASE_TYPES.GROUP ) {
        if ( preGroup.phases.length ) sections.push(preGroup);
        preGroup = { phases: [] };
        pastGroup = true;
        const children = (node.children ?? []).map(c => {
          availablePhases.push({ id: c.id, label: game.i18n.localize(c.label) });
          return {
            id: c.id, type: c.type,
            label: game.i18n.localize(c.label),
            icon: c.icon ?? "",
            isSpecial: c.type === PHASE_TYPES.SPECIAL
          };
        });
        sections.push({ isGroup: true, id: node.id,
                        label: game.i18n.localize(node.label), phases: children });
      } else {
        const data = {
          id: node.id, type: node.type,
          label: game.i18n.localize(node.label),
          icon: node.icon ?? ""
        };
        (pastGroup ? postGroup : preGroup).phases.push(data);
        if ( node.type !== PHASE_TYPES.DECLARATION )
          availablePhases.push({ id: node.id, label: game.i18n.localize(node.label) });
      }
    }
    if ( preGroup.phases.length ) sections.push(preGroup);
    if ( postGroup.phases.length ) sections.push(postGroup);

    const declNode = draft.find(n => n.type === PHASE_TYPES.DECLARATION);
    const declarations = (declNode?.actions ?? []).map((a, idx) => ({
      idx,
      id:    a.id,
      label: game.i18n.localize(a.label),
      icon:  a.icon ?? "",
      unlocksPhaseLabel: a.unlocksPhase
        ? (availablePhases.find(p => p.id === a.unlocksPhase)?.label ?? a.unlocksPhase)
        : null
    }));

    return { sections, declarations, availablePhases, iconOptions: ICON_OPTIONS };
  }

  /** @override */
  _onRender(context, options) {
    super._onRender?.(context, options);
    this.#pickerAbort?.abort();
    this.#pickerAbort = new AbortController();
    for ( const p of this.#mountedPickers ) p.remove();
    this.#mountedPickers = [];
    wireIconPickers(this.element, this.#mountedPickers, this.#pickerAbort.signal);
  }

  /** @override */
  _onClose(options) {
    this.#pickerAbort?.abort();
    this.#pickerAbort = null;
    for ( const p of this.#mountedPickers ) p.remove();
    this.#mountedPickers = [];
    super._onClose?.(options);
  }

  // Only syncs phase label/icon — declaration editing is handled by DeclarationEditorDialog
  #syncDraftFromForm() {
    if ( !this.element || !this.#draft ) return;
    for ( const card of this.element.querySelectorAll(".phase-cfg__phase-card[data-phase-id]") ) {
      const id    = card.dataset.phaseId;
      const label = card.querySelector("input[type=text]")?.value;
      const icon  = card.querySelector("input[data-icon-input]")?.value;
      if ( label !== undefined ) this.#setNodeField(id, "label", label);
      if ( icon  !== undefined ) this.#setNodeField(id, "icon",  icon);
    }
  }

  #setNodeField(id, field, value) {
    for ( const node of this.#draft ) {
      if ( node.id === id ) { node[field] = value; return; }
      for ( const child of node.children ?? [] ) {
        if ( child.id === id ) { child[field] = value; return; }
      }
    }
  }

  /* --------------------------------------------------- */
  /*  Action Handlers                                    */
  /* --------------------------------------------------- */

  static async #onSave(_event, _target) {
    this.#syncDraftFromForm();
    await game.settings.set(MODULE_ID, SETTINGS.PHASE_CHAIN, foundry.utils.deepClone(this.#draft));
    ui.notifications?.info(game.i18n.localize("OSRPHASE.ConfigMenu.Saved"));
  }

  static async #onReset(_event, _target) {
    const confirmed = await foundry.applications.api.DialogV2.confirm({
      window: { title: "OSRPHASE.ConfigMenu.Title" },
      content: `<p>${game.i18n.localize("OSRPHASE.ConfigMenu.ResetConfirm")}</p>`
    });
    if ( !confirmed ) return;
    await game.settings.set(MODULE_ID, SETTINGS.PHASE_CHAIN, foundry.utils.deepClone(DEFAULT_BX_CHAIN));
    this.#draft = null;
    this.render();
  }

  static #onAddDeclaration(_event, _target) {
    const declNode = this.#draft?.find(n => n.type === PHASE_TYPES.DECLARATION);
    if ( !declNode ) return;
    const newAction = {
      id:           `decl-${Date.now()}`,
      label:        "New Declaration",
      icon:         "fa-solid fa-comment-dots",
      description:  "",
      unlocksPhase: null
    };
    const { availablePhases } = this.#buildContext(this.#draft);
    new DeclarationEditorDialog(newAction, availablePhases, saved => {
      declNode.actions ??= [];
      declNode.actions.push(saved);
      this.render();
    }).render(true);
  }

  static #onEditDeclaration(_event, target) {
    const idx      = parseInt(target.dataset.declIdx);
    const declNode = this.#draft?.find(n => n.type === PHASE_TYPES.DECLARATION);
    const action   = declNode?.actions?.[idx];
    if ( !action ) return;
    const { availablePhases } = this.#buildContext(this.#draft);
    new DeclarationEditorDialog(action, availablePhases, saved => {
      Object.assign(action, saved);
      this.render();
    }).render(true);
  }

  static #onRemoveDeclaration(_event, target) {
    const idx      = parseInt(target.dataset.declIdx);
    const declNode = this.#draft?.find(n => n.type === PHASE_TYPES.DECLARATION);
    declNode?.actions?.splice(idx, 1);
    this.render();
  }
}
