/**
 * Indicator dialogs: (1) manage active indicators and their parameters,
 * (2) editor for custom (scripted) indicators.
 */
import { BUILTIN_INDICATORS, BUILTIN_BY_ID, SOURCES } from './indicators/builtin.js';
import { EXAMPLES, TEMPLATE, newId, isValidDef } from './indicators/custom.js';
import { escapeHtml } from './ui-common.js';

/**
 * @param {object} deps
 * @param {() => object[]} deps.getActive
 * @param {(list: object[]) => void} deps.setActive
 * @param {() => object[]} deps.getCustomDefs
 * @param {(list: object[]) => void} deps.setCustomDefs
 * @param {(def: object) => Promise<object>} deps.testCustom   runs a custom def on current data
 * @param {() => Record<string,string>} deps.getErrors          uid -> error message
 */
export function createIndicatorUI(deps) {
  const dlg = document.getElementById('indicators-dialog');
  const editor = document.getElementById('editor-dialog');

  // ------------------------------------------------------------ indicators dialog
  function paramFields(inst) {
    if (inst.kind === 'builtin') {
      const def = BUILTIN_BY_ID[inst.ref];
      return def.params.map((p) => {
        const v = inst.params?.[p.key] ?? p.default;
        const attrs = `data-uid="${inst.uid}" data-key="${p.key}"`;
        if (p.type === 'source') {
          return `<label>${escapeHtml(p.label)} <select ${attrs}>${SOURCES.map((s) => `<option ${s === v ? 'selected' : ''}>${s}</option>`).join('')}</select></label>`;
        }
        if (p.type === 'color') return `<label>${escapeHtml(p.label)} <input type="color" ${attrs} value="${escapeHtml(v)}"></label>`;
        const step = p.type === 'float' ? '0.1' : '1';
        return `<label>${escapeHtml(p.label)} <input type="number" ${attrs} value="${v}" min="${p.min ?? ''}" max="${p.max ?? ''}" step="${step}"></label>`;
      }).join('');
    }
    const def = deps.getCustomDefs().find((d) => d.id === inst.ref);
    return (def?.inputs ?? []).map((p) => {
      const v = inst.params?.[p.key] ?? p.default;
      return `<label>${escapeHtml(p.label)} <input type="number" data-uid="${inst.uid}" data-key="${escapeHtml(p.key)}" value="${v}" min="${p.min ?? ''}" max="${p.max ?? ''}" step="${p.step ?? 'any'}"></label>`;
    }).join('');
  }

  function instName(inst) {
    if (inst.kind === 'builtin') return BUILTIN_BY_ID[inst.ref]?.name ?? inst.ref;
    return deps.getCustomDefs().find((d) => d.id === inst.ref)?.name ?? '(usunięty wskaźnik)';
  }

  function renderIndicatorsDialog() {
    const active = deps.getActive();
    const errors = deps.getErrors();
    const customs = deps.getCustomDefs();
    dlg.querySelector('.available').innerHTML = `
      <h4>Wbudowane</h4>
      ${BUILTIN_INDICATORS.map((d) => `<button class="add-ind" data-kind="builtin" data-ref="${d.id}">＋ ${escapeHtml(d.name)}<small>${d.overlay ? 'na wykresie' : 'osobny panel'}</small></button>`).join('')}
      <h4>Własne</h4>
      ${customs.length ? customs.map((d) => `<button class="add-ind" data-kind="custom" data-ref="${d.id}">＋ ${escapeHtml(d.name)}<small>${d.overlay ? 'na wykresie' : 'osobny panel'}</small></button>`).join('') : '<p class="muted">Brak – utwórz w edytorze.</p>'}`;
    dlg.querySelector('.active').innerHTML = active.length
      ? active.map((inst) => `
        <div class="ind-card">
          <div class="ind-head"><b>${escapeHtml(instName(inst))}</b>${inst.kind === 'custom' ? '<span class="badge">własny</span>' : ''}
            <button class="icon remove-ind" data-uid="${inst.uid}" title="Usuń">✕</button></div>
          <div class="ind-params">${paramFields(inst)}</div>
          ${errors[inst.uid] ? `<div class="error">${escapeHtml(errors[inst.uid])}</div>` : ''}
        </div>`).join('')
      : '<p class="muted">Brak aktywnych wskaźników.</p>';
  }

  dlg.addEventListener('click', (e) => {
    const add = e.target.closest('.add-ind');
    if (add) {
      const list = deps.getActive();
      list.push({ uid: `i${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`, kind: add.dataset.kind, ref: add.dataset.ref, params: {} });
      deps.setActive(list);
      renderIndicatorsDialog();
      return;
    }
    const rm = e.target.closest('.remove-ind');
    if (rm) {
      deps.setActive(deps.getActive().filter((i) => i.uid !== rm.dataset.uid));
      renderIndicatorsDialog();
    }
  });

  dlg.addEventListener('change', (e) => {
    const { uid, key } = e.target.dataset;
    if (!uid || !key) return;
    const list = deps.getActive();
    const inst = list.find((i) => i.uid === uid);
    if (!inst) return;
    inst.params = { ...inst.params, [key]: e.target.type === 'number' ? Number(e.target.value) : e.target.value };
    deps.setActive(list);
  });

  // ---------------------------------------------------------------- editor dialog
  const $ = (sel) => editor.querySelector(sel);
  let editingId = null;

  function renderEditorList() {
    const defs = deps.getCustomDefs();
    $('.ed-select').innerHTML = `<option value="">— nowy wskaźnik —</option>${defs.map((d) => `<option value="${d.id}" ${d.id === editingId ? 'selected' : ''}>${escapeHtml(d.name)}</option>`).join('')}<optgroup label="Przykłady">${EXAMPLES.map((x, i) => `<option value="example:${i}">${escapeHtml(x.name)}</option>`).join('')}</optgroup>`;
  }

  function fillEditor(def) {
    $('.ed-name').value = def?.name ?? 'Mój wskaźnik';
    $('.ed-overlay').checked = def?.overlay ?? true;
    $('.ed-code').value = def?.code ?? TEMPLATE;
    $('.ed-result').innerHTML = '';
    $('.ed-delete').disabled = !editingId;
  }

  function readEditor() {
    return {
      id: editingId ?? newId(),
      name: $('.ed-name').value.trim().slice(0, 60) || 'Bez nazwy',
      overlay: $('.ed-overlay').checked,
      code: $('.ed-code').value,
    };
  }

  function showResult(html, cls) {
    $('.ed-result').innerHTML = `<div class="${cls}">${html}</div>`;
  }

  async function test() {
    const def = readEditor();
    showResult('Uruchamianie…', 'info');
    try {
      const r = await deps.testCustom(def);
      showResult(`OK: ${r.plots.length} wykres(y), ${r.hlines.length} poziom(y), ${r.markers.length} marker(y)${r.inputs.length ? `; parametry: ${r.inputs.map((i) => escapeHtml(i.key)).join(', ')}` : ''}`, 'ok');
      return r;
    } catch (err) {
      showResult(escapeHtml(err.message), 'error');
      return null;
    }
  }

  async function save(addToChart) {
    const def = readEditor();
    const r = await test();
    if (!r) return; // do not save scripts that fail on current data
    def.inputs = r.inputs;
    def.updatedAt = Date.now();
    const defs = deps.getCustomDefs();
    const idx = defs.findIndex((d) => d.id === def.id);
    if (idx >= 0) defs[idx] = def;
    else defs.push(def);
    editingId = def.id;
    deps.setCustomDefs(defs);
    if (addToChart && !deps.getActive().some((i) => i.ref === def.id)) {
      deps.setActive([...deps.getActive(), { uid: `i${Date.now().toString(36)}`, kind: 'custom', ref: def.id, params: {} }]);
    }
    renderEditorList();
    $('.ed-delete').disabled = false;
    showResult('Zapisano.', 'ok');
  }

  $('.ed-select').addEventListener('change', (e) => {
    const v = e.target.value;
    if (v.startsWith('example:')) {
      editingId = null;
      fillEditor(EXAMPLES[Number(v.slice(8))]);
    } else {
      editingId = v || null;
      fillEditor(deps.getCustomDefs().find((d) => d.id === v));
    }
  });
  $('.ed-test').addEventListener('click', test);
  $('.ed-save').addEventListener('click', () => save(false));
  $('.ed-save-add').addEventListener('click', () => save(true));
  $('.ed-delete').addEventListener('click', () => {
    if (!editingId || !confirm('Usunąć ten wskaźnik?')) return;
    deps.setCustomDefs(deps.getCustomDefs().filter((d) => d.id !== editingId));
    deps.setActive(deps.getActive().filter((i) => i.ref !== editingId));
    editingId = null;
    renderEditorList();
    fillEditor(null);
  });
  $('.ed-export').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(deps.getCustomDefs(), null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'wskazniki.json';
    a.click();
    URL.revokeObjectURL(a.href);
  });
  $('.ed-import').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      const incoming = (Array.isArray(parsed) ? parsed : [parsed]).filter(isValidDef);
      if (!incoming.length) throw new Error('Plik nie zawiera poprawnych definicji');
      if (!confirm(`Zaimportować ${incoming.length} wskaźnik(ów)? Importuj tylko skrypty z zaufanego źródła – są wykonywane jako kod JavaScript.`)) return;
      const defs = deps.getCustomDefs();
      for (const d of incoming) {
        const copy = { id: newId(), name: String(d.name).slice(0, 60), overlay: Boolean(d.overlay), code: d.code, inputs: Array.isArray(d.inputs) ? d.inputs : [] };
        defs.push(copy);
      }
      deps.setCustomDefs(defs);
      renderEditorList();
      showResult(`Zaimportowano ${incoming.length}.`, 'ok');
    } catch (err) {
      showResult(`Import nieudany: ${escapeHtml(err.message)}`, 'error');
    }
  });
  // Tab key inserts two spaces in the code area.
  $('.ed-code').addEventListener('keydown', (e) => {
    if (e.key !== 'Tab') return;
    e.preventDefault();
    const ta = e.target;
    const { selectionStart: s, selectionEnd: end } = ta;
    ta.setRangeText('  ', s, end, 'end');
  });

  return {
    openIndicators() {
      renderIndicatorsDialog();
      dlg.showModal();
    },
    refreshIndicators() {
      if (dlg.open) renderIndicatorsDialog();
    },
    openEditor() {
      renderEditorList();
      fillEditor(deps.getCustomDefs().find((d) => d.id === editingId));
      editor.showModal();
    },
  };
}
