/* ==============================================================================
 * Mellow Chords — Smart Song Suggest Dropdown UI Controller
 * Zero-Build Vanilla ES6+ Classic Browser Script (IIFE)
 * Attaches to any search input to provide instant progressive song predictions,
 * safe Thai/EN highlight rendering, keyboard navigation & mobile touch support.
 * Exposes: window.MellowSongSuggestUI
 * ============================================================================== */
(function (root) {
  'use strict';

  function stripToneChar(ch) {
    return /[\u0E47-\u0E4E]/.test(ch);
  }

  // Safely build highlighted DOM fragment without innerHTML injection
  // Supports both direct substring match and Thai tone-insensitive match
  function appendHighlightedText(container, text, query) {
    var str = String(text || '');
    var q = String(query || '').trim();
    if (!str) return;
    if (!q) {
      container.appendChild(document.createTextNode(str));
      return;
    }

    var strLower = str.toLowerCase();
    var qLower = q.toLowerCase();

    // Fast path: exact case-insensitive substring
    var idx = strLower.indexOf(qLower);
    if (idx !== -1) {
      if (idx > 0) container.appendChild(document.createTextNode(str.slice(0, idx)));
      var mk = document.createElement('mark');
      mk.className = 'ssMark';
      mk.textContent = str.slice(idx, idx + qLower.length);
      container.appendChild(mk);
      if (idx + qLower.length < str.length) {
        container.appendChild(document.createTextNode(str.slice(idx + qLower.length)));
      }
      return;
    }

    // Tone-insensitive substring highlight (maps stripped indices back to original indices)
    var stripped = '';
    var idxMap = [];
    for (var i = 0; i < str.length; i++) {
      var ch = str[i];
      if (stripToneChar(ch)) continue;
      stripped += ch.toLowerCase();
      idxMap.push(i);
    }

    var qNoTone = qLower.replace(/[\u0E47-\u0E4E]/g, '').trim();
    if (!qNoTone) {
      container.appendChild(document.createTextNode(str));
      return;
    }

    var tokens = qNoTone.split(/\s+/).filter(Boolean);
    var ranges = [];
    for (var t = 0; t < tokens.length; t++) {
      var tok = tokens[t];
      if (!tok) continue;
      var pos = stripped.indexOf(tok);
      if (pos !== -1) {
        var origStart = idxMap[pos];
        var origEnd = idxMap[pos + tok.length - 1] + 1;
        // Include trailing Thai tone marks attached to the last matched base char
        while (origEnd < str.length && stripToneChar(str[origEnd])) origEnd++;
        ranges.push([origStart, origEnd]);
      }
    }

    if (!ranges.length) {
      container.appendChild(document.createTextNode(str));
      return;
    }

    // Merge overlapping ranges
    ranges.sort(function (a, b) { return a[0] - b[0]; });
    var merged = [ranges[0]];
    for (var r = 1; r < ranges.length; r++) {
      var last = merged[merged.length - 1];
      if (ranges[r][0] <= last[1]) {
        if (ranges[r][1] > last[1]) last[1] = ranges[r][1];
      } else {
        merged.push(ranges[r]);
      }
    }

    var cursor = 0;
    for (var m = 0; m < merged.length; m++) {
      var start = merged[m][0];
      var end = merged[m][1];
      if (start > cursor) {
        container.appendChild(document.createTextNode(str.slice(cursor, start)));
      }
      var markEl = document.createElement('mark');
      markEl.className = 'ssMark';
      markEl.textContent = str.slice(start, end);
      container.appendChild(markEl);
      cursor = end;
    }
    if (cursor < str.length) {
      container.appendChild(document.createTextNode(str.slice(cursor)));
    }
  }

  function badgeMetaForItem(item) {
    if (item.source === 'book') {
      return { icon: '🎵', label: '💾 ในคลัง', cls: 'ssBadge book' };
    }
    if (item.source === 'db') {
      return { icon: '⚡', label: '⚡ คอร์ดพร้อม', cls: 'ssBadge db' };
    }
    if (item.source === 'history') {
      return { icon: '🕒', label: 'ค้นหา', cls: 'ssBadge hist' };
    }
    if (item.source === 'online') {
      return { icon: '✨', label: '✨ เดาชื่อเพลง', cls: 'ssBadge online' };
    }
    return { icon: '🎸', label: '✨ เพลงแนะนำ', cls: 'ssBadge catalog' };
  }

  function attach(options) {
    var inputEl = options && options.inputEl;
    var dropdownEl = options && options.dropdownEl;
    var containerEl = (options && options.containerEl) || (inputEl && inputEl.parentElement);
    var service = options && options.service;
    if (!inputEl || !service) return null;

    var createdDropdown = false;
    if (!dropdownEl) {
      dropdownEl = document.createElement('div');
      dropdownEl.className = 'ssDropdown';
      dropdownEl.hidden = true;
      if (containerEl) containerEl.appendChild(dropdownEl);
      createdDropdown = true;
    } else {
      dropdownEl.classList.add('ssDropdown');
    }

    dropdownEl.setAttribute('role', 'listbox');
    inputEl.setAttribute('aria-autocomplete', 'list');
    inputEl.setAttribute('aria-expanded', 'false');

    var limit = (options && options.limit) || 9;
    var showEmptyHistory = options && typeof options.showEmptyHistory === 'boolean' ? options.showEmptyHistory : true;
    var disableOnline = Boolean(options && options.disableOnline);
    var onSelect = typeof (options && options.onSelect) === 'function' ? options.onSelect : function () {};
    var onFill = typeof (options && options.onFill) === 'function' ? options.onFill : null;
    var onDeleteHistory = typeof (options && options.onDeleteHistory) === 'function' ? options.onDeleteHistory : null;
    var onClearHistory = typeof (options && options.onClearHistory) === 'function' ? options.onClearHistory : null;

    var session = service.createSession();
    var currentItems = [];
    var activeIndex = -1;
    var isOpen = false;
    var lastState = null;

    function open() {
      if (isOpen) return;
      isOpen = true;
      dropdownEl.hidden = false;
      inputEl.setAttribute('aria-expanded', 'true');
    }

    function hide() {
      isOpen = false;
      activeIndex = -1;
      dropdownEl.hidden = true;
      inputEl.setAttribute('aria-expanded', 'false');
    }

    function updateActiveVisual() {
      var rows = dropdownEl.querySelectorAll('.ssRow');
      for (var i = 0; i < rows.length; i++) {
        var isAct = i === activeIndex;
        rows[i].classList.toggle('is-active', isAct);
        rows[i].setAttribute('aria-selected', isAct ? 'true' : 'false');
        if (isAct && typeof rows[i].scrollIntoView === 'function') {
          try { rows[i].scrollIntoView({ block: 'nearest' }); } catch (_) {}
        }
      }
    }

    function buildFillQuery(item) {
      if (!item) return '';
      if (item.artist && item.title.toLowerCase().indexOf(item.artist.toLowerCase()) === -1) {
        return item.title + ' ' + item.artist;
      }
      return item.title;
    }

    function renderState(state) {
      lastState = state;
      var q = state.query || '';
      var items = Array.isArray(state.items) ? state.items : [];
      var highlightTerm = state.correctedQuery || q;

      if (!q && !showEmptyHistory) {
        currentItems = [];
        hide();
        return;
      }

      if (!items.length && !state.loadingRemote) {
        currentItems = [];
        hide();
        return;
      }

      // Preserve currently keyboard-highlighted item across progressive updates
      var prevActiveId = (activeIndex >= 0 && currentItems[activeIndex]) ? currentItems[activeIndex].id : null;
      currentItems = items;
      activeIndex = -1;
      if (prevActiveId) {
        for (var pi = 0; pi < currentItems.length; pi++) {
          if (currentItems[pi].id === prevActiveId) {
            activeIndex = pi;
            break;
          }
        }
      }

      var frag = document.createDocumentFragment();

      // Header when empty query (Recent searches)
      if (!q && items.length) {
        var head = document.createElement('div');
        head.className = 'ssHead';
        var titleSpan = document.createElement('span');
        titleSpan.textContent = '🕒 ชื่อเพลง / คำค้นหาล่าสุด';
        head.appendChild(titleSpan);
        if (onClearHistory) {
          var clrBtn = document.createElement('button');
          clrBtn.type = 'button';
          clrBtn.className = 'ssClearAllBtn';
          clrBtn.textContent = 'ล้างทั้งหมด';
          clrBtn.onclick = function (ev) {
            ev.preventDefault();
            ev.stopPropagation();
            onClearHistory();
            service.refreshLocalIndex();
            hide();
          };
          head.appendChild(clrBtn);
        }
        frag.appendChild(head);
      } else if (q) {
        var headQ = document.createElement('div');
        headQ.className = 'ssHead';
        var hLeft = document.createElement('span');
        hLeft.textContent = state.correctedQuery
          ? ('⌨️ เดาจากคีย์บอร์ด: “' + state.correctedQuery + '”')
          : '⚡ ชื่อเพลงที่คาดเดา (แตะเลือกได้เลย)';
        headQ.appendChild(hLeft);

        if (state.loadingRemote) {
          var pulse = document.createElement('span');
          pulse.className = 'ssLoadingPill';
          pulse.textContent = 'กำลังวิเคราะห์…';
          headQ.appendChild(pulse);
        }
        frag.appendChild(headQ);
      }

      // Render suggestion rows
      for (var i = 0; i < items.length; i++) {
        (function (item, idx) {
          var row = document.createElement('div');
          row.className = 'ssRow' + (idx === activeIndex ? ' is-active' : '');
          row.setAttribute('role', 'option');
          row.setAttribute('aria-selected', idx === activeIndex ? 'true' : 'false');

          var mainBtn = document.createElement('button');
          mainBtn.type = 'button';
          mainBtn.className = 'ssItemBtn';

          var metaInfo = badgeMetaForItem(item);

          var left = document.createElement('div');
          left.className = 'ssItemLeft';

          var iconEl = document.createElement('span');
          iconEl.className = 'ssIcon';
          iconEl.textContent = metaInfo.icon;

          var textWrap = document.createElement('div');
          textWrap.className = 'ssTextWrap';

          var titleEl = document.createElement('div');
          titleEl.className = 'ssTitle';
          appendHighlightedText(titleEl, item.title, highlightTerm);
          textWrap.appendChild(titleEl);

          if (item.artist) {
            var artistEl = document.createElement('div');
            artistEl.className = 'ssArtist';
            appendHighlightedText(artistEl, item.artist, highlightTerm);
            textWrap.appendChild(artistEl);
          }

          left.append(iconEl, textWrap);

          var right = document.createElement('div');
          right.className = 'ssItemRight';

          if (item.key) {
            var keyBadge = document.createElement('span');
            keyBadge.className = 'ssKeyBadge';
            keyBadge.textContent = item.key;
            right.appendChild(keyBadge);
          }

          var srcBadge = document.createElement('span');
          srcBadge.className = metaInfo.cls;
          srcBadge.textContent = metaInfo.label;
          right.appendChild(srcBadge);

          mainBtn.append(left, right);
          mainBtn.onclick = function (ev) {
            ev.preventDefault();
            ev.stopPropagation();
            hide();
            onSelect(item);
          };

          row.appendChild(mainBtn);

          // History delete button or Fill-in-input button
          if (item.source === 'history' && onDeleteHistory) {
            var delBtn = document.createElement('button');
            delBtn.type = 'button';
            delBtn.className = 'ssAuxBtn ssDelBtn';
            delBtn.title = 'ลบประวัตินี้';
            delBtn.setAttribute('aria-label', 'ลบประวัตินี้');
            delBtn.textContent = '✕';
            delBtn.onclick = function (ev) {
              ev.preventDefault();
              ev.stopPropagation();
              onDeleteHistory(item.title);
              service.refreshLocalIndex();
              triggerSuggest(inputEl.value);
            };
            row.appendChild(delBtn);
          } else if (item.source !== 'book' && item.source !== 'history' && onFill) {
            var fillBtn = document.createElement('button');
            fillBtn.type = 'button';
            fillBtn.className = 'ssAuxBtn ssFillBtn';
            fillBtn.title = 'เติมชื่อเพลงนี้ลงช่องค้นหา';
            fillBtn.setAttribute('aria-label', 'เติมคำค้นหา');
            fillBtn.textContent = '↖';
            fillBtn.onclick = function (ev) {
              ev.preventDefault();
              ev.stopPropagation();
              var filled = buildFillQuery(item);
              inputEl.value = filled;
              inputEl.focus();
              onFill(filled, item);
              triggerSuggest(filled);
            };
            row.appendChild(fillBtn);
          }

          frag.appendChild(row);
        })(items[i], i);
      }

      if (!items.length && state.loadingRemote) {
        var emptyLoad = document.createElement('div');
        emptyLoad.className = 'ssLoadingEmpty';
        emptyLoad.textContent = '🔍 กำลังคาดเดาชื่อเพลงจากฐานข้อมูลและออนไลน์…';
        frag.appendChild(emptyLoad);
      }

      dropdownEl.replaceChildren(frag);
      open();
    }

    function triggerSuggest(val) {
      session.request(val, { limit: limit, disableOnline: disableOnline }, renderState);
    }

    // Event Handlers
    function onFocus() {
      triggerSuggest(inputEl.value);
    }

    function onInput() {
      triggerSuggest(inputEl.value);
    }

    function onKeyDown(ev) {
      if (!isOpen || !currentItems.length) return;
      if (ev.key === 'ArrowDown') {
        ev.preventDefault();
        activeIndex = (activeIndex + 1) % currentItems.length;
        updateActiveVisual();
      } else if (ev.key === 'ArrowUp') {
        ev.preventDefault();
        activeIndex = activeIndex <= 0 ? (currentItems.length - 1) : (activeIndex - 1);
        updateActiveVisual();
      } else if (ev.key === 'Enter' && activeIndex >= 0 && currentItems[activeIndex]) {
        ev.preventDefault();
        ev.stopPropagation();
        var picked = currentItems[activeIndex];
        hide();
        onSelect(picked);
      } else if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        hide();
      }
    }

    // Prevent input blur before click registers on mobile & desktop
    function onDropdownPointerDown(ev) {
      ev.preventDefault();
    }

    function onDocClick(ev) {
      if (!isOpen) return;
      var t = ev.target;
      if (t === inputEl || dropdownEl.contains(t)) return;
      if (containerEl && containerEl.contains(t) && (t.tagName === 'INPUT')) return;
      hide();
    }

    inputEl.addEventListener('focus', onFocus);
    inputEl.addEventListener('input', onInput);
    inputEl.addEventListener('keydown', onKeyDown);
    dropdownEl.addEventListener('mousedown', onDropdownPointerDown);
    document.addEventListener('click', onDocClick, true);

    return {
      refresh: function () { triggerSuggest(inputEl.value); },
      hide: hide,
      isOpen: function () { return isOpen; },
      getLastState: function () { return lastState; },
      destroy: function () {
        session.cancel();
        hide();
        inputEl.removeEventListener('focus', onFocus);
        inputEl.removeEventListener('input', onInput);
        inputEl.removeEventListener('keydown', onKeyDown);
        dropdownEl.removeEventListener('mousedown', onDropdownPointerDown);
        document.removeEventListener('click', onDocClick, true);
        if (createdDropdown && dropdownEl.parentNode) {
          dropdownEl.parentNode.removeChild(dropdownEl);
        }
      }
    };
  }

  root.MellowSongSuggestUI = {
    attach: attach,
    appendHighlightedText: appendHighlightedText
  };
})(typeof window !== 'undefined' ? window : globalThis);
