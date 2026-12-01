//! 集成测试：验证「保存到磁盘」消息链路的组件逻辑。
//!
//! 用 SDK 自带的 mock host（native，cargo test 直接跑）：
//! 1. 注册 mock 的 `file.save` 命令（模拟 IDE 的 Save All，发出 file-saved）；
//! 2. 以编辑器上下文调用 Views::handle 收到页面消息 `{"op":"save-file"}`；
//! 3. 断言 `file.save` 被执行、file-saved 到达后组件向视图回传 "saved"。
//! 4. 无 ide.commands 权限时回传 save-error:…（denied）。

use openidea_plugin::mock::MockHost;
use openidea_plugin::{Event, Invocation, Plugin};

// 直接引用组件实现（同 crate）。
use openidea_plugin_bpmn_viewer::BpmnViewer;
use openidea_plugin::views::Views;

#[test]
fn save_message_executes_file_save_and_reports_back() {
    let mock = MockHost::install().with_capabilities(&["ide.commands", "events"]);
    // 模拟 IDE：file.save = Save All，落盘后发 file-saved 事件。
    mock.on_command("file.save", |arg| {
        assert!(arg.is_none());
        Ok(Some("saved".into()))
    });
    mock.open_editor("/project/diagram.bpmn", "xml", "<process/>", &[]);

    let mut plugin = BpmnViewer::default();
    plugin
        .activate(&openidea_plugin::Context {
            plugin_id: "allon2.bpmn-viewer".into(),
            plugin_version: "0.2.0".into(),
            api_version: "1.18".into(),
            capabilities: vec!["ide.commands".into()],
        })
        .unwrap();

    // 页面 postMessage → ViewEvent::Message。
    let ctx: Invocation = mock.invocation();
    plugin
        .handle("bpmn", openidea_plugin::views::ViewEvent::Message("{\"op\":\"save-file\"}".into()), &ctx)
        .unwrap();

    // file.save 已执行；此时组件还挂着待确认的路径。
    assert_eq!(mock.view_messages().len(), 0, "落盘前不应有回执");

    // IDE 落盘后发 file-saved（全路径）→ 组件应回传 "saved"。
    plugin.handle_events(&[Event::FileSaved("/project/diagram.bpmn".into())], &ctx);
    assert_eq!(mock.view_messages(), vec![("bpmn".into(), "saved".into())]);
}

#[test]
fn save_without_permission_reports_denied_to_the_page() {
    // 没有 ide.commands：execute_command 返回 Denied。
    let mock = MockHost::install().with_capabilities(&["events"]);
    mock.open_editor("/project/diagram.bpmn", "xml", "<process/>", &[]);

    let mut plugin = BpmnViewer::default();
    plugin
        .activate(&openidea_plugin::Context {
            plugin_id: "allon2.bpmn-viewer".into(),
            plugin_version: "0.2.0".into(),
            api_version: "1.18".into(),
            capabilities: vec![],
        })
        .unwrap();

    let ctx: Invocation = mock.invocation();
    // run_command 会把 Denied 作为错误返回；Views::handle 应把它转成回执后不再向上抛。
    let result = plugin.handle(
        "bpmn",
        openidea_plugin::views::ViewEvent::Message("{\"op\":\"save-file\"}".into()),
        &ctx,
    );
    assert!(result.is_ok(), "denied 应转成页面回执而不是让视图事件失败");
    let msgs = mock.view_messages();
    assert_eq!(msgs.len(), 1);
    assert_eq!(msgs[0].0, "bpmn");
    assert!(msgs[0].1.starts_with("save-error:"), "got {:?}", msgs[0]);
}

