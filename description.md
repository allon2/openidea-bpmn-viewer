BPMN 2.0 diagram preview and visual editing for OpenIDEA — works with
Activiti, Flowable and Camunda files, without leaving the IDE.

## Features

- **Diagram preview** of `.bpmn` / `.bpmn20.xml` / `.bpmn.xml` files.
  Renders the BPMNDI layout beside the XML; processes without a
  `<bpmndi:BPMNDiagram>` section are laid out automatically.
- **Visual editing**: drag nodes (sequence flows stretch with them), add
  nodes and flows on the canvas, delete elements, then **保存** writes the
  edits back to the IDE document and saves the file to disk — sharing the
  text editor's undo history.
- **WorkFlow tool window** (right side): every BPMN file in the project,
  listed with its `<process>` id / name and searchable. Also reachable from
  the editor's **Open In** menu (*BPMN Viewer: Show WorkFlow*).
- **查看源码**: opens the same file in the built-in text editor.
- Copy the diagram as PNG to the clipboard, export it as SVG.

## Capabilities and why they are needed

| Capability | Why |
|---|---|
| `ide.commands` | Runs the IDE's Save All (`file.save`) so preview edits reach the disk. |
| `events` | Subscribes to `file-saved` to confirm the write before reporting success. |
| `project.read` | The WorkFlow tool window scans the project for BPMN files and reads their `<process>` id / name. |
| `clipboard` *(optional)* | The 复制图片 button copies the rendered diagram as PNG. Without it, only that button is disabled. |

No network access, no process execution.

## Getting started

Open any `.bpmn` file, or use the WorkFlow tool window to pick one from the
project. Requires OpenIDEA 0.1.56+ (plugin API 1.19).
