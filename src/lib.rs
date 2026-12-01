//! BPMN Viewer 组件：接收预览页面的「保存到磁盘」请求，并提供「工作流」
//! 工具窗口列出工程里的 BPMN 文件。
//!
//! 页面在 `document.replace` 写回文档成功后，通过 `openidea.postMessage`
//! 发送 `{"op":"save-file"}`；这里执行 IDE 动作 `file.save`（Save All，
//! Ctrl+S 同款）把文档落盘。保存完成后 IDE 发出 `file-saved` 事件，
//! 组件把结果回传给页面显示。
//!
//! 「工作流」是右侧的 web tool window（plugin.toml `[[contributes.views]]`
//! `web = "web/workflow.html"`）。协议（页面 ⇄ 组件，openidea.postMessage）：
//! - 页面发 `{"op":"list"}`：组件用 `Project::find_files` 扫
//!   `*.bpmn` / `*.bpmn20.xml` / `*.bpmn.xml`，逐个解析 `<process>` 的
//!   id/name，回 `{"op":"entries","entries":[{path,file,rel,id,name},…]}`
//!   （搜索过滤在页面本地做；列表三列是 name / id / 路径）。
//! - 页面发 `open:<绝对路径>`：组件 `host::open_editor` 打开该文件——
//!   `.bpmn` 的默认编辑器就是本插件的 BPMN 预览。
//! - 页面发 `{"op":"open-as-text"}`：组件用 `host::open_editor_as_text`
//!   （API 1.19）把当前预览的文件在内置文本编辑器打开（「查看源码」按钮）。
use openidea_plugin::text::escape_json;
use openidea_plugin::views::{Body, View, ViewEvent, Viewport, Views};
use openidea_plugin::{Context, Error, Event, EventKind, Invocation, Plugin, host, register_plugin};

const VIEW: &str = "bpmn"; // custom editor id，与 plugin.toml 一致
const WORKFLOW: &str = "workflow"; // 右侧工具窗口 id

/// find_files 的上限（一次最多列出的文件数）。
const FILE_LIMIT: u32 = 500;

/// 工作流列表的一行：一个 BPMN 文件里的一个（或没有）`<process>`。
#[derive(Clone, Debug, PartialEq, Eq)]
struct Entry {
    path: String, // 绝对路径（双击打开用）
    file: String, // 文件名
    rel: String,  // 工程根相对路径（列表第三列显示用）
    id: String,   // <process id>
    name: String, // <process name>
}

#[derive(Default)]
pub struct BpmnViewer {
    /// 等待落盘确认的窗口上下文（file-saved 事件没有 invoking window，
    /// 保存请求时记下编辑器路径，回传消息时带上）。
    pending: Option<String>,
    /// 工作流窗口最近一次扫描的结果。
    entries: Vec<Entry>,
}

/// 从标签串里取属性值（带单/双引号）；要求属性名前是空白，避免误配 `xxId=`。
fn extract_attr(tag: &str, attr: &str) -> Option<String> {
    let pat = format!("{attr}=");
    let mut from = 0;
    while let Some(pos) = tag[from..].find(&pat) {
        let i = from + pos;
        let prev_ok = i == 0 || tag[..i].ends_with(|c: char| c.is_ascii_whitespace());
        let after = &tag[i + pat.len()..];
        let mut chars = after.chars();
        match chars.next() {
            Some(q @ ('"' | '\'')) => {
                let body = &after[1..];
                if let Some(end) = body.find(q) {
                    if prev_ok {
                        return Some(body[..end].to_owned());
                    }
                } else {
                    return None; // 引号没闭合，截断的文件
                }
            }
            _ => {} // 无引号或不完整：继续找下一个
        }
        from = i + pat.len();
    }
    None
}

