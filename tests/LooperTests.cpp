// Engine tests. They drive the real processor from a background thread (as a
// host's audio thread would) while the main thread runs the message loop, so
// the lazy layer allocator works as it does in the plugin.
//
//   cmake -S . -B build -DORBITLOOPER_BUILD_TESTS=ON
//   cmake --build build --config Debug --target OrbitLooperTests
//   ctest --test-dir build -C Debug

#include "PluginProcessor.h"
#include <juce_events/juce_events.h>
#include <iostream>

using State = OrbitLooperAudioProcessor::LooperState;
using Action = OrbitLooperAudioProcessor::MidiAction;
using Mode = OrbitLooperAudioProcessor::LoopMode;

namespace {
constexpr double kRate = 48000.0;
constexpr int kBlock = 512;
constexpr int kFootswitchCC = 20;

// Lets every allocation the processor queued for the message thread finish.
void settle() {
  juce::MessageManager::callSync([] {});
}

struct Rig {
  std::unique_ptr<OrbitLooperAudioProcessor> p;
  juce::AudioBuffer<float> block;
  juce::MidiBuffer midi;

  explicit Rig(float maxSeconds = 4.0f, Mode mode = Mode::Dynamic,
               int outputs = 2) {
    juce::MessageManager::callSync([&] {
      p = std::make_unique<OrbitLooperAudioProcessor>();
      if (outputs == 1) {
        auto layout = p->getBusesLayout();
        layout.outputBuses.getReference(0) = juce::AudioChannelSet::mono();
        p->setBusesLayout(layout);
      }
      p->setMaxLoopLength(maxSeconds);
      set("loop_level", 100.0f);
      set("loop_mode", static_cast<float>(mode));
      p->setRateAndBufferSizeDetails(kRate, kBlock);
      p->prepareToPlay(kRate, kBlock);
    });
    p->overdubArmEnabled.store(false);
    p->setMidiCC(Action::Footswitch, kFootswitchCC);
    settle();
  }

  ~Rig() {
    juce::MessageManager::callSync([&] { p.reset(); });
  }

  void set(const char *id, float value) {
    auto *param = p->apvts.getParameter(id);
    param->setValueNotifyingHost(param->convertTo0to1(value));
  }

  State state() const { return static_cast<State>(p->looperState.load()); }

  // Feed a constant level and return the last output block.
  juce::AudioBuffer<float> &run(float level, int samples = kBlock) {
    block.setSize(2, samples, false, false, true);
    for (int ch = 0; ch < 2; ++ch)
      juce::FloatVectorOperations::fill(block.getWritePointer(ch), level,
                                        samples);
    p->processBlock(block, midi);
    midi.clear();
    return block;
  }

  void runBlocks(float level, int count) {
    for (int i = 0; i < count; ++i)
      run(level);
  }

  void footswitch(bool down) {
    midi.addEvent(juce::MidiMessage::controllerEvent(1, kFootswitchCC,
                                                     down ? 127 : 0), 0);
  }

  // Tap: down for one block, up for one block (~21 ms in total).
  void tap(float level) {
    footswitch(true);
    run(level);
    footswitch(false);
    run(level);
    settle();
  }

  // Base loop of `blocks` blocks at the given level, now playing.
  void recordLoop(float level, int blocks) {
    p->triggerRecord();
    runBlocks(level, blocks);
    p->triggerRecord();
    run(0.0f);
    settle();
  }

  // One full-length overdub layer at the given level, now playing.
  void overdub(float level, int blocks) {
    p->triggerOverdub();
    runBlocks(level, blocks);
    p->triggerOverdub();
    run(0.0f);
    settle();
  }

  // Loudest sample over one pass with silent input.
  float loopPeak(int blocks) {
    float peak = 0.0f;
    for (int i = 0; i < blocks; ++i)
      peak = std::max(peak, run(0.0f).getMagnitude(0, kBlock));
    return peak;
  }

  // What hosts and the standalone app do when audio is stopped and started.
  void restartAudio() {
    juce::MessageManager::callSync([&] {
      p->releaseResources();
      p->prepareToPlay(kRate, kBlock);
    });
    settle();
  }
};
} // namespace

class LooperTests : public juce::UnitTest {
public:
  LooperTests() : juce::UnitTest("Looper") {}

  void expectLevel(float actual, float wanted, const juce::String &what) {
    expectWithinAbsoluteError(actual, wanted, 0.001f, what);
  }

