// Loads a real page (index.html / mobile-index.html) with its real scripts in
// Node, without a browser and without npm packages. Only the small part of the
// DOM that the UI uses is implemented.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const PUBLIC = join(dirname(fileURLToPath(import.meta.url)), '../../Source/ui/public');
const VOID = new Set(['meta', 'link', 'input', 'br', 'img', 'hr']);

class ClassList {
    constructor(el) { this.el = el; }
    get list() { return this.el.className.split(/\s+/).filter(Boolean); }
    contains(c) { return this.list.includes(c); }
    add(...cs) { this.el.className = [...new Set([...this.list, ...cs])].join(' '); }
    remove(...cs) { this.el.className = this.list.filter(c => !cs.includes(c)).join(' '); }
    toggle(c, force) {
        const on = force === undefined ? !this.contains(c) : !!force;
        if (on) this.add(c); else this.remove(c);
        return on;
    }
}

class Element {
    constructor(tag, attrs = {}) {
        this.tagName = tag.toUpperCase();
        this.attrs = { ...attrs };
        this.className = attrs.class || '';
        this.classList = new ClassList(this);
        this.children = [];
        this.parentElement = null;
        this.listeners = {};
        this.style = { setProperty() {}, removeProperty() {} };
        this.dataset = {};
        for (const [k, v] of Object.entries(attrs))
            if (k.startsWith('data-')) this.dataset[k.slice(5)] = v;
        this.value = attrs.value || '';
        this.type = attrs.type || '';
        this.text = '';
        this.isContentEditable = false;
    }
    get id() { return this.attrs.id || ''; }
    get parentNode() { return this.parentElement; }
    get textContent() { return this.text + this.children.map(c => c.textContent).join(''); }
    set textContent(v) { this.text = String(v); this.children = []; }
    set innerText(v) { this.textContent = v; }
    get innerHTML() { return this.html || ''; }
    set innerHTML(v) { this.html = v; this.children = []; this.text = ''; }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    getAttribute(k) { return this.attrs[k] ?? null; }
    removeAttribute(k) { delete this.attrs[k]; }
    appendChild(c) {
        if (c.parentElement) c.parentElement.children = c.parentElement.children.filter(x => x !== c);
        c.parentElement = this;
        this.children.push(c);
        return c;
    }
    replaceChild(n, o) { this.children[this.children.indexOf(o)] = n; n.parentElement = this; }
    cloneNode() { return new Element(this.tagName, this.attrs); }
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
    dispatch(type, props = {}) {
        const e = { type, target: this, detail: 0, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {}, ...props };
        if (typeof this['on' + type] === 'function') this['on' + type](e);
        for (const fn of this.listeners[type] || []) fn.call(this, e);
        return e;
    }
    click() { this.dispatch('click'); }
    focus() {}
    blur() {}
    setPointerCapture() {}
    releasePointerCapture() {}
    hasPointerCapture() { return false; }
    getBoundingClientRect() { return { left: 0, top: 0, width: 100, height: 20 }; }
    *walk() { for (const c of this.children) { yield c; yield* c.walk(); } }
    matches(compound) {
        const firstChild = compound.includes(':first-child');
        for (const part of compound.replace(':first-child', '').match(/[.#]?[\w-]+/g) || []) {
            if (part[0] === '.') { if (!this.classList.contains(part.slice(1))) return false; }
            else if (part[0] === '#') { if (this.id !== part.slice(1)) return false; }
            else if (this.tagName !== part.toUpperCase()) return false;
        }
        return !firstChild || this.parentElement?.children[0] === this;
    }
    closest(sel) { for (let e = this; e; e = e.parentElement) if (e.matches(sel)) return e; return null; }
    querySelectorAll(selector) {
        return [...this.walk()].filter(el => selector.split(',').some(sel => {
            const parts = sel.trim().split(/\s+/);
            if (!el.matches(parts.pop())) return false;
            let up = el.parentElement;
            while (parts.length) {
                const want = parts.pop();
                while (up && !up.matches(want)) up = up.parentElement;
                if (!up) return false;
                up = up.parentElement;
            }
            return true;
        }));
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
}

function parse(html) {
    const root = new Element('html');
    const stack = [root];
    const scripts = [];
    const re = /<!--[\s\S]*?-->|<!DOCTYPE[^>]*>|<(\/?)([a-zA-Z][\w-]*)((?:\s+[\w:-]+(?:\s*=\s*(?:"[^"]*"|'[^']*'))?)*)\s*(\/?)>|([^<]+)/g;
    for (const m of html.matchAll(re)) {
        const [, close, tag, rawAttrs, selfClose, text] = m;
        const top = stack[stack.length - 1];
        if (text !== undefined) { if (text.trim()) top.text += text.trim(); continue; }
        if (!tag) continue;
        if (close) {
            for (let i = stack.length - 1; i > 0; i--)
                if (stack[i].tagName === tag.toUpperCase()) { stack.length = i; break; }
            continue;
        }
        const attrs = {};
        for (const a of rawAttrs.matchAll(/([\w:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'))?/g)) attrs[a[1]] = a[2] ?? a[3] ?? '';
        const el = new Element(tag, attrs);
        top.appendChild(el);
        if (tag === 'script' && attrs.src) scripts.push(attrs.src);
        if (!selfClose && !VOID.has(tag.toLowerCase())) stack.push(el);
    }
    return { root, scripts };
}

/** Load a page the way the plugin's web view does. */
export function loadPage(file) {
    const { root, scripts } = parse(readFileSync(join(PUBLIC, file), 'utf8'));
    const events = [];              // everything the page sent to C++
    const timers = [];
    const errors = [];
    const doc = new Element('#document');
    doc.appendChild(root);
    doc.body = root.querySelector('body');
    doc.documentElement = root;
    doc.getElementById = id => [...root.walk()].find(e => e.id === id) || null;
    doc.createElement = tag => new Element(tag);
    const win = new Element('#window');
    const sandbox = {
        document: doc,
        console: { log() {}, warn() {}, error: (...a) => errors.push(a.map(String).join(' ')) },
        performance: { now: () => 0 },
        localStorage: { getItem: () => null, setItem() {} },
        screen: { width: 400, height: 800 },
        innerWidth: 400,
        innerHeight: 800,
        setTimeout: (fn, ms = 0) => timers.push({ fn, ms }),
        clearTimeout() {},
        requestAnimationFrame: fn => timers.push({ fn, ms: 0 }),
        addEventListener: (t, f) => win.addEventListener(t, f),
        __JUCE__: { backend: { emitEvent: (name, args) => events.push({ name, args }), addEventListener() {} } },
    };
    sandbox.window = sandbox;
    vm.createContext(sandbox);
    for (const src of scripts)
        vm.runInContext(readFileSync(join(PUBLIC, src), 'utf8'), sandbox, { filename: src });
    win.dispatch('DOMContentLoaded');

    const page = {
        win: sandbox,
        events,
        errors,
        el: id => doc.getElementById(id),
        fireWindow: type => win.dispatch(type),
        runTimers() { for (const t of timers.splice(0).sort((a, b) => a.ms - b.ms)) t.fn(); },
        sent: name => events.filter(e => e.name === name),
        clear() { events.length = 0; },
        key(code, type = 'keydown', target = doc.body, extra = {}) { return doc.dispatch(type, { code, key: code, target, ...extra }); },
        /** What the C++ editor timer pushes 30 times a second. */
        looper(state, over = {}) {
            const s = { position: 0, length: 0, canUndo: false, basis: 300, flash: 0, armed: false, muted: false, mode: 0, armEnabled: true, ...over };
            sandbox.updateLooperState(state, s.position, 0, 0, s.length, s.canUndo, s.basis, s.flash, s.armed, s.muted, s.mode, s.armEnabled);
        },
    };
    page.runTimers();
    return page;
}

export const PAGES = ['index.html', 'mobile-index.html'];
export const S = { EMPTY: 0, RECORDING: 1, PLAYING: 2, OVERDUBBING: 3, STOPPED: 4 };