/// 提取文本里所有 `<process …>`（含 `<bpmn:process` 等命名空间前缀写法）
/// 的 (id, name)。不依赖 XML 解析器：wasm 里省依赖，且容忍文件其余部分
/// 不完整。
fn parse_processes(text: &str) -> Vec<(String, String)> {
    let mut out = Vec::new();
    let mut from = 0;
    // `<process` 及 `<前缀:process`（BPMN 常见 `<bpmn:process`；扫描时
    // 对每个 `<` 处判断其后是否为 `[:A-Za-z_]?process` + 边界，这里直接
    // 同时扫两种形态：裸标签和带前缀标签（前缀须是合法 NCName）。
    while let Some(pos) = text[from..].find('<') {
        let abs = from + pos;
        let rest = &text[abs + 1..];
        // 形如 `process` 或 `xxx:process`，后跟空白/`>`/`/` 才算开标签
        let name = take_qname_element(rest, "process");
        if let Some(len) = name {
            let after = &rest[len..];
            let is_tag = after.starts_with('>')
                || after.starts_with('/')
                || after.starts_with(|c: char| c.is_ascii_whitespace());
            if is_tag {
                let end = abs + 1 + len + after.find('>').unwrap_or(after.len());
                let tag = &text[abs..end];
                out.push((
                    extract_attr(tag, "id").unwrap_or_default(),
                    extract_attr(tag, "name").unwrap_or_default(),
                ));
            }
        }
        from = abs + 1;
    }
    out
}

/// `rest` 以 `process` 或 `前缀:process` 开头时返回消耗的长度；前缀须为
/// `[A-Za-z_][A-Za-z0-9_.-]*`（NCName 的宽松版），避免把 `<xprocess`、
/// `<my-process` 之类误认成 `<process`。
fn take_qname_element(rest: &str, local: &str) -> Option<usize> {
    if rest.starts_with(local) {
        return Some(local.len());
    }
    let colon = rest.find(':')?;
    if !rest[colon + 1..].starts_with(local) {
        return None;
    }
    let prefix = &rest[..colon];
    let mut chars = prefix.chars();
    match chars.next() {
        Some(c) if c.is_ascii_alphabetic() || c == '_' => {}
        _ => return None,
    }
    if prefix
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '.' || c == '-')
    {
        Some(colon + 1 + local.len())
    } else {
        None
    }
}

impl BpmnViewer {
    /// 扫描当前工程里的 BPMN 文件并解析 `<process>` id/name。
    fn scan_files(&mut self, ctx: &Invocation) {
        self.entries.clear();
        let project = match ctx.project() {
            Some(p) => p,
            None => return,
        };
        let root = project.root().unwrap_or_default();
        for glob in ["**/*.bpmn", "**/*.bpmn20.xml", "**/*.bpmn.xml"] {
            let paths = match project.find_files(glob, FILE_LIMIT) {
                Ok(paths) => paths,
                // 未授权 project.read 或没有工程：列表为空（页面给提示）。
                Err(_) => continue,
            };
            for path in paths {
                if self.entries.iter().any(|e| e.path == path) {
                    continue;
                }
                let text = project.read_file(&path).unwrap_or_default();
                let file = path.rsplit(['/', '\\']).next().unwrap_or(&path).to_owned();
                // 工程根相对路径（第三列显示），统一用 / 分隔。
                let rel = path
                    .strip_prefix(&root)
                    .unwrap_or(&path)
                    .trim_start_matches(['/', '\\'])
                    .replace('\\', "/");
                let processes = parse_processes(&text);
                if processes.is_empty() {
                    // 没有 <process>（比如 collaboration 或截断文件）：仍列出，可打开。
                    self.entries.push(Entry {
                        path: path.clone(),
                        file,
                        rel,
                        id: String::new(),
                        name: String::new(),
                    });
                } else {
                    for (id, name) in processes {
                        self.entries.push(Entry {
                            path: path.clone(),
                            file: file.clone(),
                            rel: rel.clone(),
                            id,
                            name,
                        });
                    }
                }
            }
        }
        self.entries
            .sort_by(|a, b| (&a.file, &a.id).cmp(&(&b.file, &b.id)));
    }

    /// 工作流列表的 JSON 回执。
    fn entries_json(&self) -> String {
        let mut s = String::from("{\"op\":\"entries\",\"entries\":[");
        for (i, e) in self.entries.iter().enumerate() {
            if i > 0 {
                s.push(',');
            }
            s.push_str(&format!(
                "{{\"path\":\"{}\",\"file\":\"{}\",\"rel\":\"{}\",\"id\":\"{}\",\"name\":\"{}\"}}",
                escape_json(&e.path),
                escape_json(&e.file),
                escape_json(&e.rel),
                escape_json(&e.id),
                escape_json(&e.name)
            ));
        }
        s.push_str("]}");
        s
    }
}

