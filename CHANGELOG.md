# Changelog

## 0.1.0

First release.

- BPMN 2.0 diagram preview for `.bpmn` / `.bpmn20.xml` / `.bpmn.xml`
  (Activiti / Flowable / Camunda).
- Visual editing: move nodes, add nodes and sequence flows, delete
  elements; the toolbar **保存** button writes the edits into the IDE
  document and saves the file to disk.
- WorkFlow tool window listing every BPMN file in the project, with search;
  also available from the editor's **Open In** menu.
- **查看源码** button: opens the file in the built-in text editor.
- Auto-layout for processes that have no `<bpmndi:BPMNDiagram>` section.
- Copy the diagram as PNG, export it as SVG.
