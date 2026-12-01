BPMN 2.0 流程图的预览与可视化编辑，支持 Activiti / Flowable / Camunda
生成的文件，无需离开 IDE。

## 功能

- **流程图预览**：打开 `.bpmn` / `.bpmn20.xml` / `.bpmn.xml` 文件即渲染
  BPMNDI 图形；没有 `<bpmndi:BPMNDiagram>` 节的流程会自动布局。
- **可视化编辑**：拖动节点（连线自动跟随）、在画布上添加节点和连线、
  删除元素，然后点工具栏的 **保存**，把修改写回 IDE 文档并保存到磁盘
  ——与文本编辑器共用撤销历史。
- **WorkFlow 工具窗口**（右侧）：列出工程里所有 BPMN 文件及其
  `<process>` id / name，支持搜索；也可从编辑器的 **Open In** 菜单打开
  （*BPMN Viewer: Show WorkFlow*）。
- **查看源码**：在内置文本编辑器中打开同一文件。
- 支持把流程图复制为 PNG、导出为 SVG。

## 所需权限及原因

| 权限 | 原因 |
|---|---|
| `ide.commands` | 执行 IDE 的 Save All（`file.save`），把预览里的修改写入磁盘。 |
| `events` | 订阅 `file-saved`，确认文件真正落盘后再回报成功。 |
| `project.read` | WorkFlow 工具窗口要扫描工程里的 BPMN 文件并读取 `<process>` id / name。 |
| `clipboard`（可选） | 「复制图片」按钮把渲染好的流程图复制为 PNG；未授权时仅该按钮不可用。 |

不访问网络，不执行外部进程。

## 快速开始

直接打开任意 `.bpmn` 文件，或从 WorkFlow 工具窗口选择。需要
OpenIDEA 0.1.56 及以上（插件 API 1.19）。
