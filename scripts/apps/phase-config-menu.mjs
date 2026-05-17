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
      availablePhases: this.#availablePhases.map(p => ({
        ...p, selected: p.id === this.#declaration.unlocksPhase
      })),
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

    const description = el.querySelector("[data-description-editor]")?.innerHTML ?? "";

    this.#onSaved({ ...this.#declaration, label, icon, description, unlocksPhase });
    await this.close();
  }
}

/* --------------------------------------------------- */
/*  Phase Editor Dialog                                */
/* --------------------------------------------------- */

class PhaseEditorDialog extends HandlebarsApplicationMixin(ApplicationV2) {

  static DEFAULT_OPTIONS = {
    tag: "form",
    classes: ["phase-editor-dialog"],
    window: {
      title: "OSRPHASE.PhaseEditor.Title",
      icon: "fa-solid fa-pen-to-square",
      resizable: true
    },
    position: { width: 460, height: "auto" },
    form: { closeOnSubmit: false },
    actions: { save: PhaseEditorDialog.#onSave }
  };

  static PARTS = {
    body: { root: true, template: `modules/${MODULE_ID}/templates/phase-editor.hbs` }
  };

  #phase;
  #availableActions;
  #isChild;
  #onSaved;
  #pickerAbort = null;
  #mountedPickers = [];

  constructor(phase, availableActions, isChild, onSaved) {
    super({});
    this.#phase           = foundry.utils.deepClone(phase);
    this.#availableActions = availableActions;
    this.#isChild         = isChild;
    this.#onSaved         = onSaved;
  }

  /** @override */
  async _prepareContext(_options) {
    const isSection = this.#phase.type === PHASE_TYPES.GROUP;

    // Phase types — only shown when NOT editing a section
    const typeList = isSection ? [] : [
      { value: PHASE_TYPES.BASIC,       label: game.i18n.localize("OSRPHASE.PhaseEditor.TypeBasic") },
      { value: PHASE_TYPES.SPECIAL,     label: game.i18n.localize("OSRPHASE.PhaseEditor.TypeSpecial") },
      { value: PHASE_TYPES.DECLARATION, label: game.i18n.localize("OSRPHASE.PhaseEditor.TypeDeclaration") },
      { value: PHASE_TYPES.INITIATIVE,  label: game.i18n.localize("OSRPHASE.PhaseEditor.TypeInitiative") },
    ];
    const types = typeList.map(t => ({ ...t, selected: t.value === this.#phase.type }));

    // Section repeat options — only shown when editing a section
    const sectionRepeatList = isSection ? [
      { value: "per-initiative-group", label: game.i18n.localize("OSRPHASE.PhaseEditor.SectionRepeatPerGroup") },
      { value: "staggered",            label: game.i18n.localize("OSRPHASE.PhaseEditor.SectionRepeatStaggered") },
    ] : [];
    const sectionRepeats = sectionRepeatList.map(r => ({
      ...r, selected: r.value === (this.#phase.repeat ?? "per-initiative-group")
    }));

    const iterOrder = this.#phase.iterationOrder ?? "initiative-desc";

    return {
      phase: { ...this.#phase, label: game.i18n.localize(this.#phase.label) },
      isSection,
      types,
      sectionRepeats,
      iconOptions: ICON_OPTIONS,
      isInitiative:     this.#phase.type === PHASE_TYPES.INITIATIVE,
      isGroup:          isSection,   // kept for [data-type-fields="group"] in the template
      iterDescSelected: iterOrder === "initiative-desc",
      iterAscSelected:  iterOrder === "initiative-asc"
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

    const typeSelect = this.element.querySelector('[name="type"]');
    typeSelect?.addEventListener("change", () => {
      const type = typeSelect.value;
      for ( const s of this.element.querySelectorAll("[data-type-fields]") ) {
        s.hidden = s.dataset.typeFields !== type;
      }
    }, { signal: this.#pickerAbort.signal });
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
    const label = el.querySelector('[name="label"]')?.value?.trim() || this.#phase.label;
    const icon  = el.querySelector('input[data-icon-input]')?.value ?? this.#phase.icon ?? "";
    const isSection = this.#phase.type === PHASE_TYPES.GROUP;

    if ( isSection ) {
      const sectionRepeat  = el.querySelector('[name="sectionRepeat"]')?.value ?? "per-initiative-group";
      const iterationOrder = el.querySelector('[name="iterationOrder"]')?.value ?? "initiative-desc";
      this.#onSaved({ ...this.#phase, label, icon, repeat: sectionRepeat, iterationOrder, children: this.#phase.children ?? [] });
    } else {
      const type  = el.querySelector('[name="type"]')?.value ?? this.#phase.type;
      const formula = el.querySelector('[name="formula"]')?.value?.trim() || "1d6";
      const saved = { ...this.#phase, label, type, icon };
      if ( type === PHASE_TYPES.INITIATIVE ) saved.formula = formula;
      this.#onSaved(saved);
    }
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
      removeDeclaration: PhaseConfigMenu.#onRemoveDeclaration,
      addSection:        PhaseConfigMenu.#onAddSection,
      addPhase:          PhaseConfigMenu.#onAddPhase,
      addChildPhase:     PhaseConfigMenu.#onAddChildPhase,
      editPhase:         PhaseConfigMenu.#onEditPhase,
      removePhase:       PhaseConfigMenu.#onRemovePhase,
      movePhaseUp:       PhaseConfigMenu.#onMovePhaseUp,
      movePhaseDown:     PhaseConfigMenu.#onMovePhaseDown,
      exportChain:       PhaseConfigMenu.#onExportChain,
      importChain:       PhaseConfigMenu.#onImportChain,
      loadPreset:        PhaseConfigMenu.#onLoadPreset
    }
  };

  static PARTS = {
    body: { root: true, template: `modules/${MODULE_ID}/templates/phase-config-menu.hbs` }
  };

  #draft = null;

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
    const declNode = draft.find(n => n.type === PHASE_TYPES.DECLARATION);

    const availableActions = (declNode?.actions ?? []).map(a => ({
      id: a.id, label: game.i18n.localize(a.label)
    }));

    const nodes = draft.map((node, idx) => {
      const base = {
        id:      node.id,
        type:    node.type,
        label:   game.i18n.localize(node.label),
        icon:    node.icon ?? "",
        isFirst: idx === 0,
        isLast:  idx === draft.length - 1
      };
      if ( node.type === PHASE_TYPES.GROUP ) {
        base.isSection    = true;
        base.sectionRepeat = node.repeat === "staggered" ? "staggered" : "per-group";
        base.children = (node.children ?? []).map((c, cidx) => ({
          id:      c.id,
          type:    c.type,
          label:   game.i18n.localize(c.label),
          icon:    c.icon ?? "",
          groupId: node.id,
          isFirst: cidx === 0,
          isLast:  cidx === node.children.length - 1
        }));
      }
      return base;
    });

    const availablePhases = nodes.flatMap(n =>
      n.isSection ? (n.children ?? []) : (n.type !== PHASE_TYPES.DECLARATION ? [n] : [])
    );

    const declarations = (declNode?.actions ?? []).map((a, idx) => ({
      idx,
      id:    a.id,
      label: game.i18n.localize(a.label),
      icon:  a.icon ?? "",
      unlocksPhaseLabel: a.unlocksPhase
        ? (availablePhases.find(p => p.id === a.unlocksPhase)?.label ?? a.unlocksPhase)
        : null
    }));

    return { nodes, declarations, availablePhases, availableActions, iconOptions: ICON_OPTIONS };
  }

  #findNode(id) {
    const topIdx = this.#draft.findIndex(n => n.id === id);
    if ( topIdx >= 0 ) return { list: this.#draft, idx: topIdx };
    for ( const node of this.#draft ) {
      const cidx = (node.children ?? []).findIndex(c => c.id === id);
      if ( cidx >= 0 ) return { list: node.children, idx: cidx };
    }
    return null;
  }

  #getAvailableActions() {
    const declNode = this.#draft?.find(n => n.type === PHASE_TYPES.DECLARATION);
    return (declNode?.actions ?? []).map(a => ({ id: a.id, label: game.i18n.localize(a.label) }));
  }

  /* --------------------------------------------------- */
  /*  Action Handlers                                    */
  /* --------------------------------------------------- */

  static async #onSave(_event, _target) {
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

  static #onAddSection(_event, _target) {
    const newNode = {
      id:             `section-${Date.now()}`,
      type:           PHASE_TYPES.GROUP,
      repeat:         "per-initiative-group",
      iterationOrder: "initiative-desc",
      label:          game.i18n.localize("OSRPHASE.PhaseEditor.NewSectionLabel"),
      icon:           "fa-solid fa-users-rectangle",
      children:       []
    };
    new PhaseEditorDialog(newNode, this.#getAvailableActions(), false, saved => {
      this.#draft.push(saved);
      this.render();
    }).render(true);
  }

  static #onAddPhase(_event, _target) {
    const newNode = {
      id:    `phase-${Date.now()}`,
      type:  PHASE_TYPES.BASIC,
      label: game.i18n.localize("OSRPHASE.PhaseEditor.NewPhaseLabel"),
      icon:  "fa-solid fa-flag"
    };
    new PhaseEditorDialog(newNode, this.#getAvailableActions(), false, saved => {
      this.#draft.push(saved);
      this.render();
    }).render(true);
  }

  static #onAddChildPhase(_event, target) {
    const groupId = target.dataset.groupId;
    const group   = this.#draft?.find(n => n.id === groupId);
    if ( !group ) return;
    const newNode = {
      id:       `phase-${Date.now()}`,
      type:     PHASE_TYPES.BASIC,
      label:    game.i18n.localize("OSRPHASE.PhaseEditor.NewPhaseLabel"),
      icon:     "fa-solid fa-flag",
      scopedTo: "active-group"
    };
    new PhaseEditorDialog(newNode, this.#getAvailableActions(), true, saved => {
      group.children ??= [];
      group.children.push(saved);
      this.render();
    }).render(true);
  }

  static #onEditPhase(_event, target) {
    const id    = target.dataset.phaseId;
    const found = this.#findNode(id);
    if ( !found ) return;
    const node    = found.list[found.idx];
    const isChild = found.list !== this.#draft;
    new PhaseEditorDialog(node, this.#getAvailableActions(), isChild, saved => {
      Object.assign(node, saved);
      this.render();
    }).render(true);
  }

  static async #onRemovePhase(_event, target) {
    const id    = target.dataset.phaseId;
    const found = this.#findNode(id);
    if ( !found ) return;
    const node = found.list[found.idx];
    if ( node.type === PHASE_TYPES.GROUP && node.children?.length ) {
      const confirmed = await foundry.applications.api.DialogV2.confirm({
        window: { title: game.i18n.localize("OSRPHASE.PhaseEditor.RemoveSectionTitle") },
        content: `<p>${game.i18n.localize("OSRPHASE.PhaseEditor.RemoveSectionConfirm")}</p>`
      });
      if ( !confirmed ) return;
    }
    found.list.splice(found.idx, 1);
    this.render();
  }

  static #onMovePhaseUp(_event, target) {
    const found = this.#findNode(target.dataset.phaseId);
    if ( !found || found.idx === 0 ) return;
    const { list, idx } = found;
    [list[idx - 1], list[idx]] = [list[idx], list[idx - 1]];
    this.render();
  }

  static #onMovePhaseDown(_event, target) {
    const found = this.#findNode(target.dataset.phaseId);
    if ( !found || found.idx >= found.list.length - 1 ) return;
    const { list, idx } = found;
    [list[idx], list[idx + 1]] = [list[idx + 1], list[idx]];
    this.render();
  }

  static #onExportChain(_event, _target) {
    const json = JSON.stringify(this.#draft, null, 2);
    const blob = new Blob([json], { type: "application/json" });
    const url  = URL.createObjectURL(blob);
    const a    = document.createElement("a");
    a.href     = url;
    a.download = "phase-chain.json";
    a.click();
    URL.revokeObjectURL(url);
  }

  static #onImportChain(_event, _target) {
    const input  = document.createElement("input");
    input.type   = "file";
    input.accept = ".json,application/json";
    input.addEventListener("change", async () => {
      const file = input.files?.[0];
      if ( !file ) return;
      let imported;
      try { imported = JSON.parse(await file.text()); }
      catch { ui.notifications?.error(game.i18n.localize("OSRPHASE.PhaseEditor.ImportError")); return; }
      if ( !Array.isArray(imported) ) {
        ui.notifications?.error(game.i18n.localize("OSRPHASE.PhaseEditor.ImportError"));
        return;
      }
      this.#draft = imported;
      this.render();
    });
    input.click();
  }

  static async #onLoadPreset(_event, _target) {
    let browsed;
    try {
      browsed = await FilePicker.browse("data", `modules/${MODULE_ID}/presets/`);
    } catch {
      ui.notifications?.error(game.i18n.localize("OSRPHASE.PhaseEditor.ImportError"));
      return;
    }

    const presets = (browsed.files ?? [])
      .filter(f => /\.json$/i.test(f))
      .map(f => {
        const filename = f.split("/").pop();
        const id = filename.replace(/\.json$/i, "");
        return { id, label: id };
      });
    if ( !presets.length ) return;

    const options = presets.map(p => `<option value="${p.id}">${p.label}</option>`).join("");
    const content = `<div class="form-group">
      <label>${game.i18n.localize("OSRPHASE.PhaseEditor.PresetsSelect")}</label>
      <select name="preset">${options}</select>
    </div>`;

    const chosen = await foundry.applications.api.DialogV2.prompt({
      window: { title: game.i18n.localize("OSRPHASE.PhaseEditor.PresetsTitle") },
      content,
      ok: {
        label: game.i18n.localize("OSRPHASE.PhaseEditor.PresetsLoad"),
        callback: (_e, btn) => btn.form.elements.preset.value
      }
    });
    if ( !chosen ) return;

    let data;
    try {
      const res = await fetch(`modules/${MODULE_ID}/presets/${chosen}.json`);
      if ( !res.ok ) throw new Error(res.statusText);
      data = await res.json();
    } catch {
      ui.notifications?.error(game.i18n.localize("OSRPHASE.PhaseEditor.ImportError"));
      return;
    }
    if ( !Array.isArray(data) ) {
      ui.notifications?.error(game.i18n.localize("OSRPHASE.PhaseEditor.ImportError"));
      return;
    }
    this.#draft = data;
    this.render();
  }
}
