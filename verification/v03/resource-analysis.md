# V03 Resource Analysis

Date: 2026-12-31 (runs); report captured 2027-01-01. Scope: sampled host process counts and working sets during V03 Node and browser runs. No product or test behavior was changed. Raw samples are the `*.resources.jsonl` files under raw/node-experiments and raw/browser (sequence and input records: [node sequence](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v03/raw/node-experiments/sequence.log), [browser inputs](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v03/raw/browser/inputs.before.json)).

## Sampler and caveats

[tools/run-and-sample.mjs](tools/run-and-sample.mjs) wraps each command and samples the Windows host with PowerShell `Get-CimInstance Win32_Process`. It sums processes whose names are `node.exe`, `chrome.exe`, `msedge.exe`, and `powershell.exe` by class (`node`, `chrome`, `msedge`, `powershell`, and `total` = all four), recording process count, summed working set (`ws`), and cumulative CPU time (`cpu`) at each sample. The sampler interval was **5,000 ms for Node runs** and **10,000 ms for browser runs**.

Important limits:

- Samples are **system-wide**, not filtered to run-owned processes. Unrelated background browser/editor/terminal processes are included; for example the first browser samples already show about 14 `chrome.exe` processes and ~1.2 GiB of Chrome working set before test work ramps up.
- Working set is a point-in-time Windows working-set sum, not private bytes, commit charge, or an OS-level peak. A 5-10 s sampler can miss short spikes, and startup/cleanup transients can be missed between samples.
- Process counts are total matching processes, not a per-run process tree, and `total` excludes any other executable names. Counts can exceed the Node/browser worker limits because tests spawn servers, workers, nested runners, and browser helper processes.
- The host has 34,192,400,384 bytes total memory (~31.85 GiB) and 8 logical CPUs; the browser manifest captured 14,902,411,264 bytes (~13.88 GiB) free before the series. Memory is reported against the ~31.85 GiB host total; no continuous free-memory low-water mark was logged.
- Raw CPU is cumulative matching-process CPU time; this report does not derive CPU utilization percentages. No per-process peak CPU or GPU data is available.

## Node regression resource peaks

| Mode | Samples | Peak total ws | Peak node ws | Peak Chrome ws | Peak total processes | Peak node processes | Peak Chrome processes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Default (7 workers) | 54 | 4.77 GiB | 3.07 GiB | 1.87 GiB | 58 | 39 | 24 |
| c1 | 145 | 3.03 GiB | 1.50 GiB | 1.63 GiB | 39 | 20 | 22 |
| c2 | 82 | 3.29 GiB | 1.90 GiB | 1.81 GiB | 41 | 23 | 22 |
| c4 | 57 | 4.44 GiB | 2.69 GiB | 1.80 GiB | 54 | 33 | 22 |

Default's sampled peak is higher than c1/c2/c4 (4.77 GiB total, 3.07 GiB Node, 58 processes), while still leaving ample host memory headroom. c4 is close but lower in sampled peaks and 5.1% slower in wall time. Raw files: [default](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v03/raw/node-experiments/node-default.resources.jsonl), [c1](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v03/raw/node-experiments/node-c1.resources.jsonl), [c2](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v03/raw/node-experiments/node-c2.resources.jsonl), [c4](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v03/raw/node-experiments/node-c4.resources.jsonl).

## Browser resource peaks

Each value is the peak within that single run's samples. Working sets are in GiB (binary, 1 GiB = 1,073,741,824 bytes), rounded to two decimals.

| Run | Configuration | Samples | Peak total ws | Peak node ws | Peak Chrome ws | Peak total processes |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| serial-1 | Serial | 80 | 3.65 GiB | 1.76 GiB | 2.11 GiB | 46 |
| serial-2 | Serial | 81 | 3.34 GiB | 1.40 GiB | 2.11 GiB | 41 |
| serial-3 | Serial | 83 | 3.65 GiB | 1.72 GiB | 2.28 GiB | 46 |
| shard2-1 | 2-shard formal | 49 | 5.00 GiB | 2.66 GiB | 2.61 GiB | 64 |
| shard2-2 | 2-shard formal | 49 | 4.27 GiB | 1.91 GiB | 2.62 GiB | 54 |
| shard2-3 | 2-shard formal | 47 | 4.82 GiB | 2.24 GiB | 2.56 GiB | 58 |
| shard3-1 | 3-shard formal | 39 | 5.69 GiB | 2.64 GiB | 3.00 GiB | 72 |
| shard3-2 | 3-shard formal | 40 | 5.32 GiB | 2.81 GiB | 3.20 GiB | 67 |
| shard3-3 | 3-shard formal (failed) | 40 | 5.53 GiB | 2.60 GiB | 3.36 GiB | 68 |
| diag-shard3-1 | 3-shard diagnostic | 39 | 5.75 GiB | 2.84 GiB | 3.32 GiB | 73 |
| diag-shard4-1 | 4-shard diagnostic | 37 | 6.45 GiB | 3.26 GiB | 3.46 GiB | 80 |

No sampler error records were observed in any browser file (all lines parsed as samples). Raw files follow `raw/browser/browser-<run>.resources.jsonl`, for example [browser-serial-1.resources.jsonl](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v03/raw/browser/browser-serial-1.resources.jsonl), [browser-shard2-1.resources.jsonl](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v03/raw/browser/browser-shard2-1.resources.jsonl), [browser-shard3-1.resources.jsonl](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v03/raw/browser/browser-shard3-1.resources.jsonl), [browser-shard3-3.resources.jsonl](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v03/raw/browser/browser-shard3-3.resources.jsonl), [browser-diag-shard3-1.resources.jsonl](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v03/raw/browser/browser-diag-shard3-1.resources.jsonl), and [browser-diag-shard4-1.resources.jsonl](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v03/raw/browser/browser-diag-shard4-1.resources.jsonl).

### Summary by browser configuration

- Serial (3 runs): total peak 3.34-3.65 GiB; Node peak 1.40-1.76 GiB; Chrome peak 2.11-2.28 GiB; 41-46 processes.
- 2-shard formal (3 runs): total peak 4.27-5.00 GiB; Node peak 1.91-2.66 GiB; Chrome peak 2.56-2.62 GiB; 54-64 processes.
- 3-shard formal (3 runs): total peak 5.32-5.69 GiB; Node peak 2.60-2.81 GiB; Chrome peak 3.00-3.36 GiB; 67-72 processes.
- 3-shard diagnostic: 5.75 GiB total; 2.84 GiB Node; 3.32 GiB Chrome; 73 processes.
- 4-shard diagnostic: 6.45 GiB total; 3.26 GiB Node; 3.46 GiB Chrome; 80 processes.

4-shard diagnostic exceeded the 3-shard diagnostic by 0.70 GiB total (about +12.2%), 0.42 GiB Node (+14.8%), 0.14 GiB Chrome (+4.2%), and 7 processes (+9.6%). The 2-shard qualified candidate stayed at or below 5.00 GiB total, roughly 15.7% of host total memory, and 64 processes in its highest sample. All values include host background processes, so run-attributable usage is lower than the table values. There is no evidence of resource exhaustion in the qualified 2-shard series; the 3-shard failure is a UI/dialog interaction timeout, not a sampled memory or process-count exhaustion.

## Related

- [V03 overview](README.md)
- [Node concurrency results](node-concurrency.md)
- [Browser sharding results](browser-sharding.md)
- [Qualification and limits](qualification.md)
