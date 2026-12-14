# Magik Ressources Monitor — 1.0.0

Lightweight CPU, RAM, NVIDIA utilization, VRAM, GPU temperature and filesystem-capacity monitoring for ComfyUI. No workflow nodes are added.

## Install

1. Extract `comfyui-magik-ressources-monitor` into `ComfyUI/custom_nodes/`.
2. In your ComfyUI Python environment run `python -m pip install -r custom_nodes/comfyui-magik-ressources-monitor/requirements.txt`.
3. Restart ComfyUI and refresh the browser.
4. Open Settings → Magik Ressources Monitor.

Disable/remove the old Crystools MonitorOnly extension if you want to replace its display. The new extension uses its own settings and endpoints; old preferences are not imported.

## Controls

- The monitor defaults to a movable floating panel. Drag the panel itself to move it; its position is saved in the browser. Drag any corner of the panel to resize the bars; the content resizes immediately while dragging and the size is kept in the Width/Height settings. Top/Bottom placement uses the existing menu container, following the menu's location. Legacy placement uses the old queue menu. If a target is unavailable the panel floats.
- Toggle individual measurements, or individual GPU sensors in Settings. GPU cards show the GPU number alongside a short model name derived from the device name (for example `3090` for an RTX 3090, `4070TIS` for a 4070 Ti Super).
- Refresh is **seconds between updates**: `0.25` means four times per second, `2` means once every two seconds. `0` pauses. The backend accepts intervals of 0.25–60 seconds; pause is handled locally without requests. The requested interval is also sent to the server and used as its minimum shared cache window, so the server never samples hardware faster than demanded.
- Hidden tabs stop polling. Each tab has independent settings; no global settings are mutated by a browser.
- Width, height, animation and numbers-only settings apply to every placement mode.
- Enable filesystem capacity and enter the mount point in Settings. Disk capacity is refreshed approximately every 15 seconds on demand. An unavailable/slow mount does not block CPU/GPU sampling.
- Hover readings for exact used/total memory and observed peaks. Peaks are kept for this browser session only and are independent for RAM, every GPU and every disk. They represent sampled peaks, not every transient allocation.

## Reliability and design

Hardware snapshots are demand-driven, cached for at least 250 ms and serialized across clients. There is no permanently running polling worker, websocket broadcast, global start/stop event, or CUDA/PyTorch dependency. CPU deltas use a sampler-owned baseline across request threads. The first CPU reading is unavailable while that baseline is established.

NVIDIA discovery retries with an escalating backoff (10 s, doubling up to 5 min) if initialization fails, and only warns for the first few failures so systems without NVIDIA hardware stay quiet. Individual sensor failures retry after 5 seconds without disabling other devices or measurements. Missing values display an em dash, failed connections invalidate readings, and paused/stale states are explicit. API settings are read-only query parameters with finite interval and mount validation; the interval parameter doubles as the server-side cache window. No arbitrary GPU indexing endpoint is exposed.

The status endpoint reports hardware readings and the list of mount points to any client that can reach the ComfyUI server. ComfyUI has no built-in authentication, so treat network exposure of this endpoint like any other local server.

NVML initialization is lazy. Shutdown is idempotent and registered with `atexit`. Disk sampling uses at most one short-lived daemon worker at a time; a system call stuck in the OS cannot be cancelled by Python, but it cannot block CPU/GPU reads or process exit. CPU/GPU requests run outside the ComfyUI event loop. Hardware libraries themselves can still block inside driver/system calls; browser requests time out after five seconds.

## Interpretation

CPU is a whole-system average. RAM used is total minus available so it agrees with the displayed pressure percentage, including Linux cache semantics. GPU/VRAM are device-wide, not ComfyUI-only or PyTorch allocator statistics. Disk means occupied filesystem capacity, not activity, throughput or latency. This tool does not log history or diagnose microfreezes.

## Validation

Run `python -m unittest discover -s tests -v` from this folder. Tests use fake NVIDIA sensors and controlled system readings to verify recovery, device isolation, request validation, cache sharing, independent instances, shutdown, the route status mapping and the GPU init backoff. Run `node tests/test_frontend.cjs` for independent peak tracking, unavailable-state and recovery checks, and `node tests/test_frontend_lifecycle.cjs` for the poll/changed/visibility lifecycle. JavaScript syntax can be checked with `node --check web/monitor.js`.

Full integration with a real ComfyUI server and NVIDIA driver must be verified on the target system.

## Attribution

Based on the monitoring scope and interface of ComfyUI-Crystools-MonitorOnly by BobRandomNumber, derived from ComfyUI-Crystools by Crystian. Backend and frontend refactored for Magik Ressources Monitor. The original MIT license and copyright notice are preserved in LICENSE.
