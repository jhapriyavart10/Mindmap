import React from "react";
import MindMapEditor from "./components/MindMapEditor";
import "./App.css";

function App() {
  // MindMapEditor handles plan generation, display, editing, code generation,
  // and code output entirely on its own. App just orchestrates the page shell.
  const handlePlanReady = (updatedPlan) => {
    // Available here if any top-level feature needs the latest plan.
    // Currently unused — MindMapEditor is self-contained.
  };

  return (
    <div className="app">
      <header className="app-header">
        <h1>AI Project Architect</h1>
        <p>Describe your project and let AI plan and scaffold it for you.</p>
      </header>

      <MindMapEditor onPlanReady={handlePlanReady} />
    </div>
  );
}

export default App;
