# BPMN Viewer for OpenIDEA (English)

An [OpenIDEA](https://github.com/l0ng-ai/openidea) plugin that previews and
edits BPMN 2.0 process diagrams (Activiti / Flowable / Camunda) without leaving
the IDE. Open any `.bpmn` file to see it rendered, drag to edit and save the
changes back to the file; the WorkFlow tool window on the right lists every
diagram in the project.

[中文说明](README.md)

## Features

- **Diagram preview** of `.bpmn` / `.bpmn20.xml` / `.bpmn.xml` files: renders
  the BPMNDI layout beside (or instead of) the XML.
- **Visual editing**: drag nodes (flows stretch automatically), add nodes and
  sequence flows on the canvas, delete elements, and save back to the
  document — the toolbar 保存 button writes the edits into the IDE document
  and saves the file to disk (shared undo history with the text editor).
- **WorkFlow tool window** (right side): lists every BPMN file in the project
  with its `<process>` id / name, searchable; double-click a row to open it.
  Reachable from the editor's **Open In** menu too (*BPMN Viewer: Show
  WorkFlow*).
- **查看源码 (View Source)** button: opens the file in the IDE's built-in text
  editor (the same document, undo history and Save).
- Auto-layout for processes that have no `<bpmndi:BPMNDiagram>` section.
- Copy the diagram as PNG to the clipboard, export it as SVG.

## Capabilities and why they are needed

| Capability | Why |
|---|---|
| `ide.commands` | Runs the IDE's Save All (`file.save`) to write preview edits to disk, after the page has written them into the document. |
| `events` | Subscribes to `file-saved` so the preview can confirm the file was really written to disk before reporting success. |
| `project.read` | The WorkFlow tool window scans the project for BPMN files (`Project::find_files`) and reads them to extract `<process>` id/name. |
| `clipboard` *(optional)* | The 复制图片 button copies the rendered diagram as a PNG. Without the grant only that button is disabled; everything else works. |

No network access, no process execution.

## Building

Requires a Rust toolchain with the `wasm32-wasip2` target. The SDK dependency
in `Cargo.toml` points at the OpenIDEA plugin SDK by git tag; to build against
a local SDK checkout instead, point it at `sdk/rust/openidea-plugin` of that
checkout.

```sh
cargo build --target wasm32-wasip2 --release
# dist/plugin.wasm is the component referenced by plugin.toml
```

Or with the `openidea-plugin` CLI, which also validates the package:

```sh
openidea-plugin build
openidea-plugin check .
```

## Installing

- **From the marketplace:** Settings › Plugins › Available › *BPMN Viewer*
  (listed in the [community registry](https://github.com/l0ng-ai/openidea-plugins)).
- **From a package file:** Settings › Plugins › _Install Plugin from Package
  File…_ with the `allon2.bpmn-viewer-<version>.oiplugin` attached to a
  [release](https://github.com/allon2/openidea-bpmn-viewer/releases).
- **For development:** `openidea-plugin link .` loads the folder directly;
  the edit loop is `openidea-plugin build` then Settings › Plugins › _Reload_.

Requires OpenIDEA 0.1.56+ (plugin API 1.19: Open In menu entries and
`editor.open-as-text`).

## Licence

[MIT](LICENSE)
