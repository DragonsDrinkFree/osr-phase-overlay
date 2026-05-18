import { MODULE_ID, SETTINGS, FLAGS } from "../const.mjs";
import { DEFAULT_GROUP_DEFINITIONS } from "../engine/default-groups.mjs";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

export class DefaultGroupsMenu extends HandlebarsApplicationMixin(ApplicationV2) {

  static DEFAULT_OPTIONS = {
    id: "osr-default-groups-menu",
    classes: ["osr-default-groups-menu"],
    tag: "form",
    window: {
      title: "OSRPHASE.DefaultGroups.MenuTitle",
      contentClasses: ["standard-form"],
      icon: "fa-solid fa-users-gear"
    },
    position: { width: 520, height: "auto" },
    actions: {
      addGroup:    DefaultGroupsMenu._onAddGroup,
      removeGroup: DefaultGroupsMenu._onRemoveGroup,
      addRule:     DefaultGroupsMenu._onAddRule,
      removeRule:  DefaultGroupsMenu._onRemoveRule,
      save:        DefaultGroupsMenu._onSave,
      reset:       DefaultGroupsMenu._onReset
    }
  };

  static PARTS = {
    body: {
      root: true,
      template: `modules/${MODULE_ID}/templates/default-groups-menu.hbs`
    }
  };

  /** @type {Array|null} In-memory draft; null until first _prepareContext call */
  #draft = null;

  #getDraft() {
    if ( this.#draft ) return this.#draft;
    try { this.#draft = foundry.utils.deepClone(game.settings.get(MODULE_ID, SETTINGS.DEFAULT_GROUPS)); }
    catch ( _err ) { this.#draft = foundry.utils.deepClone(DEFAULT_GROUP_DEFINITIONS); }
    return this.#draft;
  }

  /** Snapshot current form inputs back into #draft before any mutation + re-render. */
  #snapshotForm() {
    if ( !this.element ) return;
    const groups = [];
    for ( const groupEl of this.element.querySelectorAll(".dgm-group[data-group-id]") ) {
      const id       = groupEl.dataset.groupId;
      const name     = groupEl.querySelector(".dgm-group__name")?.value ?? "";
      const color    = groupEl.querySelector(".dgm-group__color")?.value ?? "#888888";
      const ruleMode = groupEl.querySelector(".dgm-rule-mode")?.value ?? "or";
      const rules    = [];
      for ( const ruleEl of groupEl.querySelectorAll(".dgm-rule[data-rule-index]") ) {
        const type     = ruleEl.querySelector(".dgm-rule__type")?.value ?? "disposition";
        const valuesEl = ruleEl.querySelector(`.dgm-rule__values--${type}`);
        const values   = [...(valuesEl?.querySelectorAll(".dgm-rule__value:checked") ?? [])].map(cb =>
          type === "disposition" ? Number(cb.value) : cb.value
        );
        rules.push({ type, values });
      }
      groups.push({ id, name, color, ruleMode, rules });
    }
    this.#draft = groups;
  }

  /** @override */
  async _onRender(context, options) {
    await super._onRender?.(context, options);
    if ( !this.element ) return;
    for ( const sel of this.element.querySelectorAll(".dgm-rule__type") ) {
      sel.addEventListener("change", e => {
        const rule = e.target.closest(".dgm-rule");
        if ( !rule ) return;
        rule.querySelector(".dgm-rule__values--disposition").hidden = e.target.value !== "disposition";
        rule.querySelector(".dgm-rule__values--ownership").hidden   = e.target.value !== "ownership";
      });
    }
  }

  /** @override */
  async _prepareContext(_options) {
    const draft = this.#getDraft();
    return {
      groups: draft.map(g => ({
        id: g.id,
        name: g.name,
        color: g.color,
        hasRules: g.rules.length > 0,
        isOrMode:  g.ruleMode !== "and",
        isAndMode: g.ruleMode === "and",
        rules: g.rules.map((rule, ri) => ({
          index:         ri,
          type:          rule.type,
          isDisposition: rule.type === "disposition",
          isOwnership:   rule.type === "ownership",
          hasFriendly:   rule.type === "disposition" && rule.values.includes(1),
          hasNeutral:    rule.type === "disposition" && rule.values.includes(0),
          hasHostile:    rule.type === "disposition" && rule.values.includes(-1),
          hasPlayer:     rule.type === "ownership"   && rule.values.includes("player")
        }))
      }))
    };
  }

  static _onAddGroup() {
    this.#snapshotForm();
    this.#draft.push({
      id: foundry.utils.randomID(),
      name: "",
      color: "#888888",
      rules: [],
      ruleMode: "or"
    });
    this.render();
  }

  static _onRemoveGroup(_event, target) {
    this.#snapshotForm();
    const id = target.closest(".dgm-group[data-group-id]")?.dataset.groupId;
    if ( id ) this.#draft = this.#draft.filter(g => g.id !== id);
    this.render();
  }

  static _onAddRule(_event, target) {
    this.#snapshotForm();
    const id = target.closest(".dgm-group[data-group-id]")?.dataset.groupId;
    const group = this.#draft.find(g => g.id === id);
    if ( group ) group.rules.push({ type: "disposition", values: [] });
    this.render();
  }

  static _onRemoveRule(_event, target) {
    this.#snapshotForm();
    const id = target.closest(".dgm-group[data-group-id]")?.dataset.groupId;
    const ri = Number(target.closest(".dgm-rule[data-rule-index]")?.dataset.ruleIndex ?? -1);
    const group = this.#draft.find(g => g.id === id);
    if ( group && ri >= 0 ) group.rules.splice(ri, 1);
    this.render();
  }

  static async _onSave() {
    this.#snapshotForm();
    await game.settings.set(MODULE_ID, SETTINGS.DEFAULT_GROUPS, this.#draft);
    ui.notifications?.info(game.i18n.localize("OSRPHASE.DefaultGroups.Saved"));
    this.close();
  }

  static async _onReset() {
    const ok = await foundry.applications.api.DialogV2.confirm({
      window: { title: game.i18n.localize("OSRPHASE.DefaultGroups.MenuTitle") },
      content: `<p>${game.i18n.localize("OSRPHASE.DefaultGroups.ResetConfirm")}</p>`
    });
    if ( !ok ) return;
    this.#draft = foundry.utils.deepClone(DEFAULT_GROUP_DEFINITIONS);
    this.render();
  }
}
