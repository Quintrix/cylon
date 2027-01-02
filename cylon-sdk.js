/* --- QANDY POCKET COMPUTER SDK: UI & VIDEO BINDINGS --- */
(function() {
window.CylonSDK = window.CylonSDK || {};

// ========================================================================
// 0. OS TERMINAL BRIDGING
// ========================================================================
// Route native print calls to the Cylon Desktop terminal instead of browser print dialog
window.print = function(text) {
    if (window.parent && window.parent !== window) {
        window.parent.postMessage({ type: 'CYLON_PRINT', text: String(text) }, (window.location.origin && window.location.origin !== "null" ? window.location.origin : "*"));
    } else {
        console.log(text);
    }
};

// ========================================================================
// CYLON OS SYSTEM API BRIDGE
// Translates local app requests into secure Cylon OS postMessages
// ========================================================================

// 1. Popup Management (Routes to CylonPopManager in command.js)
window.pop = window.popHtm = function(html, pos) {
    if (window.parent !== window) {
        window.parent.postMessage({ type: 'CYLON_POP_HTM', html: html, position: pos }, (window.location.origin && window.location.origin !== "null" ? window.location.origin : "*"));
    }
};

window.hpop = function() {
    if (window.parent !== window) {
        window.parent.postMessage({ type: 'CYLON_POP_HIDE' }, (window.location.origin && window.location.origin !== "null" ? window.location.origin : "*"));
    }
};

window.setPopForce = function(force) {
    if (window.parent !== window) {
        window.parent.postMessage({ type: 'CYLON_POP_FORCE', force: force }, (window.location.origin && window.location.origin !== "null" ? window.location.origin : "*"));
    } else {
        window.PopForce = force;
    }
};

window.setPopAlign = function(align) {
    if (window.parent !== window) {
        window.parent.postMessage({ type: 'CYLON_POP_ALIGN', align: align }, (window.location.origin && window.location.origin !== "null" ? window.location.origin : "*"));
    } else {
        window.PopAlign = align;
    }
};

window.popWeb = function(url) {
    if (window.parent !== window) {
        window.parent.postMessage({ type: 'CYLON_POP_WEB', url: url }, (window.location.origin && window.location.origin !== "null" ? window.location.origin : "*"));
    }
};

window.hpopWeb = function() {
    if (window.parent !== window) {
        window.parent.postMessage({ type: 'CYLON_POP_WEB_HIDE' }, (window.location.origin && window.location.origin !== "null" ? window.location.origin : "*"));
    }
};

const popInputCallbacks = new Map();
let popInputSeq = 0;

window.popInput = function(config, onAction) {
    if (window.parent === window) {
        if (window.CylonPopManager && typeof window.CylonPopManager.callPopInput === 'function') {
            window.CylonPopManager.callPopInput(config, onAction);
        }
        return null;
    }
    const requestId = 'pi_' + (++popInputSeq);
    const safeConfig = Object.assign({}, config);
    const onClose = typeof safeConfig.onClose === 'function' ? safeConfig.onClose : null;
    const onChange = typeof safeConfig.onChange === 'function' ? safeConfig.onChange : null;
    delete safeConfig.onClose;
    delete safeConfig.onChange;

    if (typeof onAction === 'function' || onClose || onChange) {
        popInputCallbacks.set(requestId, {
            onAction: typeof onAction === 'function' ? onAction : null,
            onClose: onClose,
            onChange: onChange
        });
    }
    window.parent.postMessage({
        type: 'CYLON_POP_INPUT',
        requestId: requestId,
        config: safeConfig
    }, (window.location.origin && window.location.origin !== "null" ? window.location.origin : "*"));
    return requestId;
};

window.updatePopInput = function(patch) {
    if (window.parent !== window) {
        window.parent.postMessage({
            type: 'CYLON_POP_INPUT_UPDATE',
            patch: patch
        }, (window.location.origin && window.location.origin !== "null" ? window.location.origin : "*"));
    } else if (window.CylonPopManager && typeof window.CylonPopManager.updatePopInput === 'function') {
        window.CylonPopManager.updatePopInput(patch);
    }
};

window.hpopInput = function() {
    if (window.parent !== window) {
        window.parent.postMessage({
            type: 'CYLON_POP_INPUT_HIDE'
        }, (window.location.origin && window.location.origin !== "null" ? window.location.origin : "*"));
    } else if (window.CylonPopManager && typeof window.CylonPopManager.hidePopInputForContext === 'function') {
        window.CylonPopManager.hidePopInputForContext(window.CylonPopManager.activeContextKey);
    }
};

window.popClipboard = function(text, message) {
    if (window.parent !== window) {
        window.parent.postMessage({
            type: 'CYLON_POP_CLIPBOARD',
            text: String(text == null ? '' : text),
            message: message ? String(message) : ''
        }, (window.location.origin && window.location.origin !== "null" ? window.location.origin : "*"));
    } else if (window.CylonPopManager && typeof window.CylonPopManager.callPopClipboard === 'function') {
        window.CylonPopManager.callPopClipboard(text, message);
    }
};

// 3. Hardware / System Utilities
window.dosExit = function() {
    if (window.parent && typeof window.parent.showTerminal === 'function') {
        window.parent.showTerminal();
    }
};

window.sleep = function(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
};

window.beep = function(freq, dur, vol) {
    if (window.parent && typeof window.parent.beep === 'function') {
        window.parent.beep(freq, dur, vol);
    }
};

// 4. Input Routing
document.addEventListener('keydown', function(e) {
    if (e.key === 'Tab') {
        e.preventDefault();
        if (window.parent && window.parent !== window) {
            window.parent.postMessage(
                { type: 'QANDY_TAB', shift: !!e.shiftKey },
                (window.location.origin && window.location.origin !== "null" ? window.location.origin : "*")
            );
        }
        return;
    }
    if (typeof window.keydown === 'function') {
        window.keydown(e.key, e);
    }
});

(function bindFirstParentGesture() {
    if (!window.parent || window.parent === window) return;
    const events = ['pointerup', 'touchend', 'click', 'keydown'];

    function removeSelf() {
        events.forEach(evt => document.removeEventListener(evt, notifyParent, true));
    }

    function notifyParent() {
        try {
            if (window.parent._qandyFirstGestureDone) {
                removeSelf();
                return;
            }
            if (typeof window.parent._qandyFirstGesture === 'function') {
                window.parent._qandyFirstGesture();
            }
            if (window.parent._qandyFirstGestureDone) {
                removeSelf();
            }
        } catch (err) {
            removeSelf();
        }
    }

    events.forEach(evt => {
        document.addEventListener(evt, notifyParent, { capture: true, passive: true });
    });
})();

// 5. Terminal Command Execution
window.CylonCommand = async function(cmdStr) {
    let trimmed = cmdStr.trim();
    let lower = trimmed.toLowerCase();

    if (lower === 'gfx' || lower.startsWith('gfx ')) {
        if (window.CylonGFX && typeof window.CylonGFX.handleGfxCommand === 'function') {
            let argsStr = trimmed.substring(3).trim();
            let spaceIdx = argsStr.indexOf(' ');
            let gfxCmd = spaceIdx > -1 ? argsStr.substring(0, spaceIdx) : argsStr;
            let gfxData = spaceIdx > -1 ? argsStr.substring(spaceIdx + 1) : "";

            if (!gfxCmd) gfxCmd = "refresh";

            await window.CylonGFX.handleGfxCommand(gfxCmd, gfxData);
            return true;
        }
    }

    if (window.parent && typeof window.parent.injectAndExecute === 'function') {
        return await window.parent.injectAndExecute(cmdStr);
    } else {
        throw new Error("Cylon OS terminal interface not available.");
    }
};

// 6. Macro / Batch Script Execution
window.CylonScript = async function(scriptText) {
    if (typeof scriptText !== 'string') return false;

    let lines = scriptText.replace(/\\n/g, '\n').split('\n');

    for (let cmd of lines) {
        cmd = cmd.trim();
        if (cmd && !cmd.startsWith('//') && !cmd.startsWith(';')) {
            await window.CylonCommand(cmd);
        }
    }
    return true;
};

window.CylonPrefill = function(cmdStr) {
    if (window.parent && window.parent !== window) {
        window.parent.postMessage({ type: 'QANDY_PREFILL', cmd: String(cmdStr) }, (window.location.origin && window.location.origin !== "null" ? window.location.origin : "*"));
    }
};

// ========================================================================
// 1. INPUT INTERCEPTION (Extensible HTML Input & Mirrored Textarea)
// ========================================================================
const INPUT_TYPES = {
    // Text-entry types routed through Cylon's proxy keyboard/taskbar
    text:             { handler: 'proxy',  mask: false, multiline: false },
    password:         { handler: 'proxy',  mask: true,  multiline: false },
    email:            { handler: 'proxy',  mask: false, multiline: false },
    tel:              { handler: 'proxy',  mask: false, multiline: false },
    url:              { handler: 'proxy',  mask: false, multiline: false },
    search:           { handler: 'proxy',  mask: false, multiline: false },
    number:           { handler: 'proxy',  mask: false, multiline: false },

    // Date/time & specialized pickers
    date:             { handler: 'native' },
    time:             { handler: 'native' },
    'datetime-local': { handler: 'native' },
    month:            { handler: 'native' },
    week:             { handler: 'native' },
    color:            { handler: 'native' },
    range:            { handler: 'native' },

    // Selection, file & action controls
    checkbox:         { handler: 'native' },
    radio:            { handler: 'native' },
    file:             { handler: 'native' },
    submit:           { handler: 'native' },
    reset:            { handler: 'native' },
    button:           { handler: 'native' },
    image:            { handler: 'native' },
    hidden:           { handler: 'native' }
};

function getInputSpec(el) {
    if (!el || el.disabled || el.readOnly) return null;
    if (el.tagName === 'TEXTAREA') {
        return { handler: 'proxy', inputType: 'textarea', mask: false, multiline: true };
    }
    if (el.tagName === 'INPUT') {
        const type = (el.getAttribute('type') || el.type || 'text').toLowerCase();
        const cfg = INPUT_TYPES[type] || INPUT_TYPES.text;
        return {
            handler: cfg.handler,
            inputType: type,
            mask: !!cfg.mask,
            multiline: !!cfg.multiline
        };
    }
    return null;
}

const FOCUS_SELECTOR = 'input:not([type="hidden"]):not([disabled]), textarea:not([disabled]), select:not([disabled]), button:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';

let autoIdCounter = 0;
let trackedEl = null;
let resizeObs = null;
let lastFocusedEl = null;
let activeMirrorState = null;

const mirrorStates = new WeakMap();

function injectTextareaMirrorStyles() {
    if (document.getElementById('qandy-sdk-ta-styles')) return;
    const style = document.createElement('style');
    style.id = 'qandy-sdk-ta-styles';
    style.textContent = `
        @keyframes qandyTaBlink { 0%, 49% { opacity: 1; } 50%, 100% { opacity: 0; } }
        .qandy-ta-mirror {
            position: absolute;
            pointer-events: none;
            overflow: hidden;
            box-sizing: border-box;
            z-index: 0;
        }
        .qandy-ta-mirror-inner {
            box-sizing: border-box;
            white-space: pre-wrap;
            word-wrap: break-word;
            overflow-wrap: break-word;
            margin: 0;
        }
        .qandy-ta-cursor-bar {
            position: relative;
            display: inline;
        }
        .qandy-ta-cursor-bar::after {
            content: '';
            position: absolute;
            left: -1px;
            top: 0.05em;
            bottom: 0.05em;
            width: 2px;
            background-color: currentColor;
            animation: qandyTaBlink 1s infinite;
        }
        .qandy-ta-cursor-block {
            display: inline;
            animation: qandyTaBlink 1s infinite;
        }
        .qandy-ta-cursor-anchor {
            display: inline;
        }
        .qandy-ta-preview {
            outline: 1px solid currentColor;
            background-color: rgba(0, 255, 0, 0.22);
            background-color: color-mix(in srgb, currentColor 28%, transparent);
        }
    `;
    (document.head || document.documentElement).appendChild(style);
}

// Keep mirror text synced if app code assigns textarea.value programmatically while active
const taValueDesc = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value');
if (taValueDesc && taValueDesc.get && taValueDesc.set) {
    Object.defineProperty(HTMLTextAreaElement.prototype, 'value', {
        configurable: true,
        get() { return taValueDesc.get.call(this); },
        set(val) {
            taValueDesc.set.call(this, val);
            const st = mirrorStates.get(this);
            if (st && (st.active || st.previewActive)) {
                st.cursorPos = Math.min(st.cursorPos, String(val).length);
                if (st.selAnchor !== null) st.selAnchor = Math.min(st.selAnchor, String(val).length);
                renderTextareaMirror(this, st);
            }
        }
    });
}

function getOrCreateMirrorState(ta) {
    let st = mirrorStates.get(ta);
    if (!st) {
        const mirror = document.createElement('div');
        mirror.className = 'qandy-ta-mirror';
        mirror.style.display = 'none';

        const mirrorInner = document.createElement('div');
        mirrorInner.className = 'qandy-ta-mirror-inner';
        mirror.appendChild(mirrorInner);

        st = {
            ta,
            mirror,
            mirrorInner,
            active: false,
            previewActive: false,
            overlayShown: false,
            cursorPos: ta.value.length,
            selAnchor: null,
            insertMode: true,
            previewStart: null,
            previewEnd: null,
            savedInline: null,
            origComputed: null,
            scrollBound: false
        };
        mirrorStates.set(ta, st);
    }
    return st;
}

function syncMirrorGeometry(ta, st) {
    if (!st || (!st.active && !st.previewActive) || !ta.isConnected) return;

    const cs = getComputedStyle(ta);
    const parent = ta.parentElement;
    if (parent && getComputedStyle(parent).position === 'static') {
        parent.style.position = 'relative';
    }
    if (st.mirror.parentNode !== parent) {
        parent.insertBefore(st.mirror, ta);
    }

    const m = st.mirror;
    const inner = st.mirrorInner;

    m.style.left = ta.offsetLeft + 'px';
    m.style.top = ta.offsetTop + 'px';
    m.style.width = ta.offsetWidth + 'px';
    m.style.height = ta.offsetHeight + 'px';
    m.style.borderStyle = 'solid';
    m.style.borderColor = 'transparent';
    m.style.borderTopWidth = cs.borderTopWidth;
    m.style.borderRightWidth = cs.borderRightWidth;
    m.style.borderBottomWidth = cs.borderBottomWidth;
    m.style.borderLeftWidth = cs.borderLeftWidth;
    m.style.borderRadius = cs.borderRadius;

    if (st.origComputed) {
        m.style.backgroundColor = st.origComputed.backgroundColor;
        m.style.backgroundImage = st.origComputed.backgroundImage;
        inner.style.color = st.origComputed.color;
    }

    inner.style.width = ta.clientWidth + 'px';
    inner.style.paddingTop = cs.paddingTop;
    inner.style.paddingRight = cs.paddingRight;
    inner.style.paddingBottom = cs.paddingBottom;
    inner.style.paddingLeft = cs.paddingLeft;
    inner.style.fontFamily = cs.fontFamily;
    inner.style.fontSize = cs.fontSize;
    inner.style.fontWeight = cs.fontWeight;
    inner.style.fontStyle = cs.fontStyle;
    inner.style.lineHeight = cs.lineHeight;
    inner.style.letterSpacing = cs.letterSpacing;
    inner.style.wordSpacing = cs.wordSpacing;
    inner.style.textAlign = cs.textAlign;
    inner.style.textIndent = cs.textIndent;
    inner.style.tabSize = cs.tabSize;

    m.scrollTop = ta.scrollTop;
    m.scrollLeft = ta.scrollLeft;
}

function showMirrorOverlay(ta, st) {
    injectTextareaMirrorStyles();
    if (!st.overlayShown) {
        const cs = getComputedStyle(ta);
        st.savedInline = {
            color: ta.style.color,
            backgroundColor: ta.style.backgroundColor,
            backgroundImage: ta.style.backgroundImage,
            caretColor: ta.style.caretColor,
            position: ta.style.position,
            zIndex: ta.style.zIndex
        };
        st.origComputed = {
            color: cs.color,
            backgroundColor: cs.backgroundColor,
            backgroundImage: cs.backgroundImage
        };

        st.overlayShown = true;
        st.mirror.style.display = 'block';

        ta.style.position = 'relative';
        ta.style.zIndex = '1';
        ta.style.backgroundColor = 'transparent';
        ta.style.backgroundImage = 'none';
        ta.style.color = 'transparent';
        ta.style.caretColor = 'transparent';

        if (!st.scrollBound) {
            ta.addEventListener('scroll', () => {
                if (st.overlayShown) {
                    st.mirror.scrollTop = ta.scrollTop;
                    st.mirror.scrollLeft = ta.scrollLeft;
                }
            });
            st.scrollBound = true;
        }
    }
    syncMirrorGeometry(ta, st);
}

function hideMirrorOverlay(ta, st) {
    if (!st.overlayShown) return;
    st.overlayShown = false;
    st.mirror.style.display = 'none';

    if (st.savedInline) {
        ta.style.color = st.savedInline.color;
        ta.style.backgroundColor = st.savedInline.backgroundColor;
        ta.style.backgroundImage = st.savedInline.backgroundImage;
        ta.style.caretColor = st.savedInline.caretColor;
        ta.style.position = st.savedInline.position;
        ta.style.zIndex = st.savedInline.zIndex;
        st.savedInline = null;
    }
}

function renderTextareaMirror(ta, st) {
    if (!st || (!st.active && !st.previewActive)) return;

    const text = ta.value || '';
    const inner = st.mirrorInner;
    inner.innerHTML = '';

    const fgColor = (st.origComputed && st.origComputed.color) || 'var(--input-fg, var(--fg-color, #0f0))';
    const bgColor = (st.origComputed && st.origComputed.backgroundColor && st.origComputed.backgroundColor !== 'rgba(0, 0, 0, 0)')
        ? st.origComputed.backgroundColor
        : 'var(--input-bg, var(--bg-color, #000))';

    const cur = Math.max(0, Math.min(text.length, st.cursorPos));
    const hasSel = st.active && (st.selAnchor !== null && st.selAnchor !== cur);
    const selStart = hasSel ? Math.min(st.selAnchor, cur) : null;
    const selEnd = hasSel ? Math.max(st.selAnchor, cur) : null;

    const hasPrev = (st.previewStart !== null && st.previewEnd !== null && st.previewEnd > st.previewStart);
    const pStart = hasPrev ? Math.max(0, Math.min(text.length, st.previewStart)) : null;
    const pEnd = hasPrev ? Math.max(0, Math.min(text.length, st.previewEnd)) : null;

    function appendPlain(str, cls, styleObj) {
        if (!str) return;
        if (!cls && !styleObj) {
            inner.appendChild(document.createTextNode(str));
            return;
        }
        const span = document.createElement('span');
        if (cls) span.className = cls;
        if (styleObj) Object.assign(span.style, styleObj);
        span.textContent = str;
        inner.appendChild(span);
    }

    function appendSegment(str, segStart) {
        if (!str) return;
        const segEnd = segStart + str.length;

        const cuts = [segStart, segEnd];
        if (hasSel) {
            if (selStart > segStart && selStart < segEnd) cuts.push(selStart);
            if (selEnd > segStart && selEnd < segEnd) cuts.push(selEnd);
        }
        if (hasPrev) {
            if (pStart > segStart && pStart < segEnd) cuts.push(pStart);
            if (pEnd > segStart && pEnd < segEnd) cuts.push(pEnd);
        }
        cuts.sort((a, b) => a - b);

        for (let i = 0; i < cuts.length - 1; i++) {
            const a = cuts[i], b = cuts[i + 1];
            if (a === b) continue;
            const sub = str.slice(a - segStart, b - segStart);
            const inSel = hasSel && a >= selStart && b <= selEnd;
            const inPrev = hasPrev && a >= pStart && b <= pEnd;

            if (inSel) {
                appendPlain(sub, 'qandy-ta-selected', { backgroundColor: fgColor, color: bgColor });
            } else if (inPrev) {
                appendPlain(sub, 'qandy-ta-preview', null);
            } else {
                appendPlain(sub, null, null);
            }
        }
    }

    if (!st.active) {
        appendSegment(text, 0);
    } else if (hasSel) {
        appendSegment(text.slice(0, cur), 0);
        const anchor = document.createElement('span');
        anchor.className = 'qandy-ta-cursor-anchor';
        anchor.setAttribute('data-qandy-synthetic', '1');
        anchor.textContent = '\u200B';
        inner.appendChild(anchor);
        appendSegment(text.slice(cur), cur);
    } else {
        appendSegment(text.slice(0, cur), 0);

        if (st.insertMode) {
            const bar = document.createElement('span');
            bar.className = 'qandy-ta-cursor-bar';
            bar.setAttribute('data-qandy-synthetic', '1');
            bar.textContent = '\u200B';
            inner.appendChild(bar);
            appendSegment(text.slice(cur), cur);
        } else {
            const atChar = text.slice(cur, cur + 1);
            const block = document.createElement('span');
            block.className = 'qandy-ta-cursor-block';
            block.style.backgroundColor = fgColor;
            block.style.color = bgColor;

            if (atChar === '' || atChar === '\n') {
                block.setAttribute('data-qandy-synthetic', '1');
                block.textContent = '\u00A0';
                inner.appendChild(block);
                appendSegment(text.slice(cur), cur);
            } else {
                block.textContent = atChar;
                inner.appendChild(block);
                appendSegment(text.slice(cur + 1), cur + 1);
            }
        }
    }

    const tail = document.createElement('span');
    tail.setAttribute('data-qandy-synthetic', '1');
    tail.textContent = '\u200B';
    inner.appendChild(tail);

    st.mirror.scrollTop = ta.scrollTop;
    st.mirror.scrollLeft = ta.scrollLeft;
}

function scrollMirrorCursorIntoView(ta, st) {
    if (!st || !st.active || !ta.isConnected) return;
    const cursorEl = st.mirrorInner.querySelector('.qandy-ta-cursor-bar, .qandy-ta-cursor-block, .qandy-ta-cursor-anchor');
    if (!cursorEl) return;

    st.mirror.scrollTop = ta.scrollTop;
    st.mirror.scrollLeft = ta.scrollLeft;

    const cs = getComputedStyle(ta);
    const padTop = parseFloat(cs.paddingTop) || 0;
    const padBottom = parseFloat(cs.paddingBottom) || 0;
    const borderTop = parseFloat(cs.borderTopWidth) || 0;

    const mRect = st.mirror.getBoundingClientRect();
    const cRect = cursorEl.getBoundingClientRect();
    if (mRect.height === 0) return;

    const lineH = parseFloat(cs.lineHeight) || (parseFloat(cs.fontSize) * 1.25) || 18;
    const curH = cRect.height > 0 ? cRect.height : lineH;
    const curTop = (cRect.top - (mRect.top + borderTop)) + st.mirror.scrollTop;
    const curBottom = curTop + Math.max(curH, lineH * 0.9);

    if (curTop < ta.scrollTop + padTop) {
        const targetTop = curTop - padTop;
        ta.scrollTop = targetTop <= 2 ? 0 : targetTop;
    } else if (curBottom > ta.scrollTop + ta.clientHeight - padBottom) {
        ta.scrollTop = Math.max(0, curBottom - ta.clientHeight + padBottom);
    }

    st.mirror.scrollTop = ta.scrollTop;
    st.mirror.scrollLeft = ta.scrollLeft;
}

function scrollMirrorPreviewIntoView(ta, st) {
    if (!st || (!st.active && !st.previewActive)) return;
    const prevEl = st.mirrorInner.querySelector('.qandy-ta-preview');
    if (!prevEl) return;
    const cs = getComputedStyle(ta);
    const padTop = parseFloat(cs.paddingTop) || 0;
    const padBottom = parseFloat(cs.paddingBottom) || 0;
    const prevTop = prevEl.offsetTop;
    const prevBottom = prevTop + (prevEl.offsetHeight || parseFloat(cs.lineHeight) || 18);
    if (prevTop < ta.scrollTop + padTop) {
        ta.scrollTop = Math.max(0, prevTop - padTop);
    } else if (prevBottom > ta.scrollTop + ta.clientHeight - padBottom) {
        ta.scrollTop = Math.max(0, prevBottom - ta.clientHeight + padBottom);
    }
    st.mirror.scrollTop = ta.scrollTop;
    st.mirror.scrollLeft = ta.scrollLeft;
}

function activateMirror(ta) {
    const st = getOrCreateMirrorState(ta);

    if (activeMirrorState && activeMirrorState !== st) {
        deactivateMirror(activeMirrorState.ta);
    }

    st.active = true;
    showMirrorOverlay(ta, st);
    activeMirrorState = st;
    renderTextareaMirror(ta, st);
    return st;
}

function deactivateMirror(ta) {
    const st = mirrorStates.get(ta);
    if (!st || !st.active) return;

    st.active = false;
    if (activeMirrorState === st) activeMirrorState = null;

    if (st.previewActive) {
        renderTextareaMirror(ta, st);
    } else {
        st.previewStart = null;
        st.previewEnd = null;
        hideMirrorOverlay(ta, st);
    }
}

function refreshMirrorColors(ta) {
    const st = mirrorStates.get(ta);
    if (!st || !st.overlayShown) return;

    const saved = st.savedInline || {
        color: '', backgroundColor: '', backgroundImage: '',
        caretColor: '', position: '', zIndex: ''
    };
    ta.style.color = saved.color;
    ta.style.backgroundColor = saved.backgroundColor;
    ta.style.backgroundImage = saved.backgroundImage;

    const cs = getComputedStyle(ta);
    st.origComputed = {
        color: cs.color,
        backgroundColor: cs.backgroundColor,
        backgroundImage: cs.backgroundImage
    };

    ta.style.backgroundColor = 'transparent';
    ta.style.backgroundImage = 'none';
    ta.style.color = 'transparent';

    syncMirrorGeometry(ta, st);
    renderTextareaMirror(ta, st);
}

function computeTextOffsetInMirror(root, targetNode, nodeOffset) {
    let total = 0;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
    let node;
    while ((node = walker.nextNode())) {
        const parentEl = node.parentElement;
        const isSynthetic = !!(parentEl && parentEl.closest('[data-qandy-synthetic="1"]'));
        if (node === targetNode) {
            return total + (isSynthetic ? 0 : Math.min(nodeOffset, node.textContent.length));
        }
        if (!isSynthetic) {
            total += node.textContent.length;
        }
    }
    return total;
}

function findClosestCharIndex(inner, text, clientX, clientY) {
    if (!text) return 0;

    const nodes = [];
    let total = 0;
    const walker = document.createTreeWalker(inner, NodeFilter.SHOW_TEXT, null);
    let n;
    while ((n = walker.nextNode())) {
        const parentEl = n.parentElement;
        if (parentEl && parentEl.closest('[data-qandy-synthetic="1"]')) continue;
        nodes.push({ node: n, start: total, len: n.textContent.length });
        total += n.textContent.length;
    }
    if (nodes.length === 0) return text.length;

    const range = document.createRange();
    const candidates = [];

    for (let ni = 0; ni < nodes.length; ni++) {
        const item = nodes[ni];
        const step = item.len > 96 ? 32 : item.len;
        for (let off = 0; off < item.len; off += step) {
            const endOff = Math.min(item.len, off + step);
            range.setStart(item.node, off);
            range.setEnd(item.node, endOff);
            const r = range.getBoundingClientRect();
            if (r.height === 0 && r.width === 0) continue;
            const dy = clientY < r.top ? (r.top - clientY) : (clientY > r.bottom ? (clientY - r.bottom) : 0);
            candidates.push({ item, off, endOff, dy });
        }
    }

    if (candidates.length === 0) return text.length;

    let minDy = Infinity;
    for (let c of candidates) {
        if (c.dy < minDy) minDy = c.dy;
    }

    let bestIdx = text.length;
    let bestScore = Infinity;

    for (let c of candidates) {
        if (c.dy > minDy + 24) continue;
        for (let i = c.off; i < c.endOff; i++) {
            const ch = c.item.node.textContent.charAt(i);
            range.setStart(c.item.node, i);
            range.setEnd(c.item.node, i + 1);
            const r = range.getBoundingClientRect();
            if (r.height === 0) continue;

            const dy = clientY < r.top ? (r.top - clientY) : (clientY > r.bottom ? (clientY - r.bottom) : 0);
            if (ch === '\n') {
                const dx = Math.abs(clientX - r.left);
                const score = dy * 10000 + dx;
                if (score < bestScore) {
                    bestScore = score;
                    bestIdx = c.item.start + i;
                }
            } else {
                const mid = (r.left + r.right) / 2;
                const idxChoice = (clientX >= mid) ? (c.item.start + i + 1) : (c.item.start + i);
                const dx = (clientX >= r.left && clientX <= r.right)
                    ? 0
                    : (clientX < r.left ? (r.left - clientX) : (clientX - r.right));
                const score = dy * 10000 + dx + (clientX >= r.left && clientX <= r.right ? 0 : 0.1);
                if (score < bestScore) {
                    bestScore = score;
                    bestIdx = idxChoice;
                }
            }
        }
    }

    const tailEl = inner.lastElementChild;
    if (tailEl && tailEl.getAttribute('data-qandy-synthetic') === '1') {
        const tr = tailEl.getBoundingClientRect();
        if (tr.height > 0) {
            const dy = clientY < tr.top ? (tr.top - clientY) : (clientY > tr.bottom ? (clientY - tr.bottom) : 0);
            const dx = Math.abs(clientX - tr.left);
            const score = dy * 10000 + dx;
            if (score < bestScore) {
                bestIdx = text.length;
            }
        }
    }

    return Math.max(0, Math.min(text.length, bestIdx));
}

function getCharIndexFromPoint(ta, st, clientX, clientY) {
    const inner = st.mirrorInner;
    const text = ta.value || '';
    if (!text) return 0;

    st.mirror.scrollTop = ta.scrollTop;
    st.mirror.scrollLeft = ta.scrollLeft;

    const prevTaPE = ta.style.pointerEvents;
    const prevMirrorPE = st.mirror.style.pointerEvents;
    ta.style.pointerEvents = 'none';
    st.mirror.style.pointerEvents = 'auto';

    let idx = null;
    try {
        let hitNode = null;
        let hitOffset = 0;

        if (document.caretPositionFromPoint) {
            const pos = document.caretPositionFromPoint(clientX, clientY);
            if (pos) {
                hitNode = pos.offsetNode;
                hitOffset = pos.offset;
            }
        } else if (document.caretRangeFromPoint) {
            const range = document.caretRangeFromPoint(clientX, clientY);
            if (range) {
                hitNode = range.startContainer;
                hitOffset = range.startOffset;
            }
        }

        if (hitNode && hitNode.nodeType === Node.TEXT_NODE && inner.contains(hitNode)) {
            const parentEl = hitNode.parentElement;
            const isSynthetic = !!(parentEl && parentEl.closest('[data-qandy-synthetic="1"]'));
            if (!isSynthetic) {
                idx = computeTextOffsetInMirror(inner, hitNode, hitOffset);
            }
        }

        if (idx === null) {
            idx = findClosestCharIndex(inner, text, clientX, clientY);
        }
    } finally {
        ta.style.pointerEvents = prevTaPE;
        st.mirror.style.pointerEvents = prevMirrorPE;
    }

    return Math.max(0, Math.min(text.length, idx));
}

function isElementVisible(el) {
    if (!el || !el.isConnected) return false;
    const st = getComputedStyle(el);
    if (st.display === 'none' || st.visibility === 'hidden') return false;
    return el.getClientRects().length > 0;
}

function getFocusableElements() {
    return Array.from(document.querySelectorAll(FOCUS_SELECTOR)).filter(el => {
        if (el.readOnly && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA')) return false;
        if (el.getAttribute('tabindex') === '-1') return false;
        return isElementVisible(el);
    });
}

function rectOf(el) {
    const r = el.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom, left: r.left, right: r.right };
}

function metricsOf(el) {
    const cs = getComputedStyle(el);
    return {
        width: el.clientWidth,
        paddingTop: cs.paddingTop,
        paddingRight: cs.paddingRight,
        paddingBottom: cs.paddingBottom,
        paddingLeft: cs.paddingLeft,
        fontFamily: cs.fontFamily,
        fontSize: cs.fontSize,
        fontWeight: cs.fontWeight,
        fontStyle: cs.fontStyle,
        lineHeight: cs.lineHeight,
        letterSpacing: cs.letterSpacing,
        wordSpacing: cs.wordSpacing
    };
}

function reportRect(el) {
    if (!el || !el.isConnected) return;
    if (el.tagName === 'TEXTAREA') {
        const st = mirrorStates.get(el);
        if (st && st.active) syncMirrorGeometry(el, st);
    }
    window.parent.postMessage({
        type: 'QANDY_INPUT_RECT',
        id: el.id,
        rect: rectOf(el),
        metrics: el.tagName === 'TEXTAREA' ? metricsOf(el) : null
    }, (window.location.origin && window.location.origin !== "null" ? window.location.origin : "*"));
}

function trackElement(el) {
    if (resizeObs) resizeObs.disconnect();
    trackedEl = el;
    if (!el || typeof ResizeObserver === 'undefined') return;
    resizeObs = new ResizeObserver(() => reportRect(trackedEl));
    resizeObs.observe(el);
    resizeObs.observe(document.body);
}

function stopTracking() {
    if (resizeObs) resizeObs.disconnect();
    resizeObs = null;
    trackedEl = null;
}

function getFieldLabel(el) {
    if (el.dataset && el.dataset.label) return el.dataset.label;
    if (el.placeholder) return el.placeholder;
    if (el.title) return el.title;
    if (el.name) return el.name;
    if (el.id && !el.id.startsWith('qandy-input-auto')) return el.id;
    return el.tagName === 'TEXTAREA' ? 'TEXT' : 'INPUT';
}

function activateProxyInput(el, clientX, clientY) {
    const spec = getInputSpec(el);
    if (!spec || spec.handler !== 'proxy') return false;

    el.setAttribute('inputmode', 'none');
    if (document.activeElement && document.activeElement !== document.body) {
        document.activeElement.blur();
    }
    if (window.parent && window.parent !== window) {
        window.parent.focus();
    }
    if (!el.id) el.id = 'qandy-input-auto-' + (autoIdCounter++);

    lastFocusedEl = el;

    let maxLen = el.hasAttribute('maxlength') ? parseInt(el.getAttribute('maxlength'), 10) : null;
    if (Number.isNaN(maxLen)) maxLen = null;

    let initialCursor = (el.value || '').length;
    if (spec.multiline) {
        const st = activateMirror(el);
        if (typeof clientX === 'number' && typeof clientY === 'number') {
            initialCursor = getCharIndexFromPoint(el, st, clientX, clientY);
        }
        st.cursorPos = initialCursor;
        st.selAnchor = null;
        renderTextareaMirror(el, st);
    }

    window.parent.postMessage({
        type: 'QANDY_REQ_INPUT',
        id: el.id,
        value: el.value,
        inputType: spec.inputType,
        mask: spec.mask,
        isMultiline: spec.multiline,
        label: getFieldLabel(el),
        rect: rectOf(el),
        metrics: spec.multiline ? metricsOf(el) : null,
        maxLength: maxLen,
        cursorPos: initialCursor,
        selAnchor: null
    }, (window.location.origin && window.location.origin !== "null" ? window.location.origin : "*"));

    if (trackedEl !== el) trackElement(el);
    return true;
}

let pendingTouchTap = null;

function handleInputTap(e) {
    const el = e.target;
    const spec = getInputSpec(el);

    if (spec && spec.handler === 'proxy') {
        if (el.tagName === 'TEXTAREA' && e.type === 'pointerdown' && e.pointerType === 'mouse') {
            const rect = el.getBoundingClientRect();
            const onVScroll = e.clientX >= rect.left + el.clientLeft + el.clientWidth;
            const onHScroll = e.clientY >= rect.top + el.clientTop + el.clientHeight;
            if (onVScroll || onHScroll) return;
        }

        el.setAttribute('inputmode', 'none');

        if (e.type === 'touchstart') {
            e.preventDefault();
            if (typeof window.PointerEvent === 'undefined') {
                activateProxyInput(el, e.touches[0] && e.touches[0].clientX, e.touches[0] && e.touches[0].clientY);
            }
            return;
        }

        if (e.type === 'mousedown') {
            e.preventDefault();
            if (typeof window.PointerEvent === 'undefined') {
                activateProxyInput(el, e.clientX, e.clientY);
            }
            return;
        }

        if (e.type === 'pointerdown') {
            e.preventDefault();
            if (e.pointerType === 'touch' && spec.multiline) {
                pendingTouchTap = {
                    el,
                    pointerId: e.pointerId,
                    startX: e.clientX,
                    startY: e.clientY,
                    startScrollTop: el.scrollTop,
                    moved: false
                };
            } else {
                activateProxyInput(el, e.clientX, e.clientY);
            }
        }
    } else if (e.type === 'pointerdown') {
        const focusable = el && el.closest ? el.closest(FOCUS_SELECTOR) : null;
        lastFocusedEl = (focusable && isElementVisible(focusable)) ? focusable : null;
        if (window.parent && window.parent !== window) {
            window.parent.postMessage({ type: 'QANDY_APP_CLICKED' }, (window.location.origin && window.location.origin !== "null" ? window.location.origin : "*"));
        }
    }
}

document.addEventListener('pointerdown', handleInputTap, { capture: true, passive: false });
document.addEventListener('mousedown', handleInputTap, { capture: true, passive: false });
document.addEventListener('touchstart', handleInputTap, { capture: true, passive: false });

document.addEventListener('pointermove', (e) => {
    if (!pendingTouchTap || e.pointerId !== pendingTouchTap.pointerId) return;
    const dx = e.clientX - pendingTouchTap.startX;
    const dy = e.clientY - pendingTouchTap.startY;
    if (!pendingTouchTap.moved && (Math.abs(dx) > 6 || Math.abs(dy) > 6)) {
        pendingTouchTap.moved = true;
    }
    if (pendingTouchTap.moved) {
        pendingTouchTap.el.scrollTop = pendingTouchTap.startScrollTop - dy;
        const st = mirrorStates.get(pendingTouchTap.el);
        if (st && st.active) st.mirror.scrollTop = pendingTouchTap.el.scrollTop;
    }
}, { capture: true });

document.addEventListener('pointerup', (e) => {
    if (!pendingTouchTap || e.pointerId !== pendingTouchTap.pointerId) return;
    const tap = pendingTouchTap;
    pendingTouchTap = null;
    if (!tap.moved) {
        activateProxyInput(tap.el, e.clientX, e.clientY);
    }
}, { capture: true });

document.addEventListener('pointercancel', (e) => {
    if (pendingTouchTap && e.pointerId === pendingTouchTap.pointerId) {
        pendingTouchTap = null;
    }
}, { capture: true });

window.addEventListener('message', (e) => {
    if (window.location.origin !== "null" && e.origin !== window.location.origin) return;
    if (e.source !== window && e.source !== window.parent) return;
    const origin = (window.location.origin && window.location.origin !== "null" ? window.location.origin : "*");

    if (e.data.type === 'QANDY_UPDATE_COLORS' && e.data.colors) {
        window.CylonSDK.applyColors(e.data.colors);
        if (activeMirrorState && activeMirrorState.active) {
            refreshMirrorColors(activeMirrorState.ta);
        }
    }

    if (e.data.type === 'QANDY_AUTH_RES' && e.data.requestId) {
        const cb = authCallbacks.get(e.data.requestId);
        if (cb) {
            authCallbacks.delete(e.data.requestId);
            cb.resolve(e.data.result);
        }
        return;
    }
    if (e.data.type === 'QANDY_AUTH_CHANGED') {
        authListeners.forEach(fn => {
            try { fn(e.data.user || null); } catch (err) {}
        });
        return;
    }

    if (e.data.type === 'CYLON_POP_INPUT_EVENT' && e.data.requestId) {
        const entry = popInputCallbacks.get(e.data.requestId);
        if (entry && entry.onAction) entry.onAction(e.data.action, e.data.values || {});
        return;
    }
    if (e.data.type === 'CYLON_POP_INPUT_CHANGE' && e.data.requestId) {
        const entry = popInputCallbacks.get(e.data.requestId);
        if (entry && entry.onChange) entry.onChange(e.data.field, e.data.value, e.data.values || {});
        return;
    }
    if (e.data.type === 'CYLON_POP_INPUT_CLOSED' && e.data.requestId) {
        const entry = popInputCallbacks.get(e.data.requestId);
        popInputCallbacks.delete(e.data.requestId);
        if (entry && entry.onClose) entry.onClose();
        return;
    }

    if (e.data.type === 'QANDY_VKEY') {
        const k = e.data.key;
        const active = document.activeElement;
        if ((k === 'Enter' || k === ' ') && active && active !== document.body &&
            active.matches('button, a[href], input[type="button"], input[type="submit"], input[type="reset"], input[type="checkbox"], input[type="radio"]')) {
            active.click();
            return;
        }
        if (typeof window.keydown === 'function') {
            window.keydown(k, null);
        }
    }

    if (e.data.type === 'QANDY_TAB_STEP') {
        const dir = e.data.direction === -1 ? -1 : 1;
        const fromEdge = !!e.data.fromEdge;
        const list = getFocusableElements();

        if (list.length === 0) {
            lastFocusedEl = null;
            window.parent.postMessage(
                { type: fromEdge ? 'QANDY_TAB_FOCUS_APP' : 'QANDY_TAB_TO_CLI' },
                origin
            );
            return;
        }

        let targetIdx;
        if (fromEdge) {
            targetIdx = dir === 1 ? 0 : list.length - 1;
        } else {
            let curEl = e.data.currentId ? document.getElementById(e.data.currentId) : null;
            if (!curEl || !list.includes(curEl)) {
                curEl = (document.activeElement && list.includes(document.activeElement))
                    ? document.activeElement
                    : lastFocusedEl;
            }
            const curIdx = curEl ? list.indexOf(curEl) : -1;
            targetIdx = (curIdx === -1)
                ? (dir === 1 ? 0 : list.length - 1)
                : (curIdx + dir);
        }

        if (targetIdx < 0 || targetIdx >= list.length) {
            lastFocusedEl = null;
            if (document.activeElement && document.activeElement !== document.body) {
                document.activeElement.blur();
            }
            window.parent.postMessage({ type: 'QANDY_TAB_TO_CLI' }, origin);
            return;
        }

        const nextEl = list[targetIdx];
        const spec = getInputSpec(nextEl);
        if (spec && spec.handler === 'proxy') {
            activateProxyInput(nextEl);
        } else {
            lastFocusedEl = nextEl;
            window.parent.postMessage({ type: 'QANDY_TAB_FOCUS_APP' }, origin);
            nextEl.focus();
        }
        return;
    }

    if (e.data.type === 'QANDY_UPDATE_INPUT' || e.data.type === 'QANDY_COMMIT_INPUT') {
        const el = document.getElementById(e.data.id);
        if (el) {
            const valueChanged = (el.value !== e.data.value);
            if (valueChanged) {
                if (el.tagName === 'TEXTAREA' && taValueDesc && taValueDesc.set) {
                    taValueDesc.set.call(el, e.data.value);
                } else {
                    el.value = e.data.value;
                }
                el.dispatchEvent(new Event('input', { bubbles: true }));
            }

            if (el.tagName === 'TEXTAREA') {
                const st = mirrorStates.get(el);
                if (e.data.type === 'QANDY_COMMIT_INPUT') {
                    deactivateMirror(el);
                } else {
                    const activeSt = st && st.active ? st : activateMirror(el);
                    if (typeof e.data.cursorPos === 'number') activeSt.cursorPos = e.data.cursorPos;
                    activeSt.selAnchor = (typeof e.data.selAnchor === 'number') ? e.data.selAnchor : null;
                    if (typeof e.data.insertMode === 'boolean') activeSt.insertMode = e.data.insertMode;
                    renderTextareaMirror(el, activeSt);
                    scrollMirrorCursorIntoView(el, activeSt);
                }
            }

            if (e.data.type === 'QANDY_COMMIT_INPUT') {
                lastFocusedEl = el;
                el.dispatchEvent(new Event('change', { bubbles: true }));
                el.blur();
                stopTracking();
                if (e.data.submit) {
                    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
                }
            } else {
                requestAnimationFrame(() => reportRect(el));
            }
        }
    }
});

// ========================================================================
// 1.5 LOGIN COOKIE SUPPORT
// ========================================================================

const authCallbacks = new Map();
const authListeners = new Set();
let authSeq = 0;

function sendAuthReq(action, payload) {
    if (window.parent === window) {
        // Standalone fallback outside cylon.htm
        const actMap = { getUser: 'status', login: 'login', register: 'register', logout: 'logout' };
        const body = new URLSearchParams();
        body.append('c', 'AUTH:' + JSON.stringify(Object.assign({ action: actMap[action] || action }, payload || {})));
        return fetch('/qandyland.js', {
            method: 'POST',
            credentials: 'include',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: body.toString()
        }).then(r => r.json()).then(res => {
            if (action === 'login' && res && res.ok && res.user) {
                authListeners.forEach(fn => { try { fn(res.user); } catch (e) {} });
            } else if (action === 'logout') {
                authListeners.forEach(fn => { try { fn(null); } catch (e) {} });
            }
            return res;
        });
    }
    return new Promise((resolve) => {
        const requestId = 'au_' + (++authSeq);
        authCallbacks.set(requestId, { resolve });
        window.parent.postMessage({
            type: 'QANDY_AUTH_REQ',
            requestId: requestId,
            action: action,
            payload: payload || {}
        }, (window.location.origin && window.location.origin !== "null" ? window.location.origin : "*"));
    });
}

window.CylonSDK.auth = {
    getStatus: async function(force) {
        const res = await sendAuthReq('getStatus', { force: !!force });
        return (res && res.ok)
            ? { user: res.user || null, accounts: Array.isArray(res.accounts) ? res.accounts : [] }
            : { user: null, accounts: [] };
    },
    getUser: async function(force) {
        const res = await sendAuthReq('getUser', { force: !!force });
        return (res && res.ok) ? (res.user || null) : null;
    },
    login: async function(username, password, opts) {
        opts = opts || {};
        return await sendAuthReq('login', {
            username,
            password,
            savePassword: !!opts.savePassword,
            savedLogin: !!opts.savedLogin
        });
    },
    forget: async function(username) {
        return await sendAuthReq('forget', { username });
    },
    register: async function(payload) {
        return await sendAuthReq('register', payload || {});
    },
    logout: async function() {
        return await sendAuthReq('logout', {});
    },
    onChange: function(fn) {
        if (typeof fn !== 'function') return function() {};
        authListeners.add(fn);
        return function() { authListeners.delete(fn); };
    }
};

// ========================================================================
// 2. GRAPHICS & DESKTOP RENDERING LIBRARY
// ========================================================================

window.CylonSDK.focusInput = activateProxyInput;
window.CylonSDK.apps = {};
window.CylonSDK.INPUT_TYPES = INPUT_TYPES;

window.CylonSDK.setPreviewSelection = function(el, startIdx, endIdx) {
    if (!el || el.tagName !== 'TEXTAREA') return;
    const hasRange = (typeof startIdx === 'number' && typeof endIdx === 'number' && endIdx > startIdx);
    const nextStart = hasRange ? startIdx : null;
    const nextEnd = hasRange ? endIdx : null;

    if (hasRange && (!el.isConnected || el.offsetWidth === 0)) return;

    const st = getOrCreateMirrorState(el);
    if (st.previewStart === nextStart && st.previewEnd === nextEnd &&
        (hasRange ? (st.active || st.previewActive) : !st.previewActive)) {
        return;
    }

    st.previewStart = nextStart;
    st.previewEnd = nextEnd;

    if (st.active) {
        st.previewActive = false;
        renderTextareaMirror(el, st);
        if (hasRange) scrollMirrorPreviewIntoView(el, st);
        return;
    }

    if (hasRange) {
        st.previewActive = true;
        showMirrorOverlay(el, st);
        renderTextareaMirror(el, st);
        scrollMirrorPreviewIntoView(el, st);
    } else {
        st.previewActive = false;
        hideMirrorOverlay(el, st);
    }
};

/**
 * Sync ALL Theme CSS Variables from the Parent OS
 */
window.CylonSDK.applyColors = function(vars) {
    if (!vars) return;
    let root = document.documentElement;
    root.style.setProperty('--bg-color', vars.BackgroundColor || '#000');
    root.style.setProperty('--fg-color', vars.ForegroundColor || '#0f0');
    root.style.setProperty('--font-face', (vars.Font || 'monospace') + ', monospace');
    root.style.setProperty('--menu-bg', vars.MenuBgColor || '#111');
    root.style.setProperty('--menu-fg', vars.MenuFgColor || '#aaa');
    root.style.setProperty('--sel-bg', vars.SelectBgColor || '#333');
    root.style.setProperty('--sel-fg', vars.SelectFgColor || '#0f0');
    root.style.setProperty('--input-fg', vars.InputFgColor || vars.ForegroundColor || '#0f0');
    root.style.setProperty('--input-bg', vars.InputBgColor || vars.BackgroundColor || '#000');
    root.style.setProperty('--case-bg', vars.CaseBgColor || '#080808');
    root.style.setProperty('--case-fg', vars.CaseFgColor || '#0a0');
    root.style.setProperty('--key-bg', vars.KeyBgColor || '#222');
    root.style.setProperty('--key-fg', vars.KeyFgColor || '#fff');
    root.style.setProperty('--key-hl-bg', vars.KeyHlBgColor || '#666');
    root.style.setProperty('--key-hl-fg', vars.KeyHlFgColor || '#fff');

    for (let i = 0; i <= 4; i++) {
        if (vars['TextFg' + i] !== undefined) {
            root.style.setProperty('--text-fg' + i, vars['TextFg' + i]);
        }
    }
    for (let i = 5; i <= 9; i++) {
        if (vars['TextBg' + i] !== undefined) {
            root.style.setProperty('--text-bg' + i, vars['TextBg' + i]);
        }
    }

    if (vars.HtmlLink) root.style.setProperty('--html-link', vars.HtmlLink);
    if (vars.HtmlVisited) root.style.setProperty('--html-visited', vars.HtmlVisited);
    if (vars.HtmlHover) root.style.setProperty('--html-hover', vars.HtmlHover);
    if (vars.HtmlActive) root.style.setProperty('--html-active', vars.HtmlActive);
};

// Immediately inherit parent OS colors when any app loads the SDK
try {
    if (window.parent && window.parent !== window && window.parent.CylonColors) {
        window.CylonSDK.applyColors(window.parent.CylonColors);
    }
} catch (e) {}

/**
 * Register apps for desktop/popup launching.
 */
window.CylonSDK.registerApps = function(appMap) {
    Object.assign(window.CylonSDK.apps, appMap);
};

/**
 * Injects the shared responsive icon grid and background CSS into the document.
 */
window.CylonSDK.injectDesktopStyles = function() {
    if (document.getElementById('cylon-sdk-desktop-styles')) return;

    try {
        if (window.parent && window.parent.CylonColors) {
            window.CylonSDK.applyColors(window.parent.CylonColors);
        }
    } catch (e) {}

    let tileSize = parseInt(localStorage.getItem('qandy_display_res')) || 64;

    const style = document.createElement('style');
    style.id = 'cylon-sdk-desktop-styles';
    style.textContent = `
        :root { --tile-size: ${tileSize}px; }
        html, body {
            margin: 0; padding: 0; overflow: hidden; height: 100%; width: 100%;
            background-color: var(--bg-color, #000);
            color: var(--fg-color, #0f0);
            font-family: var(--font-face, monospace);
        }
        .cylon-grid-container {
            display: grid;
            grid-template-columns: repeat(auto-fill, minmax(80px, 1fr));
            grid-auto-rows: 100px; gap: 15px; padding: 20px;
            width: 100%; height: 100%; box-sizing: border-box;
            align-content: start; overflow-y: auto;
        }
        .gfx-icon {
            display: flex; flex-direction: column; align-items: center; justify-content: flex-start;
            cursor: pointer; z-index: 10;
        }
        .gfx-icon img {
            width: var(--tile-size); height: var(--tile-size);
            object-fit: contain; image-rendering: pixelated;
            filter: drop-shadow(2px 2px 3px rgba(0,0,0,0.8));
        }
        .gfx-icon-label {
            margin-top: 5px; color: var(--fg-color, #0f0); font-family: var(--font-face, sans-serif); font-size: 13px;
            text-align: center; text-shadow: 1px 1px 2px var(--bg-color, #000), -1px -1px 2px var(--bg-color, #000);
            word-wrap: break-word; width: 100%;
        }
    `;
    document.head.appendChild(style);
};

/**
 * Renders a generic array of items into a grid container.
 */
window.CylonSDK.renderIconGrid = function(containerId, items) {
    let container = document.getElementById(containerId);
    if (!container) return;

    container.innerHTML = '';
    container.classList.add('cylon-grid-container');

    let hostOrigin = window.cylonHostOrigin || '';
    let iconBase = (window.CylonGFX && window.CylonGFX.gfxIconDir) ? window.CylonGFX.gfxIconDir : (hostOrigin + 'i/');
    let fallbackBase = (hostOrigin + 'q/');

    items.forEach(item => {
        let iconWrap = document.createElement('div');
        iconWrap.className = 'gfx-icon';
        iconWrap.title = item.title || item.label;

        let img = document.createElement('img');
        img.src = item.iconPath || `${iconBase}${item.iconId}.png`;

        img.onerror = function() {
            this.onerror = null;
            this.src = `${fallbackBase}file.png`;
        };

        let label = document.createElement('div');
        label.className = 'gfx-icon-label';
        label.textContent = item.label;

        iconWrap.appendChild(img);
        iconWrap.appendChild(label);

        if (item.action) {
            iconWrap.onclick = (e) => item.action(item, e);
        }

        container.appendChild(iconWrap);
    });
};

/**
 * Fetches a map file (.gfx) via CylonDOS and parses out a specific sector into an items array.
 */
window.CylonSDK.getGFXSectorItems = async function(filename, sectorId) {
    if (!window.parent || !window.parent.CylonDOS) throw new Error("CylonDOS not available.");

    let gfxData = await window.parent.CylonDOS.load(filename);
    if (!gfxData) throw new Error("Could not load map file: " + filename);

    let items = [];
    let lines = gfxData.split('\n');

    for (let line of lines) {
        let eqIdx = line.indexOf('=');
        if (eqIdx === -1) continue;

        let label = line.substring(0, eqIdx);
        if (label === sectorId) {
            let content = line.substring(eqIdx + 1);
            let parts = content.split('.');
            let itemsData = parts[1] || "";

            if (itemsData) {
                itemsData.split('~').forEach(c => {
                    if (!c) return;
                    let [meta, logic] = c.split('|');
                    if (meta.length >= 4) {
                        let id = meta.substring(0, 2);
                        let z = meta.substring(2, 4);

                        let app = window.CylonSDK.apps[id];

                        items.push({
                            iconId: id,
                            label: app ? app.title : id,
                            zLocation: z,
                            originalId: id
                        });
                    }
                });
            }
            break;
        }
    }
    return items;
};

/**
 * Standard click action for graphical icons (generates popup menu)
 */
window.CylonSDK.showAppPopup = function(item) {
    let itemId = item.iconId;
    let app = window.CylonSDK.apps[itemId];
    let html = '';

    if (!app) {
        html = `<div style="text-align: center; padding: 8px;"><p><strong>Item: ${itemId}</strong></p><p>(No app bound)</p></div>`;
    } else {
        html = `
        <div style="text-align: center; padding: 8px;">
            <div style="margin-bottom: 8px;">
                <img src="${window.cylonHostOrigin || ''}i/${itemId}.png" style="width: 64px; height: 64px; image-rendering: pixelated;" />
            </div>
            <div style="font-weight: bold; margin: 6px 0;">
                <strong>${app.title}</strong>
            </div>
            <div style="font-size: 11px; opacity: 0.75; margin: 4px 0;">
                ItemID: <code>${itemId}</code>
            </div>
            <div style="margin-top: 10px;">
                <a href="gfx:launch_${itemId}" style="
                    display: inline-block; padding: 6px 12px;
                    background-color: var(--sel-bg, #0066cc); color: var(--sel-fg, #fff);
                    text-decoration: none; border-radius: 3px;
                    cursor: pointer; font-size: 12px;
                ">Open ${app.title}</a>
            </div>
        </div>`;
    }

    if (typeof window.parent.popHtm === 'function') {
        if (window.parent.PopAlign !== undefined) window.parent.PopAlign = "click";
        if (item.zLocation) {
            let zBase = (window.parent.CylonGFX && window.parent.CylonGFX.gfxZBase) ? window.parent.CylonGFX.gfxZBase : 10;
            window.parent.lastClickZ = window.parent.lastClickedZ = parseInt(item.zLocation, zBase);
        }
        window.parent.popHtm(html);
    } else if (typeof popHtm === 'function') {
        popHtm(html);
    } else {
        if (app && window.parent && window.parent.PageOpen) {
            window.parent.PageOpen(app.file, app.title);
        }
    }
};

/**
 * Renders a list/tree view of items into a container.
 */
window.CylonSDK.renderListGrid = function(containerId, items) {
    let container = document.getElementById(containerId);
    if (!container) return;

    container.innerHTML = '';
    container.className = '';
    container.style.cssText = 'display: flex; flex-direction: column; padding: 10px; overflow-y: auto; height: 100%; box-sizing: border-box; background-color: var(--bg-color, #000);';

    let fallbackBase = (window.cylonHostOrigin || '') + 'q/';

    items.forEach(item => {
        let row = document.createElement('div');
        row.style.cssText = `display: flex; align-items: center; padding: 6px; cursor: pointer; border-bottom: 1px solid var(--fg-color, #0f0); opacity: 0.8; transition: opacity 0.1s;`;

        row.onmouseover = () => row.style.opacity = '1';
        row.onmouseout = () => row.style.opacity = '0.8';

        let indent = (item.level || 0) * 24;
        row.style.paddingLeft = (6 + indent) + 'px';

        let img = document.createElement('img');
        img.src = item.iconPath || `${fallbackBase}file.png`;
        img.style.cssText = 'width: 24px; height: 24px; image-rendering: pixelated; margin-right: 12px; filter: drop-shadow(1px 1px 2px rgba(0,0,0,0.5));';
        img.onerror = function() { this.onerror = null; this.src = `${fallbackBase}file.png`; };

        let label = document.createElement('div');
        label.textContent = item.label;
        label.style.cssText = 'flex: 1; color: var(--fg-color, #0f0); font-family: var(--font-face, monospace); font-size: 16px; text-shadow: 1px 1px 2px var(--bg-color, #000);';

        row.appendChild(img);
        row.appendChild(label);

        if (item.action) {
            row.onclick = (e) => item.action(item, e);
        }

        container.appendChild(row);
    });
};

// ========================================================================
// 3. SHARED MESSAGE FORMATTER (BBCode) & COMPOSER WITH PREVIEW
// ========================================================================

window.CylonSDK.esc = function(s) {
    return String(s == null ? '' : s).replace(/[&<>'"]/g, c => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;'
    }[c]));
};

window.CylonSDK.fmtDate = function(ts) {
    if (!ts || ts.length < 12) return ts || '';
    return ts.slice(4, 6) + '-' + ts.slice(6, 8) + '-' + ts.slice(0, 4) + ' ' + ts.slice(8, 10) + ':' + ts.slice(10, 12);
};

window.CylonSDK.syncMirror = function(el) {
    if (!el || el.tagName !== 'TEXTAREA') return;
    const st = mirrorStates.get(el);
    if (st && (st.active || st.previewActive)) {
        syncMirrorGeometry(el, st);
    }
};

window.CylonSDK.bbcode = function(input, options = {}) {
    if (!input) return '';
    const esc = window.CylonSDK.esc;
    const { linkProxy = '', inPopup = false, allowMsg = false } = options;

    let html = String(input)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;')
        .replace(/\r?\n/g, '<br>');

    html = html.replace(/\[\[/g, '&#91;').replace(/\]\]/g, '&#93;');

    const preOpen   = inPopup ? '<pre style="margin:4px 0;white-space:pre-wrap;overflow-x:auto;">' : '<pre class="bb-pre">';
    const h1Open    = inPopup ? '<div style="font-size:17px;font-weight:bold;margin:4px 0;">' : '<div class="bb-headline">';
    const codeOpen  = inPopup
        ? '<div style="border:1px solid currentColor;background:rgba(0,0,0,0.12);padding:6px 8px;margin:6px 0;border-radius:3px;"><pre style="margin:0;white-space:pre-wrap;overflow-x:auto;font-family:inherit;">'
        : '<div class="bb-code"><pre>';
    const quoteOpen = inPopup
        ? '<blockquote style="margin:6px 0;padding:6px 10px;border-left:3px solid currentColor;background:rgba(0,0,0,0.08);">'
        : '<blockquote class="bb-quote">';

    html = html
        .replace(/\[pre\]([\s\S]*?)\[\/pre\]/gi, `${preOpen}$1</pre>`)
        .replace(/\[center\]([\s\S]*?)\[\/center\]/gi, '<center>$1</center>')
        .replace(/\[right\]([\s\S]*?)\[\/right\]/gi, '<div align="right">$1</div>')
        .replace(/\[strong\]([\s\S]*?)\[\/strong\]/gi, '<strong>$1</strong>')
        .replace(/\[h1\]([\s\S]*?)\[\/h1\]/gi, `${h1Open}$1</div>`)
        .replace(/\[b\]([\s\S]*?)\[\/b\]/gi, '<b>$1</b>')
        .replace(/\[i\]([\s\S]*?)\[\/i\]/gi, '<i>$1</i>')
        .replace(/\[u\]([\s\S]*?)\[\/u\]/gi, '<u>$1</u>')
        .replace(/\[code\]([\s\S]*?)\[\/code\]/gi, `${codeOpen}$1</pre></div>`);

    html = html.replace(
        /\[color=(#[0-9a-fA-F]{3,6}|[a-zA-Z]+)\]([\s\S]*?)\[\/color\]/gi,
        '<font color="$1">$2</font>'
    );

    const decodeBasicEntities = (s) =>
        s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
         .replace(/&lt;/g, '<').replace(/&gt;/g, '>');

    const extractSafeUrl = (u) => {
        if (/<br>/i.test(String(u || ''))) return null;
        const raw = decodeBasicEntities(String(u || '').trim());
        if (!/^https?:\/\/[^\s"'<>]+$/i.test(raw)) return null;
        return raw;
    };

    const makeLink = (rawEscapedUrl, labelHtml) => {
        const rawUrl = extractSafeUrl(rawEscapedUrl);
        if (!rawUrl) return labelHtml;
        const finalUrl = linkProxy ? (linkProxy + encodeURIComponent(rawUrl)) : rawUrl;
        if (inPopup) {
            return `<a href="gfx:url:${encodeURIComponent(finalUrl)}" style="color:inherit;text-decoration:underline;">${labelHtml}</a>`;
        }
        return `<a href="${esc(finalUrl)}" target="_blank" rel="noopener noreferrer">${labelHtml}</a>`;
    };

    html = html.replace(/\[url\]([\s\S]*?)\[\/url\]/gi, (_, url) => makeLink(url, url));
    html = html.replace(/\[url=([^\]]+)\]([\s\S]*?)\[\/url\]/gi, (_, url, text) => makeLink(url, text));

    html = html.replace(/\[img\]([\s\S]*?)\[\/img\]/gi, (_, url) => {
        const rawUrl = extractSafeUrl(url);
        if (!rawUrl) return '';
        const imgStyle = inPopup ? 'max-width:100%;max-height:400px;height:auto;vertical-align:middle;' : '';
        return `<img class="bb-img" src="${esc(rawUrl)}"${imgStyle ? ` style="${imgStyle}"` : ''} alt="" />`;
    });

    html = html.replace(/\[youtube\]([a-zA-Z0-9_-]{6,20})\[\/youtube\]/gi, (_, id) => {
        const watchUrl = `https://www.youtube.com/watch?v=${id}`;
        if (inPopup) {
            return `<a href="gfx:url:${encodeURIComponent(watchUrl)}" style="color:inherit;text-decoration:underline;">[Watch on YouTube]</a>`;
        }
        return `<iframe class="bb-youtube" src="https://www.youtube.com/embed/${id}" allowfullscreen></iframe>`;
    });

    for (let i = 0; i < 99; i++) {
        const next = html.replace(
            /\[quote\]((?:(?!\[quote\]|\[\/quote\])[\s\S])*)\[\/quote\]/gi,
            `${quoteOpen}$1</blockquote>`
        );
        if (next === html) break;
        html = next;
    }

    if (allowMsg) {
        html = html.replace(
            /\[msg=([a-z0-9][a-z0-9_-]*-\d+-\d+)\]((?:(?!\[\/?msg\b)[\s\S])*?)\[\/msg\]/gi,
            (_, rawRef, labelHtml) => {
                const ref = String(rawRef).toLowerCase();
                const label = labelHtml && labelHtml.trim() ? labelHtml : ('#' + ref);
                if (inPopup) {
                    return `<a href="gfx:msg:${encodeURIComponent(ref)}" style="color:inherit;text-decoration:underline;">${label}</a>`;
                }
                return `<a href="#" class="panel-link" data-open-msg="${esc(ref)}">${label}</a>`;
            }
        );
    }

    return html;
};

window.CylonSDK.injectComposerStyles = function() {
    if (document.getElementById('qandy-sdk-comp-styles')) return;
    const style = document.createElement('style');
    style.id = 'qandy-sdk-comp-styles';
    style.textContent = `
        .cylon-comp-preview {
            display: none;
            background: color-mix(in srgb, var(--menu-bg, #eebf60) 88%, #ffffff 12%);
            color: var(--menu-fg, #000080);
            border: 1px dashed var(--case-fg, #6b441a);
            border-radius: 4px;
            padding: 8px 10px;
            margin-bottom: 4px;
            flex-direction: column;
            gap: 4px;
        }
        .cylon-comp-preview.open { display: flex; }
        .cylon-comp-preview-head {
            font-size: 11px;
            font-weight: bold;
            text-transform: uppercase;
            opacity: 0.78;
            border-bottom: 1px dashed color-mix(in srgb, var(--case-fg, #6b441a) 45%, transparent);
            padding-bottom: 3px;
        }
        .cylon-comp-preview-title {
            font-weight: bold;
            font-size: 15px;
        }
        .cylon-comp-preview-body {
            white-space: normal;
            word-break: break-word;
            line-height: 1.45;
        }
        .bb-headline { font-size: 17px; font-weight: bold; margin: 4px 0; }
        .bb-pre { margin: 4px 0; white-space: pre-wrap; word-break: break-word; font-family: inherit; overflow-x: auto; }
        .bb-code {
            background: var(--input-bg, #2b1a08);
            color: var(--input-fg, #fff8dc);
            border: 1px solid var(--case-fg, #6b441a);
            border-radius: 4px;
            padding: 6px 8px;
            margin: 6px 0;
            overflow-x: auto;
        }
        .bb-code pre { margin: 0; white-space: pre-wrap; word-break: break-word; font-family: inherit; }
        .bb-quote {
            background: color-mix(in srgb, var(--menu-bg, #eebf60) 78%, #000000 22%);
            border-left: 3px solid var(--sel-bg, #004400);
            padding: 6px 10px;
            margin: 6px 0;
            border-radius: 3px;
        }
        .bb-img { max-width: 100%; max-height: 460px; height: auto; border-radius: 3px; vertical-align: middle; }
        .bb-youtube { width: 100%; max-width: 480px; aspect-ratio: 16 / 9; border: 0; border-radius: 4px; margin: 6px 0; display: block; }
    `;
    (document.head || document.documentElement).appendChild(style);
};

window.CylonSDK.createComposer = function(mountEl, opts = {}) {
    window.CylonSDK.injectComposerStyles();
    const esc = window.CylonSDK.esc;

    mountEl.innerHTML = `
        <div class="cylon-comp-preview" aria-live="polite"></div>
        <input type="text" class="cylon-comp-to" data-label="To" placeholder="To (username)" maxlength="15" style="display:none;">
        <input type="text" class="cylon-comp-subject" data-label="Title" placeholder="Topic Title" maxlength="60" style="display:none;">
        <textarea class="cylon-comp-body" data-label="Message" placeholder="Write your message..." maxlength="8000"></textarea>
        <div class="comp-actions">
            <button type="button" class="primary cylon-comp-submit">Post</button>
            <button type="button" class="cylon-comp-preview-btn">Preview</button>
            <button type="button" class="cylon-comp-cancel-btn">Cancel</button>
        </div>
    `;

    const previewEl  = mountEl.querySelector('.cylon-comp-preview');
    const toEl       = mountEl.querySelector('.cylon-comp-to');
    const subjEl     = mountEl.querySelector('.cylon-comp-subject');
    const bodyEl     = mountEl.querySelector('.cylon-comp-body');
    const submitBtn  = mountEl.querySelector('.cylon-comp-submit');
    const previewBtn = mountEl.querySelector('.cylon-comp-preview-btn');
    const cancelBtn  = mountEl.querySelector('.cylon-comp-cancel-btn');

    let state = {
        open: false,
        mode: null,
        meta: null,
        submitting: false,
        showTo: false,
        showSubject: false
    };

    function getValues() {
        return {
            to:      toEl.value,
            subject: subjEl.value,
            body:    bodyEl.value,
            mode:    state.mode,
            meta:    state.meta
        };
    }

    function renderPreview() {
        const vals = getValues();
        let metaLine = '';
        if (state.showTo && vals.to.trim()) {
            metaLine += `<div><strong>To:</strong> ${esc(vals.to.trim())}</div>`;
        }
        const titleHtml = (state.showSubject && vals.subject.trim())
            ? `<div class="cylon-comp-preview-title">${esc(vals.subject.trim())}</div>`
            : '';
        const bodyHtml = vals.body.trim()
            ? window.CylonSDK.bbcode(vals.body)
            : '<div style="opacity:0.65;font-style:italic;">(Nothing to preview)</div>';

        previewEl.innerHTML = `
            <div class="cylon-comp-preview-head">Preview</div>
            ${metaLine}
            ${titleHtml}
            <div class="cylon-comp-preview-body">${bodyHtml}</div>
        `;
        previewEl.classList.add('open');
        requestAnimationFrame(() => window.CylonSDK.syncMirror(bodyEl));
    }

    function open(cfg = {}) {
        state.open = true;
        state.mode = cfg.mode || 'post';
        state.meta = cfg.meta || null;
        state.showTo = !!cfg.showTo;
        state.showSubject = cfg.showSubject !== false;

        previewEl.innerHTML = '';
        previewEl.classList.remove('open');

        toEl.style.display = state.showTo ? 'block' : 'none';
        toEl.readOnly = !!cfg.toReadOnly;
        toEl.value = cfg.to || '';

        subjEl.style.display = state.showSubject ? 'block' : 'none';
        subjEl.placeholder = cfg.subjectPlaceholder || 'Topic Title';
        subjEl.value = cfg.subject || '';

        bodyEl.maxLength = cfg.bodyMaxLength || 8000;
        bodyEl.placeholder = cfg.bodyPlaceholder || 'Write your message...';
        bodyEl.value = cfg.body || '';

        submitBtn.textContent = cfg.submitLabel || 'Post';
        mountEl.classList.add('open');

        window.scrollTo(0, 0);
        document.documentElement.scrollTop = 0;
        document.body.scrollTop = 0;

        const focusTarget = (state.showTo && !toEl.readOnly && !toEl.value)
            ? toEl
            : (state.showSubject && !subjEl.value ? subjEl : bodyEl);

        if (typeof window.CylonSDK.focusInput === 'function') {
            window.CylonSDK.focusInput(focusTarget);
        } else {
            focusTarget.focus();
        }
    }

    function close() {
        state.open = false;
        state.mode = null;
        state.meta = null;
        previewEl.innerHTML = '';
        previewEl.classList.remove('open');
        mountEl.classList.remove('open');
        if (typeof opts.onClose === 'function') opts.onClose();
    }

    previewBtn.onclick = () => {
        renderPreview();
    };

    cancelBtn.onclick = () => {
        close();
    };

    submitBtn.onclick = async () => {
        if (state.submitting) return;
        state.submitting = true;
        submitBtn.disabled = true;
        try {
            if (typeof opts.onSubmit === 'function') {
                await opts.onSubmit(getValues());
            }
        } finally {
            state.submitting = false;
            submitBtn.disabled = false;
        }
    };

    return {
        open,
        close,
        isOpen: () => state.open,
        getMode: () => state.mode,
        getValues,
        renderPreview
    };
};

})();
