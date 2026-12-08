# Analysis view (`ui/src/panels/analysis/`)

The Analysis view runs and shows the offline analyses: transient (Simulate), AC, DC sweep, operating point, noise, pole-zero, loop gain, parameter step and tolerance. `state.ts` holds the chosen kind, the parameters per kind and the last result. `SimSetup.tsx` and `fields.ts` are the setup dialog, `AnalysisView.tsx` is the view, and `WaveView.tsx` is the waveform viewer (Canvas2D, with a WebGL2 path in `plotGl.ts`). The runs go to the Rust engine through the worker pool of `pool.ts` and `analysis.worker.ts` (`engineRun.ts`, `tranCore.ts`), called from `shell/adapters.ts`. The files named after one analysis (`loopGain.ts`, `noisePz.ts`, `tolerance.ts`, `toleranceRun.ts`, `stepRuns.ts`) hold its setup, run and pure statistics, and the `*View.tsx` files show its result. Tests: the `ui/tests` files named for the pure modules, for example `auto-step.test.mjs`, `estimate.test.mjs`, `tolerance.test.mjs` and `decimate.test.mjs`, run with `node --test`.

## Files

| File | What it does |
|---|---|
| `AnalysisMenu.tsx` | Right-click menu of the Analysis plot, the live scope menu for a finished run. |
| `AnalysisView.tsx` | The view: analysis kind bar, run and setup, waveform viewer with panes, cursors, Bode, FFT and operating point table. |
| `KickNotice.tsx` | The start-up kick offer after a transient that sat balanced. |
| `LoopView.tsx` | Result of a loop-gain analysis: Bode plot with crossover, phase margin and gain margin. |
| `NoiseView.tsx` | Result of a noise analysis: density plot with each part's share and integrated noise. |
| `NotesChip.tsx` | The chip that lists the notes about a result, one per sentence. |
| `PzView.tsx` | Result of a pole-zero analysis: roots on the s-plane and a table of frequency, Q and damping. |
| `ScrubTrack.tsx` | Scrub track for the playhead of the scope and the Analysis plots. |
| `SignalList.tsx` | The searchable "All signals" list beside the plot for runs with many traces. |
| `SimSetup.tsx` | The Simulation setup dialog with a tab per analysis. |
| `TolView.tsx` | Result of a tolerance analysis: overlaid runs, histogram with yield, sensitivity. |
| `WaveView.tsx` | The waveform viewer: decimated drawing, box zoom, wheel zoom, pan, cursors, panes, log x for Bode and FFT. |
| `analysis.worker.ts` | Worker that runs one offline transient or one WASM engine analysis per message. |
| `autoStep.ts` | The rule for the transient maximum step when the setup says Auto, with the reason in words. |
| `autoStepDoc.ts` | The Auto step of a circuit document and the transient setup with it filled in. |
| `autostep.css` | Styles of the Auto step in the setup dialog and the toolbar. |
| `axisLabels.ts` | Tick labels of plot axes with enough digits and an offset for tiny spans. |
| `csvWrite.ts` | CSV of a plot, written in pieces on the desktop for long runs. |
| `decimate.ts` | Min and max pyramid decimation: one pair per pixel column. |
| `engineError.ts` | Plain words for an engine failure: summary, likely cause, what to try. |
| `engineRun.ts` | Offline analyses on the Rust engine in the worker pool, with the JS engine as fallback. |
| `estimate.ts` | How long a transient will take, and the faster choice to offer when it is long. |
| `fields.ts` | Setup fields, each with a one-line explanation, and the defaults. |
| `fit.ts` | Fits a plot's vertical axis to the data in view. |
| `live.css` | Style of the chip shown while a long Simulate transient plots live. |
| `live.ts` | The plot of a long Simulate transient while it runs (desktop app). |
| `loopGain.ts` | Loop-gain analysis: setup defaults, the break point and the run. |
| `noisePz.ts` | Noise and pole-zero analyses: setup defaults and the run. |
| `noisepz.css` | Styles of the noise and pole-zero results. |
| `notes-chip.css` | Styles of the notes chip and its panel. |
| `oscKick.ts` | The start-up kick for oscillators that sit at a perfect balance. |
| `oscKickRun.ts` | Applies the start-up kick in a Simulate transient, only when the run sat still. |
| `panes.ts` | Add and remove panes of the transient plot and move a trace to another. |
| `plotGl.ts` | Draws the Analysis plot traces with WebGL2, falling back to Canvas2D when it cannot. |
| `pool.ts` | Worker pool for offline analyses, one transient per core for a parameter step. |
| `probeColours.ts` | Gives every probed trace the colour of its probe. |
| `probeSignals.ts` | Maps engine signals to the probes that read them under their own names. |
| `probed.ts` | What an analysis plots: the circuit's probes plus cross-probed traces. |
| `reference.ts` | Keep as reference: draws a kept result dashed behind later runs. |
| `runMemory.ts` | Estimates how big an ngspice transient is heading to be (desktop app). |
| `runStep.ts` | Every Simulate run as numbered steps with their own progress. |
| `setup-check.ts` | Says before the run what a refused setup looks like. The Setup dialog greys Run with it. |
| `setup-text.ts` | Plain-language summaries of the selected analysis setup shared by the dialog and reports. |
| `spiceNames.ts` | The ngspice deck's names of nets and parts and the lookup of a result's series by them. |
| `state.ts` | Analysis view state: kind, parameters per kind, last result, cross-probed traces. |
| `stepRuns.ts` | What a parameter step runs: per part value, temperature or supply and temperature corner. |
| `synthetic.ts` | Synthetic analysis results (`synthesize`, `fftOf`) that `shell/adapters.ts` returns when no engine result exists. |
| `timeLeft.ts` | The percent and time left shown on a run's progress line. |
| `tipFit.ts` | Where the waveform hover card goes and how much of it fits. |
| `tolerance.css` | Styles of the tolerance result. |
| `tolerance.ts` | Tolerance analysis, pure part: result shapes, statistics, yield, sensitivity, histogram, CSV. |
| `toleranceRun.ts` | Tolerance run: toleranced parts, the plan from the engine, the runs in the worker pool. |
| `tranCore.ts` | Offline transient, pure: runs in the worker pool or on the UI thread. |
| `tranFrame.ts` | A frame of circuit state out of a finished transient at one moment. |
| `tranReadout.ts` | Makes the readouts follow the Analysis plot's playhead. |
| `types.ts` | Result shapes shared by the setup dialog, the viewer and the engine adapter (`AnalysisKind`, `Series`, `OpResult`). |
| `view-options.ts` | Display options of the plot: visible traces, panes, y scale, statistics. |
| `view-state.ts` | Module signals for those options, kept across kind and mode switches. |
| `viewMemory.ts` | Remembers the plot zoom per analysis tab while results are open. |
| `waveDraw.ts` | Pixel-column bands for plots with many traces. |
| `waveLink.ts` | Signals shared by the waveform plot and the signal list (hovered trace). |
