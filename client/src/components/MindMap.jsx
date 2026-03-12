import React, { useCallback, useEffect, useState } from "react";
import {
  ReactFlow,
  Background,
  Controls,
  MiniMap,
  addEdge,
  useNodesState,
  useEdgesState,
  ReactFlowProvider,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";

// ── Helpers ────────────────────────────────────────────────────────────────

let _idCounter = 0;
const uid = () => `node_${++_idCounter}`;

/**
 * Recursively converts the AI plan tree into React Flow nodes + edges.
 * Layout: simple horizontal tree — root at x=0, children spaced vertically.
 */
function treeToFlow(node, parentId = null, depth = 0, yOffset = { val: 0 }) {
  const id = uid();
  const x = depth * 220;
  const y = yOffset.val * 90;
  yOffset.val += 1;

  // Support both root node (uses 'project') and child nodes (uses 'name')
  const label = node.project ?? node.name ?? "Untitled";

  const rfNode = {
    id,
    position: { x, y },
    data: { label },
    className: "rf-node",
  };

  const nodes = [rfNode];
  const edges = [];

  if (parentId) {
    edges.push({
      id: `e_${parentId}_${id}`,
      source: parentId,
      target: id,
      style: { stroke: "#6366f1" },
    });
  }

  for (const child of node.children || []) {
    const result = treeToFlow(child, id, depth + 1, yOffset);
    nodes.push(...result.nodes);
    edges.push(...result.edges);
  }

  return { nodes, edges };
}

/**
 * Converts the current React Flow nodes + edges back into the original
 * tree structure so it can be sent to /generate-code.
 */
function flowToTree(nodes, edges) {
  const nodeMap = {};
  for (const n of nodes) nodeMap[n.id] = { title: n.data.label, children: [] };

  // Build adjacency
  const childrenOf = {};
  for (const e of edges) {
    if (!childrenOf[e.source]) childrenOf[e.source] = [];
    childrenOf[e.source].push(e.target);
  }

  // Find root (no incoming edge)
  const hasParent = new Set(edges.map((e) => e.target));
  const roots = nodes.filter((n) => !hasParent.has(n.id));
  if (roots.length === 0) return { project: "Project", children: [] };

  function build(id, isRoot = false) {
    const label = nodeMap[id].title;
    const children = (childrenOf[id] || []).map((cid) => build(cid));
    // Root node uses 'project', all others use 'name'
    return isRoot ? { project: label, children } : { name: label, children };
  }

  return build(roots[0].id, true);
}

// ── Inner component (needs to be inside ReactFlowProvider) ─────────────────
function Flow({ plan, onPlanChange }) {
  const [nodes, setNodes, onNodesChange] = useNodesState([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState([]);

  // Initialise from plan
  useEffect(() => {
    _idCounter = 0;
    const { nodes: n, edges: e } = treeToFlow(plan);
    setNodes(n);
    setEdges(e);
  }, [plan]); // eslint-disable-line react-hooks/exhaustive-deps

  // When the user connects nodes manually
  const onConnect = useCallback(
    (params) => setEdges((eds) => addEdge({ ...params, style: { stroke: "#6366f1" } }, eds)),
    [setEdges]
  );

  // Double-click a node to rename it
  const onNodeDoubleClick = useCallback(
    (_, node) => {
      const newLabel = window.prompt("Rename node:", node.data.label);
      if (newLabel === null || newLabel.trim() === "") return;
      setNodes((nds) =>
        nds.map((n) =>
          n.id === node.id ? { ...n, data: { ...n.data, label: newLabel.trim() } } : n
        )
      );
    },
    [setNodes]
  );

  // Propagate plan changes to parent (App)
  const handleSyncPlan = () => {
    const updatedPlan = flowToTree(nodes, edges);
    onPlanChange(updatedPlan);
    alert("Plan synced! Now click 'Generate Starter Code'.");
  };

  return (
    <div style={{ position: "relative" }}>
      <div className="mindmap-placeholder">
        <ReactFlow
          nodes={nodes}
          edges={edges}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onConnect={onConnect}
          onNodeDoubleClick={onNodeDoubleClick}
          fitView
          fitViewOptions={{ padding: 0.25 }}
        >
          <MiniMap nodeColor="#6366f1" maskColor="#0f111788" />
          <Controls />
          <Background color="#334155" gap={20} />
        </ReactFlow>
      </div>
      <button
        onClick={handleSyncPlan}
        style={{
          marginTop: "0.6rem",
          padding: "0.5rem 1.2rem",
          background: "#6366f1",
          color: "#fff",
          border: "none",
          borderRadius: "7px",
          cursor: "pointer",
          fontSize: "0.9rem",
        }}
      >
        Sync Edits to Plan
      </button>
    </div>
  );
}

// ── Exported component ─────────────────────────────────────────────────────
function MindMap({ plan, onPlanChange }) {
  return (
    <ReactFlowProvider>
      <Flow plan={plan} onPlanChange={onPlanChange} />
    </ReactFlowProvider>
  );
}

export default MindMap;
