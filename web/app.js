/* BPMN Preview — 只读的 BPMN 2.0 流程图预览器
 *
 * 页面运行在 OpenIDEA 的沙箱 iframe 中：没有网络、没有 IDE API，
 * 只有 document.get() / document.onChange 提供文件内容。
 * 因此渲染完全在本地完成：DOMParser 解析 XML，SVG 绘制图形。
 */
(function () {
  "use strict";

  var SVG_NS = "http://www.w3.org/2000/svg";

  // ---------------------------------------------------------------- utilities

  function el(tag, attrs) {
    var node = document.createElementNS(SVG_NS, tag);
    if (attrs) {
      for (var k in attrs) {
        if (Object.prototype.hasOwnProperty.call(attrs, k)) {
          node.setAttribute(k, String(attrs[k]));
        }
      }
    }
    return node;
  }

  function text(value) {
    return value == null ? "" : String(value).trim();
  }

  function local(node) {
    return node.localName || String(node.nodeName).replace(/^.*:/, "");
  }

  function children(node, name) {
    var out = [];
    for (var i = 0; i < node.childNodes.length; i++) {
      var c = node.childNodes[i];
      if (c.nodeType === 1 && (!name || local(c) === name)) out.push(c);
    }
    return out;
  }

  function firstChild(node, name) {
    for (var i = 0; i < node.childNodes.length; i++) {
      var c = node.childNodes[i];
      if (c.nodeType === 1 && local(c) === name) return c;
    }
    return null;
  }

  function attr(node, name) {
    return node && node.getAttribute ? node.getAttribute(name) : null;
  }

  // ------------------------------------------------------------------ parsing

  var TASK_TYPES = {
    task: 1, userTask: 1, serviceTask: 1, scriptTask: 1, manualTask: 1,
    sendTask: 1, receiveTask: 1, businessRuleTask: 1, callActivity: 1, subProcess: 1
  };
  var EVENT_TYPES = {
    startEvent: 1, endEvent: 1, intermediateThrowEvent: 1, intermediateCatchEvent: 1,
    boundaryEvent: 1
  };
  var GATEWAY_TYPES = {
    exclusiveGateway: 1, parallelGateway: 1, inclusiveGateway: 1,
    eventBasedGateway: 1, complexGateway: 1
  };
  var FLOW_TYPES = {
    sequenceFlow: 1, messageFlow: 1, association: 1, dataAssociation: 1
  };

  var TYPE_LABEL = {
    startEvent: "开始事件", endEvent: "结束事件",
    intermediateThrowEvent: "中间抛出事件", intermediateCatchEvent: "中间捕获事件",
    boundaryEvent: "边界事件", exclusiveGateway: "排他网关",
    parallelGateway: "并行网关", inclusiveGateway: "包容网关",
    eventBasedGateway: "事件网关", complexGateway: "复杂网关",
    userTask: "用户任务", serviceTask: "服务任务", scriptTask: "脚本任务",
    manualTask: "人工任务", sendTask: "发送任务", receiveTask: "接收任务",
    businessRuleTask: "业务规则任务", callActivity: "调用活动",
    subProcess: "子流程", task: "任务", sequenceFlow: "顺序流",
    messageFlow: "消息流", association: "关联", participant: "参与者", lane: "泳道"
  };

  // 命名空间
  var BPMN_NS = "http://www.omg.org/spec/BPMN/20100524/MODEL";
  var BPMNDI_NS = "http://www.omg.org/spec/BPMN/20100524/DI";
  var DC_NS = "http://www.omg.org/spec/DD/20100524/DC";
  var DI_NS = "http://www.omg.org/spec/DD/20100524/DI";

  // 解析成 DOM：保留 XML 声明与结尾空白，写回时原样还原
  function parseXmlSource(xml) {
    var doc = new DOMParser().parseFromString(xml, "application/xml");
    var parseError = doc.getElementsByTagName("parsererror")[0];
    if (parseError) {
      throw new Error("XML 解析失败: " + (parseError.textContent || "").split("\n")[0]);
    }
    var prolog = "";
    var pm = xml.match(/^[\s\S]*?(?=<[A-Za-z_][\w.:-]*)/);
    if (pm) prolog = pm[0];
    // 结尾空白：贪婪匹配到最后一个结束标签之后
    var trailing = "";
    var tm = xml.match(/[\s\S]*<\/[\w.:-]+>([\s\S]*)$/);
    if (tm) trailing = tm[1];
    return { doc: doc, prolog: prolog, trailing: trailing };
  }

  // 检测流程引擎前缀（activiti / flowable / camunda），用于写引擎专有属性
  function enginePrefix(doc) {
    if (!doc || !doc.documentElement) return "";
    var root = doc.documentElement;
    var known = {
      "http://activiti.org/bpmn": "activiti",
      "http://www.flowable.org/bpmn": "flowable",
      "http://camunda.org/schema/1.0/bpmn": "camunda"
    };
    if (root.attributes) {
      for (var i = 0; i < root.attributes.length; i++) {
        var a = root.attributes[i];
        if (a.prefix && known[a.value]) return a.prefix;
      }
    }
    return "";
  }

  function parseBpmn(xml, sharedDoc) {
    var doc = sharedDoc;
    if (!doc) {
      doc = new DOMParser().parseFromString(xml, "application/xml");
      var parseError = doc.getElementsByTagName("parsererror")[0];
      if (parseError) {
        throw new Error("XML 解析失败: " + (parseError.textContent || "").split("\n")[0]);
      }
    }

    var processes = [];
    var processNodes = doc.getElementsByTagNameNS("*", "process");
    for (var p = 0; p < processNodes.length; p++) {
      processes.push(parseProcess(processNodes[p]));
    }

    // 协作里的参与者（池），没有 process 时也要画
    var participants = [];
    var partNodes = doc.getElementsByTagNameNS("*", "participant");
    for (var q = 0; q < partNodes.length; q++) {
      var part = partNodes[q];
      var lanes = [];
      var laneSet = firstChild(part, "laneSet");
      if (laneSet) {
        var laneNodes = children(laneSet, "lane");
        for (var l = 0; l < laneNodes.length; l++) {
          lanes.push({
            id: attr(laneNodes[l], "id") || "",
            name: text(attr(laneNodes[l], "name")),
            nodes: laneNodes[l].getElementsByTagNameNS("*", "flowNodeRef")
          });
        }
      }
      participants.push({
        id: attr(part, "id") || "",
        name: text(attr(part, "name")),
        processRef: attr(part, "processRef") || "",
        lanes: lanes
      });
    }

    var diagram = parseDiagram(doc);

    return { processes: processes, participants: participants, diagram: diagram };
  }

  function parseProcess(processNode) {
    var nodes = [];
    var flows = [];
    var id = attr(processNode, "id") || "";
    var name = text(attr(processNode, "name"));
    var el = processNode;

    for (var i = 0; i < processNode.childNodes.length; i++) {
      var c = processNode.childNodes[i];
      if (c.nodeType !== 1) continue;
      var name_ = local(c);
      if (TASK_TYPES[name_] || EVENT_TYPES[name_] || GATEWAY_TYPES[name_]) {
        nodes.push(parseFlowNode(c));
      } else if (FLOW_TYPES[name_]) {
        flows.push(parseFlow(c));
      } else if (name_ === "laneSet") {
        // 泳道在 process 里定义时也收集起来
        var laneNodes = children(c, "lane");
        for (var l = 0; l < laneNodes.length; l++) {
          var refs = [];
          var refNodes = children(laneNodes[l], "flowNodeRef");
          for (var r = 0; r < refNodes.length; r++) refs.push(text(attr(refNodes[r], "id")));
          processNode._lanes = processNode._lanes || [];
          processNode._lanes.push({ id: attr(laneNodes[l], "id") || "", name: text(attr(laneNodes[l], "name")), refs: refs });
        }
      }
    }

    return {
      id: id,
      name: name,
      executable: attr(processNode, "isExecutable") === "true",
      nodes: nodes,
      flows: flows,
      lanes: processNode._lanes || [],
      _el: processNode
    };
  }

  function parseFlowNode(node) {
    var type = local(node);
    var condition = "";
    var defaultFlow = attr(node, "default");
    var assignee = attr(node, "assignee") || "";
    var candidateUsers = attr(node, "candidateUsers") || "";
    var candidateGroups = attr(node, "candidateGroups") || "";
    var due = attr(node, "dueDate") || "";
    var priority = attr(node, "priority") || "";
    var loop = "";
    var timer = "";

    var loopChars = node.getElementsByTagNameNS("*", "multiInstanceLoopCharacteristics");
    if (loopChars.length) loop = "多实例";
    var timeChars = node.getElementsByTagNameNS("*", "timeDuration");
    if (timeChars.length) timer = text(timeChars[0].textContent);

    var props = [];
    for (var i = 0; i < node.childNodes.length; i++) {
      var c = node.childNodes[i];
      if (c.nodeType !== 1) continue;
      var n = local(c);
      if (n === "extensionElements" || n === "incoming" || n === "outgoing") continue;
      if (n === "multiInstanceLoopCharacteristics" || n === "standardLoopCharacteristics") { loop = loop || "循环"; continue; }
      if (n === "timerEventDefinition") { timer = timer || "定时"; continue; }
      props.push({ name: n, value: text(c.textContent) });
    }

    // 命名空间属性（如 activiti:assignee、camunda:assignee）
    if (node.attributes) {
      for (var a = 0; a < node.attributes.length; a++) {
        var at = node.attributes[a];
        var an = at.name || "";
        if (an.indexOf(":") < 0) continue;      // 无前缀的属性上面已单独取过
        var shortName = an.replace(/^.*:/, "");
        if (shortName === "assignee" && !assignee) assignee = at.value;
        else if (shortName === "candidateUsers" && !candidateUsers) candidateUsers = at.value;
        else if (shortName === "candidateGroups" && !candidateGroups) candidateGroups = at.value;
        else if (shortName === "dueDate" && !due) due = at.value;
        else if (shortName === "priority" && !priority) priority = at.value;
        else props.push({ name: an, value: text(at.value) });
      }
    }

    return {
      id: attr(node, "id") || "",
      name: text(attr(node, "name")),
      type: type,
      assignee: assignee,
      candidates: candidateUsers,
      candidateGroups: candidateGroups,
      due: due,
      priority: priority,
      loop: loop,
      timer: timer,
      defaultFlow: defaultFlow,
      props: props,
      parent: attr(node, "attachedToRef") || "",
      _el: node
    };
  }

  function parseFlow(node) {
    var type = local(node);
    var condNode = firstChild(node, "conditionExpression");
    var condition = condNode ? text(condNode.textContent) : "";
    return {
      id: attr(node, "id") || "",
      name: text(attr(node, "name")),
      type: type,
      source: attr(node, "sourceRef") || "",
      target: attr(node, "targetRef") || "",
      condition: condition,
      isDefault: attr(node, "id") === attr(node, "default"),
      _el: node
    };
  }

  function parseDiagram(doc) {
    var shapes = {};   // bpmnElement -> {x,y,w,h}
    var edges = {};    // bpmnElement -> [{x,y}]
    var planeOrder = [];

    var diagrams = doc.getElementsByTagNameNS("*", "BPMNDiagram");
    for (var d = 0; d < diagrams.length; d++) {
      var planes = diagrams[d].getElementsByTagNameNS("*", "BPMNPlane");
      for (var p = 0; p < planes.length; p++) {
        var plane = planes[p];
        var planeId = attr(plane, "id") || "";
        var planeElement = attr(plane, "bpmnElement") || "";
        planeOrder.push({ id: planeId, element: planeElement });

        var shapeNodes = plane.getElementsByTagNameNS("*", "BPMNShape");
        for (var s = 0; s < shapeNodes.length; s++) {
          var shape = shapeNodes[s];
          var bounds = shape.getElementsByTagNameNS("*", "Bounds")[0];
          if (!bounds) continue;
          var ref = attr(shape, "bpmnElement") || "";
          var isBoundary = false;
          for (var q = 0; q < shapeNodes.length; q++) {
            if (shapeNodes[q].getElementsByTagNameNS("*", "Bounds").length === 0) isBoundary = true;
          }
          shapes[ref] = {
            x: parseFloat(attr(bounds, "x") || "0"),
            y: parseFloat(attr(bounds, "y") || "0"),
            w: parseFloat(attr(bounds, "width") || "0"),
            h: parseFloat(attr(bounds, "height") || "0"),
            isBoundary: isBoundary,
            plane: planeId
          };
        }

        var edgeNodes = plane.getElementsByTagNameNS("*", "BPMNEdge");
        for (var e = 0; e < edgeNodes.length; e++) {
          var edge = edgeNodes[e];
          var ref2 = attr(edge, "bpmnElement") || "";
          var points = [];
          var waypoints = edge.getElementsByTagNameNS("*", "waypoint");
          for (var w = 0; w < waypoints.length; w++) {
            points.push({
              x: parseFloat(attr(waypoints[w], "x") || "0"),
              y: parseFloat(attr(waypoints[w], "y") || "0")
            });
          }
          if (points.length) edges[ref2] = { points: points, plane: planeId };
        }
      }
    }
    return { shapes: shapes, edges: edges, planes: planeOrder };
  }

  // -------------------------------------------------------------- auto layout

  function layoutProcess(process) {
    var nodes = process.nodes;
    var flows = process.flows;
    var byId = {};
    for (var i = 0; i < nodes.length; i++) byId[nodes[i].id] = nodes[i];

    var incoming = {}, outgoing = {};
    for (var n = 0; n < nodes.length; n++) { incoming[nodes[n].id] = []; outgoing[nodes[n].id] = []; }
    for (var f = 0; f < flows.length; f++) {
      var fl = flows[f];
      if (!byId[fl.source] || !byId[fl.target]) continue;
      outgoing[fl.source].push(fl.target);
      incoming[fl.target].push(fl.source);
    }

    // 最长路径分层（有环时按已访问节点截断）
    var level = {};
    var guard = 0;
    function computeLevel(id, stack) {
      if (level[id] != null) return level[id];
      if (stack.indexOf(id) >= 0) return 0;
      var next = stack.concat([id]);
      var best = 0;
      var outs = outgoing[id] || [];
      for (var i = 0; i < outs.length; i++) {
        var v = computeLevel(outs[i], next);
        if (v + 1 > best) best = v + 1;
      }
      if (++guard > 5000) return 0;
      level[id] = best;
      return best;
    }
    for (var m = 0; m < nodes.length; m++) computeLevel(nodes[m].id, []);

    var columns = {};
    for (var k = 0; k < nodes.length; k++) {
      var lv = level[nodes[k].id] || 0;
      (columns[lv] = columns[lv] || []).push(nodes[k]);
    }

    var COL_W = 180, ROW_H = 110, PAD = 40;
    var levels = Object.keys(columns).map(Number).sort(function (a, b) { return a - b; });
    var maxRows = 0;
    for (var c = 0; c < levels.length; c++) maxRows = Math.max(maxRows, columns[levels[c]].length);

    var totalH = maxRows * ROW_H;
    for (var L = 0; L < levels.length; L++) {
      var col = columns[levels[L]];
      var colH = col.length * ROW_H;
      var offsetY = (totalH - colH) / 2;
      for (var r = 0; r < col.length; r++) {
        var node = col[r];
        var size = nodeSize(node.type);
        var x = PAD + levels[L] * COL_W;
        var y = PAD + offsetY + r * ROW_H + (ROW_H - size.h) / 2;
        node._x = x; node._y = y; node._w = size.w; node._h = size.h;
      }
    }

    // 顺序流的走线：源右边缘 → 目标左边缘；回边走下方
    for (var s = 0; s < flows.length; s++) {
      var flow = flows[s];
      var a = byId[flow.source], b = byId[flow.target];
      if (!a || !b) continue;
      var p1 = { x: a._x + a._w, y: a._y + a._h / 2 };
      var p2 = { x: b._x, y: b._y + b._h / 2 };
      var pts;
      if (p2.x >= p1.x - 20) {
        var mid = (p1.x + p2.x) / 2;
        pts = [p1, { x: mid, y: p1.y }, { x: mid, y: p2.y }, p2];
      } else {
        var down = Math.max(a._y + a._h, b._y + b._h) + 30;
        pts = [p1, { x: p1.x + 30, y: p1.y }, { x: p1.x + 30, y: down },
               { x: p2.x - 30, y: down }, { x: p2.x - 30, y: p2.y }, p2];
      }
      flow._points = pts;
    }
  }

  function nodeSize(type) {
    if (EVENT_TYPES[type]) return { w: 36, h: 36 };
    if (GATEWAY_TYPES[type]) return { w: 50, h: 50 };
    if (type === "subProcess") return { w: 120, h: 80 };
    return { w: 100, h: 60 };
  }

  // ----------------------------------------------------------------- rendering

  function buildModel(model) {
    var diagram = model.diagram;
    var groups = [];

    // 有 DI 就按 DI 画，没有就自动布局
    var usedPlanes = {};
    for (var i = 0; i < model.processes.length; i++) {
      var proc = model.processes[i];
      var hasDi = false;
      for (var n = 0; n < proc.nodes.length; n++) {
        if (diagram.shapes[proc.nodes[n].id]) { hasDi = true; break; }
      }
      if (hasDi) {
        groups.push({ kind: "process", process: proc, plane: planeOf(proc, diagram), auto: false });
      } else {
        layoutProcess(proc);
        groups.push({ kind: "process", process: proc, plane: null, auto: true });
      }
    }

    // 参与者（池）
    for (var p = 0; p < model.participants.length; p++) {
      var part = model.participants[p];
      var procRef = null;
      for (var q = 0; q < model.processes.length; q++) {
        if (model.processes[q].id === part.processRef) procRef = model.processes[q];
      }
      groups.push({ kind: "participant", participant: part, process: procRef, auto: false });
    }

    if (!groups.length) groups = [];

    // 垂直堆叠各个分组
    var offsetY = 0;
    for (var g = 0; g < groups.length; g++) {
      var grp = groups[g];
      var box = groupBounds(grp, diagram);
      grp.offsetY = offsetY;
      offsetY += box.height + 60;
    }
    return { groups: groups, height: Math.max(offsetY, 100) };
  }

  function planeOf(proc, diagram) {
    for (var i = 0; i < diagram.planes.length; i++) {
      if (diagram.planes[i].element === proc.id) return diagram.planes[i].id;
    }
    return null;
  }

  function groupBounds(grp, diagram) {
    var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    function add(x, y) {
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
    if (grp.kind === "process" && grp.process) {
      var nodes = grp.process.nodes;
      for (var i = 0; i < nodes.length; i++) {
        var n = nodes[i];
        var shape = diagram.shapes[n.id];
        if (shape && (!grp.plane || shape.plane === grp.plane)) {
          add(shape.x, shape.y); add(shape.x + shape.w, shape.y + shape.h);
        } else {
          add(n._x || 0, n._y || 0); add((n._x || 0) + (n._w || 100), (n._y || 0) + (n._h || 60));
        }
      }
      var flows = grp.process.flows;
      for (var f = 0; f < flows.length; f++) {
        var edge = diagram.edges[flows[f].id];
        if (edge && (!grp.plane || edge.plane === grp.plane)) {
          for (var w = 0; w < edge.points.length; w++) add(edge.points[w].x, edge.points[w].y);
        }
      }
    } else if (grp.kind === "participant") {
      var ps = diagram.shapes[grp.participant.id];
      if (ps) { add(ps.x, ps.y); add(ps.x + ps.w, ps.y + ps.h); }
    }
    if (minX === Infinity) { minX = 0; minY = 0; maxX = 100; maxY = 100; }
    return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
  }

  function render(model) {
    var svg = document.getElementById("canvas");
    while (svg.firstChild) svg.removeChild(svg.firstChild);

    var built = buildModel(model);
    state.built = built; // 拖动时需要按分组 offsetY 换算坐标
    var root = el("g", { id: "root" });
    svg.appendChild(root);

    var defs = el("defs");
    var marker = el("marker", {
      id: "arrow", viewBox: "0 0 10 10", refX: "9", refY: "5",
      markerWidth: "8", markerHeight: "8", orient: "auto-start-reverse"
    });
    marker.appendChild(el("path", { d: "M 0 0 L 10 5 L 0 10 z", class: "arrow" }));
    defs.appendChild(marker);
    root.appendChild(defs);

    var nodeIndex = {};   // id -> {group, node}
    var flowIndex = {};

    for (var g = 0; g < built.groups.length; g++) {
      var grp = built.groups[g];
      var gEl = el("g", { class: "group" });
      root.appendChild(gEl);

      if (grp.kind === "participant") {
        renderParticipant(gEl, grp, model, nodeIndex);
      } else {
        renderProcess(gEl, grp, model, nodeIndex, flowIndex);
      }
    }

    // 泳道（process 内的 lane 定义）
    renderLanes(root, built, model, nodeIndex);

    // 视图变换
    var content = el("g", { id: "content" });
    // 把 root 里除 defs 之外的都放进 content，便于整体平移
    while (root.childNodes.length > 1) {
      content.appendChild(root.childNodes[1]);
    }
    root.appendChild(content);

    state.viewBox = computeViewBox(svg, built);
    applyViewBox();
    return built;
  }

  function computeViewBox(svg, built) {
    var content = document.getElementById("content");
    var box;
    try {
      box = content.getBBox();
    } catch (e) {
      box = { x: 0, y: 0, width: 800, height: 600 };
    }
    if (!box.width || !box.height) box = { x: 0, y: 0, width: 800, height: 600 };
    var pad = 40;
    return { x: box.x - pad, y: box.y - pad, w: box.width + pad * 2, h: box.height + pad * 2 };
  }

  function renderProcess(gEl, grp, model, nodeIndex, flowIndex) {
    var diagram = model.diagram;
    var proc = grp.process;
    var oy = grp.offsetY;

    // 流程名不在画布上显示，改由工具栏标题展示（见 updateToolbarTitle）

    // 连线（先画，压在节点下面）
    for (var f = 0; f < proc.flows.length; f++) {
      var flow = proc.flows[f];
      var points = null;
      var edge = diagram.edges[flow.id];
      if (edge && (!grp.plane || edge.plane === grp.plane)) {
        points = edge.points.map(function (p) { return { x: p.x, y: p.y + oy }; });
      } else if (flow._points) {
        points = flow._points.map(function (p) { return { x: p.x, y: p.y + oy }; });
      }
      if (!points || points.length < 2) continue;
      flowIndex[flow.id] = flow;
      drawFlow(gEl, flow, points);
    }

    // 节点
    for (var n = 0; n < proc.nodes.length; n++) {
      var node = proc.nodes[n];
      var shape = diagram.shapes[node.id];
      var rect;
      if (shape && (!grp.plane || shape.plane === grp.plane)) {
        rect = { x: shape.x, y: shape.y + oy, w: shape.w, h: shape.h };
      } else {
        rect = { x: node._x, y: node._y + oy, w: node._w, h: node._h };
      }
      nodeIndex[node.id] = { group: grp, node: node, rect: rect };
      drawNode(gEl, node, rect);
    }
  }

  function renderParticipant(gEl, grp, model, nodeIndex) {
    var diagram = model.diagram;
    var part = grp.participant;
    var shape = diagram.shapes[part.id];
    if (!shape) return;
    var oy = grp.offsetY;
    var rect = { x: shape.x, y: shape.y + oy, w: shape.w, h: shape.h };
    var g = el("g", { class: "bpmn-node pool" });
    g.appendChild(el("rect", { x: rect.x, y: rect.y, width: rect.w, height: rect.h, class: "shape-main" }));
    var t = el("text", {
      x: rect.x + 18, y: rect.y + rect.h / 2, class: "shape-label",
      transform: "rotate(-90 " + (rect.x + 18) + " " + (rect.y + rect.h / 2) + ")"
    });
    t.textContent = part.name || part.id;
    g.appendChild(t);
    gEl.appendChild(g);
  }

  function renderLanes(root, built, model, nodeIndex) {
    var diagram = model.diagram;
    for (var g = 0; g < built.groups.length; g++) {
      var grp = built.groups[g];
      var proc = grp.process;
      if (!proc || !proc.lanes || !proc.lanes.length) continue;
      var oy = grp.offsetY;
      var laneG = el("g", { class: "lanes" });
      for (var l = 0; l < proc.lanes.length; l++) {
        var lane = proc.lanes[l];
        var laneShape = diagram.shapes[lane.id];
        if (!laneShape) continue;
        var rect = { x: laneShape.x, y: laneShape.y + oy, w: laneShape.w, h: laneShape.h };
        laneG.appendChild(el("rect", { x: rect.x, y: rect.y, width: rect.w, height: rect.h, class: "shape-main", "fill-opacity": "0" }));
        var t = el("text", { x: rect.x + 10, y: rect.y + 16, class: "edge-label", "text-anchor": "start" });
        t.textContent = lane.name || lane.id;
        laneG.appendChild(t);
      }
      if (laneG.childNodes.length) root.appendChild(laneG);
    }
  }

  function drawFlow(gEl, flow, points) {
    var g = el("g", { class: "bpmn-flow", "data-id": flow.id });
    var d = "M " + points.map(function (p) { return p.x + " " + p.y; }).join(" L ");

    // 透明加粗的点击热区,让细线也容易点中
    g.appendChild(el("path", {
      d: d, fill: "none", stroke: "transparent", "stroke-width": "12",
      "stroke-linecap": "round", "stroke-linejoin": "round", class: "flow-hit"
    }));
    g.appendChild(el("path", {
      d: d, fill: "none", stroke: "var(--fg)", "stroke-width": "1.5",
      "marker-end": "url(#arrow)", class: "flow-line"
    }));

    var tip = flow.name || flow.id;
    if (flow.source || flow.target) {
      tip += "\n" + flow.source + " → " + flow.target;
    }
    if (flow.condition) tip += "\n条件: " + flow.condition;
    g.appendChild(el("title")).textContent = tip;

    var label = flow.name || flow.condition;
    if (label) {
      var mid = points[Math.floor(points.length / 2)];
      var t = el("text", { x: mid.x, y: mid.y - 6, class: "edge-label" });
      t.textContent = label.length > 40 ? label.slice(0, 40) + "…" : label;
      g.appendChild(t);
    }
    gEl.appendChild(g);
    g.addEventListener("click", function (ev) {
      ev.stopPropagation();
      // 连线模式下点连线无意义，忽略
      if (state.mode === "linking") return;
      selectFlow(flow.id);
    });
  }

  function drawNode(gEl, node, rect) {
    var g = el("g", { class: "bpmn-node", "data-id": node.id });
    var tip = node.name || node.id;
    if (node.assignee) tip += "\n处理人: " + node.assignee;
    else if (node.candidateGroups) tip += "\n候选组: " + node.candidateGroups;
    else if (node.candidates) tip += "\n候选用户: " + node.candidates;
    if (node.due) tip += "\n期限: " + node.due;
    g.appendChild(el("title")).textContent = tip;

    var cx = rect.x + rect.w / 2;
    var cy = rect.y + rect.h / 2;

    switch (node.type) {
      case "startEvent":
        g.appendChild(el("circle", { cx: cx, cy: cy, r: Math.min(rect.w, rect.h) / 2 - 1, class: "shape-main" }));
        break;
      case "endEvent":
        g.appendChild(el("circle", {
          cx: cx, cy: cy, r: Math.min(rect.w, rect.h) / 2 - 1,
          class: "shape-main", "stroke-width": "3"
        }));
        break;
      case "intermediateThrowEvent":
      case "intermediateCatchEvent":
        g.appendChild(el("circle", { cx: cx, cy: cy, r: Math.min(rect.w, rect.h) / 2 - 1, class: "shape-main" }));
        g.appendChild(el("circle", { cx: cx, cy: cy, r: Math.min(rect.w, rect.h) / 2 - 6, class: "shape-icon" }));
        break;
      case "boundaryEvent":
        g.appendChild(el("circle", { cx: cx, cy: cy, r: Math.min(rect.w, rect.h) / 2 - 1, class: "shape-main" }));
        break;
      case "exclusiveGateway":
      case "parallelGateway":
      case "inclusiveGateway":
      case "eventBasedGateway":
      case "complexGateway":
        var r = Math.min(rect.w, rect.h) / 2 - 1;
        g.appendChild(el("polygon", {
          points: [cx, cy - r, cx + r, cy, cx, cy + r, cx - r, cy].join(" "),
          class: "shape-main"
        }));
        drawGatewayMarker(g, node.type, cx, cy);
        break;
      case "subProcess":
        g.appendChild(el("rect", {
          x: rect.x, y: rect.y, width: rect.w, height: rect.h, rx: 2, class: "shape-main"
        }));
        g.appendChild(el("rect", {
          x: rect.x + 6, y: rect.y + rect.h - 12, width: 16, height: 8, class: "shape-icon"
        }));
        break;
      case "callActivity":
        g.appendChild(el("rect", {
          x: rect.x, y: rect.y, width: rect.w, height: rect.h, rx: 2,
          class: "shape-main", "stroke-width": "3"
        }));
        break;
      case "userTask":
        g.appendChild(el("rect", {
          x: rect.x, y: rect.y, width: rect.w, height: rect.h, rx: 8, class: "shape-main"
        }));
        drawUserIcon(g, rect);
        break;
      case "scriptTask":
        g.appendChild(el("rect", {
          x: rect.x, y: rect.y, width: rect.w, height: rect.h, rx: 2, class: "shape-main"
        }));
        drawScriptIcon(g, rect);
        break;
      case "serviceTask":
        g.appendChild(el("rect", {
          x: rect.x, y: rect.y, width: rect.w, height: rect.h, rx: 2, class: "shape-main"
        }));
        drawServiceIcon(g, rect);
        break;
      default:
        g.appendChild(el("rect", {
          x: rect.x, y: rect.y, width: rect.w, height: rect.h, rx: 2, class: "shape-main"
        }));
        break;
    }

    // 名称
    if (node.name) {
      var isEvent = EVENT_TYPES[node.type];
      var t;
      if (isEvent) {
        t = el("text", { x: cx, y: rect.y + rect.h + 14, class: "shape-label" });
      } else {
        t = el("text", { x: cx, y: cy, class: "shape-label" });
      }
      t.textContent = node.name;
      g.appendChild(t);
    }

    gEl.appendChild(g);
    g.addEventListener("mousedown", function (ev) {
      if (ev.button !== 0) return;
      // 连线模式下不拖动，点击只用于选源/目标
      if (state.mode === "linking") { ev.preventDefault(); ev.stopPropagation(); return; }
      startNodeDrag(ev, node, g);
    });
    g.addEventListener("click", function (ev) {
      ev.stopPropagation();
      // 连线模式：点击选源/目标，不切换选中
      if (state.mode === "linking") { handleLinkClick(node.id); return; }
      selectNode(node.id);
    });
  }

  // ---------------------------------------------------------------- dragging

  // 把窗口坐标换算成画布坐标（SVG viewBox 空间）
  function svgPoint(ev) {
    var svg = document.getElementById("canvas");
    var pt = svg.createSVGPoint();
    pt.x = ev.clientX; pt.y = ev.clientY;
    var ctm = svg.getScreenCTM();
    if (!ctm) return { x: 0, y: 0 };
    var p = pt.matrixTransform(ctm.inverse());
    return { x: p.x, y: p.y };
  }

  // 某条流所属的流程分组（决定画布上的纵向偏移与所在 plane）
  function flowGroup(flow) {
    if (!state.built || !state.built.groups) return null;
    for (var g = 0; g < state.built.groups.length; g++) {
      var grp = state.built.groups[g];
      if (grp.kind !== "process" || !grp.process) continue;
      for (var f = 0; f < grp.process.flows.length; f++) {
        if (grp.process.flows[f].id === flow.id) return grp;
      }
    }
    return null;
  }

  // 节点在该分组平面上的基准矩形（DI 坐标，不含分组纵向偏移）
  function nodeBaseRect(nodeId, grp) {
    if (!grp || !grp.process) return null;
    var nodes = grp.process.nodes;
    for (var i = 0; i < nodes.length; i++) {
      if (nodes[i].id !== nodeId) continue;
      var shape = state.diagram && state.diagram.shapes[nodeId];
      if (shape && (!grp.plane || shape.plane === grp.plane)) {
        return { x: shape.x, y: shape.y, w: shape.w, h: shape.h };
      }
      return {
        x: nodes[i]._x || 0, y: nodes[i]._y || 0,
        w: nodes[i]._w || 100, h: nodes[i]._h || 60
      };
    }
    return null;
  }

  // 连线端点在节点上的锚点（与 addFlow 一致：源右边缘中点 / 目标左边缘中点）
  function anchorOf(rect, isSource) {
    return {
      x: isSource ? rect.x + rect.w : rect.x,
      y: rect.y + rect.h / 2
    };
  }

  // 90 度折线路由：目标在右边走「Z」形，目标在左边走下方绕行
  function orthoRoute(srcRect, tgtRect) {
    var p1 = anchorOf(srcRect, true);
    var p2 = anchorOf(tgtRect, false);
    var pts = [p1];
    if (p2.x >= p1.x - 20) {
      var mid = (p1.x + p2.x) / 2;
      pts.push({ x: mid, y: p1.y });
      pts.push({ x: mid, y: p2.y });
    } else {
      var down = Math.max(srcRect.y + srcRect.h, tgtRect.y + tgtRect.h) + 30;
      pts.push({ x: p1.x + 30, y: p1.y });
      pts.push({ x: p1.x + 30, y: down });
      pts.push({ x: p2.x - 30, y: down });
      pts.push({ x: p2.x - 30, y: p2.y });
    }
    pts.push(p2);
    return pts;
  }

  // 折线的原始点（DI 坐标）
  function originalPoints(flow) {
    var edge = state.diagram && state.diagram.edges[flow.id];
    if (edge && edge.points && edge.points.length >= 2) {
      return edge.points.map(function (p) { return { x: p.x, y: p.y }; });
    }
    if (flow._points && flow._points.length >= 2) {
      return flow._points.map(function (p) { return { x: p.x, y: p.y }; });
    }
    return null;
  }

  // 拉伸折线：两端跟到新锚点，中间点保持相对形状
  //（中间点相对「两端连线」的垂直偏移量不变，所以绕行的形状不会丢）
  function stretchPoints(orig, newStart, newEnd) {
    var n = orig.length;
    if (n < 2) return [newStart, newEnd];
    var out = [];
    for (var i = 0; i < n; i++) {
      if (i === 0) { out.push({ x: newStart.x, y: newStart.y }); continue; }
      if (i === n - 1) { out.push({ x: newEnd.x, y: newEnd.y }); continue; }
      var t = i / (n - 1);
      var ox = orig[0].x + (orig[n - 1].x - orig[0].x) * t;
      var oy = orig[0].y + (orig[n - 1].y - orig[0].y) * t;
      var nx = newStart.x + (newEnd.x - newStart.x) * t;
      var ny = newStart.y + (newEnd.y - newStart.y) * t;
      out.push({
        x: nx + (orig[i].x - ox),
        y: ny + (orig[i].y - oy)
      });
    }
    return out;
  }

  // 拖动后某条相连流的新折线（DI 坐标）；无法计算时返回 null
  function flowPointsAfterDrag(flow, grp, draggedId, dx, dy) {
    var orig = originalPoints(flow);
    if (!orig) return null;
    var srcRect = nodeBaseRect(flow.source, grp);
    var tgtRect = nodeBaseRect(flow.target, grp);
    if (!srcRect || !tgtRect) return null;
    if (flow.source === draggedId) {
      srcRect = { x: srcRect.x + dx, y: srcRect.y + dy, w: srcRect.w, h: srcRect.h };
    }
    if (flow.target === draggedId) {
      tgtRect = { x: tgtRect.x + dx, y: tgtRect.y + dy, w: tgtRect.w, h: tgtRect.h };
    }
    // 两端跟到新锚点，中间折点保持相对形状
    return stretchPoints(orig, anchorOf(srcRect, true), anchorOf(tgtRect, false));
  }

  // 把折线写回 <g class="bpmn-flow">：更新两条 path 的 d 和标签位置
  function paintFlowPath(flowEl, points, oy) {
    if (!flowEl || !points) return;
    var d = "M " + points.map(function (p) {
      return (p.x) + " " + (p.y + oy);
    }).join(" L ");
    var paths = flowEl.querySelectorAll("path");
    if (paths.length >= 2) {
      paths[0].setAttribute("d", d); // 点击热区
      paths[1].setAttribute("d", d); // 实际连线
    }
    var label = flowEl.querySelector("text");
    if (label) {
      var mid = points[Math.floor(points.length / 2)];
      label.setAttribute("x", mid.x);
      label.setAttribute("y", mid.y + oy - 6);
    }
  }

  // 拖动中实时把位移写进 DOM；松手后写回 BPMNDI 并重绘。
  function startNodeDrag(ev, node, gEl) {
    if (state.showSource || !node.id) return;
    var shape = state.diagram && state.diagram.shapes[node.id];
    if (!shape) {
      // 没有 DI（自动布局的预览矩形）也可拖，但只能作用于本次会话
      shape = { x: node._x || 0, y: node._y || 0, w: node._w || 100, h: node._h || 60 };
    }
    var start = svgPoint(ev);
    var ox = 0, oy = 0;
    gEl.classList.add("dragging");
    // 拖动时选中也该亮起来（与点击一致）
    selectNode(node.id);

    // 相连的连线：{ flow, el, grp, offsetY }
    var links = [];
    if (state.model) {
      state.model.processes.forEach(function (p) {
        p.flows.forEach(function (f) {
          if (f.source !== node.id && f.target !== node.id) return;
          var grp = flowGroup(f);
          if (!grp) return;
          var e = document.querySelector('.bpmn-flow[data-id="' + cssEscape(f.id) + '"]');
          if (e) links.push({ flow: f, el: e, grp: grp, offsetY: grp.offsetY || 0 });
        });
      });
    }

    function onMove(mev) {
      var p = svgPoint(mev);
      ox = p.x - start.x; oy = p.y - start.y;
      gEl.setAttribute("transform", "translate(" + ox + " " + oy + ")");
      // 连线：跟着本节点的一端动，另一端不动，整条折线重新拉伸
      for (var i = 0; i < links.length; i++) {
        var link = links[i];
        var pts = flowPointsAfterDrag(link.flow, link.grp, node.id, ox, oy);
        paintFlowPath(link.el, pts, link.offsetY);
      }
      mev.preventDefault();
    }

    function onUp() {
      document.removeEventListener("mousemove", onMove, true);
      document.removeEventListener("mouseup", onUp, true);
      gEl.classList.remove("dragging");
      gEl.removeAttribute("transform");
      if (ox || oy) commitNodeMove(node, shape, ox, oy);
    }

    document.addEventListener("mousemove", onMove, true);
    document.addEventListener("mouseup", onUp, true);
    ev.preventDefault();
    ev.stopPropagation();
  }

  // 把位移写进 BPMNDI（Bounds / 相连 BPMNEdge 的 waypoints），然后重绘 + 计入预览改动。
  function commitNodeMove(node, shape, dx, dy) {
    if (!xmlSource.doc) { node._x = shape.x + dx; node._y = shape.y + dy; safeRerender(true); return; }
    var moved = false;
    // 节点 Bounds
    var shapeNodes = xmlSource.doc.getElementsByTagNameNS("*", "BPMNShape");
    for (var i = 0; i < shapeNodes.length; i++) {
      if (attr(shapeNodes[i], "bpmnElement") !== node.id) continue;
      var bounds = shapeNodes[i].getElementsByTagNameNS("*", "Bounds")[0];
      if (!bounds) continue;
      bounds.setAttribute("x", Math.round(shape.x + dx));
      bounds.setAttribute("y", Math.round(shape.y + dy));
      moved = true;
      break;
    }
    // 相连连线的 waypoints：按新位置重新拉伸（端点吸附到节点边缘，中间点随形变）
    var related = [];
    if (state.model) {
      state.model.processes.forEach(function (p) {
        p.flows.forEach(function (f) {
          if (f.source === node.id || f.target === node.id) related.push(f);
        });
      });
    }
    var edgeNodes = xmlSource.doc.getElementsByTagNameNS("*", "BPMNEdge");
    for (var e = 0; e < edgeNodes.length; e++) {
      var ref = attr(edgeNodes[e], "bpmnElement") || "";
      var flow = null;
      for (var r = 0; r < related.length; r++) if (related[r].id === ref) { flow = related[r]; break; }
      if (!flow) continue;
      var wps = edgeNodes[e].getElementsByTagNameNS("*", "waypoint");
      if (wps.length < 2) continue;
      var grp = flowGroup(flow);
      var pts = flowPointsAfterDrag(flow, grp, node.id, dx, dy);
      if (!pts) continue;
      for (var w = 0; w < wps.length; w++) {
        var p = pts[Math.min(w, pts.length - 1)];
        wps[w].setAttribute("x", Math.round(p.x));
        wps[w].setAttribute("y", Math.round(p.y));
      }
      moved = true;
    }
    if (!moved) {
      // XML 里没有对应 DI（例如自动布局生成前）：只更新预览矩形
      node._x = shape.x + dx; node._y = shape.y + dy;
    }
    applyXmlChange("移动节点");
  }

  function drawGatewayMarker(g, type, cx, cy) {
    if (type === "exclusiveGateway") {
      g.appendChild(el("path", {
        d: "M " + (cx - 8) + " " + (cy - 8) + " L " + (cx + 8) + " " + (cy + 8) +
           " M " + (cx + 8) + " " + (cy - 8) + " L " + (cx - 8) + " " + (cy + 8),
        class: "shape-icon"
      }));
    } else if (type === "parallelGateway") {
      g.appendChild(el("path", {
        d: "M " + (cx - 9) + " " + cy + " L " + (cx + 9) + " " + cy +
           " M " + cx + " " + (cy - 9) + " L " + cx + " " + (cy + 9),
        class: "shape-icon"
      }));
    } else if (type === "inclusiveGateway") {
      g.appendChild(el("circle", { cx: cx, cy: cy, r: 9, class: "shape-icon" }));
    } else if (type === "eventBasedGateway") {
      g.appendChild(el("polygon", {
        points: [cx, cy - 9, cx + 9, cy - 4, cx + 6, cy + 8, cx - 6, cy + 8, cx - 9, cy - 4].join(" "),
        class: "shape-icon"
      }));
    }
  }

  function drawUserIcon(g, rect) {
    var cx = rect.x + 18;
    var cy = rect.y + rect.h / 2 - 6;
    g.appendChild(el("circle", { cx: cx, cy: cy - 6, r: 4, class: "shape-icon" }));
    g.appendChild(el("path", {
      d: "M " + (cx - 7) + " " + (cy + 9) + " q 0 -8 7 -8 q 7 0 7 8",
      class: "shape-icon"
    }));
  }

  function drawScriptIcon(g, rect) {
    var x = rect.x + 10, y = rect.y + 14;
    for (var i = 0; i < 3; i++) {
      g.appendChild(el("path", {
        d: "M " + x + " " + (y + i * 9) + " h 16", class: "shape-icon"
      }));
    }
  }

  function drawServiceIcon(g, rect) {
    var cx = rect.x + 20, cy = rect.y + rect.h / 2;
    g.appendChild(el("circle", { cx: cx, cy: cy, r: 8, class: "shape-icon" }));
    g.appendChild(el("path", {
      d: "M " + (cx - 4) + " " + cy + " h 8 M " + cx + " " + (cy - 4) + " v 8",
      class: "shape-icon"
    }));
  }

  // ------------------------------------------------------------------ details

  function selectNode(id) {
    state.selected = id;
    state.selectedKind = "node";
    var all = document.querySelectorAll(".bpmn-node");
    for (var i = 0; i < all.length; i++) {
      all[i].classList.remove("selected");
    }
    var flows = document.querySelectorAll(".bpmn-flow");
    for (var f = 0; f < flows.length; f++) flows[f].classList.remove("selected");
    var target = document.querySelector('.bpmn-node[data-id="' + cssEscape(id) + '"]');
    if (target) target.classList.add("selected");
    // 点节点即展开详情面板
    document.getElementById("details").classList.remove("hidden");
    renderDetails();
    document.getElementById("details").scrollTop = 0;
    updateToolbarActions();
  }

  // 选中连线：显示条件、source/target 等
  function selectFlow(id) {
    state.selected = id;
    state.selectedKind = "flow";
    var nodes = document.querySelectorAll(".bpmn-node");
    for (var i = 0; i < nodes.length; i++) nodes[i].classList.remove("selected");
    var flows = document.querySelectorAll(".bpmn-flow");
    for (var f = 0; f < flows.length; f++) flows[f].classList.remove("selected");
    var target = document.querySelector('.bpmn-flow[data-id="' + cssEscape(id) + '"]');
    if (target) target.classList.add("selected");
    document.getElementById("details").classList.remove("hidden");
    renderDetails();
    document.getElementById("details").scrollTop = 0;
    updateToolbarActions();
  }

  function cssEscape(value) {
    if (window.CSS && CSS.escape) return CSS.escape(value);
    return String(value).replace(/["\\]/g, "\\$&");
  }

  function detRow(label, value, mono) {
    var row = document.createElement("div");
    row.className = "det-row";
    var l = document.createElement("span");
    l.className = "det-label";
    l.textContent = label;
    var v = document.createElement("span");
    v.className = "det-value" + (mono ? " mono" : "");
    v.textContent = value == null ? "" : String(value);
    row.appendChild(l);
    row.appendChild(v);
    return row;
  }

  function detSection(title) {
    var head = document.createElement("div");
    head.className = "det-section";
    head.textContent = title;
    return head;
  }

  // 未提交的编辑器：面板重建（点击别处/切换选中）前先把输入刷出去，
  // 否则 textarea 被直接销毁、blur 不触发（SVG 不抢焦点），改动会丢
  var pendingEditors = [];
  var flushingEditors = false;
  function flushPendingEditors() {
    if (flushingEditors) return;
    flushingEditors = true;
    var list = pendingEditors;
    pendingEditors = [];
    var errs = [];
    list.forEach(function (fn) {
      try { fn(); } catch (e) { errs.push(e); }
    });
    flushingEditors = false;
    if (errs.length) {
      // 提交失败要可见，不能静默吞掉（否则改动看起来“没生效”）
      setStatus("修改提交失败: " + errs[0], true);
    }
  }

  // 可编辑的行：label + input，回车或失焦提交
  function detInput(label, value, onCommit, mono) {
    var row = document.createElement("div");
    row.className = "det-row";
    var l = document.createElement("span");
    l.className = "det-label";
    l.textContent = label;
    var input = document.createElement("input");
    input.type = "text";
    input.className = "det-input" + (mono ? " mono" : "");
    var original = value == null ? "" : String(value);
    input.value = original;
    function commitIfChanged() {
      var v = input.value;
      if (v === original) return;
      // 先提交再更新 original：提交失败时 original 保持旧值，用户可重试
      onCommit(v);
      original = v;
    }
    input.addEventListener("keydown", function (ev) {
      if (ev.key === "Enter") { ev.preventDefault(); input.blur(); }
      if (ev.key === "Escape") { input.value = original; input.blur(); }
    });
    input.addEventListener("blur", commitIfChanged);
    pendingEditors.push(commitIfChanged);
    row.appendChild(l);
    row.appendChild(input);
    return row;
  }

  // 多行编辑（条件表达式）
  function detTextarea(label, value, onCommit) {
    var wrap = document.createElement("div");
    wrap.className = "det-block";
    var l = document.createElement("div");
    l.className = "det-label block";
    l.textContent = label;
    var ta = document.createElement("textarea");
    ta.className = "det-input mono det-textarea";
    ta.rows = 2;
    ta.value = value == null ? "" : String(value);
    var original = ta.value;
    ta.addEventListener("keydown", function (ev) {
      if (ev.key === "Enter" && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); commit(); }
      if (ev.key === "Escape") { ta.value = original; ta.blur(); }
    });
    ta.addEventListener("blur", commit);
    function commit() {
      var v = ta.value;
      if (v === original) return;
      // 先提交再更新 original：提交失败时 original 保持旧值，用户可重试
      onCommit(v);
      original = v;
    }
    pendingEditors.push(commit);
    wrap.appendChild(l);
    wrap.appendChild(ta);
    return wrap;
  }

  function detButton(label, onClick, cls) {
    var b = document.createElement("button");
    b.className = "det-button" + (cls ? " " + cls : "");
    b.textContent = label;
    b.addEventListener("click", onClick);
    return b;
  }

  // 选中连线的详情：源/目标、条件
  function renderSelectedFlowDetails(body) {
    var found = null;
    state.model.processes.forEach(function (proc) {
      proc.flows.forEach(function (flow) {
        if (flow.id === state.selected) found = { flow: flow, proc: proc };
      });
    });
    if (!found) return false;
    var flow = found.flow, proc = found.proc;
    var sourceNode = null, targetNode = null;
    proc.nodes.forEach(function (n) {
      if (n.id === flow.source) sourceNode = n;
      if (n.id === flow.target) targetNode = n;
    });

    var head = document.createElement("div");
    head.className = "det-head";
    var title = document.createElement("div");
    title.className = "det-title";
    title.textContent = flow.name || flow.id;
    var kind = document.createElement("div");
    kind.className = "det-kind";
    kind.textContent = (TYPE_LABEL[flow.type] || flow.type) + "  ·  " + flow.id;
    head.appendChild(title);
    head.appendChild(kind);
    body.appendChild(head);

    body.appendChild(detSection("连接"));
    body.appendChild(detRow("源节点", (sourceNode ? (sourceNode.name || sourceNode.id) : flow.source) + (sourceNode ? " (" + flow.source + ")" : ""), true));
    body.appendChild(detRow("目标节点", (targetNode ? (targetNode.name || targetNode.id) : flow.target) + (targetNode ? " (" + flow.target + ")" : ""), true));

    body.appendChild(detSection("条件"));
    body.appendChild(detTextarea("表达式（${...}，留空删除）", flow.condition, function (v) {
      setFlowCondition(flow, v);
      applyXmlChange(v ? "修改条件" : "删除条件");
    }));

    if (sourceNode && sourceNode.defaultFlow === flow.id) {
      body.appendChild(detRow("备注", "这是源节点 " + (sourceNode.name || sourceNode.id) + " 的默认流转"));
    }

    // 点击源/目标节点可跳转
    var nav = document.createElement("div");
    nav.className = "det-item";
    nav.style.cssText = "margin-top:6px";
    if (sourceNode) {
      var b1 = document.createElement("div");
      b1.className = "t";
      b1.innerHTML = "→ 跳到源节点: " + escapeHtml(sourceNode.name || sourceNode.id);
      b1.style.cursor = "pointer";
      b1.addEventListener("click", function () { selectNode(sourceNode.id); });
      nav.appendChild(b1);
    }
    if (targetNode) {
      var b2 = document.createElement("div");
      b2.className = "t";
      b2.innerHTML = "→ 跳到目标节点: " + escapeHtml(targetNode.name || targetNode.id);
      b2.style.cursor = "pointer";
      b2.addEventListener("click", function () { selectNode(targetNode.id); });
      nav.appendChild(b2);
    }
    if (nav.childNodes.length) body.appendChild(nav);
    return true;
  }

  function escapeHtml(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }

  // 选中节点的详情：属性、进出连线
  function renderSelectedDetails(body) {
    var found = null;
    state.model.processes.forEach(function (proc) {
      proc.nodes.forEach(function (node) {
        if (node.id === state.selected) found = { node: node, proc: proc };
      });
    });
    if (!found) return false;
    var node = found.node, proc = found.proc;

    var head = document.createElement("div");
    head.className = "det-head";
    var title = document.createElement("div");
    title.className = "det-title";
    title.textContent = node.name || node.id;
    var kind = document.createElement("div");
    kind.className = "det-kind";
    kind.textContent = (TYPE_LABEL[node.type] || node.type) + (node.id ? "  ·  " + node.id : "");
    head.appendChild(title);
    head.appendChild(kind);
    body.appendChild(head);

    body.appendChild(detSection("基本属性"));
    body.appendChild(detInput("名称", node.name, function (v) {
      setNodeAttr(node, "name", v);
      applyXmlChange("重命名节点");
    }));
    body.appendChild(detRow("类型", TYPE_LABEL[node.type] || node.type));
    body.appendChild(detInput("ID", node.id, function (v) {
      renameNodeId(node, proc, v);
    }, true));

    // 处理人相关（Activiti / Flowable / Camunda 常见写法）
    var assignee = node.assignee || (node.props.assignee || "");
    var candidateUsers = node.candidates || (node.props.candidateUsers || "");
    var candidateGroups = node.candidateGroups || (node.props.candidateGroups || "");
    var due = node.due || (node.props.dueDate || "");
    var priority = node.props.priority || "";

    body.appendChild(detSection("处理人 / 流转"));
    body.appendChild(detInput("处理人", assignee, function (v) {
      setNodeAttr(node, "assignee", v);
      applyXmlChange("修改处理人");
    }, true));
    body.appendChild(detInput("候选用户", candidateUsers, function (v) {
      setNodeAttr(node, "candidateUsers", v);
      applyXmlChange("修改候选用户");
    }, true));
    body.appendChild(detInput("候选组", candidateGroups, function (v) {
      setNodeAttr(node, "candidateGroups", v);
      applyXmlChange("修改候选组");
    }, true));
    body.appendChild(detInput("期限", due, function (v) {
      setNodeAttr(node, "dueDate", v);
      applyXmlChange("修改期限");
    }, true));
    body.appendChild(detInput("优先级", priority, function (v) {
      setNodeAttr(node, "priority", v);
      applyXmlChange("修改优先级");
    }));

    if (node.timer || node.loop) {
      body.appendChild(detSection("触发 / 循环"));
      if (node.timer) body.appendChild(detRow("定时器", node.timer, true));
      if (node.loop) body.appendChild(detRow("循环特性", node.loop));
    }

    // 其它子元素 / 扩展属性
    var extra = [];
    var skip = { assignee: 1, candidateUsers: 1, candidateGroups: 1, dueDate: 1, priority: 1 };
    var props = node.props;
    if (Array.isArray(props)) {
      props.forEach(function (p) {
        if (!skip[p.name]) extra.push(p);
      });
    } else if (props) {
      Object.keys(props).forEach(function (k) {
        if (!skip[k] && props[k]) extra.push({ name: k, value: props[k] });
      });
    }
    if (extra.length) {
      body.appendChild(detSection("其它属性"));
      extra.forEach(function (p) {
        body.appendChild(detRow(p.name, p.value, true));
      });
    }

    // 出线 / 入线
    var outgoing = [], incoming = [];
    proc.flows.forEach(function (flow) {
      if (flow.source === node.id) outgoing.push(flow);
      if (flow.target === node.id) incoming.push(flow);
    });

    if (outgoing.length) {
      body.appendChild(detSection("出线 (" + outgoing.length + ")"));
      outgoing.forEach(function (flow) {
        var targetName = nodeNameOf(proc, flow.target);
        var row = detRow("→ " + (flow.name || targetName), flow.condition || "无条件", true);
        row.style.cursor = "pointer";
        row.addEventListener("click", function () { selectFlow(flow.id); });
        body.appendChild(row);
      });
    }
    if (incoming.length) {
      body.appendChild(detSection("入线 (" + incoming.length + ")"));
      incoming.forEach(function (flow) {
        var sourceName = nodeNameOf(proc, flow.source);
        var row = detRow("← " + (flow.name || sourceName), flow.condition || "", true);
        row.style.cursor = "pointer";
        row.addEventListener("click", function () { selectFlow(flow.id); });
        body.appendChild(row);
      });
    }

    // 从该节点新增连线到另一节点
    body.appendChild(detSection("新增连线"));
    var nav = document.createElement("div");
    nav.className = "det-block";
    var selTarget = document.createElement("select");
    selTarget.className = "det-input det-select";
    selTarget.appendChild(new Option("（选择目标节点）", ""));
    proc.nodes.forEach(function (n) {
      if (n.id !== node.id) selTarget.appendChild(new Option((n.name || n.id) + " [" + n.id + "]", n.id));
    });
    var selSource = document.createElement("select");
    selSource.className = "det-input det-select";
    selSource.appendChild(new Option("（选择源节点，默认当前）", ""));
    selSource.value = "";
    proc.nodes.forEach(function (n) {
      selSource.appendChild(new Option((n.name || n.id) + " [" + n.id + "]", n.id));
    });
    selSource.value = node.id;
    var inputName = document.createElement("input");
    inputName.type = "text";
    inputName.className = "det-input";
    inputName.placeholder = "连线名称（可选）";
    var inputCond = document.createElement("input");
    inputCond.type = "text";
    inputCond.className = "det-input mono";
    inputCond.placeholder = "条件表达式 ${...}（可选）";
    var btnAddFlow = detButton("添加连线", function () {
      var src = selSource.value || node.id;
      var tgt = selTarget.value;
      if (!tgt) { setStatus("请选择目标节点。", true); return; }
      if (src === tgt) { setStatus("源和目标不能相同。", true); return; }
      var fid = addFlow(proc, src, tgt, inputName.value.trim(), inputCond.value.trim());
      applyXmlChange("添加连线 " + fid);
    }, "primary");
    nav.appendChild(selSource);
    nav.appendChild(selTarget);
    nav.appendChild(inputName);
    nav.appendChild(inputCond);
    nav.appendChild(btnAddFlow);
    body.appendChild(nav);

    return true;
  }

  function nodeNameOf(proc, id) {
    var name = id;
    if (!proc) return name;
    proc.nodes.forEach(function (n) {
      if (n.id === id) name = n.name || id;
    });
    return name;
  }

  function renderDetails() {
    // 面板即将重建：先把还没提交的输入刷出去，避免点击别处时改动丢失
    flushPendingEditors();
    var body = document.getElementById("details-body");
    while (body.firstChild) body.removeChild(body.firstChild);
    if (!state.model) return;

    // 选中了连线：显示连线详情 + 返回列表
    if (state.selected && state.selectedKind === "flow" && renderSelectedFlowDetails(body)) {
      var backFlow = document.createElement("div");
      backFlow.className = "det-item sel";
      backFlow.innerHTML = "<div class='t'>← 返回全部节点</div>";
      backFlow.addEventListener("click", clearSelection);
      body.appendChild(backFlow);
      return;
    }

    // 选中了节点：显示该节点详情 + 返回列表
    if (state.selected && renderSelectedDetails(body)) {
      var back = document.createElement("div");
      back.className = "det-item sel";
      back.innerHTML = "<div class='t'>← 返回全部节点</div>";
      back.addEventListener("click", clearSelection);
      body.appendChild(back);
      return;
    }

    var lines = [];
    state.model.processes.forEach(function (p) {
      lines.push("流程 " + (p.name || p.id) + "：" + p.nodes.length + " 个节点，" + p.flows.length + " 条流");
    });
    var info = document.createElement("div");
    info.style.cssText = "padding:4px 10px;color:var(--fg-muted);font-size:11px;line-height:1.6";
    info.textContent = lines.join("；");
    body.appendChild(info);

    // 新增节点表单（每个流程一个）
    state.model.processes.forEach(function (proc) {
      body.appendChild(detSection("新增节点 — " + (proc.name || proc.id)));
      var form = document.createElement("div");
      form.className = "det-block";
      var selType = document.createElement("select");
      selType.className = "det-input det-select";
      [
        ["userTask", "用户任务"], ["serviceTask", "服务任务"], ["scriptTask", "脚本任务"],
        ["manualTask", "人工任务"], ["receiveTask", "接收任务"], ["task", "任务"],
        ["callActivity", "调用活动"], ["startEvent", "开始事件"], ["endEvent", "结束事件"],
        ["exclusiveGateway", "排他网关"], ["parallelGateway", "并行网关"], ["inclusiveGateway", "包容网关"]
      ].forEach(function (pair) {
        selType.appendChild(new Option(pair[1], pair[0]));
      });
      var inputName = document.createElement("input");
      inputName.type = "text";
      inputName.className = "det-input";
      inputName.placeholder = "节点名称";
      var inputAssignee = document.createElement("input");
      inputAssignee.type = "text";
      inputAssignee.className = "det-input mono";
      inputAssignee.placeholder = "处理人 ${...} 或工号（可选）";
      var btn = detButton("添加节点", function () {
        var id = addNode(proc, selType.value, inputName.value.trim(), inputAssignee.value.trim());
        applyXmlChange("添加节点 " + id);
        selectNodeAfterRerender(id);
      }, "primary");
      form.appendChild(selType);
      form.appendChild(inputName);
      form.appendChild(inputAssignee);
      form.appendChild(btn);
      body.appendChild(form);
    });

    state.model.processes.forEach(function (proc) {
      var h = document.createElement("div");
      h.className = "det-item";
      h.style.cssText = "font-weight:600;margin-top:6px";
      h.textContent = "▸ " + (proc.name || proc.id);
      body.appendChild(h);

      proc.nodes.forEach(function (node) {
        var item = document.createElement("div");
        item.className = "det-item" + (state.selected === node.id ? " sel" : "");
        var title = document.createElement("div");
        title.className = "t";
        title.textContent = node.name || node.id;
        var kind = document.createElement("span");
        kind.className = "k";
        kind.textContent = TYPE_LABEL[node.type] || node.type;
        title.appendChild(kind);
        item.appendChild(title);

        var meta = [];
        if (node.assignee) meta.push("处理人 " + node.assignee);
        if (node.candidates) meta.push("候选 " + node.candidates);
        if (node.timer) meta.push(node.timer);
        if (node.loop) meta.push(node.loop);
        if (node.due) meta.push("期限 " + node.due);
        if (meta.length) {
          var m = document.createElement("div");
          m.style.cssText = "color:var(--fg-muted);font-size:11px";
          m.textContent = meta.join(" · ");
          item.appendChild(m);
        }
        item.addEventListener("click", function () { selectNode(node.id); });
        body.appendChild(item);
      });

      var fh = document.createElement("div");
      fh.className = "det-item";
      fh.style.cssText = "font-weight:600;margin-top:6px";
      fh.textContent = "流程流";
      body.appendChild(fh);

      proc.flows.forEach(function (flow) {
        var item = document.createElement("div");
        item.className = "det-item" + (state.selected === flow.id && state.selectedKind === "flow" ? " sel" : "");
        var t = document.createElement("div");
        t.className = "t";
        t.textContent = flow.name || (flow.source + " → " + flow.target);
        item.appendChild(t);
        if (flow.condition) {
          var c = document.createElement("div");
          c.style.cssText = "color:var(--fg-muted);font-size:11px;word-break:break-all";
          c.textContent = "条件: " + flow.condition;
          item.appendChild(c);
        }
        item.addEventListener("click", function () { selectFlow(flow.id); });
        body.appendChild(item);
      });
    });
  }

  // 重命名节点 ID：同步更新所有引用(sourceRef/targetRef/incoming/outgoing/DI)
  function renameNodeId(node, proc, newId) {
    newId = (newId || "").trim();
    if (!newId) { setStatus("ID 不能为空。", true); return; }
    if (newId === node.id) return;
    var taken = {};
    proc.nodes.forEach(function (n) { if (n.id !== node.id) taken[n.id] = 1; });
    proc.flows.forEach(function (f) { taken[f.id] = 1; });
    if (taken[newId]) { setStatus("ID 已存在: " + newId, true); return; }

    var oldId = node.id;
    node._el.setAttribute("id", newId);

    // 流程流引用
    proc.flows.forEach(function (flow) {
      if (flow.source === oldId) { flow.source = newId; flow._el.setAttribute("sourceRef", newId); }
      if (flow.target === oldId) { flow.target = newId; flow._el.setAttribute("targetRef", newId); }
    });
    // incoming / outgoing 子元素
    updateFlowNodeRefs(node._el, "incoming", oldId, newId);
    updateFlowNodeRefs(node._el, "outgoing", oldId, newId);
    // 父流程的其它引用（如 default、attachedToRef）
    if (proc._el) {
      updateFlowNodeRefs(proc._el, "default", oldId, newId);
    }
    // DI 引用
    if (xmlSource.doc) {
      var shapes = xmlSource.doc.getElementsByTagNameNS("*", "BPMNShape");
      for (var i = 0; i < shapes.length; i++) {
        if (attr(shapes[i], "bpmnElement") === oldId) shapes[i].setAttribute("bpmnElement", newId);
      }
      var edges = xmlSource.doc.getElementsByTagNameNS("*", "BPMNEdge");
      for (var e = 0; e < edges.length; e++) {
        if (attr(edges[e], "bpmnElement") === oldId) edges[e].setAttribute("bpmnElement", newId);
      }
      var laneRefs = xmlSource.doc.getElementsByTagNameNS("*", "flowNodeRef");
      for (var l = 0; l < laneRefs.length; l++) {
        if (text(attr(laneRefs[l], "id")) === oldId) laneRefs[l].setAttribute("id", newId);
      }
    }
    node.id = newId;
    applyXmlChange("重命名 ID");
  }

  function updateFlowNodeRefs(parent, localName, oldId, newId) {
    if (!parent) return;
    for (var i = 0; i < parent.childNodes.length; i++) {
      var c = parent.childNodes[i];
      if (c.nodeType === 1 && local(c) === localName && text(attr(c, "id")) === oldId) {
        c.setAttribute("id", newId);
      }
    }
  }

  // 重绘后选中某个新节点
  function selectNodeAfterRerender(id) {
    state.selected = id;
    state.selectedKind = "node";
    var target = document.querySelector('.bpmn-node[data-id="' + cssEscape(id) + '"]');
    if (target) target.classList.add("selected");
    renderDetails();
    updateToolbarActions();
  }

  function clearSelection() {
    state.selected = null;
    state.selectedKind = null;
    var nodes = document.querySelectorAll(".bpmn-node");
    for (var i = 0; i < nodes.length; i++) nodes[i].classList.remove("selected");
    var flows = document.querySelectorAll(".bpmn-flow");
    for (var f = 0; f < flows.length; f++) flows[f].classList.remove("selected");
    renderDetails();
    updateToolbarActions();
  }

  // ------------------------------------------------------- 画布工具条（新增/删除）

  // 根据当前状态刷新画布工具条：按钮高亮、取消按钮、删除按钮的可见性
  function updateToolbarActions() {
    var wrap = document.getElementById("canvas-wrap");
    var btnNode = document.getElementById("add-node");
    var btnFlow = document.getElementById("add-flow");
    var btnCancel = document.getElementById("cancel-add");
    var btnDelete = document.getElementById("delete-el");
    if (!btnNode) return;

    btnNode.classList.toggle("active", state.mode === "placing");
    btnFlow.classList.toggle("active", state.mode === "linking");
    if (btnCancel) btnCancel.classList.toggle("hidden", state.mode === "idle");

    if (wrap) {
      wrap.classList.toggle("placing-node", state.mode === "placing");
      wrap.classList.toggle("linking-source", state.mode === "linking" && !state.linkSource);
      wrap.classList.toggle("linking-target", state.mode === "linking" && !!state.linkSource);
    }

    // 删除按钮：只有选中了节点或连线时才出现
    if (btnDelete) {
      var has = !!state.selected && (state.selectedKind === "node" || state.selectedKind === "flow");
      btnDelete.classList.toggle("hidden", !has);
      if (!state.pendingDelete) btnDelete.classList.remove("confirm");
      if (has) {
        var label = state.selectedKind === "node" ? "删除节点" : "删除连线";
        btnDelete.textContent = state.pendingDelete ? "确认删除" : label;
        btnDelete.title = state.pendingDelete
          ? "再次点击确认删除「" + state.pendingDelete.label + "」"
          : label + "（会先要求确认）";
      }
    }
  }

  // 进入「放置节点」模式
  function startPlacingNode() {
    if (state.mode === "placing") { cancelTool(); return; }
    state.mode = "placing";
    state.linkSource = null;
    updateToolbarActions();
    var type = document.getElementById("add-node-type");
    setStatus("点击画布空白处放置「" + (type ? type.options[type.selectedIndex].text : "节点") + "」，Esc 取消。");
  }

  // 进入「连线」模式
  function startLinking() {
    if (state.mode === "linking") { cancelTool(); return; }
    state.mode = "linking";
    state.linkSource = null;
    updateToolbarActions();
    setStatus("点击源节点，再点击目标节点新增连线（Esc 取消）。");
  }

  function cancelTool() {
    state.mode = "idle";
    state.linkSource = null;
    updateToolbarActions();
    setStatus("已取消。");
  }

  // 点击画布空白处：放置新节点
  function placeNodeAt(pt) {
    var type = document.getElementById("add-node-type");
    var typeVal = type ? type.value : "userTask";
    // 落在哪个流程分组里：取离点击点最近的分组
    var grp = nearestProcessGroup(pt);
    if (!grp) {
      setStatus("这里没有流程分组，无法添加节点。", true);
      cancelTool();
      return;
    }
    var proc = grp.process;
    // 画布坐标 → DI 坐标（去掉分组纵向偏移）
    var di = { x: pt.x, y: pt.y - (grp.offsetY || 0) };
    var id = addNode(proc, typeVal, "", "", "", di);
    applyXmlChange("添加节点 " + id);
    state.mode = "idle";
    state.linkSource = null;
    updateToolbarActions();
    selectNodeAfterRerender(id);
  }

  // 离点击点最近的流程分组
  function nearestProcessGroup(pt) {
    if (!state.built || !state.built.groups) return null;
    var best = null, bestDist = Infinity;
    for (var i = 0; i < state.built.groups.length; i++) {
      var grp = state.built.groups[i];
      if (grp.kind !== "process" || !grp.process) continue;
      var box = groupBounds(grp, state.diagram);
      var cx = box.x + box.width / 2;
      var cy = box.y + box.height / 2 + (grp.offsetY || 0);
      var dx = pt.x - cx, dy = pt.y - cy;
      var d = dx * dx + dy * dy;
      if (d < bestDist) { bestDist = d; best = grp; }
    }
    return best;
  }

  // 连线模式下点击节点
  function handleLinkClick(nodeId) {
    if (state.mode !== "linking") return;
    if (!state.linkSource) {
      state.linkSource = nodeId;
      updateToolbarActions();
      var nm = nodeNameOf(processOfElement(nodeId), nodeId);
      setStatus("已选择源节点「" + nm + "」，再点击目标节点。");
      return;
    }
    var src = state.linkSource;
    if (src === nodeId) {
      setStatus("源和目标不能是同一个节点。", true);
      return;
    }
    var proc = processOfElement(src);
    if (!proc) { cancelTool(); return; }
    // 两端必须同属一个流程
    if (processOfElement(nodeId) !== proc) {
      setStatus("只能在同一个流程内连线。", true);
      return;
    }
    var fid = addFlow(proc, src, nodeId, "", "");
    applyXmlChange("添加连线 " + fid);
    state.mode = "idle";
    state.linkSource = null;
    updateToolbarActions();
    selectFlow(fid);
  }

  // ---- 删除：第一次点「删除」按钮进入确认态，第二次才真正删 ----

  function requestDelete() {
    if (!state.selected) return;
    var kind = state.selectedKind;
    var id = state.selected;
    var proc = processOfElement(id);
    var label;
    if (kind === "node") {
      label = nodeNameOf(proc, id);
    } else {
      label = proc ? flowLabelOf(proc, id) : id;
    }
    state.pendingDelete = { kind: kind, id: id, label: label };
    var btn = document.getElementById("delete-el");
    if (btn) {
      btn.classList.add("confirm");
      btn.textContent = "确认删除";
      btn.title = "再次点击确认删除「" + label + "」";
    }
    setStatus("确认删除「" + label + "」？再次点击「确认删除」执行（Esc 取消）。");
  }

  function flowLabelOf(proc, flowId) {
    for (var i = 0; i < proc.flows.length; i++) {
      if (proc.flows[i].id === flowId) {
        var fl = proc.flows[i];
        return nodeNameOf(proc, fl.source) + " → " + nodeNameOf(proc, fl.target);
      }
    }
    return flowId;
  }

  function cancelDelete() {
    state.pendingDelete = null;
    updateToolbarActions();
  }

  function confirmDelete() {
    var pending = state.pendingDelete;
    if (!pending) { requestDelete(); return; }
    state.pendingDelete = null;
    if (pending.kind === "node") {
      if (!deleteNode(pending.id)) {
        setStatus("删除失败：找不到该节点。", true);
        updateToolbarActions();
        return;
      }
      applyXmlChange("删除节点 " + pending.id);
    } else {
      var proc = processOfElement(pending.id);
      var flow = null;
      if (proc) {
        for (var i = 0; i < proc.flows.length; i++) {
          if (proc.flows[i].id === pending.id) { flow = proc.flows[i]; break; }
        }
      }
      if (!flow) {
        setStatus("删除失败：找不到该连线。", true);
        updateToolbarActions();
        return;
      }
      removeFlowElement(flow);
      applyXmlChange("删除连线 " + pending.id);
    }
    clearSelection();
  }

  // -------------------------------------------------------------------- state

  var state = {
    model: null,
    selected: null,
    selectedKind: null,
    zoom: 1,
    viewBox: null,
    fileName: "",
    source: "",       // 预览中的 XML 内容（可能尚未写回文档）
    docText: "",      // IDE 文档当前内容
    version: 0,
    showSource: false,
    editing: false,
    engine: "",
    savedText: "",    // 保留字段（不再用于脏标记）
    previewValid: true,
    savingToDisk: false, // 已请求组件执行 Save All，等待 file-saved 回执
    mode: "idle",      // idle | placing | linking
    linkSource: null,  // 连线模式下已选的源节点 id
    pendingDelete: null // 待确认删除的元素 {kind,id,label}
  };

  // 未保存标记：只表示「预览里有未写回文档的改动」。
  // （文档是否已落到文件页面无法可靠感知——IDE 菜单保存/自动保存不通知页面，
  //  之前的 notOnDisk 基线测不准，会导致「重新加载后 * 不消失」，已移除。）
  function updateDirtyMarker() {
    var star = document.getElementById("dirty-star");
    if (!star) return;
    var pending = state.source !== state.docText;
    star.classList.toggle("hidden", !pending);
    star.title = pending ? "预览中的修改尚未写回文档——点击工具栏「保存」写回" : "";
    var btn = document.getElementById("save-doc");
    if (btn) {
      btn.disabled = !pending;
      btn.title = pending
        ? "把预览中的修改写回文档并保存到文件"
        : "没有待写回的修改";
    }
  }

  // 兼容保留：Ctrl+S 等场景调用，无副作用
  function markSaved() {
    updateDirtyMarker();
  }

  // 从文档重新加载（放弃预览中未写回的修改）
  function reloadFromDisk() {
    if (!window.openidea || !window.openidea.document || !window.openidea.document.get) {
      setStatus("无法访问文档接口。", true);
      return;
    }
    window.openidea.document.get().then(function (doc) {
      state.version = doc.version;
      state.docText = doc.text || "";
      state.source = state.docText;
      state.previewValid = true;
      updateDirtyMarker();
      updateSourceView();
      renderFromText(state.source);
      setStatus("已从文档重新加载（预览中的修改已放弃）");
    }).catch(function (e) {
      setStatus("重新加载失败: " + e, true);
    });
  }

  // 在流程图与原始 XML 之间切换（同一标签内，不离开编辑器）
  function setShowSource(show) {
    state.showSource = !!show;
    document.getElementById("source-wrap").classList.toggle("hidden", !state.showSource);
    document.getElementById("canvas-wrap").classList.toggle("hidden", state.showSource);
    if (state.showSource) {
      updateSourceView();
      var ta = document.getElementById("source");
      ta.focus();
      ta.setSelectionRange(ta.value.length, ta.value.length);
    } else {
      // 切回流程图：收起查找栏
      var fbar = document.getElementById("find-bar");
      if (fbar && !fbar.classList.contains("hidden")) closeFindBar();
      requestAnimationFrame(applyViewBox);
    }
  }

  // 把文档内容同步到源码编辑框（外部改动或切换时调用）
  function updateSourceView() {
    if (!state.showSource) return;
    var ta = document.getElementById("source");
    if (!state.editing && ta.value !== state.source) {
      ta.value = state.source;
      renderFindHighlights(); // 内容变了，重新计算高亮
    }
  }

  // ------------------------------------------------------- 源码查找（Ctrl+F）

  var findState = {
    query: "",
    matches: [],   // [{start, end}]
    current: -1
  };

  // 计算当前查找词的所有匹配位置
  function computeMatches(text, query) {
    var out = [];
    if (!query) return out;
    var lower = text.toLowerCase();
    var q = query.toLowerCase();
    var pos = 0;
    while (true) {
      var i = lower.indexOf(q, pos);
      if (i < 0) break;
      out.push({ start: i, end: i + query.length });
      pos = i + query.length; // 不重叠匹配
    }
    return out;
  }

  // 把匹配渲染到高亮层（textarea 后面），并滚动到当前匹配
  function renderFindHighlights() {
    var hl = document.getElementById("source-hl-inner") || document.getElementById("source-hl");
    var ta = document.getElementById("source");
    var countEl = document.getElementById("find-count");
    if (!hl || !ta) return;

    var text = ta.value;
    findState.matches = computeMatches(text, findState.query);

    // 高亮层内容 = 原文 + <mark> 包裹匹配段
    var html = "";
    var pos = 0;
    for (var i = 0; i < findState.matches.length; i++) {
      var m = findState.matches[i];
      html += escapeHtml(text.slice(pos, m.start));
      var cls = i === findState.current ? ' class="current"' : "";
      html += "<mark" + cls + ">" + escapeHtml(text.slice(m.start, m.end)) + "</mark>";
      pos = m.end;
    }
    html += escapeHtml(text.slice(pos));
    hl.innerHTML = html + "\n"; // 末尾补换行，避免最后一行的背景不显示

    // 计数
    var total = findState.matches.length;
    if (countEl) {
      if (!findState.query) {
        countEl.textContent = "";
        countEl.classList.remove("not-found");
      } else if (total === 0) {
        countEl.textContent = "无匹配";
        countEl.classList.add("not-found");
      } else {
        countEl.textContent = (findState.current + 1) + "/" + total;
        countEl.classList.remove("not-found");
      }
    }

    syncHighlightScroll();
  }

  // 高亮层跟着 textarea 滚动（外层是 overflow:hidden 的窗口，平移内层实现）
  function syncHighlightScroll() {
    var outer = document.getElementById("source-hl");
    var inner = document.getElementById("source-hl-inner");
    var ta = document.getElementById("source");
    if (!inner || !ta) return;
    // 用 transform 平移内层，兼容性最好（scrollTop 在自动高度盒子上不生效）
    var tx = -(ta.scrollLeft || 0);
    var ty = -(ta.scrollTop || 0);
    if (outer) {
      // 内层填充外层可见区域，避免平移后右侧/底部露出空白
      inner.style.minWidth = outer.clientWidth + "px";
      inner.style.minHeight = outer.clientHeight + "px";
    }
    inner.style.transform = "translate(" + tx + "px," + ty + "px)";
  }

  // 跳到第 index 个匹配：选中它、滚动到可见、聚焦
  // keepFocus=true 时不抢走焦点（查找框里输入/回车时用，焦点要留在输入框）
  function gotoMatch(index, keepFocus) {
    var ta = document.getElementById("source");
    if (!ta || !findState.matches.length) return;
    if (index < 0) index = findState.matches.length - 1;
    if (index >= findState.matches.length) index = 0;
    findState.current = index;
    var m = findState.matches[index];
    if (!keepFocus) ta.focus();
    ta.setSelectionRange(m.start, m.end);
    scrollToMatch(ta, m);
    renderFindHighlights();
    updateFindCount();
  }

  // 把匹配滚动到视口内
  function scrollToMatch(ta, m) {
    var before = ta.value.slice(0, m.start);
    var line = before.split("\n").length - 1; // 0-based
    var lineHeight = parseFloat(getComputedStyle(ta).lineHeight) || 18;
    var target = line * lineHeight - ta.clientHeight / 2;
    ta.scrollTop = Math.max(0, target);
    syncHighlightScroll();
  }

  function updateFindCount() {
    var countEl = document.getElementById("find-count");
    if (!countEl) return;
    var total = findState.matches.length;
    if (!findState.query) {
      countEl.textContent = "";
      countEl.classList.remove("not-found");
    } else if (total === 0) {
      countEl.textContent = "无匹配";
      countEl.classList.add("not-found");
    } else {
      countEl.textContent = (findState.current + 1) + "/" + total;
      countEl.classList.remove("not-found");
    }
  }

  // 打开/关闭查找栏
  function openFindBar(selectAll) {
    if (!state.showSource) return; // 只在源码视图可用
    var bar = document.getElementById("find-bar");
    var input = document.getElementById("find-input");
    if (!bar || !input) return;
    bar.classList.remove("hidden");
    if (selectAll) input.select();
    else input.focus();
    // 已经有查询词 → 立刻重新计算
    if (findState.query) {
      renderFindHighlights();
      if (findState.matches.length) gotoMatch(findState.current);
    }
  }

  function closeFindBar() {
    var bar = document.getElementById("find-bar");
    var input = document.getElementById("find-input");
    if (bar) bar.classList.add("hidden");
    if (input) input.value = "";
    findState.query = "";
    findState.matches = [];
    findState.current = -1;
    var hl = document.getElementById("source-hl-inner") || document.getElementById("source-hl");
    if (hl) hl.innerHTML = "";
    var ta = document.getElementById("source");
    if (ta) ta.focus();
  }

  function applyViewBox() {
    var svg = document.getElementById("canvas");
    if (!state.viewBox) return;
    var vb = state.viewBox;
    var wrap = document.getElementById("canvas-wrap");
    var vw = wrap.clientWidth, vh = wrap.clientHeight;
    if (!vw || !vh) return;
    // 以 viewBox 的中心为基准缩放
    var scale = state.zoom;
    var w = vb.w / scale, h = vb.h / scale;
    var cx = vb.x + vb.w / 2, cy = vb.y + vb.h / 2;
    svg.setAttribute("viewBox", (cx - w / 2) + " " + (cy - h / 2) + " " + w + " " + h);
    svg.setAttribute("width", "100%");
    svg.setAttribute("height", "100%");
    svg.style.minHeight = Math.max(vh, h) + "px";
    document.getElementById("zoom-level").textContent = Math.round(scale * 100) + "%";
  }

  function setZoom(z) {
    state.zoom = Math.min(4, Math.max(0.1, z));
    applyViewBox();
  }

  // ------------------------------------------------------------------ loading

  function load(xml, name, version, external) {
    setStatus("");
    state.fileName = name || "";
    if (typeof version === "number") state.version = version;
    state.editing = false;
    // 「预览里是否有未写回的改动」必须在替换文档基线（state.docText）之前
    // 判断：先用新文档算 pending 会把干净的预览误判成 dirty，进而让
    // 「保存」用旧内容覆盖外部修改（PR 审核 P2）。
    var pending = external && state.source !== state.docText;
    state.docText = xml || "";
    if (!external) {
      state.source = state.docText;      // 初始加载：预览 = 文档
      state.savedText = state.docText;   // 初始加载视为已保存
      state.previewValid = true;
      state.selected = null;
      state.selectedKind = null;
      updateDirtyMarker();
      updateSourceView();
      renderFromText(state.source);
    } else if (!pending) {
      // 外部修改、预览本来是干净的：跟随新文档，保持干净
      state.source = state.docText;
      state.previewValid = true;
      updateSourceView();
      renderFromText(state.source, true);
    } else {
      // 外部修改且预览确有未写回的改动：保留预览内容，只更新文档基线，
      // 并明确提示保存会覆盖外部修改（冲突由用户决定）。
      updateDirtyMarker();
      setStatus("文档已在别处修改；预览中的改动仍保留，点「保存」会覆盖文档内容。", true);
    }
  }

  // 用文本重建预览（模型 + 画布 + 属性面板）
  function renderFromText(text, keepSelection) {
    try {
      var parsed = parseXmlSource(text);
      xmlSource = parsed;
      var model = parseBpmn(text, xmlSource.doc);
      state.model = model;
      state.diagram = model.diagram;
      state.engine = enginePrefix(xmlSource.doc);
      state.previewValid = true;
      render(model);
      var totalNodes = 0, totalFlows = 0;
      model.processes.forEach(function (p) { totalNodes += p.nodes.length; totalFlows += p.flows.length; });
      document.getElementById("empty").classList.toggle("hidden", totalNodes > 0 || model.participants.length > 0);
      if (!keepSelection) {
        setStatus(totalNodes + " 个节点 · " + totalFlows + " 条流" + (model.participants.length ? " · " + model.participants.length + " 个参与者" : ""));
      }
      renderDetails();
      updateToolbarTitle();
      if (!keepSelection) {
        state.selected = null;
        state.selectedKind = null;
      }
    } catch (err) {
      // XML 暂时无效：保留画布不动，状态栏提示
      state.previewValid = false;
      setStatus(String(err && err.message ? err.message : err), true);
    }
    updateDirtyMarker();
  }

  function setStatus(text, isError) {
    var s = document.getElementById("status");
    s.textContent = text;
    s.parentNode.classList.toggle("error", !!isError);
  }

  // 工具栏标题：文件名 + 流程 id/name（多个流程时列出全部）
  function updateToolbarTitle() {
    var t = document.getElementById("title");
    if (!t) return;
    var base = "BPMN Preview" + (state.fileName ? " — " + state.fileName : "");
    while (t.firstChild) t.removeChild(t.firstChild);
    t.appendChild(document.createTextNode(base));
    if (state.model && state.model.processes && state.model.processes.length) {
      var parts = state.model.processes.map(function (p) {
        return (p.name || p.id) + (p.name && p.id ? " (" + p.id + ")" : "");
      }).filter(Boolean);
      if (parts.length) {
        var sub = document.createElement("span");
        sub.className = "sub";
        sub.textContent = parts.join(", ");
        sub.title = "流程 id / name";
        t.appendChild(sub);
      }
    }
    t.title = t.textContent;
  }

  // 源码编辑：只更新预览，不写回文档。写回由工具栏「保存」按钮触发。
  function scheduleCommit() {
    var ta = document.getElementById("source");
    var text = ta.value;
    state.source = text;
    state.editing = true;
    renderFromText(text, true);
    state.editing = false;
  }

  // 用当前共享 DOM 重新解析模型并重绘（保证 _el 引用与 xmlSource.doc 一致）
  function safeRerender(keepSelection) {
    if (!state.source) return;
    try {
      var model = parseBpmn(state.source, xmlSource.doc);
      state.model = model;
      state.diagram = model.diagram;
      state.previewValid = true;
      render(model);
      renderDetails();
      updateToolbarTitle();
      var totalNodes = 0, totalFlows = 0;
      model.processes.forEach(function (p) { totalNodes += p.nodes.length; totalFlows += p.flows.length; });
      document.getElementById("empty").classList.toggle("hidden", totalNodes > 0 || model.participants.length > 0);
      if (!keepSelection) setStatus(totalNodes + " 个节点 · " + totalFlows + " 条流" + (model.participants.length ? " · " + model.participants.length + " 个参与者" : ""));
    } catch (err) {
      // XML 暂时无效：保留画布不动，状态栏提示
      state.previewValid = false;
      setStatus(String(err && err.message ? err.message : err), true);
    }
    updateDirtyMarker();
  }

  // 「保存」按钮：把预览内容写回 IDE 文档（与文本编辑器共享 Undo/脏标记）
  function savePreviewToDocument() {
    if (!window.openidea || !window.openidea.document || !window.openidea.document.replace) {
      setStatus("当前 IDE 版本不支持写回，改动仅在预览中生效。", true);
      return;
    }
    if (state.source === state.docText) {
      setStatus("没有待写回的修改。");
      return;
    }
    // 内容不是合法 XML 时不写回，避免把坏内容塞进文档
    try {
      var probe = new DOMParser().parseFromString(state.source, "application/xml");
      if (probe.getElementsByTagName("parsererror")[0]) throw new Error("XML 解析失败");
    } catch (e) {
      setStatus("当前预览内容不是合法 XML，未写回文档。请先修正后再保存。", true);
      return;
    }
    var text = state.source;
    state.editing = true;
    window.openidea.document.replace(state.version, text).then(function (res) {
      if (res && typeof res.version === "number") state.version = res.version;
      state.docText = text;
      state.editing = false;
      updateDirtyMarker();
      // 写回文档后让组件执行 IDE 的 Save All，把内容落到磁盘。
      requestSaveToDisk();
    }).catch(function (e) {
      state.editing = false;
      updateDirtyMarker();
      if (e === "stale" || (e && e.message === "stale")) {
        // 文档在别处被改过：取最新内容,提示用户重试
        window.openidea.document.get().then(function (doc) {
          state.version = doc.version;
          state.docText = doc.text || "";
          updateDirtyMarker();
          setStatus("文档已在别处修改，本次未写入，请重试。", true);
        }).catch(function () {});
      } else {
        setStatus("写回失败: " + e, true);
      }
    });
  }

  // 请组件在内置文本编辑器打开当前文件（IDE 的默认编辑器，API 1.19）。
  // 与预览共享同一文档：撤销历史、保存、脏标记都是同一份。
  function requestOpenAsText() {
    if (!window.openidea || !window.openidea.postMessage) {
      setStatus("无法打开文本编辑器：页面缺少与插件的通信接口。", true);
      return;
    }
    setStatus("正在内置文本编辑器中打开…");
    window.openidea.postMessage(JSON.stringify({ op: "open-as-text" }));
  }

  // 请组件执行 IDE 的 Save All（Ctrl+S）落盘；组件会用 file-saved 事件回执。
  function requestSaveToDisk() {
    if (!window.openidea || !window.openidea.postMessage) {
      setStatus("已写回文档，请按 Ctrl+S 保存到文件。");
      return;
    }
    state.savingToDisk = true;
    setStatus("已写回文档，正在保存到文件…");
    window.openidea.postMessage(JSON.stringify({ op: "save-file" }));
  }

  // 组件发来的消息：落盘回执。
  function onComponentMessage(text) {
    if (typeof text !== "string") return;
    if (text === "saved") {
      state.savingToDisk = false;
      if (state.source !== state.docText) {
        // 焦点不在预览页时，Ctrl+S 被 IDE 全局接管，页面收不到按键——
        // IDE 只把文档旧内容落了盘。这里检测到预览还有未写回的改动，
        // 自动补一次「写回文档 → 再落盘」（写回成功后 requestSaveToDisk
        // 会再次触发落盘，回执到达时两处已一致，走下面的正常分支）。
        setStatus("检测到预览中有未写回的改动，正在写回并保存…");
        savePreviewToDocument();
        return;
      }
      updateDirtyMarker();
      setStatus("已保存到磁盘。");
    } else if (text.indexOf("save-error:") === 0) {
      state.savingToDisk = false;
      var reason = text.slice("save-error:".length);
      if (reason.indexOf("denied") >= 0 || reason.indexOf("not granted") >= 0) {
        setStatus("保存到文件失败：插件缺少「执行 IDE 命令」权限（ide.commands）。请在 设置 › 插件 中授权后重试。", true);
      } else {
        setStatus("保存到文件失败: " + reason, true);
      }
    } else if (text.indexOf("open-as-text-error:") === 0) {
      var openReason = text.slice("open-as-text-error:".length);
      if (openReason.indexOf("denied") >= 0 || openReason.indexOf("project.read") >= 0) {
        setStatus("打开文本编辑器失败：插件缺少「读取工程」权限（project.read）。请在 设置 › 插件 中授权后重试。", true);
      } else if (openReason === "no file") {
        setStatus("打开文本编辑器失败：找不到当前预览的文件。", true);
      } else {
        setStatus("打开文本编辑器失败: " + openReason, true);
      }
    }
  }

  // ------------------------------------------------------------- XML 修改核心

  // 保留的解析产物（DOM + 前后缀），编辑后重新序列化
  var xmlSource = { doc: null, prolog: "", trailing: "" };

  function serializeXml() {
    if (!xmlSource.doc) return null;
    var body = new XMLSerializer().serializeToString(xmlSource.doc);
    // XMLSerializer 会自带 <?xml ...?> 声明,与原文件的声明拼在一起会变成
    // 两个声明(报错: XML declaration allowed only at the start)——剥掉它
    var decl = xmlSource.prolog;
    var m = body.match(/^\s*<\?xml[\s\S]*?\?>/);
    if (m) {
      body = body.slice(m[0].length).replace(/^\s+/, "");
      if (!decl.trim()) decl = m[0] + "\n";
    }
    return decl + body + xmlSource.trailing;
  }

  function serializeXmlPretty() {
    return serializeXml();
  }

  // 修改后统一走这里：只更新预览（不写回文档），写回由「保存」按钮触发
  function applyXmlChange(desc) {
    var xml = serializeXmlPretty();
    if (xml == null) return;
    state.source = xml;
    updateSourceView();
    updateDirtyMarker();
    safeRerender(true);
    setStatus((desc || "已修改") + "：预览已更新，点「保存」写回文档");
  }

  function qn(localName) {
    // 关键：必须用 XML 文档自身的 create* 方法创建元素。
    // 页面的 document 是 HTML 文档，用它创建的节点 append 到 XML DOM 会抛
    // WrongDocumentError，createCDATASection 在 HTML 文档里直接抛异常——
    // 这就是条件/新增节点“改了但没生效”的根因。
    return xmlSource.doc.createElementNS(BPMN_NS, localName);
  }

  // 找一个未被占用的 id
  function uniqueId(base, taken) {
    var n = 1;
    while (taken[base + n]) n++;
    return base + n;
  }

  // 设置/移除节点属性。属性已存在（带或不带前缀）时沿用原名；
  // 新增时若文档声明了引擎命名空间（activiti/flowable/camunda）则用该前缀。
  function setNodeAttr(nodeObj, localName, value) {
    var elNode = nodeObj._el;
    if (!elNode) return false;
    // 查找现有属性（带或不带前缀）
    var existing = null;
    if (elNode.attributes) {
      for (var i = 0; i < elNode.attributes.length; i++) {
        var a = elNode.attributes[i];
        if ((a.name || "").replace(/^.*:/, "") === localName) { existing = a.name; break; }
      }
    }
    if (value === "" || value == null) {
      if (existing) elNode.removeAttribute(existing);
      return true;
    }
    if (existing) {
      elNode.setAttribute(existing, value);
      return true;
    }
    var prefix = state.engine || "";
    var engineLocals = { assignee: 1, candidateUsers: 1, candidateGroups: 1, dueDate: 1, priority: 1, formKey: 1 };
    if (prefix && engineLocals[localName]) {
      elNode.setAttributeNS("http://www.w3.org/2000/xmlns/", "xmlns:" + prefix, prefixUriOf(prefix));
      elNode.setAttribute(prefix + ":" + localName, value);
    } else {
      elNode.setAttribute(localName, value);
    }
    return true;
  }

  var ENGINE_URIS = {
    activiti: "http://activiti.org/bpmn",
    flowable: "http://www.flowable.org/bpmn",
    camunda: "http://camunda.org/schema/1.0/bpmn"
  };
  function prefixUriOf(prefix) {
    return ENGINE_URIS[prefix] || ("http://" + prefix + ".example.com/bpmn");
  }

  // 设置/移除条件表达式
  function setFlowCondition(flowObj, condition) {
    var elNode = flowObj._el;
    if (!elNode) return false;
    // 找到现有 conditionExpression
    var cond = null;
    for (var i = 0; i < elNode.childNodes.length; i++) {
      var c = elNode.childNodes[i];
      if (c.nodeType === 1 && local(c) === "conditionExpression") { cond = c; break; }
    }
    var condText = (condition || "").trim();
    if (!condText) {
      if (cond) elNode.removeChild(cond);
      return true;
    }
    if (!cond) {
      cond = qn("conditionExpression");
      cond.setAttributeNS("http://www.w3.org/2001/XMLSchema-instance", "xsi:type", "tFormalExpression");
      elNode.appendChild(cond);
    }
    // ${...} 表达式按 BPMN 习惯放进 CDATA
    while (cond.firstChild) cond.removeChild(cond.firstChild);
    if (/^\$\{/.test(condText)) {
      cond.appendChild(cond.ownerDocument.createCDATASection(condText));
    } else {
      cond.appendChild(cond.ownerDocument.createTextNode(condText));
    }
    return true;
  }

  // 在流程末尾添加节点（含 DI 图形）；at = {x,y}（DI 坐标，节点中心）时放到指定位置
  function addNode(proc, type, name, assignee, condition, at) {
    var taken = {};
    proc.nodes.forEach(function (n) { taken[n.id] = 1; });
    proc.flows.forEach(function (f) { taken[f.id] = 1; });

    var prefix;
    if (EVENT_TYPES[type]) prefix = type === "endEvent" ? "endevent" : (type === "startEvent" ? "startevent" : "event");
    else if (GATEWAY_TYPES[type]) prefix = "gateway";
    else prefix = type === "callActivity" ? "callactivity" : (type === "subProcess" ? "subprocess" : "usertask");
    var id = uniqueId(prefix, taken);

    var elNode = qn(type);
    elNode.setAttribute("id", id);
    if (name) elNode.setAttribute("name", name);
    if (assignee) {
      var prefix = state.engine || "activiti";
      elNode.setAttributeNS("http://www.w3.org/2000/xmlns/", "xmlns:" + prefix, prefixUriOf(prefix));
      elNode.setAttribute(prefix + ":" + "assignee", assignee);
    }
    proc._el.appendChild(elNode);

    // DI：指定坐标就放在那，否则放在现有图形右侧
    var size = nodeSize(type);
    var x, y;
    if (at) {
      x = Math.round(at.x - size.w / 2);
      y = Math.round(at.y - size.h / 2);
    } else {
      var maxX = 0, maxY = 100;
      proc.nodes.forEach(function (n) {
        var s = state.diagram && state.diagram.shapes[n.id];
        if (s) { maxX = Math.max(maxX, s.x + s.w); maxY = Math.max(maxY, s.y + s.h / 2); }
      });
      x = maxX + 60; y = maxY - size.h / 2;
    }

    var plane = findPlane(proc.id);
    if (plane) {
      var shape = xmlSource.doc.createElementNS(BPMNDI_NS, "BPMNShape");
      shape.setAttribute("id", "BPMNShape_" + id);
      shape.setAttribute("bpmnElement", id);
      var bounds = xmlSource.doc.createElementNS(DC_NS, "Bounds");
      bounds.setAttribute("x", x); bounds.setAttribute("y", y);
      bounds.setAttribute("width", size.w); bounds.setAttribute("height", size.h);
      shape.appendChild(bounds);
      plane.appendChild(shape);
    }
    return id;
  }

  // 添加连线（含 DI waypoints，并按需创建条件）
  function addFlow(proc, sourceId, targetId, name, condition) {
    var taken = {};
    proc.nodes.forEach(function (n) { taken[n.id] = 1; });
    proc.flows.forEach(function (f) { taken[f.id] = 1; });
    var id = uniqueId("flow", taken);

    var elNode = qn("sequenceFlow");
    elNode.setAttribute("id", id);
    elNode.setAttribute("sourceRef", sourceId);
    elNode.setAttribute("targetRef", targetId);
    if (name) elNode.setAttribute("name", name);
    proc._el.appendChild(elNode);

    var flowObj = {
      id: id, name: name || "", type: "sequenceFlow",
      source: sourceId, target: targetId, condition: (condition || "").trim(),
      _el: elNode
    };
    if (flowObj.condition) setFlowCondition(flowObj, flowObj.condition);

    // DI
    var sShape = state.diagram && state.diagram.shapes[sourceId];
    var tShape = state.diagram && state.diagram.shapes[targetId];
    var plane = findPlane(proc.id);
    if (plane && sShape && tShape) {
      var pts = orthoRoute(sShape, tShape);
      var edge = xmlSource.doc.createElementNS(BPMNDI_NS, "BPMNEdge");
      edge.setAttribute("id", "BPMNEdge_" + id);
      edge.setAttribute("bpmnElement", id);
      pts.forEach(function (p) {
        var wp = xmlSource.doc.createElementNS(DI_NS, "waypoint");
        wp.setAttribute("x", p.x); wp.setAttribute("y", p.y);
        edge.appendChild(wp);
      });
      plane.appendChild(edge);
    }
    return id;
  }

  function findPlane(processId) {
    if (!xmlSource.doc) return null;
    var planes = xmlSource.doc.getElementsByTagNameNS("*", "BPMNPlane");
    for (var i = 0; i < planes.length; i++) {
      if (attr(planes[i], "bpmnElement") === processId) return planes[i];
    }
    // 没有流程专属 plane 时用第一个
    return planes.length ? planes[0] : null;
  }

  // ------------------------------------------------------------------ 删除

  // 找到某个元素所属的流程（按节点/连线 id）
  function processOfElement(id) {
    if (!state.model) return null;
    for (var i = 0; i < state.model.processes.length; i++) {
      var proc = state.model.processes[i];
      for (var n = 0; n < proc.nodes.length; n++) {
        if (proc.nodes[n].id === id) return proc;
      }
      for (var f = 0; f < proc.flows.length; f++) {
        if (proc.flows[f].id === id) return proc;
      }
    }
    return null;
  }

  // 删除 DI 里指向该元素的 BPMNShape / BPMNEdge
  function removeDiFor(id) {
    if (!xmlSource.doc) return;
    var shapes = xmlSource.doc.getElementsByTagNameNS("*", "BPMNShape");
    for (var i = shapes.length - 1; i >= 0; i--) {
      if (attr(shapes[i], "bpmnElement") === id && shapes[i].parentNode) {
        shapes[i].parentNode.removeChild(shapes[i]);
      }
    }
    var edges = xmlSource.doc.getElementsByTagNameNS("*", "BPMNEdge");
    for (var e = edges.length - 1; e >= 0; e--) {
      if (attr(edges[e], "bpmnElement") === id && edges[e].parentNode) {
        edges[e].parentNode.removeChild(edges[e]);
      }
    }
  }

  // 删除连线元素 + 节点上的 incoming/outgoing 引用 + default 属性 + DI
  function removeFlowElement(flow) {
    var proc = processOfElement(flow.id);
    if (proc) {
      proc.nodes.forEach(function (node) {
        if (!node._el) return;
        var kids = node._el.getElementsByTagNameNS("*", "incoming");
        for (var i = kids.length - 1; i >= 0; i--) {
          if (attr(kids[i], "id") === flow.id && kids[i].parentNode) {
            kids[i].parentNode.removeChild(kids[i]);
          }
        }
        var outs = node._el.getElementsByTagNameNS("*", "outgoing");
        for (var j = outs.length - 1; j >= 0; j--) {
          if (attr(outs[j], "id") === flow.id && outs[j].parentNode) {
            outs[j].parentNode.removeChild(outs[j]);
          }
        }
        if (node.defaultFlow === flow.id) {
          node._el.removeAttribute("default");
          node.defaultFlow = "";
        }
      });
      for (var k = 0; k < proc.flows.length; k++) {
        if (proc.flows[k].id === flow.id) { proc.flows.splice(k, 1); break; }
      }
    }
    if (flow._el && flow._el.parentNode) flow._el.parentNode.removeChild(flow._el);
    removeDiFor(flow.id);
  }

  // 删除节点：先删与它相连的连线，再删节点本身
  function deleteNode(id) {
    var proc = processOfElement(id);
    if (!proc) return false;

    var doomedFlows = [];
    for (var f = 0; f < proc.flows.length; f++) {
      var fl = proc.flows[f];
      if (fl.source === id || fl.target === id) doomedFlows.push(fl);
    }
    for (var d = 0; d < doomedFlows.length; d++) removeFlowElement(doomedFlows[d]);

    for (var n = 0; n < proc.nodes.length; n++) {
      if (proc.nodes[n].id !== id) continue;
      var elNode = proc.nodes[n]._el;
      if (elNode && elNode.parentNode) elNode.parentNode.removeChild(elNode);
      proc.nodes.splice(n, 1);
      break;
    }
    removeDiFor(id);
    return true;
  }

  // ------------------------------------------------------------------ export
  function exportSvg() {
    var text = '<?xml version="1.0" encoding="UTF-8"?>\n' + standaloneSvg();
    var base = (state.fileName || "diagram").replace(/\.[^.]*$/, "");
    if (window.openidea && window.openidea.saveFile) {
      window.openidea.saveFile({ name: base + ".svg", data: text }).then(function (path) {
        setStatus(path ? "已导出到 " + path : "已取消导出");
      }).catch(function (e) {
        setStatus("导出失败: " + e, true);
      });
    } else {
      var blob = new Blob([text], { type: "image/svg+xml" });
      var url = URL.createObjectURL(blob);
      var a = document.createElement("a");
      a.href = url; a.download = base + ".svg";
      document.body.appendChild(a); a.click(); document.body.removeChild(a);
      setStatus("已导出 SVG");
    }
  }

  function exportStyle() {
    var cs = getComputedStyle(document.documentElement);
    function v(name, fallback) {
      var value = cs.getPropertyValue(name);
      value = (value || "").trim();
      return value || fallback;
    }
    var bg = v("--bg", "#fff"), bgElevated = v("--bg-elevated", "#f5f5f5");
    var fg = v("--fg", "#1f1f1f"), fgMuted = v("--fg-muted", "#6e6e6e");
    return [
      // 画布元素里的 stroke/fill 用的是 var(--fg) 等，独立 SVG 没有
      // 页面样式表，必须把变量本身定义出来，否则连线描边解析不到（不显示）。
      "svg{--bg:" + bg + ";--bg-elevated:" + bgElevated + ";--fg:" + fg + ";--fg-muted:" + fgMuted + ";",
      "background:" + bg + ";font-family:sans-serif}",
      ".shape-main{fill:" + bgElevated + ";stroke:" + fg + ";stroke-width:1.5}",
      ".shape-icon{stroke:" + fg + ";stroke-width:1.5;fill:none}",
      ".arrow{fill:" + fg + "}",
      ".flow-line{stroke:" + fg + ";stroke-width:1.5;fill:none}",
      // 与页面 style.css 一致：文字描一圈背景色，压在图形上也能看清
      ".shape-label{font-size:12px;fill:" + fg + ";text-anchor:middle;dominant-baseline:middle;",
      "paint-order:stroke;stroke:" + bg + ";stroke-width:3px;stroke-linejoin:round}",
      ".edge-label{font-size:11px;fill:" + fgMuted + ";text-anchor:middle;",
      "paint-order:stroke;stroke:" + bg + ";stroke-width:3px;stroke-linejoin:round}"
    ].join("\n");
  }

  // 克隆画布为一个自带样式、可独立渲染的 SVG 字符串（导出/复制图片共用）。
  function standaloneSvg() {
    var svg = document.getElementById("canvas");
    var vb = (svg.getAttribute("viewBox") || "").split(/\s+/).map(Number);
    if (vb.length !== 4 || !(vb[2] > 0) || !(vb[3] > 0)) vb = [0, 0, 1200, 800];
    var clone = svg.cloneNode(true);
    clone.setAttribute("xmlns", SVG_NS);
    // 按 viewBox 比例定尺寸，浏览器才知道独立 SVG 的自然大小
    var width = 1600;
    clone.setAttribute("width", String(width));
    clone.setAttribute("height", String(Math.round(width * vb[3] / vb[2])));
    var style = document.createElementNS(SVG_NS, "style");
    style.textContent = exportStyle();
    clone.insertBefore(style, clone.firstChild);
    return new XMLSerializer().serializeToString(clone);
  }

  // 把 SVG 字符串画到离屏 canvas 上，2x 缩放保证清晰度。
  function svgToPngBlob(text, scale) {
    return new Promise(function (resolve, reject) {
      var img = new Image();
      var url = URL.createObjectURL(new Blob([text], { type: "image/svg+xml" }));
      img.onload = function () {
        try {
          var canvas = document.createElement("canvas");
          canvas.width = Math.max(1, img.naturalWidth * scale);
          canvas.height = Math.max(1, img.naturalHeight * scale);
          var ctx = canvas.getContext("2d");
          // SVG 里虽写了 background，但个别渲染路径不画底色，这里再兜底一次
          var cs = getComputedStyle(document.documentElement);
          var bg = (cs.getPropertyValue("--bg") || "").trim() || "#fff";
          ctx.fillStyle = bg;
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          canvas.toBlob(function (blob) {
            URL.revokeObjectURL(url);
            if (blob) resolve(blob);
            else reject(new Error("PNG 编码失败"));
          }, "image/png");
        } catch (err) {
          URL.revokeObjectURL(url);
          reject(err);
        }
      };
      img.onerror = function () {
        URL.revokeObjectURL(url);
        reject(new Error("SVG 渲染失败"));
      };
      img.src = url;
    });
  }

  // 「复制图片」：流程图作为 PNG 直接写入系统剪贴板（内存，不经保存对话框）。
  function copyImage() {
    if (!navigator.clipboard || typeof ClipboardItem === "undefined") {
      setStatus("当前环境不支持写剪贴板。", true);
      return;
    }
    setStatus("正在生成图片…");
    var text = standaloneSvg();
    svgToPngBlob(text, 2).then(function (blob) {
      navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]).then(function () {
        setStatus("已复制图片到剪贴板，可直接粘贴。");
      }).catch(function (e) {
        // 未授予 clipboard 能力时 iframe 没有 clipboard-write 权限 → NotAllowedError
        if (e && (e.name === "NotAllowedError" || e.name === "SecurityError")) {
          setStatus("写入剪贴板被拒绝：请在 设置 › 插件 中授予本插件的「剪贴板」权限后重试。", true);
        } else {
          setStatus("复制失败: " + e, true);
        }
      });
    }).catch(function (e) {
      setStatus("复制失败: " + e, true);
    });
  }

  // ------------------------------------------------------------------- wiring

  function init() {
    document.getElementById("zoom-in").addEventListener("click", function () { setZoom(state.zoom * 1.2); });
    document.getElementById("zoom-out").addEventListener("click", function () { setZoom(state.zoom / 1.2); });
    document.getElementById("zoom-fit").addEventListener("click", function () { state.zoom = 1; applyViewBox(); });
    document.getElementById("export-svg").addEventListener("click", exportSvg);
    document.getElementById("copy-image").addEventListener("click", copyImage);
    // 组件回执（保存到磁盘的结果）
    if (window.openidea && window.openidea.onMessage) {
      window.openidea.onMessage(onComponentMessage);
    }
    document.getElementById("toggle-details").addEventListener("click", function () {
      document.getElementById("details").classList.toggle("hidden");
    });
    // 「查看源码」：在内置文本编辑器（IDE 默认编辑器）打开当前文件。
    // 页面内的源码视图仍可用 F4 / Ctrl+F 切换。
    document.getElementById("toggle-source").addEventListener("click", function () {
      requestOpenAsText();
    });
    document.getElementById("reload").addEventListener("click", function () {
      reloadFromDisk();
    });
    // 画布工具条：新增节点 / 连线 / 删除
    var btnAddNode = document.getElementById("add-node");
    if (btnAddNode) btnAddNode.addEventListener("click", function (ev) { ev.stopPropagation(); startPlacingNode(); });
    var btnAddFlow = document.getElementById("add-flow");
    if (btnAddFlow) btnAddFlow.addEventListener("click", function (ev) { ev.stopPropagation(); startLinking(); });
    var btnCancelAdd = document.getElementById("cancel-add");
    if (btnCancelAdd) btnCancelAdd.addEventListener("click", function (ev) {
      ev.stopPropagation();
      if (state.pendingDelete) cancelDelete();
      else cancelTool();
    });
    var btnDelete = document.getElementById("delete-el");
    if (btnDelete) btnDelete.addEventListener("click", function (ev) { ev.stopPropagation(); confirmDelete(); });
    // 使用说明：展开/收起
    var hintsToggle = document.getElementById("hints-toggle");
    if (hintsToggle) hintsToggle.addEventListener("click", function () {
      var shortEl = document.getElementById("hints-short");
      var fullEl = document.getElementById("hints-full");
      var open = fullEl.classList.contains("hidden");
      fullEl.classList.toggle("hidden", !open);
      shortEl.classList.toggle("hidden", open);
      hintsToggle.textContent = open ? "×" : "?";
    });
    document.getElementById("save-doc").addEventListener("click", function () {
      // 源码框里未提交的输入先收进预览
      if (state.showSource) scheduleCommit();
      savePreviewToDocument();
    });
    // 点击画布空白处：放置模式下落节点；否则清除选中并收起属性面板
    document.getElementById("canvas-wrap").addEventListener("click", function (ev) {
      // 工具条自身的点击不处理
      if (ev.target && ev.target.closest && ev.target.closest("#canvas-tools")) return;
      if (ev.target && ev.target.closest && ev.target.closest(".bpmn-node, .bpmn-flow")) return;
      if (state.mode === "placing") {
        placeNodeAt(svgPoint(ev));
        return;
      }
      if (state.pendingDelete) { cancelDelete(); }
      clearSelection();
      document.getElementById("details").classList.add("hidden");
    });
    var sourceEl = document.getElementById("source");
    sourceEl.addEventListener("input", function () {
      // 只更新预览，不写回文档
      scheduleCommit();
    });
    sourceEl.addEventListener("scroll", syncHighlightScroll);
    sourceEl.addEventListener("keydown", function (ev) {
      if (ev.key === "Escape") {
        ev.preventDefault();
        // 查找栏开着时，Esc 先关查找栏
        var fbar = document.getElementById("find-bar");
        if (fbar && !fbar.classList.contains("hidden")) {
          closeFindBar();
          return;
        }
        // Esc：丢弃所有未写回的预览改动,恢复到文档内容
        state.source = state.docText;
        sourceEl.value = state.source;
        state.editing = false;
        renderFromText(state.source, true);
        setStatus("已丢弃预览中的改动，恢复为文档内容。");
      }
    });

    // ---- 查找栏 ----
    var findInput = document.getElementById("find-input");
    if (findInput) {
      findInput.addEventListener("input", function () {
        findState.query = this.value;
        findState.current = -1;
        renderFindHighlights();       // 重新计算匹配并刷新高亮
        // 第一个匹配自动跳过去（焦点留在输入框）
        if (findState.matches.length) gotoMatch(0, true);
        else updateFindCount();
      });
      findInput.addEventListener("keydown", function (ev) {
        if (ev.key === "Enter") {
          ev.preventDefault();
          gotoMatch(findState.current + (ev.shiftKey ? -1 : 1), true);
        } else if (ev.key === "Escape") {
          ev.preventDefault();
          ev.stopPropagation();
          closeFindBar();
        }
      });
    }
    var findNext = document.getElementById("find-next");
    if (findNext) findNext.addEventListener("click", function () { gotoMatch(findState.current + 1, true); findInput.focus(); });
    var findPrev = document.getElementById("find-prev");
    if (findPrev) findPrev.addEventListener("click", function () { gotoMatch(findState.current - 1, true); findInput.focus(); });
    var findClose = document.getElementById("find-close");
    if (findClose) findClose.addEventListener("click", closeFindBar);

    window.addEventListener("resize", function () {
      applyViewBox();
      syncHighlightScroll();
    });
    document.addEventListener("keydown", function (ev) {
      // F4:流程图 ⇄ 原始 XML
      if (ev.key === "F4") { setShowSource(!state.showSource); ev.preventDefault(); return; }
      // Ctrl+F：打开源码查找栏（WebView 里没有原生查找）
      if ((ev.ctrlKey || ev.metaKey) && (ev.key === "f" || ev.key === "F")) {
        ev.preventDefault();
        if (!state.showSource) {
          // 当前是流程图：切到源码再打开查找
          setShowSource(true);
          openFindBar(true);
        } else {
          openFindBar(true);
        }
        return;
      }
      // Esc：退出放置/连线模式，或取消待确认的删除
      if (ev.key === "Escape") {
        // 查找栏开着时，Esc 先关查找栏
        var fbar = document.getElementById("find-bar");
        if (fbar && !fbar.classList.contains("hidden")) {
          closeFindBar();
          ev.preventDefault();
          return;
        }
        if (state.pendingDelete) { cancelDelete(); ev.preventDefault(); return; }
        if (state.mode !== "idle") { cancelTool(); ev.preventDefault(); return; }
      }
      // Delete 键：等同点「删除」按钮（进入确认态，再按一次确认）
      if ((ev.key === "Delete" || ev.key === "Backspace") && state.selected && !ev.ctrlKey && !ev.altKey) {
        var tag = (ev.target && ev.target.tagName || "").toLowerCase();
        if (tag !== "input" && tag !== "textarea" && tag !== "select") {
          ev.preventDefault();
          confirmDelete();
          return;
        }
      }
      // Ctrl+S：若预览还有未写回的改动，先写回文档；写回成功后 requestSaveToDisk
      // 会自动触发组件的 Save All 落盘，不需要再按第二次。
      if ((ev.ctrlKey || ev.metaKey) && (ev.key === "s" || ev.key === "S")) {
        if (state.source !== state.docText) {
          ev.preventDefault();
          if (state.showSource) scheduleCommit();
          savePreviewToDocument();
          return;
        }
        if (state.savingToDisk) {
          // 已在落盘流程中，等组件回执
          ev.preventDefault();
          return;
        }
        // 预览与文档一致：让 IDE 自己的 Save 生效
        setTimeout(markSaved, 600);
        return; // 不 preventDefault,让 IDE 的 Save 生效
      }
      if (ev.ctrlKey && (ev.key === "=" || ev.key === "+")) { setZoom(state.zoom * 1.2); ev.preventDefault(); }
      if (ev.ctrlKey && ev.key === "-") { setZoom(state.zoom / 1.2); ev.preventDefault(); }
      if (ev.ctrlKey && ev.key === "0") { state.zoom = 1; applyViewBox(); ev.preventDefault(); }
    });

    if (!window.openidea || !window.openidea.document) {
      setStatus("未检测到 IDE 文档接口，仅显示空白画布。", true);
      return;
    }
    window.openidea.document.get().then(function (doc) {
      load(doc.text || "", doc.name, doc.version);
    }).catch(function (e) {
      setStatus("读取文档失败: " + e, true);
    });
    if (window.openidea.document.onChange) {
      window.openidea.document.onChange(function (doc) {
        // 自己在写回时的回声：内容一致就只刷新基线
        if (state.editing && doc.text === state.source) {
          state.docText = doc.text || "";
          state.version = typeof doc.version === "number" ? doc.version : state.version;
          updateDirtyMarker();
          return;
        }
        load(doc.text || "", doc.name, doc.version, true);
      });
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
