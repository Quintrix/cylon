window.normalKeys = {
    '`':'`', '1':'1', '2':'2', '3':'3', '4':'4', '5':'5', '6':'6', '7':'7', '8':'8', '9':'9', '0':'0',
    '-':'-', '=':'=', '[':'[', ']':']', '\\':'\\', ';':';', "'":"'", ',':',', '.':'.', '/':'/',
    'q':'q', 'w':'w', 'e':'e', 'r':'r', 't':'t', 'y':'y', 'u':'u', 'i':'i', 'o':'o', 'p':'p',
    'a':'a', 's':'s', 'd':'d', 'f':'f', 'g':'g', 'h':'h', 'j':'j', 'k':'k', 'l':'l',
    'z':'z', 'x':'x', 'c':'c', 'v':'v', 'b':'b', 'n':'n', 'm':'m'
};

window.shiftedKeys = {
    '`':'~', '1':'!', '2':'@', '3':'#', '4':'$', '5':'%', '6':'^', '7':'&', '8':'*', '9':'(', '0':')',
    '-':'_', '=':'+', '[':'{', ']':'}', '\\':'|', ';':':', "'":'"', ',':'<', '.':'>', '/':'?',
    'q':'Q', 'w':'W', 'e':'E', 'r':'R', 't':'T', 'y':'Y', 'u':'U', 'i':'I', 'o':'O', 'p':'P',
    'a':'A', 's':'S', 'd':'D', 'f':'F', 'g':'G', 'h':'H', 'j':'J', 'k':'K', 'l':'L',
    'z':'Z', 'x':'X', 'c':'C', 'v':'V', 'b':'B', 'n':'N', 'm':'M'
};