  void runTest() override {
    // ── What must keep working ──────────────────────────────────────────────
    beginTest("record, overdub, undo, clear");
    {
      Rig r;
      r.recordLoop(0.25f, 20);
      expect(r.state() == State::PLAYING);
      expectLevel(r.loopPeak(20), 0.25f, "base loop plays back");
      r.overdub(0.5f, 19);
      expectLevel(r.loopPeak(20), 0.75f, "overdub is added");
      r.p->triggerUndo();
      r.run(0.0f);
      expectLevel(r.loopPeak(20), 0.25f, "undo removes only the overdub");
      r.p->triggerClear();
      r.run(0.0f);
      expect(r.state() == State::EMPTY);
      expectLevel(r.loopPeak(20), 0.0f, "clear silences the loop");
    }

    beginTest("a slot reused after undo carries no old audio");
    {
      Rig r;
      r.recordLoop(0.25f, 20);
      r.overdub(0.5f, 19);
      r.p->triggerUndo();
      r.run(0.0f);
      settle();
      r.overdub(0.1f, 2);
      expectLevel(r.loopPeak(20), 0.35f, "only the new overdub is heard");
    }

    beginTest("dynamic mode: an overdub can extend the loop");
    {
      Rig r;
      r.recordLoop(0.25f, 10);
      r.p->triggerOverdub();
      r.runBlocks(0.5f, 15);
      r.p->triggerOverdub();
      r.run(0.0f);
      expect(r.p->loopLengthSeconds.load() > 14 * kBlock / kRate);
    }

    beginTest("settings survive saving and loading");
    {
      Rig a, b;
      juce::MemoryBlock data;
      a.p->setMidiCC(Action::Undo, 77);
      a.p->setKeyBinding(Action::Record, "KeyR");
      a.p->setMaxLayerCount(3);
      juce::MessageManager::callSync([&] {
        a.p->getStateInformation(data);
        b.p->setStateInformation(data.getData(), (int)data.getSize());
      });
      expectEquals(b.p->getMidiCC(Action::Undo), 77);
      expectEquals(b.p->getKeyBinding(Action::Record), juce::String("KeyR"));
      expectEquals(b.p->getMaxLayerCount(), 3);
      expectEquals(b.p->getMaxLoopLength(), 4.0f);
    }

    // ── Losing a recording ──────────────────────────────────────────────────
    beginTest("the loop survives an audio restart");
    {
      Rig r;
      r.recordLoop(0.25f, 20);
      r.overdub(0.5f, 19);
      r.restartAudio();
      expect(r.state() == State::PLAYING, "still playing");
      expectLevel(r.loopPeak(20), 0.75f, "both layers are still there");
      r.overdub(0.1f, 19);
      expectLevel(r.loopPeak(20), 0.85f, "and it can still be overdubbed");
    }

    beginTest("a stopped loop survives an audio restart");
    {
      Rig r;
      r.recordLoop(0.25f, 20);
      r.p->triggerStop();
      r.run(0.0f);
      r.restartAudio();
      expect(r.state() == State::STOPPED);
      r.p->triggerPlay();
      expectLevel(r.loopPeak(20), 0.25f, "plays again");
    }

    beginTest("an audio restart while overdubbing keeps the loop");
    {
      Rig r;
      r.recordLoop(0.25f, 20);
      r.p->triggerOverdub();
      r.runBlocks(0.5f, 5);
      r.restartAudio();
      expect(r.state() == State::PLAYING);
      expectLevel(r.loopPeak(20), 0.75f, "base and the part already played");
    }

    beginTest("changing Global Max Length, then an audio restart, keeps the loop");
    {
      Rig r;
      r.recordLoop(0.25f, 20);
      r.p->setMaxLoopLength(8.0f);
      settle();
      r.restartAudio();
      expectLevel(r.loopPeak(20), 0.25f, "loop kept");
      r.p->triggerClear();
      r.run(0.0f);
      settle();
      r.p->triggerRecord();
      r.runBlocks(0.25f, static_cast<int>(5.0 * kRate / kBlock));
      expect(r.state() == State::RECORDING, "the new length applies after Clear");
    }

    beginTest("with no loop, stopping audio frees and restarts cleanly");
    {
      Rig r;
      r.restartAudio();
      expect(r.state() == State::EMPTY);
      r.recordLoop(0.25f, 20);
      expectLevel(r.loopPeak(20), 0.25f, "records normally");
    }

    beginTest("a different sample rate starts empty");
    {
      Rig r;
      r.recordLoop(0.25f, 20);
      juce::MessageManager::callSync([&] {
        r.p->releaseResources();
        r.p->prepareToPlay(44100.0, kBlock);
      });
      expect(r.state() == State::EMPTY);
      expectLevel(r.loopPeak(20), 0.0f, "no stale audio");
    }

    beginTest("undo during a footswitch overdub removes only that overdub");
    {
      Rig r;
      r.recordLoop(0.25f, 20);
      r.overdub(0.5f, 19);
      r.tap(0.1f);
      expect(r.state() == State::OVERDUBBING);
      r.runBlocks(0.1f, 5);
      r.p->triggerUndo(); // the Undo button, not the hold gesture
      r.run(0.0f);
      expectLevel(r.loopPeak(20), 0.75f, "the earlier overdub is kept");
    }

    // ── Footswitch gestures ─────────────────────────────────────────────────
    beginTest("holding the footswitch undoes the last layer");
    {
      Rig r;
      r.recordLoop(0.25f, 20);
      r.overdub(0.5f, 19);
      r.footswitch(true);
      r.runBlocks(0.1f, static_cast<int>(0.6 * kRate / kBlock));
      r.footswitch(false);
      r.run(0.0f);
      expect(r.state() == State::PLAYING);
      expectLevel(r.loopPeak(20), 0.25f, "previous overdub removed");
    }

    beginTest("hold-to-undo leaves nothing armed");
    {
      Rig r;
      r.recordLoop(0.25f, 200);
      r.overdub(0.5f, 10);
      r.p->overdubArmEnabled.store(true);
      r.footswitch(true); // arms, then the hold undoes
      r.runBlocks(0.0f, static_cast<int>(0.6 * kRate / kBlock));
      r.footswitch(false);
      r.run(0.0f);
      expect(!r.p->overdubArmedForUI.load(), "disarmed");
      r.runBlocks(0.0f, 200);
      expect(r.state() == State::PLAYING, "no overdub starts by itself");
    }

    beginTest("double tap while playing stops and adds no layer");
    {
      Rig r;
      r.recordLoop(0.25f, 20);
      r.runBlocks(0.0f, 40);
      r.tap(0.9f);
      r.tap(0.9f);
      expect(r.state() == State::STOPPED);
      expect(!r.p->hasUndoLayer.load(), "no stray layer");
      r.p->triggerPlay();
      expectLevel(r.loopPeak(20), 0.25f, "the loop is unchanged");
    }

    beginTest("a second tap within 400 ms is a double tap, a later one is not");
    {
      const auto stateAfterSecondTap = [](int ms) {
        Rig r;
        r.recordLoop(0.25f, 60);
        r.runBlocks(0.0f, 40);
        r.tap(0.0f); // takes two blocks
        r.runBlocks(0.0f, static_cast<int>(ms / 1000.0 * kRate / kBlock) - 2);
        r.tap(0.0f);
        return r.state();
      };
      expect(stateAfterSecondTap(375) == State::STOPPED, "375 ms: double tap");
      expect(stateAfterSecondTap(430) == State::PLAYING, "430 ms: two taps");
    }

    beginTest("double tap while overdubbing stops and keeps the overdub");
    {
      Rig r;
      r.recordLoop(0.25f, 40);
      r.tap(0.5f);
      r.runBlocks(0.5f, 36); // past the double-tap window
      r.tap(0.0f);
      r.tap(0.0f);
      expect(r.state() == State::STOPPED);
      expect(r.p->hasUndoLayer.load(), "the overdub is kept");
    }

    beginTest("double tap and hold clears");
    {
      Rig r;
      r.recordLoop(0.25f, 20);
      r.runBlocks(0.0f, 40);
      r.tap(0.0f);
      r.footswitch(true);
      r.runBlocks(0.0f, static_cast<int>(0.6 * kRate / kBlock));
      expect(r.state() == State::EMPTY);
    }

    // ── Automatic end of a fixed-length recording ───────────────────────────
    beginTest("loop starts on the exact sample when the recording is full");
    {
      Rig r(1.0f, Mode::Classic); // 48000 samples = 93.75 blocks
      r.p->inputMuted.store(true);
      r.p->triggerRecord();
      r.runBlocks(0.25f, 93);
      auto &out = r.run(0.5f); // 384 samples recorded, 128 of playback
      expect(r.state() == State::PLAYING);
      expectLevel(out.getMagnitude(0, 384), 0.0f, "muted while recording");
      expectLevel(out.getSample(0, 384), 0.25f, "playback starts at once");
      expectLevel(out.getSample(0, 511), 0.25f, "and the input stays muted");
      // The recording is 47616 samples at 0.25 and 384 at 0.5.
      r.runBlocks(0.0f, 92);
      auto &later = r.run(0.0f); // loop positions 47232..47743
      expectLevel(later.getSample(0, 383), 0.25f, "loop has not drifted");
      expectLevel(later.getSample(0, 384), 0.5f, "loop has not drifted");
    }

    // ── Outputs and metronome ───────────────────────────────────────────────
    beginTest("mono output is not silenced by input pan");
    {
      Rig r(4.0f, Mode::Dynamic, 1);
      r.set("input_pan", -1.0f);
      expectLevel(r.run(0.5f).getSample(0, 100), 0.5f, "panned left");
      r.set("input_pan", 1.0f);
      expectLevel(r.run(0.5f).getSample(0, 100), 0.5f, "panned right");
    }

    beginTest("stereo pan still works");
    {
      Rig r;
      r.set("input_pan", -1.0f);
      auto &out = r.run(0.5f);
      expectLevel(out.getSample(0, 100), 0.5f, "left");
      expectLevel(out.getSample(1, 100), 0.0f, "right");
    }

    beginTest("changing tempo does not fire extra beats");
    {
      Rig r;
      r.p->setMetronomeBPM(30.0f); // one beat every 2 s
      r.p->startMetronomeDSP();
      r.runBlocks(0.0f, static_cast<int>(1.9 * kRate / kBlock));
      expectEquals(r.p->metroTotalBeatCount.load(), 1);
      r.p->setMetronomeBPM(300.0f); // one beat every 0.2 s
      r.runBlocks(0.0f, 4);         // 43 ms
      expectLessOrEqual(r.p->metroTotalBeatCount.load(), 2);
      r.runBlocks(0.0f, static_cast<int>(1.0 * kRate / kBlock));
      expectWithinAbsoluteError(r.p->metroTotalBeatCount.load(), 6, 1);
    }

    // ── MIDI actions with the plugin window closed ──────────────────────────
    beginTest("Monitor, Arm and Bar Mode pedals work without the window");
    {
      Rig r(4.0f, Mode::Classic);
      r.p->setMidiCC(Action::Monitor, 30);
      r.p->setMidiCC(Action::ArmOverdub, 31);
      r.p->setMidiCC(Action::BarMode, 32);
      for (int cc : {30, 31, 32}) {
        r.midi.addEvent(juce::MidiMessage::controllerEvent(1, cc, 127), 0);
        r.run(0.0f);
      }
      r.run(0.0f);
      expect(r.p->inputMuted.load(), "monitor toggled");
      expect(r.p->overdubArmEnabled.load(), "arm toggled");
      expectEquals(r.p->loopMode.load(), static_cast<int>(Mode::Bars));
    }

    // ── Export ──────────────────────────────────────────────────────────────
    beginTest("export writes the loop; a refused export leaves the file alone");
    {
      juce::TemporaryFile temp(".wav");
      const auto file = temp.getFile();
      Rig r;
      r.recordLoop(0.25f, 20);
      r.overdub(0.5f, 19);
      juce::MessageManager::callSync([&] { r.p->exportLoopToWav(file); });
      juce::WavAudioFormat wav;
      std::unique_ptr<juce::AudioFormatReader> reader(
          wav.createReaderFor(file.createInputStream().release(), true));
      expect(reader != nullptr, "a readable WAV");
      if (reader != nullptr) {
        expectEquals((int)reader->lengthInSamples, 20 * kBlock);
        juce::AudioBuffer<float> audio(2, 20 * kBlock);
        reader->read(&audio, 0, 20 * kBlock, 0, true, true);
        expectLevel(audio.getSample(0, 15 * kBlock), 0.75f, "both layers");
      }
      reader.reset();
      const auto size = file.getSize();
      r.p->triggerClear();
      r.run(0.0f);
      juce::MessageManager::callSync([&] { r.p->exportLoopToWav(file); });
      expectEquals(file.getSize(), size);
    }
  }
};

static LooperTests looperTests;

int main() {
  juce::ScopedJuceInitialiser_GUI juceInit;
  int failures = 0;

  std::thread worker([&] {
    struct Runner : juce::UnitTestRunner {
      void logMessage(const juce::String &m) override {
        std::cout << m << std::endl;
      }
    } runner;
    runner.setAssertOnFailure(false);
    runner.runAllTests();
    for (int i = 0; i < runner.getNumResults(); ++i)
      failures += runner.getResult(i)->failures;
    juce::MessageManager::callAsync(
        [] { juce::MessageManager::getInstance()->stopDispatchLoop(); });
  });

  juce::MessageManager::getInstance()->runDispatchLoop();
  worker.join();
  std::cout << (failures == 0 ? "All engine tests passed"
                              : "Engine tests FAILED")
            << std::endl;
  return failures == 0 ? 0 : 1;
}