#[test]
fn file_saved_for_another_file_keeps_waiting() {
    let mock = MockHost::install().with_capabilities(&["ide.commands", "events"]);
    mock.on_command("file.save", |_| Ok(Some("saved".into())));
    mock.open_editor("/project/diagram.bpmn", "xml", "<process/>", &[]);

    let mut plugin = BpmnViewer::default();
    plugin
        .activate(&openidea_plugin::Context {
            plugin_id: "allon2.bpmn-viewer".into(),
            plugin_version: "0.2.0".into(),
            api_version: "1.18".into(),
            capabilities: vec!["ide.commands".into()],
        })
        .unwrap();

    let ctx: Invocation = mock.invocation();
    plugin
        .handle("bpmn", openidea_plugin::views::ViewEvent::Message("{\"op\":\"save-file\"}".into()), &ctx)
        .unwrap();

    // 别的文件先保存了：不应回执，继续等。
    plugin.handle_events(&[Event::FileSaved("/project/other.txt".into())], &ctx);
    assert!(mock.view_messages().is_empty());

    // 我们的文件落盘：回执到达。
    plugin.handle_events(&[Event::FileSaved("/project/diagram.bpmn".into())], &ctx);
    assert_eq!(mock.view_messages(), vec![("bpmn".into(), "saved".into())]);
}

// ---- 「工作流」工具窗口（右侧 web 视图：搜索框 + 文件/id/name 三列）----
//
// 页面协议（openidea.postMessage ⇄ ViewEvent::Message）：
// - 页面发 `{"op":"list"}` → 组件回 `{"op":"entries","entries":[…]}`；
// - 页面发 `open:<绝对路径>` → 组件 host::open_editor 打开该文件。

mod workflow {
    use openidea_plugin::mock::MockHost;
    use openidea_plugin::{Invocation, Plugin};
    use openidea_plugin::views::{ViewEvent, Views};
    use openidea_plugin_bpmn_viewer::BpmnViewer;

    fn plugin() -> BpmnViewer {
        let mut p = BpmnViewer::default();
        p.activate(&openidea_plugin::Context {
            plugin_id: "allon2.bpmn-viewer".into(),
            plugin_version: "0.2.0".into(),
            api_version: "1.18".into(),
            capabilities: vec!["project.read".into(), "events".into()],
        })
        .unwrap();
        p
    }

    /// 发 list 请求，返回组件回传给页面的 JSON（若有）。
    fn list(plugin: &mut BpmnViewer, mock: &MockHost) -> Option<String> {
        let ctx: Invocation = mock.invocation();
        plugin.handle("workflow", ViewEvent::Message("{\"op\":\"list\"}".into()), &ctx).unwrap();
        mock.view_messages().last().map(|(_, m)| m.clone())
    }

    #[test]
    fn list_returns_entries_with_process_id_and_name() {
        let mock = MockHost::install().with_capabilities(&["project.read", "events"]);
        mock.add_file(
            "src/main/resources/process/BudgetProcess.bpmn",
            r#"<?xml version="1.0"?>
<definitions xmlns="http://www.omg.org/spec/BPMN/20100524/MODEL">
  <process id="budgetProcess" name="Budget process" isExecutable="true">
    <startEvent id="start"/>
  </process>
</definitions>"#,
        );
        mock.add_file(
            "flows/leave.bpmn20.xml",
            r#"<definitions>
  <process id="leaveProcess" name="请假流程"/>
  <process id="leaveProcessV2" name="请假流程 V2"/>
</definitions>"#,
        );
        mock.add_file("docs/readme.md", "hi");

        let mut plugin = plugin();
        let json = list(&mut plugin, &mock).expect("应回传 entries");

        assert!(json.contains("\"op\":\"entries\""), "{json}");
        // 两条消息里都按 (文件名, id) 排序：BudgetProcess 在前
        assert!(json.contains("\"file\":\"BudgetProcess.bpmn\""), "{json}");
        assert!(json.contains("\"id\":\"budgetProcess\""), "{json}");
        assert!(json.contains("\"name\":\"Budget process\""), "{json}");
        // rel 是工程根相对路径（第三列显示）
        assert!(
            json.contains("\"rel\":\"src/main/resources/process/BudgetProcess.bpmn\""),
            "{json}"
        );
        // 一个文件两个 process → 两行
        assert!(json.contains("\"id\":\"leaveProcess\""), "{json}");
        assert!(json.contains("\"id\":\"leaveProcessV2\""), "{json}");
        assert!(json.contains("\"name\":\"请假流程\""), "{json}");
        // 无关文件不出现
        assert!(!json.contains("readme.md"), "{json}");
    }

