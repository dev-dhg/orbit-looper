// Run with:  node --test "tests/ui/*.test.mjs"
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadPage, PAGES, S } from './page.mjs';

const BEATS = 4;
const PRECOUNT_BARS = 2;

// Turn the count-in on, press Record, and return the page while it counts.
function startCountIn(file, beatsBefore = 0) {
    const p = loadPage(file);
    p.looper(S.EMPTY);
    if (beatsBefore) p.win.updateMetroBeat(0, beatsBefore);
    p.el('preCountToggle').click();
    p.el('btnRecord').dispatch('pointerdown');
    assert.equal(p.sent('metroStart').length, 1, 'count-in starts the metronome');
    assert.equal(p.sent('looperRecord').length, 0, 'nothing is recorded during the count-in');
    return p;
}

for (const file of PAGES) {
    test(`${file}: loads without script errors`, () => {
        const p = loadPage(file);
        p.looper(S.EMPTY);
        assert.deepEqual(p.errors, []);
        assert.equal(p.el('stateText').textContent, 'READY');
    });

    test(`${file}: every one of the 20 key bindings does something`, () => {
        for (let action = 0; action < 20; action++) {
            const p = loadPage(file);
            const keys = new Array(20).fill('');
            keys[action] = 'KeyQ';
            p.win.updateKeyBindings(...keys);
            p.clear();
            const before = p.el('preCountToggle').className;
            p.key('KeyQ');
            const changed = p.events.length > 0 || p.el('preCountToggle').className !== before;
            assert.ok(changed, `action ${action} had no effect`);
        }
    });

    // ── Count-in ────────────────────────────────────────────────────────────
    // C++ counts beats from 1. The first recorded beat must be the downbeat
    // after the count-in, whatever the 30 Hz timer happened to see first.
    // [count on the page before Record is pressed, counts seen before beat 1]
    const firstPushes = {
        'timer sees the reset before the first beat': [0, [0]],
        'timer sees the first beat directly': [0, []],
        'timer still shows the previous run': [37, [37, 0]],
        'timer misses the reset of a long previous run': [37, [37]],
        'timer shows one short previous run': [1, [1, 0]],
        'timer misses the reset of a short previous run': [1, []],
    };
    for (const [name, [before, pushes]] of Object.entries(firstPushes)) {
        test(`${file}: count-in lasts the full ${PRECOUNT_BARS} bars (${name})`, () => {
            const p = startCountIn(file, before);
            let shown = before;
            const push = total => { // like C++, which skips an unchanged count
                if (total !== shown) p.win.updateMetroBeat(total ? (total - 1) % BEATS : -1, total);
                shown = total;
            };
            pushes.forEach(push);
            const last = PRECOUNT_BARS * BEATS;
            for (let beat = 1; beat <= last; beat++) {
                push(beat);
                assert.equal(p.sent('looperRecord').length, 0, `recording started on count-in beat ${beat} of ${last}`);
            }
            push(last + 1);
            assert.equal(p.sent('looperRecord').length, 1, 'recording starts on the next downbeat');
        });
    }

    test(`${file}: a pedal press during the count-in does not cut the recording short`, () => {
        const p = startCountIn(file);
        p.win.updateMetroBeat(0, 1);
        p.looper(S.RECORDING); // the pedal went straight to C++
        p.looper(S.RECORDING);
        assert.equal(p.sent('looperClear').length, 1, 'the early recording is discarded, once');
        p.looper(S.EMPTY);
        for (let beat = 2; beat <= 9; beat++) p.win.updateMetroBeat((beat - 1) % BEATS, beat);
        assert.equal(p.sent('looperRecord').length, 1);
        p.looper(S.RECORDING);
        assert.equal(p.sent('looperClear').length, 1, 'the real recording is kept');
    });

    test(`${file}: a MIDI record press starts the count-in`, () => {
        const p = loadPage(file);
        p.looper(S.EMPTY);
        p.el('preCountToggle').click();
        p.looper(S.RECORDING);
        p.looper(S.RECORDING); // C++ has not handled the clear yet
        assert.equal(p.sent('looperClear').length, 1);
        assert.equal(p.sent('metroStart').length, 1);
    });

    test(`${file}: Stop cancels the count-in`, () => {
        const p = startCountIn(file);
        p.el('btnStop').dispatch('pointerdown');
        for (let beat = 1; beat <= 12; beat++) p.win.updateMetroBeat((beat - 1) % BEATS, beat);
        assert.equal(p.sent('looperRecord').length, 0);
        assert.equal(p.el('stateText').textContent, 'READY');
    });

    test(`${file}: cancelling a count-in over a stopped loop shows STOPPED again`, () => {
        const p = loadPage(file);
        p.looper(S.STOPPED, { length: 4 });
        p.el('preCountToggle').click();
        p.el('btnRecord').dispatch('pointerdown');
        assert.match(p.el('stateText').textContent, /^COUNT IN/);
        p.el('btnStop').dispatch('pointerdown');
        assert.equal(p.el('stateText').textContent, 'STOPPED'); // C++ sends nothing new
    });

    // ── Closing and reopening the plugin window ─────────────────────────────
    test(`${file}: opening the window does not overwrite the tempo in the engine`, () => {
        const p = loadPage(file);
        const pushed = p.events.filter(e => /^metroSet(BPM|BeatsPerBar|NumBars|Patterns)$/.test(e.name));
        assert.deepEqual(pushed, []);
    });

    test(`${file}: opening the window shows the tempo the engine is using`, () => {
        const p = loadPage(file);
        p.clear();
        p.win.syncRhythm(90, 3, 8, 0b001, 0b100, true, false);
        assert.equal(p.el('bpmInput').value, 90);
        assert.equal(p.el('beatsInput').value, 3);
        assert.equal(p.el('barsInput').value, 8);
        assert.ok(p.el('clickToggle').classList.contains('active'));
        const active = id => p.el(id).querySelectorAll('.beat-cell').map(c => c.classList.contains('active'));
        assert.deepEqual(active('accentRow'), [true, false, false]);
        assert.deepEqual(active('regularRow'), [false, false, true]);
        assert.deepEqual(p.events, [], 'showing it sends nothing back');
    });

    test(`${file}: reopening during playback does not restart a running click`, () => {
        const p = loadPage(file);
        p.win.syncRhythm(120, 4, 4, 1, 14, true, true);
        p.looper(S.PLAYING, { length: 8 });
        assert.equal(p.sent('metroStart').length, 0);
        const q = loadPage(file);
        q.win.syncRhythm(120, 4, 4, 1, 14, true, false);
        q.looper(S.RECORDING);
        assert.equal(q.sent('metroStart').length, 1, 'a stopped click still starts with the loop');
    });

    test(`${file}: the Arm button shows what the engine is doing`, () => {
        const p = loadPage(file);
        p.looper(S.EMPTY, { armEnabled: false });
        assert.equal(p.el('btnArmOverdub').classList.contains('active'), false);
        p.clear();
        p.el('btnArmOverdub').dispatch('pointerdown');
        assert.deepEqual(p.sent('setOverdubArm').map(e => [...e.args]), [[1]]);
        p.looper(S.EMPTY, { armEnabled: true });
        assert.equal(p.el('btnArmOverdub').classList.contains('active'), true);
    });

    // ── Keyboard ────────────────────────────────────────────────────────────
    test(`${file}: typing a number in BPM does not trigger the action bound to that key`, () => {
        const p = loadPage(file);
        const keys = new Array(20).fill('');
        keys[2] = 'Digit1'; // Clear!
        keys[0] = 'KeyR';
        p.win.updateKeyBindings(...keys);
        p.clear();
        const typed = p.key('Digit1', 'keydown', p.el('bpmInput'));
        assert.equal(p.sent('looperClear').length, 0);
        assert.ok(!typed.defaultPrevented, 'the digit reaches the field');
        p.key('KeyR', 'keydown', p.el('bpmInput'));
        assert.equal(p.sent('looperRecord').length, 1, 'letters mean nothing in a number field, so they still work');
        p.key('Digit1');
        assert.equal(p.sent('looperClear').length, 1, 'the binding works outside the field');
    });

    test(`${file}: losing the window while the footswitch key is down releases it`, () => {
        const p = loadPage(file);
        const keys = new Array(20).fill('');
        keys[4] = 'Space';
        p.win.updateKeyBindings(...keys);
        p.key('Space');
        assert.equal(p.sent('looperFootswitchDown').length, 1);
        p.fireWindow('blur');
        assert.equal(p.sent('looperFootswitchUp').length, 1);
        p.fireWindow('blur');
        assert.equal(p.sent('looperFootswitchUp').length, 1, 'released only once');
    });

    // ── Things the guide promises ───────────────────────────────────────────
    test(`${file}: the Mapping panel has the MIDI activity dot`, () => {
        const p = loadPage(file);
        assert.ok(p.el('midiActivityDot'), 'no element shows MIDI activity');
        p.win.updateMidiActivity(true);
        assert.ok(p.el('midiActivityDot').classList.contains('midi-active'));
        p.win.updateMidiActivity(false);
        assert.ok(!p.el('midiActivityDot').classList.contains('midi-active'));
    });

    test(`${file}: Settings shows the stored length and layer count`, () => {
        const p = loadPage(file);
        p.win.syncSettings(600, 4, '9.9.9');
        const active = id => p.el(id).querySelectorAll('.settings-opt.active').map(b => b.dataset.value);
        assert.deepEqual(active('maxLenOptions'), ['600']);
        assert.deepEqual(active('maxLayerOptions'), ['4']);
        assert.equal(p.el('helpVersion')?.textContent, '9.9.9');
    });
}
