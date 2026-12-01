# BPMN Viewer for OpenIDEA

一个 [OpenIDEA](https://github.com/l0ng-ai/openidea) 插件：在 IDE 内直接预览和编辑
BPMN 2.0 流程图（Activiti / Flowable / Camunda），无需离开 IDE。打开任意 `.bpmn`
文件即可看到渲染好的流程图，拖动节点即可编辑并把修改保存回文件；右侧的 WorkFlow
工具窗口会列出工程里的全部流程图。

[English](README.en.md)

## 功能

- **流程图预览**：打开 `.bpmn` / `.bpmn20.xml` / `.bpmn.xml` 文件即渲染
  BPMNDI 图形，可以和 XML 并排查看，也可以单独显示。
- **可视化编辑**：拖动节点（连线自动跟随）、在画布上添加节点和连线、
  删除元素，然后点工具栏的 **保存**，把修改写回 IDE 文档并保存到磁盘
  ——与文本编辑器共用撤销历史。
- **WorkFlow 工具窗口**（右侧）：列出工程里所有 BPMN 文件及其
  `<process>` id / name，支持搜索；双击某一行即可打开。也可以从编辑器的
  **Open In** 菜单进入（*BPMN Viewer: Show WorkFlow*）。
- **查看源码** 按钮：在 IDE 内置的文本编辑器中打开该文件（同一个文档，
  共用撤销历史和保存）。
- 没有 `<bpmndi:BPMNDiagram>` 节的流程会自动布局。
- 支持把流程图复制为 PNG、导出为 SVG。

## 所需权限及原因

| 权限 | 原因 |
|---|---|
| `ide.commands` | 执行 IDE 的 Save All（`file.save`），在页面把修改写入文档之后把文件保存到磁盘。 |
| `events` | 订阅 `file-saved`，确认文件真的落盘了再回报页面。 |
| `project.read` | WorkFlow 工具窗口要扫描工程里的 BPMN 文件（`Project::find_files`），并读取其中的 `<process>` id / name。 |
| `clipboard`（可选） | 「复制图片」按钮把渲染好的流程图复制为 PNG；未授权时仅该按钮不可用，其余功能不受影响。 |

不访问网络，不执行外部进程。

## 构建

需要装有 `wasm32-wasip2` target 的 Rust 工具链。`Cargo.toml` 里的 SDK 依赖
指向按 git tag 锁定的 OpenIDEA 插件 SDK；如果要对着本地 SDK 源码开发，把
依赖改回那份 checkout 里的 `sdk/rust/openidea-plugin` 即可。

```sh
cargo build --target wasm32-wasip2 --release
# dist/plugin.wasm 就是 plugin.toml 里引用的组件
```

也可以用 `openidea-plugin` CLI，它会顺带校验整个包：

```sh
openidea-plugin build
openidea-plugin check .
```

## 安装

- **从插件市场**：Settings › Plugins › Available › *BPMN Viewer*
  （收录在[社区注册表](https://github.com/l0ng-ai/openidea-plugins)里）。
- **从安装包文件**：Settings › Plugins › _Install Plugin from Package
  File…_，选择 [Release](https://github.com/allon2/openidea-bpmn-viewer/releases)
  里的 `allon2.bpmn-viewer-<version>.oiplugin`。
- **开发调试**：`openidea-plugin link .` 直接加载目录；改完执行
  `openidea-plugin build`，再到 Settings › Plugins › _Reload_ 重新加载。

需要 OpenIDEA 0.1.56 及以上（插件 API 1.19：Open In 菜单项和
`editor.open-as-text`）。

## 许可

[MIT](LICENSE)