    #[test]
    fn list_with_no_bpmn_files_returns_empty_entries() {
        let mock = MockHost::install().with_capabilities(&["project.read", "events"]);
        mock.add_file("src/Main.java", "class Main {}");

        let mut plugin = plugin();
        let json = list(&mut plugin, &mock).expect("空列表也要回传");
        assert_eq!(json, "{\"op\":\"entries\",\"entries\":[]}", "{json}");
    }

    #[test]
    fn list_without_project_read_returns_empty_entries() {
        // 未授权 project.read：find_files 失败，页面收到空列表并自行提示。
        let mock = MockHost::install().with_capabilities(&["events"]);
        mock.add_file("a.bpmn", "<process id=\"x\"/>");

        let mut plugin = plugin();
        let json = list(&mut plugin, &mock).expect("denied 也应回传空列表");
        assert_eq!(json, "{\"op\":\"entries\",\"entries\":[]}", "{json}");
    }

    #[test]
    fn open_message_opens_the_file_in_the_editor() {
        let mock = MockHost::install().with_capabilities(&["project.read", "events"]);
        mock.add_file("flows/leave.bpmn", "<definitions/>");

        let ctx: Invocation = mock.invocation();
        let mut plugin = plugin();
        plugin
            .handle(
                "workflow",
                ViewEvent::Message("open:/project/flows/leave.bpmn".into()),
                &ctx,
            )
            .unwrap();

        // mock 的 open_editor 会把焦点编辑器切到该文件
        assert_eq!(mock.editor_text(), "<definitions/>");
    }

    #[test]
    fn broken_process_tag_does_not_panic_and_skips_the_process() {
        let mock = MockHost::install().with_capabilities(&["project.read", "events"]);
        // <processRef 不该被当成 <process>；引号未闭合的 process 也不 panic
        mock.add_file(
            "weird.bpmn",
            "<collaboration><participant processRef=\"p1\"/></collaboration><process id=\"broken",
        );

        let mut plugin = plugin();
        let json = list(&mut plugin, &mock).expect("应回传 entries");
        // 没有解析出任何 <process> → 一行占位（file 有值，id/name 空）
        assert!(json.contains("\"file\":\"weird.bpmn\""), "{json}");
        assert!(json.contains("\"id\":\"\""), "{json}");
    }

    #[test]
    fn prefixed_process_tags_are_recognized() {
        // PR #409 审核 P3：Camunda/Activiti 常见 `<bpmn:process` 写法，
        // id/name 也要能取到；且不能把 `<xprocess`、`<my-process` 误认。
        let mock = MockHost::install().with_capabilities(&["project.read", "events"]);
        mock.add_file(
            "prefixed.bpmn",
            r#"<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL">
  <bpmn:process id="ExpectedProcess" name="ExpectedProcessName" isExecutable="true"/>
</bpmn:definitions>"#,
        );
        mock.add_file(
            "camunda_ns.bpmn",
            r#"<camunda:definitions xmlns:camunda="http://camunda.org/schema/1.0/bpmn">
  <camunda:process id="CamundaProc" name="Camunda 流程"/>
</camunda:definitions>"#,
        );
        mock.add_file(
            "lookalike.bpmn",
            r#"<xprocess id="no"/><my-process id="no2"/><processRef id="no3"/>"#,
        );

        let mut plugin = plugin();
        let json = list(&mut plugin, &mock).expect("应回传 entries");

        assert!(json.contains("\"id\":\"ExpectedProcess\""), "{json}");
        assert!(json.contains("\"name\":\"ExpectedProcessName\""), "{json}");
        assert!(json.contains("\"id\":\"CamundaProc\""), "{json}");
        assert!(json.contains("\"name\":\"Camunda 流程\""), "{json}");
        // 相似标签不该被当成 <process>
        assert!(!json.contains("\"id\":\"no\""), "{json}");
        assert!(!json.contains("\"id\":\"no2\""), "{json}");
        assert!(!json.contains("\"id\":\"no3\""), "{json}");
    }
}