impl Plugin for BpmnViewer {
    fn activate(&mut self, _ctx: &Context) -> Result<(), Error> {
        // 订阅 file-saved（全路径），用于把「已落盘」回执发给页面。
        host::subscribe(EventKind::FileSaved)
    }

    fn run_command(&mut self, id: &str, ctx: &Invocation, _arg: Option<&str>) -> Result<Option<String>, Error> {
        match id {
            // 页面 postMessage 到达这里（ViewEvent::Message）。
            "save" => {
                // 记下当前编辑的文件，保存事件到达时只认它。
                self.pending = ctx.editor().map(|e| e.path());
                // 高危权限 ide.commands：执行 IDE 的 Save All。
                match host::execute_command("file.save", None) {
                    Ok(_) => Ok(Some("saved".into())),
                    Err(e) => {
                        self.pending = None;
                        // 告诉页面失败原因（未授权时是 denied）。
                        let _ = host::post_view_message(VIEW, &format!("save-error:{e}"));
                        Err(e)
                    }
                }
            }
            // Open In › 子菜单的「WorkFlow」（API 1.19）：把右侧工具窗口带到前台。
            "show-workflow" => {
                host::reveal_view(WORKFLOW)?;
                Ok(None)
            }
            _ => Err(Error::NotFound(format!("command {id}"))),
        }
    }

    fn handle_events(&mut self, events: &[Event], _ctx: &Invocation) {
        for event in events {
            if let Event::FileSaved(path) = event {
                if let Some(expected) = self.pending.take() {
                    if path == &expected {
                        // 只需通知页面；事件本身无需 invoking window。
                        let _ = host::post_view_message(VIEW, "saved");
                    } else {
                        // 别的文件先保存了：继续等我们的。
                        self.pending = Some(expected);
                    }
                }
            }
        }
    }
}

impl Views for BpmnViewer {
    fn render(&mut self, view: &str, _viewport: Option<Viewport>, _ctx: &Invocation) -> Result<View, Error> {
        // custom editor 和 web 视图都不由 render 渲染；占位即可。
        let _ = view;
        Ok(View::new(Body::Message(String::new())))
    }

    fn handle(&mut self, view: &str, event: ViewEvent, ctx: &Invocation) -> Result<(), Error> {
        match (view, event) {
            (VIEW, ViewEvent::Message(text)) => {
                let t = text.trim();
                if t == "{\"op\":\"save-file\"}" || t == "save-file" {
                    // 失败（如未授权 ide.commands）已经通过 save-error 消息告知页面，
                    // 这里不再向上抛，避免整条视图事件失败。
                    let _ = self.run_command("save", ctx, None);
                } else if t == "{\"op\":\"open-as-text\"}" || t == "open-as-text" {
                    // 「查看源码」：在内置文本编辑器打开当前文件（API 1.19）。
                    // custom editor 的视图事件带着它自己的文档（ctx.editor() 就是它）。
                    match ctx.editor().map(|e| e.path()) {
                        Some(path) => {
                            if let Err(e) = host::open_editor_as_text(&path, None) {
                                let _ = host::post_view_message(VIEW, &format!("open-as-text-error:{e}"));
                            }
                        }
                        None => {
                            let _ = host::post_view_message(VIEW, "open-as-text-error:no file");
                        }
                    }
                }
            }
            (WORKFLOW, ViewEvent::Message(text)) => {
                let t = text.trim();
                if t == "list" || t == "{\"op\":\"list\"}" {
                    self.scan_files(ctx);
                    let _ = host::post_view_message(WORKFLOW, &self.entries_json());
                } else if let Some(path) = t.strip_prefix("open:") {
                    // 双击行：打开该文件（默认编辑器就是 BPMN 预览）。
                    let _ = host::open_editor(path, None);
                }
            }
            _ => {}
        }
        Ok(())
    }
}

// 静态检查：实现一致性（native 下不导出）。
#[allow(unused)]
fn _assert() {
    fn assert_views<T: Views>() {}
    assert_views::<BpmnViewer>();
}

register_plugin!(BpmnViewer, views);