function keyboard() {
    document.getElementById('kb-line1').addEventListener('click', function(e) { handleLineClick(e, 0); });
    document.getElementById('kb-line2').addEventListener('click', function(e) { handleLineClick(e, 1); });

    window.modState = { shift: new Set(), ctrl: new Set(), alt: new Set() };
    window.shift = 0; window.ctrl = 0; window.alt = 0; window.caps = false;
    window.fnMode = false;
    window.allKeys = [];

    var layoutOverride = null; // null = auto, 'portrait', or 'landscape'
    var currentIsPortrait = null;

    var stickyMod = { shift: false, ctrl: false, alt: false };
    var modHold = { shift: null, ctrl: null, alt: null };
    var lastModTapUp = { shift: 0, ctrl: 0, alt: 0 };
    var DOUBLE_TAP_MS = 350;

    function spacerDef(flex) {
        return {id: '_sp_' + Math.random().toString(36).slice(2), label: '', flex: flex, isSpacer: true};
    }

    function setModifier(type, id, on) {
        if (on) window.modState[type].add(id); else window.modState[type].delete(id);
        window[type] = window.modState[type].size > 0 ? 1 : 0;
    }

    function modTypeForKey(id) {
        if (id === 'lshift' || id === 'rshift') return 'shift';
        if (id === 'lctrl'  || id === 'rctrl')  return 'ctrl';
        if (id === 'lalt'   || id === 'ralt')   return 'alt';
        return null;
    }

    function modIdsForType(type) {
        if (type === 'shift') return ['lshift', 'rshift'];
        if (type === 'ctrl')  return ['lctrl', 'rctrl'];
        if (type === 'alt')   return ['lalt', 'ralt'];
        return [];
    }

    function syncStickyVisuals() {
        ['shift', 'ctrl', 'alt'].forEach(function(type) {
            modIdsForType(type).forEach(function(id) {
                var el = document.getElementById('kb-' + id);
                if (el) el.classList.toggle('locked', stickyMod[type]);
            });
        });
        var capsEl = document.getElementById('kb-caps');
        if (capsEl) capsEl.classList.toggle('locked', !!window.caps);
        var fnEl = document.getElementById('kb-fn');
        if (fnEl) fnEl.classList.toggle('locked', !!window.fnMode);
    }

    function isLetterKey(lookup) {
        return /^[a-z]$/.test(lookup);
    }

    function computeActiveChar(def) {
        var lookup = def.label.toLowerCase();
        var normal = (window.normalKeys && window.normalKeys[lookup]) || def.label;
        var shifted = (window.shiftedKeys && window.shiftedKeys[lookup]) || def.label;
        var shiftOn = !!window.shift;
        var capsOn = !!window.caps;

        if (isLetterKey(lookup)) {
            return (capsOn !== shiftOn) ? shifted : normal;
        }
        return shiftOn ? shifted : normal;
    }

    function pressDown(e, key, btn) {
        e.preventDefault();
        if (key.isSpacer) return;
        btn.classList.add('active');

        var modType = modTypeForKey(key.id);
        if (modType) {
            var now = Date.now();
            if (stickyMod[modType]) {
                // Single tap while sticky -> unlock
                stickyMod[modType] = false;
                setModifier(modType, 'sticky-' + modType, false);
                modHold[modType] = { time: now, usedOther: false, skipTapRecord: true, id: key.id };
                lastModTapUp[modType] = 0;
                syncStickyVisuals();
                updateKeyLabels();
                return;
            }
            if (lastModTapUp[modType] && (now - lastModTapUp[modType]) <= DOUBLE_TAP_MS) {
                // Double-tap -> lock sticky
                stickyMod[modType] = true;
                setModifier(modType, 'sticky-' + modType, true);
                modHold[modType] = { time: now, usedOther: false, skipTapRecord: true, id: key.id };
                lastModTapUp[modType] = 0;
                syncStickyVisuals();
                updateKeyLabels();
                return;
            }
            // Normal hold start
            setModifier(modType, key.id, true);
            modHold[modType] = { time: now, usedOther: false, skipTapRecord: false, id: key.id };
            updateKeyLabels();
            return;
        }

        // Non-modifier pressed: mark any held modifiers as used so release won't count as a tap
        ['shift', 'ctrl', 'alt'].forEach(function(m) {
            if (modHold[m]) modHold[m].usedOther = true;
            lastModTapUp[m] = 0;
        });

        if (key.id === 'caps') {
            window.caps = !window.caps;
            syncStickyVisuals();
            updateKeyLabels();
        } else if (key.id === 'fn') {
            window.fnMode = !window.fnMode;
            buildKeyboardGrid(true);
        } else {
            var charToType;
            if (key.id === 'space') charToType = ' ';
            else if (key.noType) charToType = null;
            else if (key.dual) charToType = computeActiveChar(key);
            else charToType = btn.textContent;
            if (window.press) window.press({keyCode: key.keyCode, id: key.id, char: charToType});
        }
    }

    function pressUp(e, key, btn) {
        e.preventDefault();
        if (key.isSpacer) return;
        btn.classList.remove('active');

        var modType = modTypeForKey(key.id);
        if (modType) {
            setModifier(modType, key.id, false);
            var info = modHold[modType];
            modHold[modType] = null;
            if (info && !info.usedOther && !info.skipTapRecord && (Date.now() - info.time) <= DOUBLE_TAP_MS) {
                lastModTapUp[modType] = Date.now();
            } else if (info && info.usedOther) {
                lastModTapUp[modType] = 0;
            }
            syncStickyVisuals();
            updateKeyLabels();
        }
    }

    function makeKeyEl(def) {
        if (def.isSpacer) {
            var spacer = document.createElement('div');
            spacer.style.flex = def.flex;
            spacer.style.visibility = 'hidden';
            return spacer;
        }

        var btn = document.createElement('div');
        btn.className = 'kb-key' + (def.extraClass ? ' ' + def.extraClass : '') + (def.dual ? ' kb-key-dual' : '');
        btn.id = 'kb-' + def.id;
        btn.style.flex = def.flex || 1;
        btn.textContent = def.label;

        btn.addEventListener('touchstart', function(e) { pressDown(e, def, btn); }, {passive: false});
        btn.addEventListener('touchend', function(e) { pressUp(e, def, btn); }, {passive: false});
        btn.addEventListener('touchcancel', function(e) { pressUp(e, def, btn); }, {passive: false});
        btn.addEventListener('mousedown', function(e) { pressDown(e, def, btn); });
        btn.addEventListener('mouseup', function(e) { pressUp(e, def, btn); });
        btn.addEventListener('mouseleave', function(e) { if (btn.classList.contains('active')) pressUp(e, def, btn); });

        window.allKeys.push(def);
        return btn;
    }

    function appendRow(container, rowDefs, rowClass) {
        var rowDiv = document.createElement('div');
        rowDiv.className = rowClass || 'kb-row';
        rowDefs.forEach(function(def) { rowDiv.appendChild(makeKeyEl(def)); });
        container.appendChild(rowDiv);
    }

    function buildLandscapeGrid(grid) {
        var colsWrap = document.createElement('div');
        colsWrap.className = 'kb-cols-wrap';

        var main = document.createElement('div');
        main.className = 'kb-col kb-main-block';

        var fnRow = document.createElement('div');
        fnRow.className = 'kb-row kb-fn-row';
        fnRow.appendChild(makeKeyEl({id: "esc", label: "Esc", keyCode: 27, flex: 5, noType: true}));

        for (var i = 1; i <= 12; i++) {
            if (i === 5 || i === 9) fnRow.appendChild(makeKeyEl(spacerDef(0.6)));
            var fGrp = document.createElement('div'); fGrp.className = 'kb-row'; fGrp.style.flex = '4';
            fGrp.appendChild(makeKeyEl({id: 'f'+i, label: 'F'+i, keyCode: 111+i, flex: 1, noType: true, extraClass: 'kb-fn-key'}));
            fnRow.appendChild(fGrp);
        }
        main.appendChild(fnRow);

        var mainRows = [
            [ {id:"backtick", label:"`", keyCode:192, flex: 1.5, dual: true}, {id:"n1", label:"1", keyCode:49, flex: 1, dual: true}, {id:"n2", label:"2", keyCode:50, flex: 1, dual: true}, {id:"n3", label:"3", keyCode:51, flex: 1, dual: true}, {id:"n4", label:"4", keyCode:52, flex: 1, dual: true}, {id:"n5", label:"5", keyCode:53, flex: 1, dual: true}, {id:"n6", label:"6", keyCode:54, flex: 1, dual: true}, {id:"n7", label:"7", keyCode:55, flex: 1, dual: true}, {id:"n8", label:"8", keyCode:56, flex: 1, dual: true}, {id:"n9", label:"9", keyCode:57, flex: 1, dual: true}, {id:"n0", label:"0", keyCode:48, flex: 1, dual: true}, {id:"dash", label:"-", keyCode:173, flex: 1, dual: true}, {id:"equal", label:"=", keyCode:61, flex: 1, dual: true}, {id:"back", label:"Back", keyCode:8, flex: 2, noType: true} ],
            [ {id:"tab", label:"Tab", keyCode:9, flex: 1.5, noType: true}, {id:"q", label:"q", keyCode:81, flex: 1, dual: true}, {id:"w", label:"w", keyCode:87, flex: 1, dual: true}, {id:"e", label:"e", keyCode:69, flex: 1, dual: true}, {id:"r", label:"r", keyCode:82, flex: 1, dual: true}, {id:"t", label:"t", keyCode:84, flex: 1, dual: true}, {id:"y", label:"y", keyCode:89, flex: 1, dual: true}, {id:"u", label:"u", keyCode:85, flex: 1, dual: true}, {id:"i", label:"i", keyCode:73, flex: 1, dual: true}, {id:"o", label:"o", keyCode:79, flex: 1, dual: true}, {id:"p", label:"p", keyCode:80, flex: 1, dual: true}, {id:"open", label:"[", keyCode:219, flex: 1, dual: true}, {id:"close", label:"]", keyCode:221, flex: 1, dual: true}, {id:"backslash", label:"\\", keyCode:220, flex: 1.5, dual: true} ],
            [ {id:"caps", label:"Caps", keyCode:20, flex: 1.8, noType: true}, {id:"a", label:"a", keyCode:65, flex: 1, dual: true}, {id:"s", label:"s", keyCode:83, flex: 1, dual: true}, {id:"d", label:"d", keyCode:68, flex: 1, dual: true}, {id:"f", label:"f", keyCode:70, flex: 1, dual: true}, {id:"g", label:"g", keyCode:71, flex: 1, dual: true}, {id:"h", label:"h", keyCode:72, flex: 1, dual: true}, {id:"j", label:"j", keyCode:74, flex: 1, dual: true}, {id:"k", label:"k", keyCode:75, flex: 1, dual: true}, {id:"l", label:"l", keyCode:76, flex: 1, dual: true}, {id:"colon", label:";", keyCode:59, flex: 1, dual: true}, {id:"quote", label:"'", keyCode:222, flex: 1, dual: true}, {id:"enter", label:"Enter", keyCode:13, flex: 2.2, noType: true} ],
            [ {id:"lshift", label:"Shift", keyCode:16, flex: 2.3, noType: true}, {id:"z", label:"z", keyCode:90, flex: 1, dual: true}, {id:"x", label:"x", keyCode:88, flex: 1, dual: true}, {id:"c", label:"c", keyCode:67, flex: 1, dual: true}, {id:"v", label:"v", keyCode:86, flex: 1, dual: true}, {id:"b", label:"b", keyCode:66, flex: 1, dual: true}, {id:"n", label:"n", keyCode:78, flex: 1, dual: true}, {id:"m", label:"m", keyCode:77, flex: 1, dual: true}, {id:"comma", label:",", keyCode:188, flex: 1, dual: true}, {id:"dot", label:".", keyCode:190, flex: 1, dual: true}, {id:"slash", label:"/", keyCode:191, flex: 1, dual: true}, {id:"rshift", label:"Shift", keyCode:16, flex: 2.3, noType: true} ],
            [ {id:"lctrl", label:"Ctrl", keyCode:17, flex: 1.3, noType: true}, {id:"lalt", label:"Alt", keyCode:18, flex: 1.3, noType: true}, {id:"space", label:"Space", keyCode:32, flex: 6}, {id:"ralt", label:"Alt", keyCode:18, flex: 1.3, noType: true}, {id:"rctrl", label:"Ctrl", keyCode:17, flex: 1.3, noType: true} ]
        ];
        mainRows.forEach(function(r) { appendRow(main, r); });
        colsWrap.appendChild(main);

        var nav = document.createElement('div');
        nav.className = 'kb-col kb-nav-block';

        var sidePanel = document.createElement('div');
        sidePanel.id = 'kb-side-panel';
        sidePanel.className = 'kb-row kb-side-panel';
        nav.appendChild(sidePanel);

        var navRows = [
            [ {id:"ins", label:"Ins", keyCode:45, flex:1, noType:true, extraClass:"kb-nav-key"}, {id:"home", label:"Home", keyCode:36, flex:1, noType:true, extraClass:"kb-nav-key"}, {id:"pgup", label:"PgUp", keyCode:33, flex:1, noType:true, extraClass:"kb-nav-key"} ],
            [ {id:"del", label:"Del", keyCode:46, flex:1, noType:true, extraClass:"kb-nav-key"}, {id:"end", label:"End", keyCode:35, flex:1, noType:true, extraClass:"kb-nav-key"}, {id:"pgdn", label:"PgDn", keyCode:34, flex:1, noType:true, extraClass:"kb-nav-key"} ],
            [ spacerDef(1) ],
            [ spacerDef(1), {id:"up", label:"▲", keyCode:38, flex:1, noType:true, extraClass:"kb-nav-key"}, spacerDef(1) ],
            [ {id:"left", label:"◀", keyCode:37, flex:1, noType:true, extraClass:"kb-nav-key"}, {id:"down", label:"▼", keyCode:40, flex:1, noType:true, extraClass:"kb-nav-key"}, {id:"right", label:"▶", keyCode:39, flex:1, noType:true, extraClass:"kb-nav-key"} ]
        ];
        navRows.forEach(function(r) { appendRow(nav, r); });
        colsWrap.appendChild(nav);

        grid.appendChild(colsWrap);
    }

    function buildPortraitGrid(grid) {
        var row0 = [
            {id:"esc",  label:"Esc",  keyCode:27, flex:1, noType:true, extraClass:"kb-mod-key"},
            {id:"tab",  label:"Tab",  keyCode:9,  flex:1, noType:true, extraClass:"kb-mod-key"},
            {id:"ins",  label:"Ins",  keyCode:45, flex:1, noType:true, extraClass:"kb-nav-key"},
            {id:"del",  label:"Del",  keyCode:46, flex:1, noType:true, extraClass:"kb-nav-key"},
            {id:"home", label:"Home", keyCode:36, flex:1, noType:true, extraClass:"kb-nav-key"},
            {id:"end",  label:"End",  keyCode:35, flex:1, noType:true, extraClass:"kb-nav-key"},
            window.fnMode
                ? {id:"f11", label:"F11", keyCode:122, flex:1, noType:true, extraClass:"kb-fn-key"}
                : {id:"pgup", label:"PgUp", keyCode:33, flex:1, noType:true, extraClass:"kb-nav-key"},
            window.fnMode
                ? {id:"f12", label:"F12", keyCode:123, flex:1, noType:true, extraClass:"kb-fn-key"}
                : {id:"pgdn", label:"PgDn", keyCode:34, flex:1, noType:true, extraClass:"kb-nav-key"},
            {id:"caps", label:"Caps", keyCode:20, flex:1, noType:true, extraClass:"kb-mod-key"},
            {id:"fn",   label:"Fn",   keyCode:0,  flex:1, noType:true, extraClass:"kb-mod-key"}
        ];

        var row1 = window.fnMode
            ? [
                {id:"f1",  label:"F1",  keyCode:112, flex:1, noType:true, extraClass:"kb-fn-key"},
                {id:"f2",  label:"F2",  keyCode:113, flex:1, noType:true, extraClass:"kb-fn-key"},
                {id:"f3",  label:"F3",  keyCode:114, flex:1, noType:true, extraClass:"kb-fn-key"},
                {id:"f4",  label:"F4",  keyCode:115, flex:1, noType:true, extraClass:"kb-fn-key"},
                {id:"f5",  label:"F5",  keyCode:116, flex:1, noType:true, extraClass:"kb-fn-key"},
                {id:"f6",  label:"F6",  keyCode:117, flex:1, noType:true, extraClass:"kb-fn-key"},
                {id:"f7",  label:"F7",  keyCode:118, flex:1, noType:true, extraClass:"kb-fn-key"},
                {id:"f8",  label:"F8",  keyCode:119, flex:1, noType:true, extraClass:"kb-fn-key"},
                {id:"f9",  label:"F9",  keyCode:120, flex:1, noType:true, extraClass:"kb-fn-key"},
                {id:"f10", label:"F10", keyCode:121, flex:1, noType:true, extraClass:"kb-fn-key"}
              ]
            : [
                {id:"n1", label:"1", keyCode:49, flex:1, dual:true},
                {id:"n2", label:"2", keyCode:50, flex:1, dual:true},
                {id:"n3", label:"3", keyCode:51, flex:1, dual:true},
                {id:"n4", label:"4", keyCode:52, flex:1, dual:true},
                {id:"n5", label:"5", keyCode:53, flex:1, dual:true},
                {id:"n6", label:"6", keyCode:54, flex:1, dual:true},
                {id:"n7", label:"7", keyCode:55, flex:1, dual:true},
                {id:"n8", label:"8", keyCode:56, flex:1, dual:true},
                {id:"n9", label:"9", keyCode:57, flex:1, dual:true},
                {id:"n0", label:"0", keyCode:48, flex:1, dual:true}
              ];

        var portraitRows = [
            row0,
            row1,
            [ {id:"q", label:"q", keyCode:81, flex:1, dual:true}, {id:"w", label:"w", keyCode:87, flex:1, dual:true}, {id:"e", label:"e", keyCode:69, flex:1, dual:true}, {id:"r", label:"r", keyCode:82, flex:1, dual:true}, {id:"t", label:"t", keyCode:84, flex:1, dual:true}, {id:"y", label:"y", keyCode:89, flex:1, dual:true}, {id:"u", label:"u", keyCode:85, flex:1, dual:true}, {id:"i", label:"i", keyCode:73, flex:1, dual:true}, {id:"o", label:"o", keyCode:79, flex:1, dual:true}, {id:"p", label:"p", keyCode:80, flex:1, dual:true} ],
            [ {id:"a", label:"a", keyCode:65, flex:1, dual:true}, {id:"s", label:"s", keyCode:83, flex:1, dual:true}, {id:"d", label:"d", keyCode:68, flex:1, dual:true}, {id:"f", label:"f", keyCode:70, flex:1, dual:true}, {id:"g", label:"g", keyCode:71, flex:1, dual:true}, {id:"h", label:"h", keyCode:72, flex:1, dual:true}, {id:"j", label:"j", keyCode:74, flex:1, dual:true}, {id:"k", label:"k", keyCode:75, flex:1, dual:true}, {id:"l", label:"l", keyCode:76, flex:1, dual:true}, {id:"quote", label:"'", keyCode:222, flex:1, dual:true} ],
            [ {id:"lshift", label:"Shift", keyCode:16, flex:1.5, noType:true, extraClass:"kb-mod-key"}, {id:"z", label:"z", keyCode:90, flex:1, dual:true}, {id:"x", label:"x", keyCode:88, flex:1, dual:true}, {id:"c", label:"c", keyCode:67, flex:1, dual:true}, {id:"v", label:"v", keyCode:86, flex:1, dual:true}, {id:"b", label:"b", keyCode:66, flex:1, dual:true}, {id:"n", label:"n", keyCode:78, flex:1, dual:true}, {id:"m", label:"m", keyCode:77, flex:1, dual:true}, {id:"back", label:"Back", keyCode:8, flex:1.5, noType:true, extraClass:"kb-mod-key"} ],
            [ {id:"backtick", label:"`", keyCode:192, flex:1, dual:true}, {id:"dash", label:"-", keyCode:173, flex:1, dual:true}, {id:"equal", label:"=", keyCode:61, flex:1, dual:true}, {id:"open", label:"[", keyCode:219, flex:1, dual:true}, {id:"close", label:"]", keyCode:221, flex:1, dual:true}, {id:"backslash", label:"\\", keyCode:220, flex:1, dual:true}, {id:"colon", label:";", keyCode:59, flex:1, dual:true}, {id:"comma", label:",", keyCode:188, flex:1, dual:true}, {id:"dot", label:".", keyCode:190, flex:1, dual:true}, {id:"slash", label:"/", keyCode:191, flex:1, dual:true} ],
            [ {id:"lctrl", label:"Ctrl", keyCode:17, flex:1.05, noType:true, extraClass:"kb-mod-key"}, {id:"lalt", label:"Alt", keyCode:18, flex:1.05, noType:true, extraClass:"kb-mod-key"}, {id:"space", label:"Space", keyCode:32, flex:2.8, extraClass:"kb-mod-key"}, {id:"left", label:"◀", keyCode:37, flex:0.95, noType:true, extraClass:"kb-nav-key"}, {id:"up", label:"▲", keyCode:38, flex:0.95, noType:true, extraClass:"kb-nav-key"}, {id:"down", label:"▼", keyCode:40, flex:0.95, noType:true, extraClass:"kb-nav-key"}, {id:"right", label:"▶", keyCode:39, flex:0.95, noType:true, extraClass:"kb-nav-key"}, {id:"enter", label:"Enter", keyCode:13, flex:1.3, noType:true, extraClass:"kb-mod-key"} ]
        ];
        portraitRows.forEach(function(r) { appendRow(grid, r); });
    }

    function detectPortrait() {
        if (layoutOverride === 'portrait') return true;
        if (layoutOverride === 'landscape') return false;
        return window.innerWidth < window.innerHeight;
    }

    function updateKeyLabels() {
        window.allKeys.forEach(function(key) {
            var el = document.getElementById('kb-' + key.id);
            if (!el) return;
            if (key.dual) {
                var lookup = key.label.toLowerCase();
                var normal = (window.normalKeys && window.normalKeys[lookup]) || key.label;
                var shifted = (window.shiftedKeys && window.shiftedKeys[lookup]) || key.label;
                var active = computeActiveChar(key);
                el.textContent = active;
                el.classList.toggle('active-shift', active === shifted && shifted !== normal);
            }
        });
    }

    function buildKeyboardGrid(force) {
        var grid = document.getElementById('kb-grid');
        if (!grid) return;
        var isPortrait = detectPortrait();
        if (!force && isPortrait === currentIsPortrait) return;

        currentIsPortrait = isPortrait;
        document.body.classList.toggle('kb-portrait', isPortrait);
        grid.innerHTML = '';
        window.allKeys = [];

        if (isPortrait) buildPortraitGrid(grid);
        else buildLandscapeGrid(grid);

        syncStickyVisuals();
        updateKeyLabels();
    }

    buildKeyboardGrid(true);
    window.addEventListener('resize', function() { buildKeyboardGrid(false); });

    window.setKeyboardLayoutMode = function(mode) {
        layoutOverride = (mode === 'portrait' || mode === 'landscape') ? mode : null;
        buildKeyboardGrid(true);
        if (window.fitScreenToGrid) setTimeout(window.fitScreenToGrid, 50);
    };

    // Safe no-op stubs so cylon.htm & cylon-command.js continue to work cleanly
    window.setKeyboardKeycaps = function() {};
    window.switchKeyboardContext = function() {};
    window.updateKeyLabels = updateKeyLabels;
    
    window.setKeyVisual = function(id, cls, on) {
        var el = document.getElementById('kb-' + id);
        if (!el) return;
        if (on) el.classList.add(cls); else el.classList.remove(cls);
    };

    window.showFullKeyboard = function(force) {
        // Abort auto-popup if user disabled virtual keys (unless explicitly forced)
        if (window.CylonVirtualKeyboardEnabled === false && force !== true) return;
        
        if (window.updatePrompt) window.updatePrompt(); // Use the global function
        document.getElementById('kb-overlay').classList.add('is-open');
        document.body.classList.add('kb-open');
        if (window.fitScreenToGrid) setTimeout(window.fitScreenToGrid, 50); // Inform OS Grid Wrapper
    };

    window.hideFullKeyboard = function(force) {
        // check if we are locking the keyboard for Krystals hosting
        if (!force && window.CylonKrystals && window.CylonKrystals.hosted) {
            let isHostingKb = Object.values(window.CylonKrystals.hosted).some(k => k.device === 'keyboard');
            if (isHostingKb) return; // Keyboard is locked on screen!
        }
        document.getElementById('kb-overlay').classList.remove('is-open');
        document.body.classList.remove('kb-open');
        window.resetPan();
        if (window.fitScreenToGrid) setTimeout(window.fitScreenToGrid, 50); // Inform OS Grid Wrapper
    };
    
    // --- KEYBOARD-AVOIDANCE PANNING ---------------------------------------
    // Given a focused field's rect (in ITS OWN iframe's viewport coordinates,
    // as reported by cylon-sdk.js), work out whether it's covered by the
    // on-screen keyboard and, if so, how far to pan the whole app layer up
    // to clear it. This is deliberately ignorant of what's inside the app -
    // no scrollIntoView, no assumptions about scroll containers - so it works
    // the same for every page regardless of its internal layout.

    var kbHeightPxCache = null, barHeightPxCache = null;

    function cssVarPx(name) {
        var probe = document.createElement('div');
        probe.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none;width:0;height:var(' + name + ');';
        document.body.appendChild(probe);
        var px = probe.getBoundingClientRect().height;
        probe.remove();
        return px;
    }

    function getKbHeightPx() {
        if (kbHeightPxCache == null) kbHeightPxCache = cssVarPx('--kb-height');
        return kbHeightPxCache;
    }
    function getBarHeightPx() {
        if (barHeightPxCache == null) barHeightPxCache = cssVarPx('--bar-height');
        return barHeightPxCache;
    }
    // --kb-height is in vh, so it changes with viewport size/orientation.
    window.addEventListener('resize', function() {
        kbHeightPxCache = null;
        barHeightPxCache = null;
    });

    // frameRect: the on-screen document coordinates of the iframe that holds
    // the app the rect came from (i.e. #browser-layer-container's box with
    // --kb-pan treated as 0 - the frame's resting position before any pan).
    window.panToRect = function() {};

    window.resetPan = function() {
        document.documentElement.style.removeProperty('--kb-pan');
    };

    window.isVirtualKeyboardOpen = function() {
        return document.body.classList.contains('kb-open');
    };

    window.toggleFullKeyboard = function() {
        if (window.isVirtualKeyboardOpen()) { 
            window.hideFullKeyboard(); 
        } else { 
            window.showFullKeyboard(true); // Force keyboard open manually
        }
    };
    
    // Prompt toggles the keyboard when tapped and engages hybrid cli input
    document.getElementById('input-bar').addEventListener('click', function() {
        if (osMode === 'app') {
            window.setOSMode('app-cli');
        }
        if (!document.body.classList.contains('kb-open')) {
            window.showFullKeyboard();
        }
        window.focus(); // Explicitly pull hardware keyboard focus back to the parent OS
    });
    
    function clampCursor(pos) { return Math.max(0, Math.min(inputBuffer.length, pos)); }
    function hasSelection() { return selAnchor !== null && selAnchor !== cursorPos; }
    function selRange() { return [Math.min(selAnchor, cursorPos), Math.max(selAnchor, cursorPos)]; }

    function deleteSelection() {
        var range = selRange();
        inputBuffer = inputBuffer.slice(0, range[0]) + inputBuffer.slice(range[1]);
        cursorPos = range[0];
        selAnchor = null;
    }

    const PROXY_CHAR_FILTERS = {
        number: /^[0-9.\-+eE]$/,
        tel:    /^[0-9+\-(). *#]$/
    };

    function filterProxyText(str) {
        if (osMode !== 'app-edit' && osMode !== 'app-textarea') return str;
        const re = PROXY_CHAR_FILTERS[window.proxyInputType];
        if (!re) return str;
        return Array.from(str).filter(ch => re.test(ch)).join('');
    }

    // Expose for external copy/paste events from host OS
    window.pasteText = function(text) {
        text = filterProxyText(text);
        if (!text) return;
        if (hasSelection()) deleteSelection();

        if (window.proxyInputMaxLen !== null && typeof window.proxyInputMaxLen !== 'undefined') {
            let available = window.proxyInputMaxLen - inputBuffer.length;
            if (available <= 0) return;
            text = text.slice(0, available);
        }

        inputBuffer = inputBuffer.slice(0, cursorPos) + text + inputBuffer.slice(cursorPos);
        cursorPos += text.length;
        renderInputLine();

        if (osMode === 'app-edit' || osMode === 'app-textarea') {
            sendProxyInput('QANDY_UPDATE_INPUT');
        }
    };
    
    var taMirror = null;

    function getTextareaMirror(metrics) {
        if (!taMirror) {
            taMirror = document.createElement('div');
            taMirror.style.cssText = 'position:fixed;left:-99999px;top:-99999px;visibility:hidden;pointer-events:none;white-space:pre-wrap;word-wrap:break-word;overflow-wrap:break-word;box-sizing:border-box;border:0;';
            document.body.appendChild(taMirror);
        }
        taMirror.style.width = metrics.width + 'px';
        taMirror.style.paddingTop = metrics.paddingTop || '0px';
        taMirror.style.paddingRight = metrics.paddingRight || '0px';
        taMirror.style.paddingBottom = metrics.paddingBottom || '0px';
        taMirror.style.paddingLeft = metrics.paddingLeft || '0px';
        taMirror.style.fontFamily = metrics.fontFamily || 'monospace';
        taMirror.style.fontSize = metrics.fontSize || '16px';
        taMirror.style.fontWeight = metrics.fontWeight || 'normal';
        taMirror.style.fontStyle = metrics.fontStyle || 'normal';
        taMirror.style.lineHeight = metrics.lineHeight || 'normal';
        taMirror.style.letterSpacing = metrics.letterSpacing || 'normal';
        taMirror.style.wordSpacing = metrics.wordSpacing || 'normal';
        return taMirror;
    }

    function getVisualRowsForLine(mirror, lineStr, globalStart) {
        mirror.textContent = lineStr + '\u200B';
        var tn = mirror.firstChild;
        var range = document.createRange();
        var rows = [];
        for (var i = 0; i <= lineStr.length; i++) {
            range.setStart(tn, i);
            range.setEnd(tn, i + 1);
            var rect = range.getBoundingClientRect();
            if (!rect || (rect.width === 0 && rect.height === 0)) continue;
            var lastRow = rows.length ? rows[rows.length - 1] : null;
            if (!lastRow || Math.abs(rect.top - lastRow.top) > 2) {
                rows.push({ top: rect.top, pts: [{ idx: globalStart + i, x: rect.left }] });
            } else {
                lastRow.pts.push({ idx: globalStart + i, x: rect.left });
            }
        }
        if (rows.length === 0) {
            rows.push({ top: 0, pts: [{ idx: globalStart, x: 0 }] });
        }
        return rows;
    }

    function closestIdxInRow(row, targetX) {
        var best = row.pts[0];
        var bestDist = Math.abs(best.x - targetX);
        for (var i = 1; i < row.pts.length; i++) {
            var d = Math.abs(row.pts[i].x - targetX);
            if (d < bestDist) {
                bestDist = d;
                best = row.pts[i];
            }
        }
        return best.idx;
    }

    function moveTextareaVertical(dir, shiftHeld) {
        if (shiftHeld) { if (selAnchor === null) selAnchor = cursorPos; }
        else { selAnchor = null; }

        var text = inputBuffer;
        var curStart = text.lastIndexOf('\n', cursorPos - 1) + 1;
        var curEnd = text.indexOf('\n', cursorPos);
        if (curEnd === -1) curEnd = text.length;

        var metrics = window.proxyInputMetrics;
        if (metrics && metrics.width > 0) {
            var mirror = getTextareaMirror(metrics);
            var curRows = getVisualRowsForLine(mirror, text.slice(curStart, curEnd), curStart);
            var rowIdx = 0;
            var curX = curRows[0].pts[0].x;
            for (var r = 0; r < curRows.length; r++) {
                var found = curRows[r].pts.find(function(p) { return p.idx === cursorPos; });
                if (found) {
                    rowIdx = r;
                    curX = found.x;
                    break;
                }
            }

            if (dir < 0) {
                if (rowIdx > 0) {
                    cursorPos = closestIdxInRow(curRows[rowIdx - 1], curX);
                    return;
                }
                if (curStart > 0) {
                    var prevEnd = curStart - 1;
                    var prevStart = text.lastIndexOf('\n', prevEnd - 1) + 1;
                    var prevRows = getVisualRowsForLine(mirror, text.slice(prevStart, prevEnd), prevStart);
                    cursorPos = closestIdxInRow(prevRows[prevRows.length - 1], curX);
                    return;
                }
                return;
            } else {
                if (rowIdx < curRows.length - 1) {
                    cursorPos = closestIdxInRow(curRows[rowIdx + 1], curX);
                    return;
                }
                if (curEnd < text.length) {
                    var nextStart = curEnd + 1;
                    var nextEnd = text.indexOf('\n', nextStart);
                    if (nextEnd === -1) nextEnd = text.length;
                    var nextRows = getVisualRowsForLine(mirror, text.slice(nextStart, nextEnd), nextStart);
                    cursorPos = closestIdxInRow(nextRows[0], curX);
                    return;
                }
                return;
            }
        }

        // Fallback if no layout metrics are available (e.g. popup textarea)
        var col = cursorPos - curStart;
        if (dir < 0) {
            if (curStart === 0) return;
            var pEnd = curStart - 1;
            var pStart = text.lastIndexOf('\n', pEnd - 1) + 1;
            cursorPos = Math.min(pEnd, pStart + col);
        } else {
            if (curEnd >= text.length) return;
            var nStart = curEnd + 1;
            var nEnd = text.indexOf('\n', nStart);
            if (nEnd === -1) nEnd = text.length;
            cursorPos = Math.min(nEnd, nStart + col);
        }
    }

    function prevWordPos(text, pos) {
        if (pos <= 0) return 0;
        var i = pos;
        if (text.charAt(i - 1) === '\n') return i - 1;
        while (i > 0 && text.charAt(i - 1) !== '\n' && /\s/.test(text.charAt(i - 1))) i--;
        if (i === 0 || text.charAt(i - 1) === '\n') return i;
        if (/\w/.test(text.charAt(i - 1))) {
            while (i > 0 && /\w/.test(text.charAt(i - 1))) i--;
        } else {
            while (i > 0 && !/\w|\s/.test(text.charAt(i - 1))) i--;
        }
        return i;
    }

    function nextWordPos(text, pos) {
        var len = text.length;
        if (pos >= len) return len;
        var i = pos;
        if (text.charAt(i) === '\n') return i + 1;
        if (/\w/.test(text.charAt(i))) {
            while (i < len && /\w/.test(text.charAt(i))) i++;
        } else if (!/\s/.test(text.charAt(i))) {
            while (i < len && !/\w|\s/.test(text.charAt(i))) i++;
        }
        while (i < len && text.charAt(i) !== '\n' && /\s/.test(text.charAt(i))) i++;
        return i;
    }

    window.press = function(e) {
        var typedChar = null;
        var typedChar = null;
        var backWasMulti = false;
        
        if (e && e.toApp && osMode !== 'app' && osMode !== 'app-edit' && osMode !== 'app-textarea') {
            if (document.body.classList.contains('app-mode') && typeof window.setOSMode === 'function') {
                window.setOSMode('app');
            }
        }

        if (window.CylonPopManager && window.CylonPopManager.isMenuOpen &&
            (e.id === 'up' || e.id === 'down' || e.id === 'enter' || e.id === 'esc')) {
            if (window.CylonPopManager.handleMenuKey(e.id)) return;
        }

        var shiftHeld = (typeof e.shift !== 'undefined') ? e.shift : !!window.shift;
        var ctrlHeld  = (typeof e.ctrl  !== 'undefined') ? e.ctrl  : !!window.ctrl;

        if (e.id === 'back') {
            if (osMode === 'app') { window.sendVirtualKey('Backspace'); return; }
            if (hasSelection()) { backWasMulti = true; deleteSelection(); }
            else if (ctrlHeld && cursorPos > 0) {
                backWasMulti = true;
                var backTarget = prevWordPos(inputBuffer, cursorPos);
                inputBuffer = inputBuffer.slice(0, backTarget) + inputBuffer.slice(cursorPos);
                cursorPos = backTarget;
            } else if (cursorPos > 0) {
                inputBuffer = inputBuffer.slice(0, cursorPos - 1) + inputBuffer.slice(cursorPos);
                cursorPos--;
            }
        } else if (e.id === 'del') {
            if (osMode === 'app') { window.sendVirtualKey('Delete'); return; }
            if (hasSelection()) {
                let r = selRange();
                let selected = inputBuffer.slice(r[0], r[1]);
                clipboard = selected;

                if (shiftHeld) {
                    if (navigator.clipboard && navigator.clipboard.writeText) {
                        navigator.clipboard.writeText(selected).catch(err => console.warn("Clipboard write blocked:", err));
                    }
                }
                deleteSelection();
            } else if (ctrlHeld && cursorPos < inputBuffer.length) {
                var delTarget = nextWordPos(inputBuffer, cursorPos);
                inputBuffer = inputBuffer.slice(0, cursorPos) + inputBuffer.slice(delTarget);
            } else if (cursorPos < inputBuffer.length) {
                inputBuffer = inputBuffer.slice(0, cursorPos) + inputBuffer.slice(cursorPos + 1);
            }
        } else if (e.id === 'ins') {
            if (osMode === 'app') { window.sendVirtualKey('Insert'); return; }
            if (shiftHeld) {
                if (navigator.clipboard && navigator.clipboard.readText) {
                    navigator.clipboard.readText().then(text => {
                        if (text && window.pasteText) window.pasteText(text);
                    }).catch(err => {
                        if (clipboard && window.pasteText) window.pasteText(clipboard);
                    });
                } else if (clipboard && window.pasteText) {
                    window.pasteText(clipboard);
                }
            } else { insertMode = !insertMode; }
        } else if (e.id === 'left') {
            if (osMode === 'app') { window.sendVirtualKey('ArrowLeft'); return; }
            if (ctrlHeld) {
                if (shiftHeld) { if (selAnchor === null) selAnchor = cursorPos; }
                else { selAnchor = null; }
                cursorPos = prevWordPos(inputBuffer, cursorPos);
            } else {
                if (shiftHeld) { if (selAnchor === null) selAnchor = cursorPos; cursorPos = clampCursor(cursorPos - 1); }
                else { cursorPos = hasSelection() ? selRange()[0] : clampCursor(cursorPos - 1); selAnchor = null; }
            }
        } else if (e.id === 'right') {
            if (osMode === 'app') { window.sendVirtualKey('ArrowRight'); return; }
            if (ctrlHeld) {
                if (shiftHeld) { if (selAnchor === null) selAnchor = cursorPos; }
                else { selAnchor = null; }
                cursorPos = nextWordPos(inputBuffer, cursorPos);
            } else {
                if (shiftHeld) { if (selAnchor === null) selAnchor = cursorPos; cursorPos = clampCursor(cursorPos + 1); }
                else { cursorPos = hasSelection() ? selRange()[1] : clampCursor(cursorPos + 1); selAnchor = null; }
            }
        } else if (e.id === 'home') {
            if (osMode === 'app') { window.sendVirtualKey('Home'); return; }
            if (shiftHeld) { if (selAnchor === null) selAnchor = cursorPos; } else { selAnchor = null; }
            if (osMode === 'app-textarea' && !ctrlHeld) {
                cursorPos = inputBuffer.lastIndexOf('\n', cursorPos - 1) + 1;
            } else {
                cursorPos = 0;
            }
        } else if (e.id === 'end') {
            if (osMode === 'app') { window.sendVirtualKey('End'); return; }
            if (shiftHeld) { if (selAnchor === null) selAnchor = cursorPos; } else { selAnchor = null; }
            if (osMode === 'app-textarea' && !ctrlHeld) {
                var lineEnd = inputBuffer.indexOf('\n', cursorPos);
                cursorPos = (lineEnd === -1) ? inputBuffer.length : lineEnd;
            } else {
                cursorPos = inputBuffer.length;
            }
        } else if (e.id === 'up') {
            if (osMode === 'app') { window.sendVirtualKey('ArrowUp'); return; }
            if (osMode === 'app-edit') { return; }
            if (osMode === 'app-textarea') {
                if (ctrlHeld) {
                    if (shiftHeld) { if (selAnchor === null) selAnchor = cursorPos; } else { selAnchor = null; }
                    var curStart = inputBuffer.lastIndexOf('\n', cursorPos - 1) + 1;
                    if (cursorPos > curStart) {
                        cursorPos = curStart;
                    } else if (curStart > 0) {
                        cursorPos = inputBuffer.lastIndexOf('\n', curStart - 2) + 1;
                    }
                } else {
                    moveTextareaVertical(-1, shiftHeld);
                }
            } else {
                navigateHistory(-1);
                cursorPos = inputBuffer.length;
                selAnchor = null;
            }
        } else if (e.id === 'down') {
            if (osMode === 'app') { window.sendVirtualKey('ArrowDown'); return; }
            if (osMode === 'app-edit') { return; }
            if (osMode === 'app-textarea') {
                if (ctrlHeld) {
                    if (shiftHeld) { if (selAnchor === null) selAnchor = cursorPos; } else { selAnchor = null; }
                    var curEnd = inputBuffer.indexOf('\n', cursorPos);
                    if (curEnd === -1) curEnd = inputBuffer.length;
                    if (cursorPos < curEnd) {
                        cursorPos = curEnd;
                    } else if (curEnd < inputBuffer.length) {
                        var nextEnd = inputBuffer.indexOf('\n', curEnd + 1);
                        cursorPos = (nextEnd === -1) ? inputBuffer.length : nextEnd;
                    }
                } else {
                    moveTextareaVertical(1, shiftHeld);
                }
            } else {
                navigateHistory(1);
                cursorPos = inputBuffer.length;
                selAnchor = null;
            }
        } else if (e.id === 'pgup') {
            if (osMode === 'app') { window.sendVirtualKey('PageUp'); return; }
            if (osMode === 'app-textarea') {
                if (shiftHeld) { if (selAnchor === null) selAnchor = cursorPos; } else { selAnchor = null; }
                for (var pu = 0; pu < 8; pu++) moveTextareaVertical(-1, true);
                if (!shiftHeld) selAnchor = null;
            } else {
                return;
            }
        } else if (e.id === 'pgdn') {
            if (osMode === 'app') { window.sendVirtualKey('PageDown'); return; }
            if (osMode === 'app-textarea') {
                if (shiftHeld) { if (selAnchor === null) selAnchor = cursorPos; } else { selAnchor = null; }
                for (var pd = 0; pd < 8; pd++) moveTextareaVertical(1, true);
                if (!shiftHeld) selAnchor = null;
            } else {
                return;
            }
        } else if (e.id && /^f([1-9]|1[0-2])$/.test(e.id)) {
            if (osMode === 'app' || osMode === 'app-edit' || osMode === 'app-textarea') {
                window.sendVirtualKey(e.id.toUpperCase());
            }
            return;
        } else if (e.id === 'enter') {
            if (osMode === 'app') {
                if (window.popupActive && document.activeElement &&
                    document.activeElement.closest && document.activeElement.closest('#cylon-pop') &&
                    document.activeElement.matches('button, a[href], input[type="button"], input[type="submit"], input[type="reset"], input[type="checkbox"], input[type="radio"]')) {
                    document.activeElement.click();
                    return;
                }
                window.sendVirtualKey('Enter');
                return;
            }
            if (osMode === 'app-edit') {
                sendProxyInput('QANDY_COMMIT_INPUT', { submit: true });
                window.setOSMode('app');
                window.hideFullKeyboard();
            } else if (osMode === 'app-textarea') {
                if (hasSelection()) deleteSelection();
                if (insertMode) { inputBuffer = inputBuffer.slice(0, cursorPos) + '\n' + inputBuffer.slice(cursorPos); }
                else { inputBuffer = inputBuffer.slice(0, cursorPos) + '\n' + inputBuffer.slice(cursorPos + 1); }
                cursorPos++;
                sendProxyInput('QANDY_UPDATE_INPUT');
            } else {
                command(inputBuffer);
                inputBuffer = "";
                cursorPos = 0;
                selAnchor = null;
                if (window.updatePrompt) window.updatePrompt();

                if (osMode === 'app-cli') {
                    window.setOSMode('app');
                    var activeFrame = document.querySelector('.page-frame.active');
                    if (activeFrame) activeFrame.focus();
                }

                hideFullKeyboard();
            }
        } else if (e.id === 'tab') {
            if (typeof window.handleTabCycle === 'function') window.handleTabCycle(shiftHeld);
            else if (typeof window.toggleAppFocus === 'function') window.toggleAppFocus();
            return;
        } else if (e.id === 'esc') {
            if (osMode === 'app-textarea' || osMode === 'app-edit') {
                if (window.activeKeycapOpts && window.activeKeycapOpts.highlightF3) {
                    sendTypedToApp({ id: 'esc' });
                    return;
                }
                sendProxyInput('QANDY_COMMIT_INPUT');
                window.setOSMode('app');
                window.hideFullKeyboard();
                if (!window.popupActive) {
                    var activeFrame = document.querySelector('.page-frame.active');
                    if (activeFrame) activeFrame.focus();
                }
                return;
            }
            if (window.isVirtualKeyboardOpen && window.isVirtualKeyboardOpen()) {
                window.hideFullKeyboard();
                return;
            }

            let shield = document.getElementById('qandy-popup-shield');
            let isMenu = window.CylonPopManager && window.CylonPopManager.isMenuOpen;
            if (shield && shield.style.display !== 'none' && (window.PopForce !== 'visible' || isMenu)) {
                if (typeof window.hpop === 'function') window.hpop();
                return;
            }

            if ((osMode === 'terminal' || osMode === 'app-cli') && inputBuffer.length > 0) {
                inputBuffer = "";
                cursorPos = 0;
                selAnchor = null;
                renderInputLine();
                return;
            }

            if (osMode === 'app') { window.sendVirtualKey('Escape'); return; }

        } else if (e.char) {
            if (osMode === 'app') {
                if (e.char === ' ' && window.popupActive && document.activeElement &&
                    document.activeElement.closest && document.activeElement.closest('#cylon-pop') &&
                    document.activeElement.matches('button, a[href], input[type="button"], input[type="submit"], input[type="reset"], input[type="checkbox"], input[type="radio"]')) {
                    document.activeElement.click();
                    return;
                }
                window.sendVirtualKey(e.char);
                return;
            }
            if (ctrlHeld && !window.alt) {
                var ck = e.char.toLowerCase();
                if (ck === 'a') {
                    selAnchor = 0;
                    cursorPos = inputBuffer.length;
                } else if (ck === 'c') {
                    if (hasSelection()) {
                        var cr = selRange();
                        clipboard = inputBuffer.slice(cr[0], cr[1]);
                        if (navigator.clipboard && navigator.clipboard.writeText) {
                            navigator.clipboard.writeText(clipboard).catch(function(){});
                        }
                    }
                    return;
                } else if (ck === 'x') {
                    if (hasSelection()) {
                        var xr = selRange();
                        clipboard = inputBuffer.slice(xr[0], xr[1]);
                        if (navigator.clipboard && navigator.clipboard.writeText) {
                            navigator.clipboard.writeText(clipboard).catch(function(){});
                        }
                        deleteSelection();
                    } else {
                        return;
                    }
                } else if (ck === 'v') {
                    if (navigator.clipboard && navigator.clipboard.readText) {
                        navigator.clipboard.readText().then(function(text) {
                            if (text && window.pasteText) window.pasteText(text);
                        }).catch(function() {
                            if (clipboard && window.pasteText) window.pasteText(clipboard);
                        });
                    } else if (clipboard && window.pasteText) {
                        window.pasteText(clipboard);
                    }
                    return;
                } else {
                    return;
                }
            } else {
                const ch = filterProxyText(e.char);
                if (!ch) return;
                if (hasSelection()) deleteSelection();

                let willAddLength = insertMode || cursorPos === inputBuffer.length;
                if (window.proxyInputMaxLen !== null && typeof window.proxyInputMaxLen !== 'undefined' && willAddLength && inputBuffer.length >= window.proxyInputMaxLen) return;

                if (insertMode) { inputBuffer = inputBuffer.slice(0, cursorPos) + ch + inputBuffer.slice(cursorPos); }
                else { inputBuffer = inputBuffer.slice(0, cursorPos) + ch + inputBuffer.slice(cursorPos + 1); }
                cursorPos++;
            }
        }
        renderInputLine();

        if (osMode === 'app-edit' || osMode === 'app-textarea') {
            if (e.id !== 'enter') {
                sendProxyInput('QANDY_UPDATE_INPUT');
            }
            if (typedChar !== null) {
                sendTypedToApp({ char: typedChar });
            } else if (e.id === 'back') {
                sendTypedToApp({ id: 'back', multi: backWasMulti });
            } else if (e.id) {
                sendTypedToApp({ id: e.id });
            }
        }
    };
}
