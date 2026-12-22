'use strict';

/**
 * Progressive-enhancement NAICS tag + keyword/code autocomplete widget.
 * Reads [{ code, description }] from #naics-directory-data and attaches a
 * keyboard-accessible typeahead dropdown to #naics-input / #naics-tag-container.
 */
(function () {
  var container = document.getElementById('naics-tag-container');
  var tagList   = document.getElementById('naics-tag-list');
  var input     = document.getElementById('naics-input');
  var hidden    = document.getElementById('naics_codes_json');
  if (!container || !tagList || !input || !hidden) return;
  if (container.dataset.naicsAutocompleteInit === '1') return;
  container.dataset.naicsAutocompleteInit = '1';

  var directory = [];
  var dirMap = {};
  var dataEl = document.getElementById('naics-directory-data');
  if (dataEl) {
    try {
      directory = JSON.parse(dataEl.textContent || '[]') || [];
    } catch (e) {
      directory = [];
    }
  }
  directory.forEach(function (item) {
    if (item && item.code) {
      dirMap[String(item.code)] = String(item.description || '');
    }
  });

  var codes = [];
  try {
    var parsed = JSON.parse(hidden.value || '[]');
    if (Array.isArray(parsed)) codes = parsed.map(String).filter(Boolean);
  } catch (e) {
    codes = [];
  }

  function renderTags() {
    tagList.innerHTML = '';
    codes.forEach(function (code, idx) {
      var tag = document.createElement('span');
      tag.className = 'tag';
      var desc = dirMap[code];
      if (desc) tag.title = code + ' — ' + desc;
      var label = document.createTextNode(desc ? (code + ' · ' + (desc.length > 34 ? desc.slice(0, 32) + '…' : desc) + ' ') : (code + ' '));
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.setAttribute('aria-label', 'Remove ' + code);
      btn.innerHTML = '&times;';
      btn.addEventListener('click', function () {
        codes.splice(idx, 1);
        renderTags();
      });
      tag.appendChild(label);
      tag.appendChild(btn);
      tagList.appendChild(tag);
    });
    hidden.value = JSON.stringify(codes);
  }

  function addCode(raw) {
    var cleaned = String(raw || '').trim().replace(/,$/, '');
    var digits = cleaned.match(/^\d{2,6}/);
    var code = digits ? digits[0] : cleaned;
    if (!/^\d{2,6}$/.test(code)) return false;
    if (!codes.includes(code)) {
      codes.push(code);
      renderTags();
    }
    input.value = '';
    closeMenu();
    return true;
  }

  // Dropdown element
  var wrapper = container.parentElement || container;
  if (window.getComputedStyle && window.getComputedStyle(wrapper).position === 'static') {
    wrapper.style.position = 'relative';
  }

  var menu = document.createElement('ul');
  menu.id = 'naics-autocomplete-menu';
  menu.setAttribute('role', 'listbox');
  menu.setAttribute('aria-label', 'Matching NAICS codes');
  menu.hidden = true;
  menu.style.cssText = 'list-style:none;margin:4px 0 0;padding:4px;position:absolute;left:0;right:0;z-index:50;max-height:240px;overflow-y:auto;background:#0F172A;color:#F8FAFC;border:1px solid #334155;border-radius:10px;box-shadow:0 12px 28px rgba(0,0,0,0.35);';
  container.insertAdjacentElement('afterend', menu);

  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-expanded', 'false');
  input.setAttribute('aria-controls', 'naics-autocomplete-menu');

  var matches = [];
  var activeIdx = -1;

  function closeMenu() {
    menu.hidden = true;
    menu.innerHTML = '';
    matches = [];
    activeIdx = -1;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
  }

  function highlightActive() {
    var items = menu.querySelectorAll('li');
    items.forEach(function (li, i) {
      var active = i === activeIdx;
      li.setAttribute('aria-selected', active ? 'true' : 'false');
      li.style.background = active ? '#1E293B' : 'transparent';
      if (active) {
        input.setAttribute('aria-activedescendant', li.id);
        if (li.scrollIntoView) li.scrollIntoView({ block: 'nearest' });
      }
    });
  }

  function searchDirectory(query) {
    var q = String(query || '').trim().toLowerCase();
    if (!q || !directory.length) {
      closeMenu();
      return;
    }
    var terms = q.split(/\s+/).filter(Boolean);
    var scored = [];
    for (var i = 0; i < directory.length; i++) {
      var item = directory[i];
      var code = String(item.code || '');
      if (!code || codes.includes(code)) continue;
      var desc = String(item.description || '');
      var hay = (code + ' ' + desc).toLowerCase();
      var allMatch = true;
      for (var t = 0; t < terms.length; t++) {
        if (hay.indexOf(terms[t]) === -1) {
          allMatch = false;
          break;
        }
      }
      if (!allMatch) continue;
      var score = code === q ? 100 : code.indexOf(q) === 0 ? 80 : desc.toLowerCase().indexOf(q) === 0 ? 60 : 40;
      scored.push({ code: code, description: desc, score: score });
    }
    scored.sort(function (a, b) {
      return b.score - a.score || a.code.localeCompare(b.code);
    });
    matches = scored.slice(0, 8);
    if (!matches.length) {
      closeMenu();
      return;
    }

    menu.innerHTML = '';
    activeIdx = 0;
    matches.forEach(function (m, idx) {
      var li = document.createElement('li');
      li.id = 'naics-opt-' + idx;
      li.setAttribute('role', 'option');
      li.style.cssText = 'padding:8px 12px;border-radius:7px;cursor:pointer;display:flex;align-items:baseline;gap:8px;font-size:0.9rem;line-height:1.35;';
      var codeEl = document.createElement('strong');
      codeEl.style.cssText = 'color:#38BDF8;font-family:var(--font-family-mono,monospace);flex-shrink:0;';
      codeEl.textContent = m.code;
      var descEl = document.createElement('span');
      descEl.style.cssText = 'color:#E2E8F0;';
      descEl.textContent = m.description;
      li.appendChild(codeEl);
      li.appendChild(descEl);
      li.addEventListener('mousedown', function (e) {
        e.preventDefault();
        addCode(m.code);
      });
      li.addEventListener('mouseenter', function () {
        activeIdx = idx;
        highlightActive();
      });
      menu.appendChild(li);
    });
    menu.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    highlightActive();
  }

  renderTags();

  input.addEventListener('input', function () {
    searchDirectory(input.value);
  });

  input.addEventListener('focus', function () {
    if (input.value.trim()) searchDirectory(input.value);
  });

  input.addEventListener('blur', function () {
    setTimeout(closeMenu, 140);
  });

  input.addEventListener('keydown', function (e) {
    if (!menu.hidden && matches.length) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        activeIdx = (activeIdx + 1) % matches.length;
        highlightActive();
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        activeIdx = (activeIdx - 1 + matches.length) % matches.length;
        highlightActive();
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        closeMenu();
        return;
      }
      if (e.key === 'Enter' && activeIdx >= 0 && matches[activeIdx]) {
        e.preventDefault();
        addCode(matches[activeIdx].code);
        return;
      }
    }
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault();
      addCode(input.value);
    } else if (e.key === 'Backspace' && !input.value && codes.length) {
      codes.pop();
      renderTags();
    }
  });
})();
